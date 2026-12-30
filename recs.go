package main

// Recommendations ("For you"): songs you can open but don't have yet, and
// artists your friends play that go with yours. Local and explainable: no
// model, just counting, and every card says why it's there.
//
// Candidates are the songs visible to you (songVisible, so friends' and
// bandmates' shared libraries, songs shared with you or your bands, and
// songs in setlists you can open) that aren't yours, one per song (versions
// grouped like the library: UG song id or artist + versionKey), minus any
// song you already have a version of and anything you dismissed. Scores:
//
//   - on an upcoming gig's setlist you can open           +8 (+2 within a week)
//   - each friend who favourited it (max 3)               +3
//   - each friend who practised it lately (max 3)         +1.5
//   - by an artist you play (n songs)                     +1 + log2(1+n), max 4
//   - by an artist you've favourited                      +1.5
//   - uses only chords you already play (≥ 3 chords)      +1.5; one new chord +0.5
//   - added in the last two weeks                         up to +1
//   - more people have it                                 +0.3 each
//   - each song of that artist you dismissed              −1.5
//
// Friends' favourites and practice count only when that friend shares
// them (social.go), and only for songs of theirs you could see in the feed.
// At most two songs per artist. "Artists you might like": artists in the
// libraries you can see of people who also play your artists, weighted by
// how many of your artists they share (co-occurrence). Results are cached
// per person for a few minutes; your own changes (imports, copies,
// dismissals, friends) clear it.

import (
	"database/sql"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	recTTL      = 3 * time.Minute
	recSongs    = 12
	recArtists  = 6
	recPerArt   = 2
	recChordTop = 60
)

type RecReason struct {
	// gig, friend_favs, friend_practice, top_artist, fav_artist,
	// chords_known, one_new_chord, new, source
	Kind    string       `json:"kind"`
	People  []Person     `json:"people,omitempty"`
	Count   int          `json:"count,omitempty"`
	Artist  string       `json:"artist,omitempty"`
	Setlist *FeedSetlist `json:"setlist,omitempty"`
	Group   *GroupRef    `json:"group,omitempty"`
	Chord   string       `json:"chord,omitempty"`
}

type Rec struct {
	Song      HomeSong    `json:"song"`
	Key       string      `json:"key"`
	ArtistKey string      `json:"artist_key"`
	Versions  int         `json:"versions"`
	Score     float64     `json:"score"`
	Reasons   []RecReason `json:"reasons"`
}

type ArtistRec struct {
	ID        *int64   `json:"id"`
	Name      string   `json:"name"`
	Image     string   `json:"image"`
	Key       string   `json:"key"`
	Score     float64  `json:"score"`
	People    []Person `json:"people"`
	Because   []string `json:"because"` // your artists they also play
	SongCount int      `json:"song_count"`
}

type Recommendations struct {
	Songs   []Rec       `json:"songs"`
	Artists []ArtistRec `json:"artists"`
	At      string      `json:"at"`
}

// ---- caches ----

type recEntry struct {
	at   time.Time
	recs Recommendations
}

type chordEntry struct {
	updated string
	chords  []string
}

type vocabEntry struct {
	stamp string
	set   map[string]bool
}

type socialCache struct {
	mu     sync.Mutex
	recs   map[int64]recEntry
	chords map[int64]chordEntry
	vocab  map[int64]vocabEntry
}

func (s *Store) cache() *socialCache {
	s.cacheOnce.Do(func() {
		s.social = &socialCache{recs: map[int64]recEntry{}, chords: map[int64]chordEntry{}, vocab: map[int64]vocabEntry{}}
	})
	return s.social
}

// forgetRecs drops these people's cached recommendations.
func (s *Store) forgetRecs(ids ...int64) {
	c := s.cache()
	c.mu.Lock()
	for _, id := range ids {
		delete(c.recs, id)
	}
	c.mu.Unlock()
}

