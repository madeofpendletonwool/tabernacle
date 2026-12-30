package main

// The friend feed: what friends and bandmates did lately.
//
// Recording: activity rows are written where things happen (store.go,
// groups.go, invites.go, social.go) and kept minimal: who, what kind, and
// ids (song, setlist, band, artist, other person). Titles, names and
// visibility are read when the feed is built, so a renamed song shows its
// new name, a deleted one disappears (ON DELETE CASCADE), and privacy
// changes apply at once. Opening a song ("practice") is stored at most once
// per song per person per day, and stored whether or not that person shares
// practice: it's filtered when read (see social.go for since-timestamps,
// which make turning a kind on forward-only). Rows older than 180 days are
// pruned.
//
// Reading (GET /api/feed): for the viewer V, the actors are V's friends
// and bandmates. Each actor's privacy settings decide which kinds V may
// see (bandmates who aren't friends only see adds, setlists and band joins,
// never favourites or practice), then every item is re-checked against
// V's own access: a song must pass songVisible for V (else, only for a
// friend who allows "titles of my private songs", it shows as a title with
// no link, and only for songs the actor owns), a setlist must pass
// setlistVisible, a band join needs V in that band, and "A and B are now
// friends" needs V to be B or a friend of both.
//
// Grouping: consecutive items (newest first) by the same person, of the
// same kind (adds, favourites, practice), less than 3 hours apart, make one
// card ("imported 40 songs by Radiohead"). Pages end on a card boundary:
// the cursor is the (time, id) of the page's last item, so a card never
// straddles two pages and paging is stable while new activity arrives.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Activity kinds.
const (
	ActSongAdded  = "song_added"      // meta.via: import, new, copy
	ActFavorite   = "favorite"        // favourited a song
	ActPractice   = "practice"        // opened a song (once a day)
	ActSetlist    = "setlist_created" // made a setlist
	ActGig        = "gig_scheduled"   // gave a setlist a gig date (meta.gig_date)
	ActBandJoined = "band_joined"     // joined a band (group_id)
	ActFriends    = "friends"         // became friends with other_id
	// ActIdeaShared: shared a song idea (a draft) with someone or a band,
	// once per idea. Drafts make no other feed items while they're drafts.
	ActIdeaShared = "idea_shared"
	// ActFilesImported (songfiles.go): a bulk import of score files, one row
	// per import whatever its size; meta.import, meta.count.
)

const (
	activityKeep  = 180 * 24 * time.Hour
	feedGroupGap  = 3 * time.Hour
	feedBatch     = 400
	feedScanCap   = 6000
	feedMaxLimit  = 50
	feedCardSongs = 200
	feedUnreadCap = 20
)

var reactionEmoji = map[string]bool{"fire": true, "guitar": true, "heart": true}

type activityRow struct {
	actor                               int64
	kind                                string
	song, setlist, group, artist, other *int64
	meta                                map[string]any
}

func addActivity(db execer, a activityRow) error {
	meta := "{}"
	if len(a.meta) > 0 {
		b, err := json.Marshal(a.meta)
		if err != nil {
			return err
		}
		meta = string(b)
	}
	_, err := db.Exec(`INSERT INTO activity (actor_id, kind, song_id, setlist_id, group_id, artist_id, other_id, meta, at)
		VALUES (?,?,?,?,?,?,?,?,?)`, a.actor, a.kind, a.song, a.setlist, a.group, a.artist, a.other, meta, now())
	return err
}

func ptr(v int64) *int64 { return &v }

// recordSongAdded: a song came into owner's library.
func recordSongAdded(db execer, owner, song int64, artist *int64, via string) error {
	return addActivity(db, activityRow{actor: owner, kind: ActSongAdded, song: &song, artist: artist, meta: map[string]any{"via": via}})
}

