package main

// The library index: what the Library page, the Artists list and offline
// copies need of every song (no text), kept in memory and brought up to
// date from what changed (songs.rev, user_song_prefs.rev, tombstones and
// lib_rev; see migration 19), so a library of 100k songs is listed, paged,
// filtered and counted without reading it all from SQLite each time.
//
// Three layers, each rebuilt only when something under it changed:
//
//   - libIndex: every song on the server (compact). A change anywhere loads
//     just the changed rows (rev > the index's rev) and tombstones.
//   - libView: one person's view: who shares with them (lib_rev.access
//     says when that changed), their favourites and last-opened times,
//     how often they played each song, and their visible songs by group.
//     Other people's private changes don't disturb it.
//   - libList: one sorted, filtered list of groups, for a query; pages are
//     cut from it by keyset cursor (or offset, for jumps).
//
// Visibility is songVisible's, worked out from the same tables: a song is
// visible to u when u owns it, its owner shares their library with u (as a
// friend or in a band: libraryOwnersMaybe), or it is one of the songs
// shared one by one (directly, with a band, or in a setlist) that pass
// songVisible in SQL. TestLibraryVisibilityMatchesSQL checks it against
// songVisible itself.

import (
	"cmp"
	"database/sql"
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

const noVersion = 1 << 30

// idxSong is one song as the library needs it.
type idxSong struct {
	ID, Owner, ArtistID, UGSongID int64 // ArtistID, UGSongID: 0 = none
	Rev                           int64
	Created                       int64 // unix seconds
	Rating                        float64
	Votes                         int32
	Version                       int32 // noVersion when UG gave none
	Capo                          int16
	kind, part                    uint8
	Shared                        bool // shared with someone, a band or by link (the owner's badge)
	Draft                         bool // a song idea: only shared one by one (drafts.go)
	Title, Artist, Type, Key      string
	Format, GroupKey, canon       string
	tf, af                        string // folded title and artist
	CreatedAt                     string
}

type libChange struct{ rev, id, owner int64 }

type libIndex struct {
	loaded      bool
	epoch       string
	rev, access int64
	songs       map[int64]*idxSong
	byOwner     map[int64]map[int64]*idxSong
	// Changes since changesFrom, in rev order, so a view can tell whether
	// any of them is one of its songs.
	changes     []libChange
	changesFrom int64
	users       map[int64]Person
	groupRefs   map[int64]GroupRef
	images      map[int64]string
	imagesAt    time.Time
	loads       int // full loads, for tests
}

type libPref struct {
	fav    bool
	opened int64
	at     string
	rev    int64
}

type libGroup struct {
	key   string
	songs []*idxSong
}

// libView is one person's library.
type libView struct {
	user     int64
	epoch    string
	rev      int64 // index rev it is up to date with
	access   int64
	prefsRev int64
	// Who shares with them.
	friendOwners map[int64]bool
	bandOwners   map[int64]bool
	ownerGroups  map[int64][]int64 // owner → my bands they share their library with
	songGroups   map[int64][]int64 // song → my bands it is shared with
	sharedDirect map[int64]bool    // shared with me one to one
	extra        map[int64]bool    // visible one by one (shares, bands, setlists)
	prefs        map[int64]libPref
	plays        map[int64]int32
	groups       []*libGroup // nil = to build
	byKey        map[string]*libGroup
	songGroup    map[int64]*libGroup // each visible song's group
	lists        map[string]*libList
	facets       *LibraryFacets
	sig          string
}

type libCache struct {
	mu     sync.Mutex
	idx    libIndex
	views  map[int64]*libView
	serial int64
}

func (s *Store) libCache() *libCache {
	s.libOnce.Do(func() { s.lib = &libCache{views: map[int64]*libView{}} })
	return s.lib
}

// resetLibrary forgets the library index (after a restore).
func (s *Store) resetLibrary() {
	c := s.libCache()
	c.mu.Lock()
	c.idx = libIndex{}
	c.views = map[int64]*libView{}
	c.mu.Unlock()
}

const idxSongCols = `s.id, s.owner_id, COALESCE(s.artist_id, 0), COALESCE(s.ug_song_id, 0), s.rev, s.created_at,
	s.rating, COALESCE(s.votes, 0), s.version, s.capo, s.title, s.artist, s.type, s.song_key, s.format, s.group_key, s.draft`

func scanIdxSong(rows *sql.Rows, shared bool) (*idxSong, error) {
	e := &idxSong{}
	var rating sql.NullFloat64
	var version sql.NullInt64
	var votes int64
	var capo int64
	dest := []any{&e.ID, &e.Owner, &e.ArtistID, &e.UGSongID, &e.Rev, &e.CreatedAt, &rating, &votes, &version, &capo,
		&e.Title, &e.Artist, &e.Type, &e.Key, &e.Format, &e.GroupKey, &e.Draft}
	if shared {
		dest = append(dest, &e.Shared)
	}
	if err := rows.Scan(dest...); err != nil {
		return nil, err
	}
	e.Rating = nanFloat
	if rating.Valid {
		// Two decimals: what offline copies get, so both pick the same version.
		e.Rating = math.Round(rating.Float64*100) / 100
	}
	e.Votes = int32(votes)
	e.Version = noVersion
	if version.Valid {
		e.Version = int32(version.Int64)
	}
	e.Capo = int16(capo)
	e.Created = unixOf(e.CreatedAt)
	k := typeKindOf(e.Type)
	e.kind, e.part = uint8(k), uint8(partOfKind(k))
	e.canon = canonicalTypeOf(e.Type)
	e.tf, e.af = libFold(e.Title), libFold(e.Artist)
	return e, nil
}

func unixOf(ts string) int64 {
	if ts == "" {
		return 0
	}
	t, err := time.Parse(time.RFC3339, ts)
	if err != nil {
		return 0
	}
	return t.Unix()
}

func (x *libIndex) put(e *idxSong) {
	if old := x.songs[e.ID]; old != nil && old.Owner != e.Owner {
		delete(x.byOwner[old.Owner], e.ID)
	}
	x.songs[e.ID] = e
	m := x.byOwner[e.Owner]
	if m == nil {
		m = map[int64]*idxSong{}
		x.byOwner[e.Owner] = m
	}
	m[e.ID] = e
}

func (x *libIndex) drop(id int64) {
	if old := x.songs[id]; old != nil {
		delete(x.byOwner[old.Owner], id)
		delete(x.songs, id)
	}
}

const maxLibChanges = 200000

func (x *libIndex) noteChange(c libChange) {
	x.changes = append(x.changes, c)
	if len(x.changes) > maxLibChanges {
		half := len(x.changes) / 2
		x.changesFrom = x.changes[half-1].rev
		x.changes = append([]libChange(nil), x.changes[half:]...)
	}
}

// refresh brings the index up to date. Group keys waiting to be worked out
// (from any process) are worked out first.
func (c *libCache) refresh(s *Store) error {
	var n, access, floor int64
	var epoch string
	var dirty bool
	q := "SELECT n, access, epoch, floor, EXISTS (SELECT 1 FROM group_dirty) FROM lib_rev WHERE id = 1"
	if err := s.db.QueryRow(q).Scan(&n, &access, &epoch, &floor, &dirty); err != nil {
		return err
	}
	if dirty {
		if _, err := s.FixGroups(); err != nil {
			return err
		}
		if err := s.db.QueryRow(q).Scan(&n, &access, &epoch, &floor, &dirty); err != nil {
			return err
		}
	}
	x := &c.idx
	// Tombstones it hasn't seen were pruned: start again.
	if !x.loaded || x.epoch != epoch || x.rev < floor {
		if err := c.loadAll(s); err != nil {
			return err
		}
		x.loaded, x.epoch, x.rev, x.access = true, epoch, n, access
		x.changes, x.changesFrom = nil, n
		c.views = map[int64]*libView{}
		return nil
	}
	if access != x.access {
		if err := c.loadPeople(s); err != nil {
			return err
		}
		x.access = access
	}
	if n == x.rev {
		return nil
	}
	rows, err := s.db.Query(`SELECT `+idxSongCols+`,
		EXISTS (SELECT 1 FROM song_shares x WHERE x.song_id = s.id) OR EXISTS (SELECT 1 FROM share_links k WHERE k.song_id = s.id)
		OR EXISTS (SELECT 1 FROM song_group_shares gs WHERE gs.song_id = s.id)
		FROM songs s WHERE s.rev > ? AND s.owner_id IS NOT NULL ORDER BY s.rev`, x.rev)
	if err != nil {
		return err
	}
	for rows.Next() {
		e, err := scanIdxSong(rows, true)
		if err != nil {
			rows.Close()
			return err
		}
		x.put(e)
		x.noteChange(libChange{e.Rev, e.ID, e.Owner})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	rows, err = s.db.Query("SELECT song_id, COALESCE(owner_id, 0), rev FROM song_tombstones WHERE rev > ? ORDER BY rev", x.rev)
	if err != nil {
		return err
	}
	for rows.Next() {
		var ch libChange
		if err := rows.Scan(&ch.id, &ch.owner, &ch.rev); err != nil {
			rows.Close()
			return err
		}
		if e := x.songs[ch.id]; e == nil || e.Rev < ch.rev {
			x.drop(ch.id)
		}
		x.noteChange(ch)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	// Prefs changes leave no song change behind: views look them up.
	x.rev = n
	return nil
}

func (c *libCache) loadAll(s *Store) error {
	x := &c.idx
	x.songs = map[int64]*idxSong{}
	x.byOwner = map[int64]map[int64]*idxSong{}
	x.loads++
	shared := map[int64]bool{}
	rows, err := s.db.Query(`SELECT song_id FROM song_shares UNION SELECT song_id FROM share_links WHERE song_id IS NOT NULL
		UNION SELECT song_id FROM song_group_shares`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		shared[id] = true
	}
	rows.Close()
	rows, err = s.db.Query(`SELECT ` + idxSongCols + ` FROM songs s WHERE s.owner_id IS NOT NULL`)
	if err != nil {
		return err
	}
	for rows.Next() {
		e, err := scanIdxSong(rows, false)
		if err != nil {
			rows.Close()
			return err
		}
		e.Shared = shared[e.ID]
		x.put(e)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	return c.loadPeople(s)
}

// loadPeople: everyone's names (shown as "from Sam") and bands' names.
func (c *libCache) loadPeople(s *Store) error {
	x := &c.idx
	x.users = map[int64]Person{}
	rows, err := s.db.Query("SELECT id, username, display_name FROM users")
	if err != nil {
		return err
	}
	for rows.Next() {
		var p Person
		rows.Scan(&p.ID, &p.Username, &p.DisplayName)
		x.users[p.ID] = p
	}
	rows.Close()
	x.groupRefs = map[int64]GroupRef{}
	rows, err = s.db.Query("SELECT id, name, emoji, color FROM groups")
	if err != nil {
		return err
	}
	for rows.Next() {
		var g GroupRef
		rows.Scan(&g.ID, &g.Name, &g.Emoji, &g.Color)
		x.groupRefs[g.ID] = g
	}
	rows.Close()
	return rows.Err()
}

// artistImage is an artist's cached picture URL ("" = none). Pictures come
// and go with enrichment; re-read every minute.
func (c *libCache) artistImage(s *Store, id int64) string {
	x := &c.idx
	if id == 0 {
		return ""
	}
	if x.images == nil || time.Since(x.imagesAt) > time.Minute {
		x.images = map[int64]string{}
		x.imagesAt = time.Now()
		rows, err := s.db.Query("SELECT id, image_path FROM artists WHERE image_path != ''")
		if err == nil {
			for rows.Next() {
				var aid int64
				var p string
				rows.Scan(&aid, &p)
				x.images[aid] = artistImageURL(aid, p)
			}
			rows.Close()
		}
	}
	return x.images[id]
}

// ---- One person's view ----

func (v *libView) visible(e *idxSong) bool {
	return e.Owner == v.user || v.viaLibrary(e) || v.extra[e.ID]
}

// viaLibrary: v sees the song because its owner shares their library with
// v (a friend, or in a band). Never a draft: song ideas are shared one by one.
func (v *libView) viaLibrary(e *idxSong) bool {
	return !e.Draft && (v.friendOwners[e.Owner] || v.bandOwners[e.Owner])
}

// viaGroups: the bands v sees a song through (none for their own).
func (v *libView) viaGroups(e *idxSong) []int64 {
	if e.Owner == v.user {
		return nil
	}
	a, b := v.ownerGroups[e.Owner], v.songGroups[e.ID]
	if e.Draft {
		a = nil
	}
	if len(b) == 0 {
		return a
	}
	if len(a) == 0 {
		return b
	}
	out := append(append([]int64{}, a...), b...)
	slices.Sort(out)
	return slices.Compact(out)
}

func (v *libView) viaFriend(e *idxSong) bool {
	return e.Owner != v.user && !e.Draft && v.friendOwners[e.Owner]
}

// Scopes, as the library's chips name them.
const (
	scopeAll = iota // everything I can see
	scopeMine
	scopeShared  // shared with me directly
	scopeGroups  // through a band (not mine)
	scopeFriends // friends' shared libraries
)

func scopeOf(s string) int {
	switch s {
	case "mine", "":
		return scopeMine
	case "shared":
		return scopeShared
	case "groups", "bands":
		return scopeGroups
	case "friends":
		return scopeFriends
	}
	return scopeAll
}

func (v *libView) inScope(e *idxSong, scope int) bool {
	switch scope {
	case scopeMine:
		return e.Owner == v.user
	case scopeShared:
		return v.sharedDirect[e.ID]
	case scopeGroups:
		return e.Owner != v.user && ((!e.Draft && len(v.ownerGroups[e.Owner]) > 0) || len(v.songGroups[e.ID]) > 0)
	case scopeFriends:
		return v.viaFriend(e)
	}
	return true
}

// view brings u's view up to date with the index (refreshed by the caller).
func (c *libCache) view(s *Store, u int64) (*libView, error) {
	x := &c.idx
	v := c.views[u]
	if v == nil || v.access != x.access || v.epoch != x.epoch {
		nv, err := c.buildAccess(s, u)
		if err != nil {
			return nil, err
		}
		if v != nil && v.epoch == x.epoch {
			nv.prefs, nv.prefsRev, nv.plays = v.prefs, v.prefsRev, v.plays
		}
		v = nv
		c.views[u] = v
		if len(c.views) > 500 {
			for k := range c.views {
				if k != u {
					delete(c.views, k)
					break
				}
			}
		}
	}
	if v.rev == x.rev && v.prefs != nil {
		return v, nil
	}
	// Songs changed: which of mine?
	var changed map[int64]bool
	full := false
	if v.groups != nil {
		full = v.rev < x.changesFrom
		if !full {
			changed = map[int64]bool{}
			i := sort.Search(len(x.changes), func(i int) bool { return x.changes[i].rev > v.rev })
			for _, ch := range x.changes[i:] {
				if ch.owner == u || v.friendOwners[ch.owner] || v.bandOwners[ch.owner] || v.extra[ch.id] {
					changed[ch.id] = true
				}
			}
			full = len(changed) > maxPatch
		}
	}
	// My settings changed?
	prefsChanged, err := c.loadPrefs(s, v)
	if err != nil {
		return nil, err
	}
	switch {
	case full:
		v.groups, v.byKey, v.songGroup, v.lists, v.facets, v.sig = nil, nil, nil, map[string]*libList{}, nil, ""
	case v.groups != nil && len(changed)+len(prefsChanged) > 0:
		if len(prefsChanged) > maxPatch {
			v.lists, v.facets = map[string]*libList{}, nil
		} else {
			c.patch(v, changed, prefsChanged)
		}
	}
	v.rev = x.rev
	return v, nil
}

// maxPatch: more changed songs than this and a view is rebuilt rather
// than patched.
const maxPatch = 5000

// patch brings a built view's groups and lists up to date with a few
// changed songs and settings: the groups they touch are worked out again
// and merged into each sorted list, without sorting it all again.
func (c *libCache) patch(v *libView, changed map[int64]bool, prefsChanged []int64) {
	x := &c.idx
	affected := map[*libGroup]bool{}
	reshaped := false
	moved := map[string]bool{} // groups a changed song left
	for id := range changed {
		if g := v.songGroup[id]; g != nil {
			g.songs = slices.DeleteFunc(slices.Clone(g.songs), func(e *idxSong) bool { return e.ID == id })
			delete(v.songGroup, id)
			affected[g] = true
			moved[g.key] = true
			if len(g.songs) == 0 {
				delete(v.byKey, g.key)
				reshaped = true
			}
		}
		if e := x.songs[id]; e != nil && v.visible(e) {
			g := v.byKey[e.GroupKey]
			if g == nil {
				g = &libGroup{key: e.GroupKey}
				v.byKey[e.GroupKey] = g
				reshaped = true
			}
			g.songs = append(slices.Clone(g.songs), e)
			slices.SortFunc(g.songs, func(a, b *idxSong) int { return cmp.Compare(a.ID, b.ID) })
			v.songGroup[id] = g
			affected[g] = true
		}
	}
	for _, id := range prefsChanged {
		if g := v.songGroup[id]; g != nil {
			affected[g] = true
		}
	}
	if reshaped {
		v.groups = v.groups[:0]
		for _, g := range v.byKey {
			v.groups = append(v.groups, g)
		}
	}
	// Each list is patched when it's next asked for. A list whose order
	// and rows don't depend on my settings needs nothing for theirs.
	songKeys := map[string]bool{}
	for id := range changed {
		if g := v.songGroup[id]; g != nil {
			songKeys[g.key] = true
		}
	}
	for k := range moved {
		songKeys[k] = true
	}
	for k, l := range v.lists {
		if l.pending == nil {
			l.pending = map[string]bool{}
		}
		for g := range affected {
			if songKeys[g.key] || l.p.prefsDep() {
				l.pending[g.key] = true
			}
		}
		if len(l.pending) > maxPatch {
			delete(v.lists, k)
		}
	}
	v.facets, v.sig = nil, ""
}

// prefsDep: the list's rows or order depend on the person's favourites,
// openings or plays.
func (p *listParams) prefsDep() bool { return p.fav || p.srt == sortOpened || p.srt == sortPlayed }

func (c *libCache) loadPrefs(s *Store, v *libView) ([]int64, error) {
	first := v.prefs == nil
	if first {
		v.prefs = map[int64]libPref{}
		v.prefsRev = -1
	}
	rows, err := s.db.Query(`SELECT song_id, favorite, last_opened_at, rev FROM user_song_prefs WHERE user_id = ? AND rev > ?`, v.user, v.prefsRev)
	if err != nil {
		return nil, err
	}
	var changed []int64
	for rows.Next() {
		var id int64
		var p libPref
		var at sql.NullString
		if err := rows.Scan(&id, &p.fav, &at, &p.rev); err != nil {
			rows.Close()
			return nil, err
		}
		p.at = at.String
		p.opened = unixOf(p.at)
		v.prefs[id] = p
		v.prefsRev = max(v.prefsRev, p.rev)
		changed = append(changed, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(changed) == 0 && !first {
		return nil, nil
	}
	// Playing a song (opening it) is what changes last_opened_at; count the
	// days played again.
	v.plays = map[int64]int32{}
	rows, err = s.db.Query(`SELECT song_id, COUNT(*) FROM activity WHERE actor_id = ? AND kind = ? AND song_id IS NOT NULL GROUP BY song_id`, v.user, ActPractice)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id int64
		var n int32
		rows.Scan(&id, &n)
		v.plays[id] = n
	}
	rows.Close()
	return changed, rows.Err()
}

// buildAccess works out who shares what with u.
func (c *libCache) buildAccess(s *Store, u int64) (*libView, error) {
	x := &c.idx
	v := &libView{user: u, epoch: x.epoch, rev: -1, access: x.access,
		friendOwners: map[int64]bool{}, bandOwners: map[int64]bool{}, ownerGroups: map[int64][]int64{},
		songGroups: map[int64][]int64{}, sharedDirect: map[int64]bool{}, extra: map[int64]bool{}, lists: map[string]*libList{}}
	at := sql.Named("u", u)
	ids := func(q string, f func(a, b int64)) error {
		rows, err := s.db.Query(q, at)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var a, b int64
			if err := rows.Scan(&a, &b); err != nil {
				return err
			}
			f(a, b)
		}
		return rows.Err()
	}
	if err := ids(`SELECT f.user_b, 0 FROM `+friendLibraryOwners+` f`, func(a, _ int64) { v.friendOwners[a] = true }); err != nil {
		return nil, err
	}
	if err := ids(`SELECT glm.user_id, gm.group_id FROM group_members gm JOIN group_members glm ON glm.group_id = gm.group_id
		WHERE gm.user_id = @u AND glm.share_library = 1 ORDER BY gm.group_id`, func(owner, g int64) {
		v.bandOwners[owner] = true
		v.ownerGroups[owner] = append(v.ownerGroups[owner], g)
	}); err != nil {
		return nil, err
	}
	if err := ids(`SELECT gs.song_id, gs.group_id FROM song_group_shares gs JOIN group_members gm ON gm.group_id = gs.group_id
		WHERE gm.user_id = @u ORDER BY gs.group_id`, func(song, g int64) { v.songGroups[song] = append(v.songGroups[song], g) }); err != nil {
		return nil, err
	}
	if err := ids(`SELECT song_id, 0 FROM song_shares WHERE user_id = @u`, func(a, _ int64) { v.sharedDirect[a] = true }); err != nil {
		return nil, err
	}
	// The few songs shared one by one (with me, a band, in a setlist): each
	// checked against songVisible itself.
	if err := ids(`SELECT s.id, 0 FROM songs s WHERE s.id IN `+songsSharedMaybe+` AND `+songVisible, func(a, _ int64) { v.extra[a] = true }); err != nil {
		return nil, err
	}
	return v, nil
}

// buildGroups puts the person's visible songs in their groups.
func (c *libCache) buildGroups(v *libView) {
	x := &c.idx
	v.byKey = map[string]*libGroup{}
	v.songGroup = make(map[int64]*libGroup, len(x.byOwner[v.user]))
	add := func(e *idxSong) {
		g := v.byKey[e.GroupKey]
		if g == nil {
			g = &libGroup{key: e.GroupKey}
			v.byKey[e.GroupKey] = g
		}
		g.songs = append(g.songs, e)
		v.songGroup[e.ID] = g
	}
	for _, e := range x.byOwner[v.user] {
		add(e)
	}
	for o := range v.friendOwners {
		if o == v.user {
			continue
		}
		for _, e := range x.byOwner[o] {
			if !e.Draft {
				add(e)
			}
		}
	}
	for o := range v.bandOwners {
		if o == v.user || v.friendOwners[o] {
			continue
		}
		for _, e := range x.byOwner[o] {
			if !e.Draft {
				add(e)
			}
		}
	}
	for id := range v.extra {
		if e := x.songs[id]; e != nil && e.Owner != v.user && !v.viaLibrary(e) {
			add(e)
		}
	}
	v.groups = make([]*libGroup, 0, len(v.byKey))
	for _, g := range v.byKey {
		if len(g.songs) > 1 {
			slices.SortFunc(g.songs, func(a, b *idxSong) int { return cmp.Compare(a.ID, b.ID) })
		}
		v.groups = append(v.groups, g)
	}
}

// withLibrary runs f on u's up-to-date view, under the cache's lock.
func (s *Store) withLibrary(u int64, f func(c *libCache, v *libView) error) error {
	c := s.libCache()
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := c.refresh(s); err != nil {
		return err
	}
	v, err := c.view(s, u)
	if err != nil {
		return err
	}
	if v.groups == nil {
		c.buildGroups(v)
	}
	return f(c, v)
}

// ---- Lists ----

// LibraryQuery is what the Library page asks for.
type LibraryQuery struct {
	Scope      string // mine (default), shared, groups, friends, all
	Favorite   bool   // only songs with a favourite version (any scope; the chip uses all)
	Type       string // a type, either spelling: rows that have one open it
	Instrument string // guitar, bass, ukulele, drums: rows that have it open it
	Artist     int64  // songs by this artist (row)
	Q          string // words in a version's title or artist
	Sort       string // recent (default), opened, played, title, artist
	Part       string // the person's instrument, for which version a row opens
	Limit      int
	Cursor     string // keyset: after this row
	Offset     int    // or from this index (jumps); -1 = unset
	Expand     bool   // every version of each row
}

const (
	sortRecent = iota
	sortOpened
	sortPlayed
	sortTitle
	sortArtist
)

var sortNames = []string{"recent", "opened", "played", "title", "artist"}

func sortOf(s string) int {
	for i, n := range sortNames {
		if n == s {
			return i
		}
	}
	return sortRecent
}

type libSortKey struct {
	n1, n2 int64
	s1, s2 string
	key    string
}

func (a *libSortKey) compare(b *libSortKey) int {
	if a.n1 != b.n1 {
		return cmp.Compare(b.n1, a.n1)
	}
	if a.n2 != b.n2 {
		return cmp.Compare(b.n2, a.n2)
	}
	if c := sortCompare(a.s1, b.s1); c != 0 {
		return c
	}
	if c := sortCompare(a.s2, b.s2); c != 0 {
		return c
	}
	return strings.Compare(a.key, b.key)
}

type libRow struct {
	g    *libGroup
	vs   []*idxSong // the versions in scope
	open *idxSong
	k    libSortKey
}

type libList struct {
	id       string
	sort     int
	rows     []libRow
	versions int
	sections []LibrarySection
	p        listParams
	pending  map[string]bool // groups changed since it was built: patched when next asked for
}

// listParams is a LibraryQuery as a list needs it.
type listParams struct {
	scope, srt, pref, instr int
	typ                     string
	terms                   []string
	artist                  int64
	fav                     bool
}

// LibrarySection is where a letter starts in a list sorted by title or
// artist (the A–Z scrubber).
type LibrarySection struct {
	Label string `json:"label"`
	Index int    `json:"index"`
}

func (q LibraryQuery) listKey() string {
	return fmt.Sprintf("%d|%t|%s|%s|%d|%s|%d|%s", scopeOf(q.Scope), q.Favorite, canonicalTypeOf(q.Type), q.Instrument, q.Artist,
		libFold(strings.TrimSpace(q.Q)), sortOf(q.Sort), q.Part)
}

func (q LibraryQuery) params() listParams {
	p := listParams{scope: scopeOf(q.Scope), srt: sortOf(q.Sort), pref: partByName(q.Part), instr: partByName(q.Instrument),
		terms: strings.Fields(libFold(q.Q)), artist: q.Artist, fav: q.Favorite}
	if t := strings.TrimSpace(q.Type); t != "" {
		p.typ = canonicalTypeOf(t)
	}
	return p
}

// makeRow is a group's row in a list, if the list shows it.
func (c *libCache) makeRow(v *libView, g *libGroup, p *listParams, buf *[]*idxSong) (libRow, bool) {
	vs := g.songs
	if len(vs) == 0 {
		return libRow{}, false
	}
	if p.scope != scopeAll {
		b := (*buf)[:0]
		for _, e := range g.songs {
			if v.inScope(e, p.scope) {
				b = append(b, e)
			}
		}
		*buf = b
		if len(b) == 0 {
			return libRow{}, false
		}
		if len(b) != len(g.songs) {
			vs = append([]*idxSong(nil), b...)
		}
	}
	if p.artist != 0 && vs[0].ArtistID != p.artist {
		return libRow{}, false
	}
	if p.fav && !v.anyFav(vs) {
		return libRow{}, false
	}
	if len(p.terms) > 0 && !matchesTerms(vs, p.terms) {
		return libRow{}, false
	}
	open := openVersion(vs, p.pref)
	if p.typ != "" {
		var of []*idxSong
		hasOpen := false
		for _, e := range vs {
			if e.canon == p.typ {
				of = append(of, e)
				hasOpen = hasOpen || e == open
			}
		}
		if len(of) == 0 {
			return libRow{}, false
		}
		if !hasOpen {
			open = bestOf(of)
		}
	}
	if p.instr >= 0 {
		if open = bestForPartOf(vs, p.instr); open == nil {
			return libRow{}, false
		}
	}
	r := libRow{g: g, vs: vs, open: open, k: libSortKey{key: g.key}}
	switch p.srt {
	case sortTitle:
		r.k.s1, r.k.s2 = open.tf, open.af
	case sortArtist:
		r.k.s1, r.k.s2 = open.af, open.tf
	case sortRecent:
		r.k.n1 = maxCreated(vs)
	case sortOpened:
		r.k.n1, r.k.n2 = v.lastOpened(vs), maxCreated(vs)
	case sortPlayed:
		r.k.n1, r.k.n2 = int64(v.playsOf(vs)), v.lastOpened(vs)
	}
	return r, true
}

func (c *libCache) list(v *libView, q LibraryQuery) *libList {
	key := q.listKey()
	if l := v.lists[key]; l != nil {
		if len(l.pending) > 0 {
			l = c.patchList(v, l, l.pending)
			v.lists[key] = l
		}
		return l
	}
	p := q.params()
	rows := make([]libRow, 0, len(v.groups))
	var buf []*idxSong
	for _, g := range v.groups {
		if r, ok := c.makeRow(v, g, &p, &buf); ok {
			rows = append(rows, r)
		}
	}
	// Sorting an index moves 4 bytes a swap, not a whole row.
	order := make([]int32, len(rows))
	for i := range order {
		order[i] = int32(i)
	}
	slices.SortFunc(order, func(a, b int32) int { return rows[a].k.compare(&rows[b].k) })
	sorted := make([]libRow, len(rows))
	for i, j := range order {
		sorted[i] = rows[j]
	}
	l := c.finish(&libList{sort: p.srt, p: p, rows: sorted})
	if len(v.lists) > 24 {
		for k := range v.lists {
			delete(v.lists, k)
			break
		}
	}
	v.lists[key] = l
	return l
}

// finish numbers a list (a new snapshot) and works out its totals and
// sections.
func (c *libCache) finish(l *libList) *libList {
	c.serial++
	l.id = fmt.Sprintf("%d", c.serial)
	l.versions = 0
	l.sections = nil
	for i := range l.rows {
		l.versions += len(l.rows[i].vs)
	}
	if l.sort == sortTitle || l.sort == sortArtist {
		var last byte
		for i := range l.rows {
			sec := sortSection(l.rows[i].k.s1)
			if i == 0 || sec != last {
				label := "#"
				if sec != '#' {
					label = strings.ToUpper(string(sec))
				}
				l.sections = append(l.sections, LibrarySection{Label: label, Index: i})
				last = sec
			}
		}
	}
	return l
}

// patchList is l with the rows of the groups in keys worked out again,
// merged in order.
func (c *libCache) patchList(v *libView, l *libList, keys map[string]bool) *libList {
	var fresh []libRow
	var buf []*idxSong
	for k := range keys {
		if g := v.byKey[k]; g != nil {
			if r, ok := c.makeRow(v, g, &l.p, &buf); ok {
				fresh = append(fresh, r)
			}
		}
	}
	slices.SortFunc(fresh, func(a, b libRow) int { return a.k.compare(&b.k) })
	out := make([]libRow, 0, len(l.rows)+len(fresh))
	j := 0
	for i := range l.rows {
		r := &l.rows[i]
		if keys[r.g.key] {
			continue
		}
		for j < len(fresh) && fresh[j].k.compare(&r.k) < 0 {
			out = append(out, fresh[j])
			j++
		}
		out = append(out, *r)
	}
	out = append(out, fresh[j:]...)
	return c.finish(&libList{sort: l.sort, p: l.p, rows: out})
}

func matchesTerms(vs []*idxSong, terms []string) bool {
	for _, e := range vs {
		ok := true
		for _, t := range terms {
			if !strings.Contains(e.tf, t) && !strings.Contains(e.af, t) {
				ok = false
				break
			}
		}
		if ok {
			return true
		}
	}
	return false
}

func maxCreated(vs []*idxSong) int64 {
	var m int64
	for _, e := range vs {
		m = max(m, e.Created)
	}
	return m
}

func (v *libView) anyFav(vs []*idxSong) bool {
	for _, e := range vs {
		if v.prefs[e.ID].fav {
			return true
		}
	}
	return false
}

func (v *libView) lastOpened(vs []*idxSong) int64 {
	var m int64
	for _, e := range vs {
		m = max(m, v.prefs[e.ID].opened)
	}
	return m
}

func (v *libView) playsOf(vs []*idxSong) int32 {
	var n int32
	for _, e := range vs {
		n += v.plays[e.ID]
	}
	return n
}

var nanFloat = func() float64 { var z float64; return z / z }()