// resetSocialCaches forgets everything (after a restore).
func (s *Store) resetSocialCaches() {
	c := s.cache()
	c.mu.Lock()
	c.recs = map[int64]recEntry{}
	c.chords = map[int64]chordEntry{}
	c.vocab = map[int64]vocabEntry{}
	c.mu.Unlock()
	s.resetLibrary()
}

// chordSet: the distinct chords of a song, as index tokens.
func chordSet(content, format string) []string {
	seen := map[string]bool{}
	var out []string
	for _, c := range songChordList(content, format) {
		t := chordToken(c.Name)
		if t != "" && !seen[t] {
			seen[t] = true
			out = append(out, t)
		}
	}
	return out
}

// songChords returns each song's chord set, from the cache where it's fresh.
func (s *Store) songChordSets(ids []int64) (map[int64][]string, error) {
	out := map[int64][]string{}
	if len(ids) == 0 {
		return out, nil
	}
	stamps := map[int64]string{}
	rows, err := s.db.Query("SELECT id, updated_at FROM songs WHERE id IN (" + idList(ids) + ")")
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id int64
		var u string
		if err := rows.Scan(&id, &u); err != nil {
			rows.Close()
			return nil, err
		}
		stamps[id] = u
	}
	rows.Close()
	c := s.cache()
	var need []int64
	c.mu.Lock()
	for id, u := range stamps {
		if e, ok := c.chords[id]; ok && e.updated == u {
			out[id] = e.chords
		} else {
			need = append(need, id)
		}
	}
	c.mu.Unlock()
	if len(need) == 0 {
		return out, nil
	}
	rows, err = s.db.Query("SELECT id, updated_at, content, format FROM songs WHERE id IN (" + idList(need) + ")")
	if err != nil {
		return nil, err
	}
	fresh := map[int64]chordEntry{}
	for rows.Next() {
		var id int64
		var u, content, format string
		if err := rows.Scan(&id, &u, &content, &format); err != nil {
			rows.Close()
			return nil, err
		}
		e := chordEntry{updated: u, chords: chordSet(content, format)}
		fresh[id] = e
		out[id] = e.chords
	}
	rows.Close()
	c.mu.Lock()
	if len(c.chords) > 50000 {
		c.chords = map[int64]chordEntry{}
	}
	for id, e := range fresh {
		c.chords[id] = e
	}
	c.mu.Unlock()
	return out, nil
}

// chordVocab: every chord in the person's own library (their most recent
// 400 songs), cached until the library changes.
func (s *Store) chordVocab(v int64) (map[string]bool, error) {
	var stamp string
	if err := s.db.QueryRow(`SELECT COUNT(*) || '|' || COALESCE(MAX(updated_at), '') FROM songs WHERE owner_id = ?`, v).Scan(&stamp); err != nil {
		return nil, err
	}
	c := s.cache()
	c.mu.Lock()
	if e, ok := c.vocab[v]; ok && e.stamp == stamp {
		c.mu.Unlock()
		return e.set, nil
	}
	c.mu.Unlock()
	rows, err := s.db.Query("SELECT id FROM songs WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 400", v)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		ids = append(ids, id)
	}
	rows.Close()
	sets, err := s.songChordSets(ids)
	if err != nil {
		return nil, err
	}
	set := map[string]bool{}
	for _, cs := range sets {
		for _, ch := range cs {
			set[ch] = true
		}
	}
	c.mu.Lock()
	c.vocab[v] = vocabEntry{stamp: stamp, set: set}
	c.mu.Unlock()
	return set, nil
}

// ---- building ----

type recGroup struct {
	key       string
	keys      map[string]bool
	artistKey string
	artist    string
	artistID  *int64
	rep       homeCand
	repType   string
	owners    map[int64]bool
	versions  int
	newest    string
	score     float64
	reasons   []RecReason
	favs      map[int64]bool
	practice  map[int64]bool
}

type recSongRow struct {
	homeCand
	owner   int64
	typ     string
	created string
}