// recordOnceADay adds a song event unless the person already has one of
// that kind for the song today (UTC).
func recordOnceADay(db interface {
	execer
	QueryRow(string, ...any) *sql.Row
}, actor, song int64, kind string) error {
	day := clock().UTC().Format("2006-01-02")
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM activity WHERE actor_id = ? AND at >= ? AND kind = ? AND song_id = ?`,
		actor, day, kind, song).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return nil
	}
	var artist *int64
	db.QueryRow("SELECT artist_id FROM songs WHERE id = ?", song).Scan(&artist)
	return addActivity(db, activityRow{actor: actor, kind: kind, song: &song, artist: artist})
}

// maybePrune drops activity older than 180 days, at most every few hours.
func (s *Store) maybePrune() {
	s.pruneMu.Lock()
	due := time.Since(s.prunedAt) > 6*time.Hour
	if due {
		s.prunedAt = time.Now()
	}
	s.pruneMu.Unlock()
	if due {
		s.PruneActivity()
		s.pruneTombstones(tombstoneKeep)
	}
}

// Deleted songs are remembered this long for offline copies to drop them;
// a copy that hasn't synced since starts again.
const tombstoneKeep = 90 * 24 * time.Hour

// PruneActivity deletes activity older than 180 days.
func (s *Store) PruneActivity() (int64, error) {
	res, err := s.db.Exec("DELETE FROM activity WHERE at < ?", clock().Add(-activityKeep).UTC().Format(time.RFC3339))
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// ---- Who the viewer sees ----

// feedRel is how the viewer relates to one actor.
type feedRel struct {
	self   bool // my own profile: all of it
	own    bool // my own feed: only my new friendships ("You and Sam are now friends")
	friend bool
	groups map[int64]bool // bands both are in
	prefs  SocialPrefs
}

type kindRule struct{ kind, since string }

// rules: the kinds of the actor's activity the viewer may see, and from when.
func (r *feedRel) rules() []kindRule {
	if r.own {
		return []kindRule{{ActFriends, ""}}
	}
	if r.self {
		return []kindRule{{ActSongAdded, ""}, {ActFilesImported, ""}, {ActFavorite, ""}, {ActPractice, ""}, {ActSetlist, ""}, {ActGig, ""},
			{ActBandJoined, ""}, {ActFriends, ""}, {ActIdeaShared, ""}}
	}
	p := r.prefs
	if !p.Activity {
		return nil
	}
	band := len(r.groups) > 0
	var out []kindRule
	if p.Adds && (r.friend || band) {
		out = append(out, kindRule{ActSongAdded, p.addsSince}, kindRule{ActFilesImported, p.addsSince})
	}
	if p.Favorites && r.friend {
		out = append(out, kindRule{ActFavorite, p.favoritesSince})
	}
	if p.Practice && r.friend {
		out = append(out, kindRule{ActPractice, p.practiceSince})
	}
	if p.Setlists && (r.friend || band) {
		out = append(out, kindRule{ActSetlist, p.setlistsSince}, kindRule{ActGig, p.setlistsSince})
	}
	if band {
		out = append(out, kindRule{ActBandJoined, ""})
	}
	if r.friend || band {
		// Only ever shown to people the idea was shared with (items).
		out = append(out, kindRule{ActIdeaShared, ""})
	}
	if r.friend {
		out = append(out, kindRule{ActFriends, ""})
	}
	return out
}

func (r *feedRel) allows(kind, at string) bool {
	for _, k := range r.rules() {
		if k.kind == kind && at >= k.since {
			return true
		}
	}
	return false
}

// feedViewer is everything about the viewer the filters need.
type feedViewer struct {
	id       int64
	rels     map[int64]*feedRel
	myGroups map[int64]GroupRef
}

// viewer loads the viewer's friends and bandmates (only: just that actor).
func (s *Store) viewer(v, only int64) (*feedViewer, error) {
	fv := &feedViewer{id: v, rels: map[int64]*feedRel{}, myGroups: map[int64]GroupRef{}}
	rows, err := s.db.Query(`SELECT g.id, g.name, g.emoji, g.color FROM group_members m JOIN groups g ON g.id = m.group_id WHERE m.user_id = ?`, v)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var g GroupRef
		if err := rows.Scan(&g.ID, &g.Name, &g.Emoji, &g.Color); err != nil {
			rows.Close()
			return nil, err
		}
		fv.myGroups[g.ID] = g
	}
	rows.Close()
	if only == v {
		fv.rels[v] = &feedRel{self: true, groups: map[int64]bool{}}
		return fv, nil
	}
	rel := func(id int64) *feedRel {
		r := fv.rels[id]
		if r == nil {
			r = &feedRel{groups: map[int64]bool{}}
			fv.rels[id] = r
		}
		return r
	}
	friends, err := s.friendIDs(v)
	if err != nil {
		return nil, err
	}
	for _, id := range friends {
		rel(id).friend = true
	}
	rows, err = s.db.Query(`SELECT o.user_id, o.group_id FROM group_members me JOIN group_members o ON o.group_id = me.group_id
		WHERE me.user_id = ? AND o.user_id != ?`, v, v)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var uid, gid int64
		if err := rows.Scan(&uid, &gid); err != nil {
			rows.Close()
			return nil, err
		}
		rel(uid).groups[gid] = true
	}
	rows.Close()
	if only != 0 {
		for id := range fv.rels {
			if id != only {
				delete(fv.rels, id)
			}
		}
	} else {
		fv.rels[v] = &feedRel{own: true, groups: map[int64]bool{}}
	}
	ids := make([]int64, 0, len(fv.rels))
	for id := range fv.rels {
		ids = append(ids, id)
	}
	prefs, err := s.socialPrefsOf(ids)
	if err != nil {
		return nil, err
	}
	for id, r := range fv.rels {
		r.prefs = prefs[id]
	}
	return fv, nil
}

// where is the SQL condition for the activity the viewer may see, before
// item checks. Values are ids and server-made timestamps (checked), so
// they're written into the SQL.
func (fv *feedViewer) where() string {
	bySig := map[string][]int64{}
	var sigs []string
	for id, r := range fv.rels {
		var parts []string
		for _, k := range r.rules() {
			c := "a.kind = '" + k.kind + "'"
			if k.since != "" {
				if _, err := time.Parse(time.RFC3339, k.since); err != nil {
					continue
				}
				c += " AND a.at >= '" + k.since + "'"
			}
			parts = append(parts, "("+c+")")
		}
		if len(parts) == 0 {
			continue
		}
		sig := strings.Join(parts, " OR ")
		if _, ok := bySig[sig]; !ok {
			sigs = append(sigs, sig)
		}
		bySig[sig] = append(bySig[sig], id)
	}
	if len(sigs) == 0 {
		return "0"
	}
	var ors []string
	for _, sig := range sigs {
		ors = append(ors, "(a.actor_id IN ("+idList(bySig[sig])+") AND ("+sig+"))")
	}
	return "(" + strings.Join(ors, " OR ") + ")"
}

// ---- Items ----

type feedRowData struct {
	id, actor                           int64
	kind                                string
	song, setlist, group, artist, other *int64
	meta                                string
	at                                  string
}

// FeedSong is a song in a card.
type FeedSong struct {
	ActivityID int64 `json:"activity_id"`
	// nil: the viewer can't open it (a title the owner lets friends see).
	ID       *int64 `json:"id"`
	Title    string `json:"title"`
	Artist   string `json:"artist"`
	Type     string `json:"type"`
	ArtistID *int64 `json:"artist_id"`
	Image    string `json:"image"`
	// The viewer has a version of this song in their own library.
	Have bool `json:"have"`

	owner    int64
	ugSongID *int64
}

type FeedSetlist struct {
	ID        int64   `json:"id"`
	Name      string  `json:"name"`
	GigDate   *string `json:"gig_date"`
	Venue     string  `json:"venue"`
	SongCount int     `json:"song_count"`
}

type FeedArtist struct {
	ID    *int64 `json:"id"`
	Name  string `json:"name"`
	Image string `json:"image"`
}

// FeedCard is one card: a single thing, or a burst of the same kind.
type FeedCard struct {
	// The newest item's activity id: the card's key, and what a reaction is put on.
	ID      int64        `json:"id"`
	IDs     []int64      `json:"ids"`
	Kind    string       `json:"kind"`
	Actor   Person       `json:"actor"`
	At      string       `json:"at"`
	Since   string       `json:"since,omitempty"` // the oldest item's time
	Via     string       `json:"via,omitempty"`   // adds: import, new, copy or mixed
	Songs   []FeedSong   `json:"songs,omitempty"`
	Count   int          `json:"count"`
	Artist  *FeedArtist  `json:"artist,omitempty"` // every song is by this artist
	Setlist *FeedSetlist `json:"setlist,omitempty"`
	Group   *GroupRef    `json:"group,omitempty"`
	Other   *Person      `json:"other,omitempty"`
	// Reaction counts (fire, guitar, heart) and the viewer's own.
	Reactions map[string]int `json:"reactions"`
	Mine      []string       `json:"mine"`
	Unread    bool           `json:"unread"`

	actorID   int64
	lastAt    string
	lastID    int64
	artistKey string
	mixed     bool
}

type FeedOptions struct {
	Before string // cursor from the previous page
	Limit  int
	Actor  int64 // only this person (a profile)
}

type FeedPage struct {
	Cards  []FeedCard `json:"cards"`
	Next   string     `json:"next"` // "" = nothing older
	SeenAt string     `json:"seen_at"`
	Unread int        `json:"unread"`
	Now    string     `json:"now"`
}

func encodeCursor(at string, id int64) string { return at + "_" + strconv.FormatInt(id, 10) }

func decodeCursor(c string) (string, int64, error) {
	i := strings.LastIndexByte(c, '_')
	if i < 0 {
		return "", 0, userError("bad cursor")
	}
	at := c[:i]
	if _, err := time.Parse(time.RFC3339, at); err != nil {
		return "", 0, userError("bad cursor")
	}
	id, err := strconv.ParseInt(c[i+1:], 10, 64)
	if err != nil || id <= 0 {
		return "", 0, userError("bad cursor")
	}
	return at, id, nil
}

type feedSongInfo struct {
	FeedSong
	visible bool
	draft   bool
}

// items checks each row against the viewer and returns what they may see,
// in order, with names filled in.
func (s *Store) items(fv *feedViewer, rows []feedRowData, mine *songGrouper) ([]feedItem, error) {
	var songIDs, listIDs, people []int64
	for _, r := range rows {
		if r.song != nil {
			songIDs = append(songIDs, *r.song)
		}
		if r.setlist != nil {
			listIDs = append(listIDs, *r.setlist)
		}
		people = append(people, r.actor)
		if r.other != nil {
			people = append(people, *r.other)
		}
	}
	u := sql.Named("u", fv.id)
	songs := map[int64]*feedSongInfo{}
	favs := map[[2]int64]bool{}
	if len(songIDs) > 0 {
		q, err := s.db.Query(`SELECT s.id, s.owner_id, s.title, s.artist, s.type, s.artist_id, s.ug_song_id, COALESCE(ar.image_path, ''),
			CASE WHEN `+songVisible+` THEN 1 ELSE 0 END, s.draft
			FROM songs s LEFT JOIN artists ar ON ar.id = s.artist_id WHERE s.id IN (`+idList(songIDs)+`)`, u)
		if err != nil {
			return nil, err
		}
		for q.Next() {
			var x feedSongInfo
			var id int64
			var image string
			if err := q.Scan(&id, &x.owner, &x.Title, &x.Artist, &x.Type, &x.ArtistID, &x.ugSongID, &image, &x.visible, &x.draft); err != nil {
				q.Close()
				return nil, err
			}
			if image != "" && x.ArtistID != nil {
				x.Image = artistImageURL(*x.ArtistID, image)
			}
			x.ID = &id
			songs[id] = &x
		}
		q.Close()
		// A favourite that has since been taken back doesn't show.
		q, err = s.db.Query(`SELECT user_id, song_id FROM user_song_prefs WHERE favorite = 1 AND song_id IN (` + idList(songIDs) + `)`)
		if err != nil {
			return nil, err
		}
		for q.Next() {
			var k [2]int64
			if err := q.Scan(&k[0], &k[1]); err != nil {
				q.Close()
				return nil, err
			}
			favs[k] = true
		}
		q.Close()
	}
	lists := map[int64]*FeedSetlist{}
	listOK := map[int64]bool{}
	if len(listIDs) > 0 {
		q, err := s.db.Query(`SELECT l.id, l.name, l.gig_date, l.venue,
			(SELECT COUNT(*) FROM setlist_songs ls WHERE ls.setlist_id = l.id),
			CASE WHEN `+setlistVisible+` THEN 1 ELSE 0 END FROM setlists l WHERE l.id IN (`+idList(listIDs)+`)`, u)
		if err != nil {
			return nil, err
		}
		for q.Next() {
			var l FeedSetlist
			var ok bool
			if err := q.Scan(&l.ID, &l.Name, &l.GigDate, &l.Venue, &l.SongCount, &ok); err != nil {
				q.Close()
				return nil, err
			}
			lists[l.ID] = &l
			listOK[l.ID] = ok
		}
		q.Close()
	}
	persons, err := s.persons(people)
	if err != nil {
		return nil, err
	}

	var out []feedItem
	for _, r := range rows {
		rel := fv.rels[r.actor]
		if rel == nil || !rel.allows(r.kind, r.at) {
			continue
		}
		it := feedItem{row: r, actor: persons[r.actor]}
		switch r.kind {
		case ActFilesImported:
			var m struct {
				Import int64 `json:"import"`
				Count  int   `json:"count"`
			}
			if json.Unmarshal([]byte(r.meta), &m) != nil || m.Count <= 0 {
				continue
			}
			it.files = m.Count
			sample, err := s.importSample(fv.id, r.actor, m.Import, mine)
			if err != nil {
				return nil, err
			}
			it.sample = sample
		case ActSongAdded, ActFavorite, ActPractice:
			if r.song == nil {
				continue
			}
			x := songs[*r.song]
			if x == nil {
				continue
			}
			if r.kind == ActFavorite && !favs[[2]int64{r.actor, *r.song}] {
				continue
			}
			if x.draft && !rel.self {
				continue // a song idea: nothing about it until it's a song
			}
			fs := x.FeedSong
			fs.ActivityID = r.id
			if !x.visible {
				// Only the actor's own song, only for a friend, only if they allow it.
				if rel.self || !rel.friend || !rel.prefs.PrivateTitles || x.owner != r.actor {
					continue
				}
				fs.ID = nil
			}
			if mine != nil {
				fs.Have = mine.has(homeCand{title: fs.Title, artist: fs.Artist, artistID: fs.ArtistID, ugSongID: fs.ugSongID})
			}
			it.song = &fs
			if r.kind == ActSongAdded {
				var m struct {
					Via string `json:"via"`
				}
				json.Unmarshal([]byte(r.meta), &m)
				it.via = m.Via
			}
		case ActIdeaShared:
			// Only for people who can open it: never a private title.
			if r.song == nil {
				continue
			}
			x := songs[*r.song]
			if x == nil || !x.visible {
				continue
			}
			fs := x.FeedSong
			fs.ActivityID = r.id
			it.song = &fs
		case ActSetlist, ActGig:
			if r.setlist == nil || !listOK[*r.setlist] {
				continue
			}
			l := *lists[*r.setlist]
			if r.kind == ActGig && l.GigDate == nil {
				continue // the gig was called off
			}
			it.setlist = &l
		case ActBandJoined:
			if r.group == nil {
				continue
			}
			g, ok := fv.myGroups[*r.group]
			if !ok {
				continue
			}
			it.group = &g
		case ActFriends:
			if r.other == nil {
				continue
			}
			o := *r.other
			if !rel.self && !rel.own && o != fv.id {
				or := fv.rels[o]
				if or == nil || !or.friend || !or.prefs.Activity || !rel.friend {
					continue
				}
			}
			p, ok := persons[o]
			if !ok {
				continue
			}
			it.other = &p
		default:
			continue
		}
		out = append(out, it)
	}
	return out, nil
}

type feedItem struct {
	files   int        // files_imported: how many
	sample  []FeedSong // files_imported: a few of them the viewer can open
	row     feedRowData
	actor   Person
	song    *FeedSong
	setlist *FeedSetlist
	group   *GroupRef
	other   *Person
	via     string
}

func (s *Store) persons(ids []int64) (map[int64]Person, error) {
	out := map[int64]Person{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.db.Query("SELECT id, username, display_name FROM users WHERE id IN (" + idList(ids) + ")")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var p Person
		if err := rows.Scan(&p.ID, &p.Username, &p.DisplayName); err != nil {
			return nil, err
		}
		out[p.ID] = p
	}
	return out, rows.Err()
}

func groupableKind(k string) bool { return k == ActSongAdded || k == ActFavorite || k == ActPractice }

// joins says the item belongs on the card (the burst it continues).
func (c *FeedCard) joins(it feedItem) bool {
	if c.Kind != it.row.kind || c.actorID != it.row.actor || !groupableKind(c.Kind) || len(c.Songs) >= feedCardSongs {
		return false
	}
	last, err1 := time.Parse(time.RFC3339, c.lastAt)
	at, err2 := time.Parse(time.RFC3339, it.row.at)
	return err1 == nil && err2 == nil && last.Sub(at) <= feedGroupGap
}

func newCard(it feedItem) *FeedCard {
	c := &FeedCard{ID: it.row.id, Kind: it.row.kind, Actor: it.actor, At: it.row.at, actorID: it.row.actor,
		Setlist: it.setlist, Group: it.group, Other: it.other, Via: it.via, Reactions: map[string]int{}, Mine: []string{}}
	c.add(it)
	if it.row.kind == ActFilesImported {
		c.Count, c.Songs = it.files, it.sample
	}
	return c
}

// importSample is a few songs of a bulk import the viewer may open, for its card.
func (s *Store) importSample(viewer, actor, importID int64, mine *songGrouper) ([]FeedSong, error) {
	rows, err := s.db.Query(`SELECT s.id, s.title, s.artist, s.type, s.artist_id, s.ug_song_id, COALESCE(ar.image_path, '')
		FROM songs s LEFT JOIN artists ar ON ar.id = s.artist_id
		WHERE s.import_id = @imp AND s.owner_id = @actor AND `+songVisible+` ORDER BY s.id LIMIT 6`,
		sql.Named("u", viewer), sql.Named("imp", importID), sql.Named("actor", actor))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []FeedSong{}
	for rows.Next() {
		var x FeedSong
		var id int64
		var image string
		if err := rows.Scan(&id, &x.Title, &x.Artist, &x.Type, &x.ArtistID, &x.ugSongID, &image); err != nil {
			return nil, err
		}
		x.ID = &id
		if image != "" && x.ArtistID != nil {
			x.Image = artistImageURL(*x.ArtistID, image)
		}
		if mine != nil {
			x.Have = mine.has(homeCand{title: x.Title, artist: x.Artist, artistID: x.ArtistID, ugSongID: x.ugSongID})
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

func (c *FeedCard) add(it feedItem) {
	c.IDs = append(c.IDs, it.row.id)
	c.lastAt, c.lastID = it.row.at, it.row.id
	c.Count++
	if it.song == nil {
		return
	}
	if len(c.Songs) > 0 {
		c.Since = it.row.at
		if it.via != c.Via {
			c.mixed = true
		}
	}
	c.Songs = append(c.Songs, *it.song)
	k := artistKey(it.song.ArtistID, it.song.Artist)
	switch {
	case len(c.Songs) == 1:
		c.artistKey = k
		if k != "" {
			c.Artist = &FeedArtist{ID: it.song.ArtistID, Name: it.song.Artist, Image: it.song.Image}
		}
	case k != c.artistKey:
		c.Artist = nil
	}
}

// Feed builds a page of the viewer's feed.
func (s *Store) Feed(v int64, o FeedOptions) (FeedPage, error) {
	s.maybePrune()
	page := FeedPage{Cards: []FeedCard{}, Now: now()}
	if o.Limit <= 0 || o.Limit > feedMaxLimit {
		o.Limit = 20
	}
	fv, err := s.viewer(v, o.Actor)
	if err != nil {
		return page, err
	}
	if o.Actor == 0 || o.Actor == v {
		p, err := s.socialPrefs(v)
		if err != nil {
			return page, err
		}
		page.SeenAt = p.feedSeenAt
	}
	where := fv.where()
	if where == "0" {
		return page, nil
	}
	curAt, curID := "", int64(0)
	if o.Before != "" {
		if curAt, curID, err = decodeCursor(o.Before); err != nil {
			return page, err
		}
	}
	mine, err := s.ownGrouper(v)
	if err != nil {
		return page, err
	}
	cutoff := clock().Add(-activityKeep).UTC().Format(time.RFC3339)
	var cards []*FeedCard
	full, exhausted := false, false
	scanned := 0
	var lastAt string
	var lastID int64
scan:
	for {
		cond := ""
		args := []any{sql.Named("cutoff", cutoff)}
		if curAt != "" {
			cond = " AND a.at <= @cat AND (a.at < @cat OR a.id < @cid)"
			args = append(args, sql.Named("cat", curAt), sql.Named("cid", curID))
		}
		q, err := s.db.Query(`SELECT a.id, a.actor_id, a.kind, a.song_id, a.setlist_id, a.group_id, a.artist_id, a.other_id, a.meta, a.at
			FROM activity a WHERE `+where+` AND a.at >= @cutoff`+cond+` ORDER BY a.at DESC, a.id DESC LIMIT `+strconv.Itoa(feedBatch), args...)
		if err != nil {
			return page, err
		}
		var batch []feedRowData
		for q.Next() {
			var r feedRowData
			if err := q.Scan(&r.id, &r.actor, &r.kind, &r.song, &r.setlist, &r.group, &r.artist, &r.other, &r.meta, &r.at); err != nil {
				q.Close()
				return page, err
			}
			batch = append(batch, r)
		}
		q.Close()
		if err := q.Err(); err != nil {
			return page, err
		}
		if len(batch) == 0 {
			exhausted = true
			break
		}
		items, err := s.items(fv, batch, mine)
		if err != nil {
			return page, err
		}
		for _, it := range items {
			if n := len(cards); n > 0 && cards[n-1].joins(it) {
				cards[n-1].add(it)
				continue
			}
			if len(cards) == o.Limit {
				full = true // every card so far is complete
				break scan
			}
			cards = append(cards, newCard(it))
		}
		last := batch[len(batch)-1]
		curAt, curID = last.at, last.id
		lastAt, lastID = last.at, last.id
		scanned += len(batch)
		if len(batch) < feedBatch {
			exhausted = true
			break
		}
		if scanned >= feedScanCap {
			break
		}
	}
	switch {
	case full:
		c := cards[len(cards)-1]
		page.Next = encodeCursor(c.lastAt, c.lastID)
	case exhausted:
	default:
		// Scanned a lot without filling the page: carry on from there next time.
		page.Next = encodeCursor(lastAt, lastID)
	}
	if err := s.fillReactions(v, cards); err != nil {
		return page, err
	}
	for _, c := range cards {
		if c.mixed {
			c.Via = "mixed"
		}
		c.Unread = o.Actor == 0 && c.actorID != v && c.At > page.SeenAt
		if c.Unread {
			page.Unread++
		}
		page.Cards = append(page.Cards, *c)
	}
	return page, nil
}

// ownGrouper: the viewer's own songs, to tell which songs they already have.
// ownGrouper is every song v owns, by version group. Kept between calls
// while the library is unchanged (by count, last change and last id): a
// library of 50k imported scores takes ~40 ms to group.
func (s *Store) ownGrouper(v int64) (*songGrouper, error) {
	var n, maxID int64
	var changed sql.NullString
	if err := s.db.QueryRow("SELECT COUNT(*), COALESCE(MAX(id), 0), MAX(updated_at) FROM songs WHERE owner_id = ?", v).Scan(&n, &maxID, &changed); err != nil {
		return nil, err
	}
	stamp := fmt.Sprintf("%d/%d/%s", n, maxID, changed.String)
	s.groupersMu.Lock()
	c, ok := s.groupers[v]
	s.groupersMu.Unlock()
	if ok && c.stamp == stamp {
		return c.g, nil
	}
	mine, err := s.homeCands(`SELECT `+homeCandCols+`, NULL FROM songs s WHERE s.owner_id = ?`, v)
	if err != nil {
		return nil, err
	}
	g := newSongGrouper()
	for _, c := range mine {
		for _, k := range g.keys(c) {
			g.seen[k] = true
		}
	}
	s.groupersMu.Lock()
	if s.groupers == nil || len(s.groupers) > 200 {
		s.groupers = map[int64]cachedGrouper{}
	}
	s.groupers[v] = cachedGrouper{stamp: stamp, g: g}
	s.groupersMu.Unlock()
	return g, nil
}

type cachedGrouper struct {
	stamp string
	g     *songGrouper
}

func (s *Store) fillReactions(v int64, cards []*FeedCard) error {
	byID := map[int64]*FeedCard{}
	var ids []int64
	for _, c := range cards {
		for _, id := range c.IDs {
			byID[id] = c
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := s.db.Query("SELECT activity_id, user_id, emoji FROM activity_reactions WHERE activity_id IN (" + idList(ids) + ")")
	if err != nil {
		return err
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		var aid, user int64
		var emoji string
		if err := rows.Scan(&aid, &user, &emoji); err != nil {
			return err
		}
		c := byID[aid]
		// One per person per card, even if they reacted to two of its items.
		k := fmt.Sprintf("%d:%d:%s", c.ID, user, emoji)
		if seen[k] {
			continue
		}
		seen[k] = true
		c.Reactions[emoji]++
		if user == v {
			c.Mine = append(c.Mine, emoji)
		}
	}
	return rows.Err()
}

// activityVisible says v may see activity id in their feed (not their own).
func (s *Store) activityVisible(v, id int64) (bool, error) {
	var r feedRowData
	err := s.db.QueryRow(`SELECT id, actor_id, kind, song_id, setlist_id, group_id, artist_id, other_id, meta, at FROM activity WHERE id = ?`, id).
		Scan(&r.id, &r.actor, &r.kind, &r.song, &r.setlist, &r.group, &r.artist, &r.other, &r.meta, &r.at)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && r.actor == v) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	fv, err := s.viewer(v, r.actor)
	if err != nil {
		return false, err
	}
	items, err := s.items(fv, []feedRowData{r}, nil)
	return len(items) == 1, err
}

// React puts (on) or takes back a reaction. Only on activity the person can see.
func (s *Store) React(v, id int64, emoji string, on bool, also []int64) error {
	if !reactionEmoji[emoji] {
		return userError("reactions are fire, guitar or heart")
	}
	if !on {
		ids := append([]int64{id}, also...)
		_, err := s.db.Exec("DELETE FROM activity_reactions WHERE user_id = ? AND emoji = ? AND activity_id IN ("+idList(ids)+")", v, emoji)
		return err
	}
	ok, err := s.activityVisible(v, id)
	if err != nil {
		return err
	}
	if !ok {
		return ErrNotFound
	}
	_, err = s.db.Exec("INSERT INTO activity_reactions (activity_id, user_id, emoji, at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING", id, v, emoji, now())
	return err
}

// ---- HTTP ----

func (a *API) registerFeed(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/feed", a.feed)
	mux.HandleFunc("POST /api/feed/seen", a.feedSeen)
	mux.HandleFunc("PUT /api/feed/{id}/reactions/{emoji}", a.react(true))
	mux.HandleFunc("DELETE /api/feed/{id}/reactions/{emoji}", a.react(false))
}

func (a *API) feed(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	page, err := a.store.Feed(uid(r), FeedOptions{Before: q.Get("before"), Limit: limit})
	if err != nil {
		a.fail(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, page)
}

func (a *API) feedSeen(w http.ResponseWriter, r *http.Request) {
	if err := a.store.MarkFeedSeen(uid(r)); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) react(on bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		if !ok {
			return
		}
		var also []int64
		for _, f := range strings.Split(r.URL.Query().Get("ids"), ",") {
			if n, err := strconv.ParseInt(f, 10, 64); err == nil && n > 0 && len(also) < feedCardSongs {
				also = append(also, n)
			}
		}
		if err := a.store.React(uid(r), id, r.PathValue("emoji"), on, also); err != nil {
			a.fail(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

// recordGig: a setlist got a gig date. Made together with the setlist (a
// few minutes ago, same person), the "made a setlist" item becomes this one.
func recordGig(tx *sql.Tx, user, setlist int64, date string) error {
	meta := `{"gig_date":` + strconv.Quote(date) + `}`
	res, err := tx.Exec(`UPDATE activity SET kind = 'gig_scheduled', meta = ? WHERE actor_id = ? AND setlist_id = ? AND kind = 'setlist_created' AND at >= ?`,
		meta, user, setlist, clock().Add(-10*time.Minute).UTC().Format(time.RFC3339))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		return nil
	}
	return addActivity(tx, activityRow{actor: user, kind: ActGig, setlist: &setlist, meta: map[string]any{"gig_date": date}})
}