// Recommendations for the viewer (cached for a few minutes).
func (s *Store) Recommendations(v int64, covers bool) (Recommendations, error) {
	c := s.cache()
	c.mu.Lock()
	if e, ok := c.recs[v]; ok && time.Since(e.at) < recTTL {
		c.mu.Unlock()
		return e.recs, nil
	}
	c.mu.Unlock()
	r, err := s.buildRecs(v, covers)
	if err != nil {
		return r, err
	}
	c.mu.Lock()
	c.recs[v] = recEntry{at: time.Now(), recs: r}
	c.mu.Unlock()
	return r, nil
}

func (s *Store) buildRecs(v int64, covers bool) (Recommendations, error) {
	out := Recommendations{Songs: []Rec{}, Artists: []ArtistRec{}, At: now()}
	u := sql.Named("u", v)
	t := clock().UTC()

	// What I have, and the artists I play.
	own, err := s.homeCands(`SELECT `+homeCandCols+`, NULL FROM songs s WHERE s.owner_id = ? ORDER BY s.id`, v)
	if err != nil {
		return out, err
	}
	mine := newSongGrouper()
	myArtists := map[string]int{}
	artistName := map[string]string{}
	for _, c := range own {
		if mine.add(c) {
			if k := artistKey(c.artistID, c.artist); k != "" {
				myArtists[k]++
				artistName[k] = c.artist
			}
		} else {
			for _, k := range mine.keys(c) {
				mine.seen[k] = true
			}
		}
	}
	favArtists := map[string]bool{}
	favs, err := s.homeCands(`SELECT `+homeCandCols+`, NULL FROM user_song_prefs p JOIN songs s ON s.id = p.song_id
		WHERE p.user_id = @u AND p.favorite = 1 AND `+songVisible, u)
	if err != nil {
		return out, err
	}
	for _, c := range favs {
		if k := artistKey(c.artistID, c.artist); k != "" {
			favArtists[k] = true
		}
	}

	// Dismissed songs and artists.
	dismissed := map[string]bool{}
	dismissedArtist := map[string]int{}
	rows, err := s.db.Query("SELECT item_key, artist_key FROM rec_dismissals WHERE user_id = ?", v)
	if err != nil {
		return out, err
	}
	for rows.Next() {
		var k, ak string
		if err := rows.Scan(&k, &ak); err != nil {
			rows.Close()
			return out, err
		}
		dismissed[k] = true
		if ak != "" && !strings.HasPrefix(k, "artist:") {
			dismissedArtist[ak]++
		}
	}
	rows.Close()

	// Candidates: everything I can open that isn't mine.
	// Libraries by owner (through songs_owner_keys, without reading any
	// song's text), then songs shared one by one; songVisible decides.
	var cands []recSongRow
	inCands := map[int64]bool{}
	for _, where := range []string{
		`s.owner_id IN ` + libraryOwnersMaybe,
		`s.id IN ` + songsSharedMaybe,
	} {
		rows, err := s.db.Query(`SELECT s.id, s.title, s.artist, s.artist_id, s.ug_song_id, s.owner_id, s.type, s.created_at
			FROM songs s WHERE `+where+` AND s.owner_id != @u AND s.draft = 0 AND `+songVisible, u)
		if err != nil {
			return out, err
		}
		for rows.Next() {
			var r recSongRow
			if err := rows.Scan(&r.id, &r.title, &r.artist, &r.artistID, &r.ugSongID, &r.owner, &r.typ, &r.created); err != nil {
				rows.Close()
				return out, err
			}
			if !inCands[r.id] {
				inCands[r.id] = true
				cands = append(cands, r)
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return out, err
		}
	}

	byKey := map[string]*recGroup{}
	var order []*recGroup
	// Who plays which artists (for "artists you might like").
	ownerArtists := map[int64]map[string]bool{}
	artistSongs := map[string]int{} // songs (not versions) per artist
	seenSong := map[string]bool{}
	artistIDs := map[string]*int64{}
	candGroup := make(map[int64]*recGroup, len(cands))
	for _, r := range cands {
		ga := "n" + strings.ToLower(strings.TrimSpace(r.artist))
		ak := ga
		if r.artistID != nil {
			ga = "a" + strconv.FormatInt(*r.artistID, 10)
			ak = ga
		} else if ga == "n" {
			ak = ""
		}
		k0 := ga + "|" + versionKey(r.title)
		k1 := ""
		if r.ugSongID != nil {
			k1 = "u" + strconv.FormatInt(*r.ugSongID, 10)
		}
		if ak != "" {
			oa := ownerArtists[r.owner]
			if oa == nil {
				oa = map[string]bool{}
				ownerArtists[r.owner] = oa
			}
			oa[ak] = true
			if !seenSong[k0] {
				seenSong[k0] = true
				artistSongs[ak]++
			}
			if artistName[ak] == "" {
				artistName[ak] = r.artist
			}
			if r.artistID != nil {
				artistIDs[ak] = r.artistID
			}
		}
		if mine.seen[k0] || (k1 != "" && mine.seen[k1]) {
			continue
		}
		g := byKey[k0]
		if g == nil && k1 != "" {
			g = byKey[k1]
		}
		if g == nil {
			key := k0
			if k1 != "" {
				key = k1
			}
			g = &recGroup{key: key, artistKey: ak, artist: r.artist, artistID: r.artistID, rep: r.homeCand, repType: r.typ,
				keys: map[string]bool{}, owners: map[int64]bool{}, favs: map[int64]bool{}, practice: map[int64]bool{}}
			order = append(order, g)
		} else if typeRank(r.typ) < typeRank(g.repType) {
			g.rep, g.repType = r.homeCand, r.typ
		}
		byKey[k0] = g
		g.keys[k0] = true
		if k1 != "" {
			byKey[k1] = g
			g.keys[k1] = true
		}
		candGroup[r.id] = g
		g.owners[r.owner] = true
		g.versions++
		if r.created > g.newest {
			g.newest = r.created
		}
	}
	keyOf := func(c homeCand) *recGroup {
		for _, k := range mine.keys(c) {
			if g := byKey[k]; g != nil {
				return g
			}
		}
		return nil
	}

	// Friends' favourites and practice, where they share them. A friend's
	// song counts if I can open it (it's a candidate) or, when they allow
	// titles, if it's their own; never otherwise.
	friends, err := s.friendIDs(v)
	if err != nil {
		return out, err
	}
	fprefs, err := s.socialPrefsOf(friends)
	if err != nil {
		return out, err
	}
	candIDs := make(map[int64]bool, len(cands))
	for _, r := range cands {
		candIDs[r.id] = true
	}
	var favAll, favSince, practicing []int64
	practiceFrom := t.Add(-60 * 24 * time.Hour).Format(time.RFC3339)
	for _, f := range friends {
		p := fprefs[f]
		if !p.Activity {
			continue
		}
		if p.Favorites {
			if p.favoritesSince == "" {
				favAll = append(favAll, f)
			} else {
				favSince = append(favSince, f)
			}
		}
		if p.Practice {
			practicing = append(practicing, f)
		}
	}
	// A friend's favourite or practised song counts when I can open it (it's
	// a candidate), or when it's their own and they allow titles.
	type hit struct{ f, song int64 }
	var titleOnly []int64
	// The songs of friends who allow titles, by id (an index-only read).
	ownedBy := map[int64]map[int64]bool{}
	var titled []int64
	for _, f := range friends {
		if p := fprefs[f]; p.PrivateTitles && p.Activity && (p.Favorites || p.Practice) {
			titled = append(titled, f)
			ownedBy[f] = map[int64]bool{}
		}
	}
	if len(titled) > 0 {
		rows, err := s.db.Query("SELECT id, owner_id FROM songs WHERE owner_id IN (" + idList(titled) + ")")
		if err != nil {
			return out, err
		}
		for rows.Next() {
			var id, o int64
			rows.Scan(&id, &o)
			ownedBy[o][id] = true
		}
		rows.Close()
	}
	// since: each friend's start (favourites turned on later, practice
	// within 60 days); "" = all along.
	signal := func(q string, since func(f int64) string) ([]hit, error) {
		rows, err := s.db.Query(q)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var hs []hit
		for rows.Next() {
			var h hit
			var at string
			if err := rows.Scan(&h.f, &h.song, &at); err != nil {
				return nil, err
			}
			if at < since(h.f) {
				continue
			}
			hs = append(hs, h)
			if candGroup[h.song] == nil && ownedBy[h.f][h.song] {
				titleOnly = append(titleOnly, h.song)
			}
		}
		return hs, rows.Err()
	}
	var favHits, practiceHits []hit
	if len(favAll) > 0 {
		hs, err := signal(`SELECT user_id, song_id, '' FROM user_song_prefs WHERE favorite = 1 AND user_id IN (`+idList(favAll)+`)`,
			func(int64) string { return "" })
		if err != nil {
			return out, err
		}
		favHits = append(favHits, hs...)
	}
	if len(favSince) > 0 {
		// Favourites turned on later: only those made since (the activity says when).
		hs, err := signal(`SELECT a.actor_id, a.song_id, a.at FROM activity a
			JOIN user_song_prefs fp ON fp.user_id = a.actor_id AND fp.song_id = a.song_id AND fp.favorite = 1
			WHERE a.actor_id IN (`+idList(favSince)+`) AND a.kind = 'favorite'`, func(f int64) string { return fprefs[f].favoritesSince })
		if err != nil {
			return out, err
		}
		favHits = append(favHits, hs...)
	}
	if len(practicing) > 0 {
		hs, err := signal(`SELECT actor_id, song_id, at FROM activity WHERE actor_id IN (`+idList(practicing)+`)
			AND kind = 'practice' AND at >= '`+practiceFrom+`'`, func(f int64) string { return fprefs[f].practiceSince })
		if err != nil {
			return out, err
		}
		practiceHits = hs
	}
	// Friends' own songs I can't open, for those who allow titles: matched by title.
	extra := map[int64]*recGroup{}
	owners := map[int64]int64{}
	if len(titleOnly) > 0 {
		rows, err := s.db.Query(`SELECT ` + homeCandCols + `, s.owner_id FROM songs s WHERE s.id IN (` + idList(titleOnly) + `)`)
		if err != nil {
			return out, err
		}
		for rows.Next() {
			var c homeCand
			var o int64
			if err := rows.Scan(&c.id, &c.title, &c.artist, &c.artistID, &c.ugSongID, &o); err != nil {
				rows.Close()
				return out, err
			}
			owners[c.id] = o
			if g := keyOf(c); g != nil {
				extra[c.id] = g
			}
		}
		rows.Close()
	}
	groupFor := func(h hit) *recGroup {
		if g := candGroup[h.song]; g != nil {
			return g
		}
		// Not one I can open: only the friend's own song, by its title.
		if ownedBy[h.f][h.song] {
			return extra[h.song]
		}
		return nil
	}
	for _, h := range favHits {
		if g := groupFor(h); g != nil {
			g.favs[h.f] = true
		}
	}
	for _, h := range practiceHits {
		if g := groupFor(h); g != nil {
			g.practice[h.f] = true
		}
	}

	// Upcoming gigs I can open.
	gigs := map[*recGroup]*RecReason{}
	today := t.Add(-12 * time.Hour).Format("2006-01-02")
	rows, err = s.db.Query(`SELECT l.id, l.name, l.gig_date, l.venue, `+homeCandCols+`,
		(SELECT g.id || char(9) || g.name || char(9) || g.emoji || char(9) || g.color FROM setlist_group_shares gx
			JOIN group_members gm ON gm.group_id = gx.group_id AND gm.user_id = @u JOIN groups g ON g.id = gx.group_id
			WHERE gx.setlist_id = l.id LIMIT 1)
		FROM setlists l JOIN setlist_songs ls ON ls.setlist_id = l.id JOIN songs s ON s.id = ls.song_id
		WHERE l.gig_date >= @today AND `+setlistVisible+` AND `+songInSetlistOK+` ORDER BY l.gig_date`, u, sql.Named("today", today))
	if err != nil {
		return out, err
	}
	for rows.Next() {
		var l FeedSetlist
		var c homeCand
		var grp sql.NullString
		if err := rows.Scan(&l.ID, &l.Name, &l.GigDate, &l.Venue, &c.id, &c.title, &c.artist, &c.artistID, &c.ugSongID, &grp); err != nil {
			rows.Close()
			return out, err
		}
		g := keyOf(c)
		if g == nil || gigs[g] != nil {
			continue
		}
		rr := &RecReason{Kind: "gig", Setlist: &l}
		if parts := strings.Split(grp.String, "\t"); grp.Valid && len(parts) == 4 {
			var id int64
			for _, ch := range parts[0] {
				id = id*10 + int64(ch-'0')
			}
			rr.Group = &GroupRef{ID: id, Name: parts[1], Emoji: parts[2], Color: parts[3]}
		}
		gigs[g] = rr
	}
	rows.Close()

	people := map[int64]bool{}
	for _, g := range order {
		for f := range g.favs {
			people[f] = true
		}
		for f := range g.practice {
			people[f] = true
		}
	}
	var pids []int64
	for id := range people {
		pids = append(pids, id)
	}
	for id := range ownerArtists {
		pids = append(pids, id)
	}
	persons, err := s.persons(pids)
	if err != nil {
		return out, err
	}
	names := func(set map[int64]bool) []Person {
		var ps []Person
		for id := range set {
			ps = append(ps, persons[id])
		}
		slices.SortFunc(ps, func(a, b Person) int { return strings.Compare(personLabel(a), personLabel(b)) })
		return ps
	}

	// Score.
	recentFrom := t.Add(-14 * 24 * time.Hour).Format(time.RFC3339)
	var scored []*recGroup
	for _, g := range order {
		if dismissed["artist:"+g.artistKey] {
			continue
		}
		gone := false
		for k := range g.keys {
			gone = gone || dismissed[k]
		}
		if gone {
			continue
		}
		g.score = 0.1
		if rr := gigs[g]; rr != nil {
			g.score += 8
			if d, err := time.Parse("2006-01-02", (*rr.Setlist.GigDate)[:10]); err == nil && d.Sub(t) < 7*24*time.Hour {
				g.score += 2
			}
			g.reasons = append(g.reasons, *rr)
		}
		if n := len(g.favs); n > 0 {
			g.score += 3 * float64(min(n, 3))
			g.reasons = append(g.reasons, RecReason{Kind: "friend_favs", People: names(g.favs), Count: n})
		}
		if n := len(g.practice); n > 0 {
			g.score += 1.5 * float64(min(n, 3))
			g.reasons = append(g.reasons, RecReason{Kind: "friend_practice", People: names(g.practice), Count: n})
		}
		if n := myArtists[g.artistKey]; n > 0 && g.artistKey != "" {
			g.score += math.Min(4, 1+math.Log2(1+float64(n)))
			g.reasons = append(g.reasons, RecReason{Kind: "top_artist", Artist: artistName[g.artistKey], Count: n})
		} else if favArtists[g.artistKey] {
			g.score += 1.5
			g.reasons = append(g.reasons, RecReason{Kind: "fav_artist", Artist: g.artist})
		}
		if g.newest < recentFrom {
			// not new
		} else if ts, err := time.Parse(time.RFC3339, g.newest); err == nil {
			if age := t.Sub(ts); age < 14*24*time.Hour {
				g.score += 1 - age.Hours()/(14*24)
				if len(g.reasons) == 0 {
					g.reasons = append(g.reasons, RecReason{Kind: "new"})
				}
			}
		}
		g.score += 0.3 * float64(len(g.owners)-1)
		g.score -= 1.5 * float64(dismissedArtist[g.artistKey])
		scored = append(scored, g)
	}
	byScore := func(a, b *recGroup) int {
		if a.score != b.score {
			if a.score > b.score {
				return -1
			}
			return 1
		}
		return strings.Compare(b.newest, a.newest)
	}
	slices.SortStableFunc(scored, byScore)

	// Chord fit, for the best few.
	top := scored[:min(len(scored), recChordTop)]
	if len(top) > 0 {
		vocab, err := s.chordVocab(v)
		if err != nil {
			return out, err
		}
		if len(vocab) > 0 {
			ids := make([]int64, len(top))
			for i, g := range top {
				ids[i] = g.rep.id
			}
			sets, err := s.songChordSets(ids)
			if err != nil {
				return out, err
			}
			for _, g := range top {
				cs := sets[g.rep.id]
				if len(cs) < 3 {
					continue
				}
				var missing []string
				for _, ch := range cs {
					if !vocab[ch] {
						missing = append(missing, ch)
					}
				}
				switch len(missing) {
				case 0:
					g.score += 1.5
					g.reasons = append(g.reasons, RecReason{Kind: "chords_known", Count: len(cs)})
				case 1:
					g.score += 0.5
					g.reasons = append(g.reasons, RecReason{Kind: "one_new_chord", Chord: chordDisplay(missing[0])})
				}
			}
			slices.SortStableFunc(top, byScore)
		}
	}

	// At most two per artist.
	perArtist := map[string]int{}
	var picked []*recGroup
	for _, g := range top {
		if len(picked) == recSongs {
			break
		}
		if g.artistKey != "" && perArtist[g.artistKey] >= recPerArt {
			continue
		}
		perArtist[g.artistKey]++
		picked = append(picked, g)
	}
	cands2 := make([]homeCand, len(picked))
	for i, g := range picked {
		cands2[i] = g.rep
	}
	songs, err := s.homeSongs(v, cands2, covers)
	if err != nil {
		return out, err
	}
	bySong := map[int64]HomeSong{}
	for _, hs := range songs {
		bySong[hs.ID] = hs
	}
	for _, g := range picked {
		hs, ok := bySong[g.rep.id]
		if !ok {
			continue
		}
		reasons := g.reasons
		// Where it comes from, last.
		src := RecReason{Kind: "source"}
		if len(hs.ViaGroups) > 0 {
			gr := hs.ViaGroups[0]
			src.Group = &gr
		} else {
			src.People = []Person{hs.Owner}
		}
		reasons = append(reasons, src)
		out.Songs = append(out.Songs, Rec{Song: hs, Key: g.key, ArtistKey: g.artistKey, Versions: g.versions,
			Score: math.Round(g.score*100) / 100, Reasons: reasons})
	}

	// Artists you might like.
	type artScore struct {
		key     string
		score   float64
		people  map[int64]bool
		because map[string]bool
	}
	arts := map[string]*artScore{}
	for owner, set := range ownerArtists {
		var overlap []string
		for k := range set {
			if myArtists[k] > 0 || favArtists[k] {
				overlap = append(overlap, k)
			}
		}
		if len(overlap) == 0 {
			continue
		}
		slices.Sort(overlap)
		for k := range set {
			if myArtists[k] > 0 || dismissed["artist:"+k] {
				continue
			}
			a := arts[k]
			if a == nil {
				a = &artScore{key: k, people: map[int64]bool{}, because: map[string]bool{}}
				arts[k] = a
			}
			a.score += float64(len(overlap))
			a.people[owner] = true
			for _, o := range overlap[:min(2, len(overlap))] {
				a.because[artistName[o]] = true
			}
		}
	}
	var artList []*artScore
	for _, a := range arts {
		artList = append(artList, a)
	}
	slices.SortFunc(artList, func(a, b *artScore) int {
		if a.score != b.score {
			if a.score > b.score {
				return -1
			}
			return 1
		}
		if d := artistSongs[b.key] - artistSongs[a.key]; d != 0 {
			return d
		}
		return strings.Compare(a.key, b.key)
	})
	artList = artList[:min(len(artList), recArtists)]
	var aids []int64
	for _, a := range artList {
		if id := artistIDs[a.key]; id != nil {
			aids = append(aids, *id)
		}
	}
	images := map[int64]string{}
	if len(aids) > 0 {
		rows, err := s.db.Query("SELECT id, COALESCE(image_path, '') FROM artists WHERE id IN (" + idList(aids) + ")")
		if err != nil {
			return out, err
		}
		for rows.Next() {
			var id int64
			var img string
			rows.Scan(&id, &img)
			if img != "" {
				images[id] = artistImageURL(id, img)
			}
		}
		rows.Close()
	}
	for _, a := range artList {
		ar := ArtistRec{ID: artistIDs[a.key], Name: artistName[a.key], Key: a.key, Score: a.score, People: names(a.people),
			Because: []string{}, SongCount: artistSongs[a.key]}
		if ar.ID != nil {
			ar.Image = images[*ar.ID]
		}
		for b := range a.because {
			ar.Because = append(ar.Because, b)
		}
		slices.Sort(ar.Because)
		out.Artists = append(out.Artists, ar)
	}
	return out, nil
}

func personLabel(p Person) string {
	if p.DisplayName != "" {
		return strings.ToLower(p.DisplayName)
	}
	return strings.ToLower(p.Username)
}

// chordDisplay turns an index token back into something readable ("fsharpm" → "F#m").
func chordDisplay(tok string) string {
	r := strings.NewReplacer("sharp", "#", "slash", "/", "hdim", "ø")
	s := r.Replace(tok)
	if s == "" {
		return s
	}
	out := strings.ToUpper(s[:1]) + s[1:]
	if i := strings.Index(out, "/"); i >= 0 && i+1 < len(out) {
		out = out[:i+1] + strings.ToUpper(out[i+1:i+2]) + out[i+2:]
	}
	return out
}

// DismissRec: "not interested" in a song (its key) or an artist (artist:key).
func (s *Store) DismissRec(v int64, key, artistKey string, undo bool) error {
	key = strings.TrimSpace(key)
	if key == "" || len(key) > 300 || len(artistKey) > 300 {
		return userError("nothing to dismiss")
	}
	var err error
	if undo {
		_, err = s.db.Exec("DELETE FROM rec_dismissals WHERE user_id = ? AND item_key = ?", v, key)
	} else {
		_, err = s.db.Exec(`INSERT INTO rec_dismissals (user_id, item_key, artist_key, created_at) VALUES (?,?,?,?)
			ON CONFLICT (user_id, item_key) DO NOTHING`, v, key, artistKey, now())
	}
	s.forgetRecs(v)
	return err
}

// ---- HTTP ----

func (a *API) registerRecs(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/recommendations", a.recommendations)
	mux.HandleFunc("POST /api/recommendations/dismiss", a.dismissRec(false))
	mux.HandleFunc("DELETE /api/recommendations/dismiss", a.dismissRec(true))
}

func (a *API) recommendations(w http.ResponseWriter, r *http.Request) {
	recs, err := a.store.Recommendations(uid(r), a.media.Enabled())
	if err != nil {
		a.fail(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, recs)
}

func (a *API) dismissRec(undo bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var p struct {
			Key       string `json:"key"`
			ArtistKey string `json:"artist_key"`
		}
		if !decode(w, r, &p) {
			return
		}
		if err := a.store.DismissRec(uid(r), p.Key, p.ArtistKey, undo); err != nil {
			a.fail(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
