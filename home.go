package main

// The home screen (GET /api/home): everything the first screen shows, in one
// round trip. Each section is a small query that only ever returns songs and
// setlists the person can see (songVisible / setlistVisible, and band news
// only through group_members), so a song you lost access to drops out even if
// your settings for it remain.
//
//   - live:       band-mode sessions one of your bands is invited to
//   - continue:   the songs you opened last, one per song (not per version)
//   - setlists:   gigs from yesterday on (by date), then recently changed undated setlists
//   - favorites:  your favourites, one per song
//   - recent:     songs that came to you in the last 60 days: your imports,
//                 songs shared with you or your bands, band-mates' new songs
//   - rediscover: favourites and songs you've played but not for 60 days,
//                 picked anew each day
//   - bands:      each band you're in, with what's new since you last looked
//                 (group_members.seen_at; POST /api/groups/{id}/seen)
//   - album:      the album being made: the nearest deadline, or the last changed

import (
	"database/sql"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	homeContinue   = 6
	homeFavorites  = 12
	homeRecent     = 8
	homeRediscover = 4
	homeSetlists   = 6
	homeNewsItems  = 3
	// A file import of more files than this is one "Imported N files" card,
	// not N songs (see notBulk).
	homeBulkImport = 3
	// Rediscover: not opened for this long.
	homeRediscoverAge = 60 * 24 * time.Hour
	// Recently added: at most this old.
	homeRecentAge = 60 * 24 * time.Hour
)

// HomeSong is a song card: the song (list fields and the person's settings)
// with pictures for it.
type HomeSong struct {
	Song
	// Album art of its recording (Navidrome), or "".
	Cover string `json:"cover"`
	// The artist's picture, or "".
	Image string `json:"image"`
	// When it came to this person (recent only): imported, shared, or added
	// by a band-mate.
	AddedAt string `json:"added_at,omitempty"`
}

// notBulk: song s didn't come in a bulk file import (more than
// homeBulkImport files). The list of bulk imports is uncorrelated, so SQLite
// works it out once per query.
const notBulk = `(s.import_id IS NULL OR s.import_id NOT IN (SELECT fi.id FROM file_imports fi WHERE fi.imported > 3))`

// HomeImport is one bulk import of score files, as a single card.
type HomeImport struct {
	ID     int64      `json:"id"`
	Count  int        `json:"count"`
	Source string     `json:"source"`
	At     string     `json:"at"`
	Songs  []HomeSong `json:"songs"` // a few of them
}

// HomeSetlist is a setlist card, with the first song for ▶ / Stage.
type HomeSetlist struct {
	Setlist
	FirstSongID *int64 `json:"first_song_id"`
}

// HomeNewsItem is one new thing in a band.
type HomeNewsItem struct {
	Kind   string `json:"kind"` // song or setlist
	ID     int64  `json:"id"`
	Title  string `json:"title"`
	Artist string `json:"artist,omitempty"`
	By     Person `json:"by"`
	At     string `json:"at"`
}

// HomeBand is a band and what's new in it since the person last looked.
type HomeBand struct {
	GroupRef
	MemberCount int            `json:"member_count"`
	Members     []Person       `json:"members"` // a few, for avatars
	SeenAt      string         `json:"seen_at"`
	NewSongs    int            `json:"new_songs"` // songs, not versions
	NewSetlists int            `json:"new_setlists"`
	Latest      []HomeNewsItem `json:"latest"`
}

type HomeCounts struct {
	Songs     int `json:"songs"` // own
	Favorites int `json:"favorites"`
	Setlists  int `json:"setlists"` // visible
	Bands     int `json:"bands"`
}

type Home struct {
	Now        string        `json:"now"`
	Live       []LiveInvite  `json:"live"`
	Continue   []HomeSong    `json:"continue"`
	Setlists   []HomeSetlist `json:"setlists"`
	Favorites  []HomeSong    `json:"favorites"`
	Recent     []HomeSong    `json:"recent"`
	Rediscover []HomeSong    `json:"rediscover"`
	// My bulk imports of score files lately (Recently added shows these as
	// one card each instead of their songs).
	Imports []HomeImport `json:"imports"`
	Bands   []HomeBand   `json:"bands"`
	Counts  HomeCounts   `json:"counts"`
	// The album they're on (albums.go), or nil.
	Album *Album `json:"album"`
	// The friend feed's newest cards and the top recommendations (filled
	// in by the handler, see homeSocial).
	Friends HomeFriends `json:"friends"`
	ForYou  []Rec       `json:"for_you"`
}

// HomeFriends is the home screen's Friends section.
type HomeFriends struct {
	Cards    []FeedCard `json:"cards"`
	Unread   int        `json:"unread"`
	Requests int        `json:"requests"`
	Friends  int        `json:"friends"`
}

const (
	homeFeedCards = 5
	homeForYou    = 6
)

// homeSocial fills in the Friends and For you sections.
func (s *Store) homeSocial(user int64, covers bool, h *Home) error {
	h.Friends.Cards = []FeedCard{}
	h.ForYou = []Rec{}
	page, err := s.Feed(user, FeedOptions{Limit: homeFeedCards})
	if err != nil {
		return err
	}
	h.Friends.Cards = page.Cards
	h.Friends.Unread = page.Unread
	ids, err := s.friendIDs(user)
	if err != nil {
		return err
	}
	h.Friends.Friends = len(ids)
	c, err := s.db.Query(`SELECT COUNT(*) FROM friendships WHERE (user_a = @u OR user_b = @u) AND status = 'pending' AND requested_by != @u`, sql.Named("u", user))
	if err != nil {
		return err
	}
	if c.Next() {
		c.Scan(&h.Friends.Requests)
	}
	c.Close()
	recs, err := s.Recommendations(user, covers)
	if err != nil {
		return err
	}
	h.ForYou = recs.Songs[:min(len(recs.Songs), homeForYou)]
	return nil
}

// homeCand is a song found by a section's query, before the full row is read.
type homeCand struct {
	id       int64
	title    string
	artist   string
	artistID *int64
	ugSongID *int64
	at       string
}

const homeCandCols = `s.id, s.title, s.artist, s.artist_id, s.ug_song_id`

func (s *Store) homeCands(q string, args ...any) ([]homeCand, error) {
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []homeCand
	for rows.Next() {
		var c homeCand
		var at sql.NullString
		if err := rows.Scan(&c.id, &c.title, &c.artist, &c.artistID, &c.ugSongID, &at); err != nil {
			return nil, err
		}
		c.at = at.String
		out = append(out, c)
	}
	return out, rows.Err()
}

// songGrouper keeps one entry per song: versions of a song share a UG song
// id or a title key under the same artist (the rule groupVersions uses).
type songGrouper struct{ seen map[string]bool }

func newSongGrouper() *songGrouper { return &songGrouper{seen: map[string]bool{}} }

func (g *songGrouper) keys(c homeCand) []string {
	artist := "n" + strings.ToLower(strings.TrimSpace(c.artist))
	if c.artistID != nil {
		artist = "a" + strconv.FormatInt(*c.artistID, 10)
	}
	k := []string{artist + "|" + versionKey(c.title)}
	if c.ugSongID != nil {
		k = append(k, "u"+strconv.FormatInt(*c.ugSongID, 10))
	}
	return k
}

// has says a version of this song is already in.
func (g *songGrouper) has(c homeCand) bool {
	return slices.ContainsFunc(g.keys(c), func(k string) bool { return g.seen[k] })
}

// add takes the song if none of its versions is in yet.
func (g *songGrouper) add(c homeCand) bool {
	if g.has(c) {
		return false
	}
	for _, k := range g.keys(c) {
		g.seen[k] = true
	}
	return true
}

// pick keeps the first song of each group, up to n.
func pick(cands []homeCand, g *songGrouper, n int) []homeCand {
	var out []homeCand
	for _, c := range cands {
		if len(out) == n {
			break
		}
		if g.add(c) {
			out = append(out, c)
		}
	}
	return out
}

// homeSongs reads the full rows for the candidates, in their order, with
// pictures. covers: whether album art can be served (Navidrome is on).
func (s *Store) homeSongs(user int64, cands []homeCand, covers bool) ([]HomeSong, error) {
	out := []HomeSong{}
	if len(cands) == 0 {
		return out, nil
	}
	ids := make([]string, len(cands))
	for i, c := range cands {
		ids[i] = strconv.FormatInt(c.id, 10)
	}
	in := strings.Join(ids, ",")
	// Visibility again, so nothing slips through a candidate query.
	rows, err := s.db.Query(songSelect+`, COALESCE(t.cover_id, ''), COALESCE(a.image_path, '')`+songFrom+`
		LEFT JOIN song_tracks t ON t.song_id = s.id AND t.track_id != ''
		LEFT JOIN artists a ON a.id = s.artist_id
		WHERE s.id IN (`+in+`) AND `+songVisible, sql.Named("u", user))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byID := map[int64]HomeSong{}
	for rows.Next() {
		var cover, image string
		var hs HomeSong
		song, err := scanSong(extraScanner{rows, []any{&cover, &image}}, false)
		if err != nil {
			return nil, err
		}
		hs.Song = song
		if covers && cover != "" {
			hs.Cover = "/api/media/cover/" + cover
		}
		if image != "" && song.ArtistID != nil {
			hs.Image = artistImageURL(*song.ArtistID, image)
		}
		byID[song.ID] = hs
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, c := range cands {
		if hs, ok := byID[c.id]; ok {
			out = append(out, hs)
		}
	}
	return out, nil
}

// extraScanner lets scanSong read a row with more columns after its own.
type extraScanner struct {
	rows  *sql.Rows
	extra []any
}

func (e extraScanner) Scan(dest ...any) error { return e.rows.Scan(append(dest, e.extra...)...) }

// Home gathers the home screen for the user. covers: album art can be
// served; live: the band sessions (from the hub, nil = none).
func (s *Store) Home(user int64, covers bool, live []LiveInvite) (Home, error) {
	t := clock().UTC()
	h := Home{Now: t.Format(time.RFC3339), Live: live, Continue: []HomeSong{}, Setlists: []HomeSetlist{},
		Favorites: []HomeSong{}, Recent: []HomeSong{}, Rediscover: []HomeSong{}, Bands: []HomeBand{}, Imports: []HomeImport{}}
	if h.Live == nil {
		h.Live = []LiveInvite{}
	}
	u := sql.Named("u", user)

	// Continue: what I opened last.
	opened, err := s.homeCands(`SELECT `+homeCandCols+`, p.last_opened_at FROM user_song_prefs p JOIN songs s ON s.id = p.song_id
		WHERE p.user_id = @u AND p.last_opened_at IS NOT NULL AND `+songVisible+`
		ORDER BY p.last_opened_at DESC LIMIT 60`, u)
	if err != nil {
		return h, err
	}
	shown := newSongGrouper()
	if h.Continue, err = s.homeSongs(user, pick(opened, shown, homeContinue), covers); err != nil {
		return h, err
	}

	// Favourites, most recently played first.
	favs, err := s.homeCands(`SELECT `+homeCandCols+`, p.last_opened_at FROM user_song_prefs p JOIN songs s ON s.id = p.song_id
		WHERE p.user_id = @u AND p.favorite = 1 AND `+songVisible+`
		ORDER BY p.last_opened_at IS NULL, p.last_opened_at DESC, s.title COLLATE NOCASE LIMIT 300`, u)
	if err != nil {
		return h, err
	}
	favGroups := newSongGrouper()
	for _, c := range favs {
		if favGroups.add(c) {
			h.Counts.Favorites++
		}
	}
	if h.Favorites, err = s.homeSongs(user, pick(favs, newSongGrouper(), homeFavorites), covers); err != nil {
		return h, err
	}

	// Recently added: what came to me lately, from wherever it came.
	recent, err := s.homeCands(`SELECT * FROM (
		SELECT * FROM (SELECT `+homeCandCols+`, s.created_at AS at FROM songs s WHERE s.owner_id = @u AND s.draft = 0 AND `+notBulk+`
			ORDER BY s.created_at DESC LIMIT 60)
		UNION ALL SELECT * FROM (SELECT `+homeCandCols+`, x.created_at AS at FROM song_shares x JOIN songs s ON s.id = x.song_id
			WHERE x.user_id = @u ORDER BY x.created_at DESC LIMIT 60)
		UNION ALL SELECT * FROM (SELECT `+homeCandCols+`, gs.created_at AS at FROM song_group_shares gs
			JOIN group_members gm ON gm.group_id = gs.group_id AND gm.user_id = @u
			JOIN songs s ON s.id = gs.song_id WHERE s.owner_id != @u ORDER BY gs.created_at DESC LIMIT 60)
		UNION ALL SELECT * FROM (SELECT `+homeCandCols+`, s.created_at AS at FROM songs s
			WHERE s.owner_id != @u AND s.draft = 0 AND `+notBulk+` AND s.owner_id IN (SELECT glm.user_id FROM group_members gm
				JOIN group_members glm ON glm.group_id = gm.group_id WHERE gm.user_id = @u AND glm.share_library = 1)
			ORDER BY s.created_at DESC LIMIT 60)
	) WHERE at >= @since ORDER BY at DESC`, u, sql.Named("since", t.Add(-homeRecentAge).Format(time.RFC3339)))
	if err != nil {
		return h, err
	}
	// Each song once (the first time it showed up is the newest), and not
	// what Continue already shows.
	recentPick := pick(recent, shown.clone(), homeRecent)
	if h.Recent, err = s.homeSongs(user, recentPick, covers); err != nil {
		return h, err
	}
	addedAt := map[int64]string{}
	for _, c := range recentPick {
		addedAt[c.id] = c.at
	}
	for i := range h.Recent {
		h.Recent[i].AddedAt = addedAt[h.Recent[i].ID]
	}

	if h.Imports, err = s.homeImports(user, t.Add(-homeRecentAge), covers); err != nil {
		return h, err
	}

	// Rediscover: played before (or a favourite) but not for 60 days; a
	// different few each day. Then old songs of my own never opened.
	cutoff := t.Add(-homeRediscoverAge).Format(time.RFC3339)
	seed := t.Unix() / 86400
	order := `((s.id * 2654435761 + @seed * 40503) % 1000003)`
	old, err := s.homeCands(`SELECT `+homeCandCols+`, p.last_opened_at FROM user_song_prefs p JOIN songs s ON s.id = p.song_id
		WHERE p.user_id = @u AND (p.last_opened_at < @cutoff OR (p.favorite = 1 AND p.last_opened_at IS NULL AND s.created_at < @cutoff))
		AND `+songVisible+` ORDER BY `+order+` LIMIT 40`, u, sql.Named("cutoff", cutoff), sql.Named("seed", seed))
	if err != nil {
		return h, err
	}
	reGroups := shown.clone()
	rediscover := pick(old, reGroups, homeRediscover)
	if len(rediscover) < homeRediscover {
		never, err := s.homeCands(`SELECT `+homeCandCols+`, NULL FROM songs s
			LEFT JOIN user_song_prefs p ON p.song_id = s.id AND p.user_id = @u
			WHERE s.owner_id = @u AND s.draft = 0 AND s.created_at < @cutoff AND p.last_opened_at IS NULL
			ORDER BY `+order+` LIMIT 40`, u, sql.Named("cutoff", cutoff), sql.Named("seed", seed))
		if err != nil {
			return h, err
		}
		rediscover = append(rediscover, pick(never, reGroups, homeRediscover-len(rediscover))...)
	}
	if h.Rediscover, err = s.homeSongs(user, rediscover, covers); err != nil {
		return h, err
	}

	if h.Setlists, err = s.homeSetlists(user, t); err != nil {
		return h, err
	}
	if h.Bands, err = s.homeBands(user); err != nil {
		return h, err
	}

	if err := s.db.QueryRow(`SELECT (SELECT COUNT(*) FROM songs WHERE owner_id = @u),
		(SELECT COUNT(*) FROM setlists l WHERE `+setlistVisible+`)`, u).Scan(&h.Counts.Songs, &h.Counts.Setlists); err != nil {
		return h, err
	}
	h.Counts.Bands = len(h.Bands)
	h.Album, err = s.ActiveAlbum(user)
	return h, err
}

func (g *songGrouper) clone() *songGrouper {
	c := newSongGrouper()
	for k := range g.seen {
		c.seen[k] = true
	}
	return c
}

// homeSetlists: gigs dated yesterday or later, soonest first (the client
// decides what's past in its own time zone), then undated setlists changed
// most recently. Past gigs drop off.
func (s *Store) homeSetlists(user int64, t time.Time) ([]HomeSetlist, error) {
	out := []HomeSetlist{}
	from := t.Add(-36 * time.Hour).Format("2006-01-02")
	for _, q := range []string{
		` WHERE l.gig_date >= @from AND ` + setlistVisible + ` ORDER BY l.gig_date, l.name COLLATE NOCASE LIMIT ` + strconv.Itoa(homeSetlists),
		` WHERE l.gig_date IS NULL AND ` + setlistVisible + ` ORDER BY l.updated_at DESC LIMIT ` + strconv.Itoa(homeSetlists),
	} {
		rows, err := s.db.Query(setlistSelect+q, sql.Named("u", user), sql.Named("from", from))
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			l, err := scanSetlist(rows)
			if err != nil {
				rows.Close()
				return nil, err
			}
			out = append(out, HomeSetlist{Setlist: l})
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	for i := range out {
		var first int64
		err := s.db.QueryRow(`SELECT s.id FROM setlist_songs ls JOIN songs s ON s.id = ls.song_id JOIN setlists l ON l.id = ls.setlist_id
			WHERE ls.setlist_id = ? AND `+songInSetlistOK+` ORDER BY ls.position LIMIT 1`, out[i].ID).Scan(&first)
		if err == nil {
			out[i].FirstSongID = &first
		} else if err != sql.ErrNoRows {
			return nil, err
		}
	}
	return out, nil
}

// homeBands: each band I'm in, with what's new since I last looked: songs
// shared with it or added by members who share their library, and setlists
// shared with it, by others.
func (s *Store) homeBands(user int64) ([]HomeBand, error) {
	rows, err := s.db.Query(`SELECT g.id, g.name, g.emoji, g.color, COALESCE(me.seen_at, me.joined_at),
		(SELECT COUNT(*) FROM group_members c WHERE c.group_id = g.id)
		FROM groups g JOIN group_members me ON me.group_id = g.id AND me.user_id = ?
		ORDER BY g.name COLLATE NOCASE, g.id`, user)
	if err != nil {
		return nil, err
	}
	out := []HomeBand{}
	for rows.Next() {
		var b HomeBand
		if err := rows.Scan(&b.ID, &b.Name, &b.Emoji, &b.Color, &b.SeenAt, &b.MemberCount); err != nil {
			rows.Close()
			return nil, err
		}
		b.Latest = []HomeNewsItem{}
		b.Members = []Person{}
		out = append(out, b)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		if err := s.bandNews(user, &out[i]); err != nil {
			return nil, err
		}
	}
	// Bands with news first (newest news first), then the rest by name.
	slices.SortStableFunc(out, func(a, b HomeBand) int {
		at := func(x HomeBand) string {
			if len(x.Latest) == 0 {
				return ""
			}
			return x.Latest[0].At
		}
		return strings.Compare(at(b), at(a))
	})
	return out, nil
}

func (s *Store) bandNews(user int64, b *HomeBand) error {
	g, me, seen := sql.Named("g", b.ID), sql.Named("u", user), sql.Named("seen", b.SeenAt)
	rows, err := s.db.Query(`SELECT u.id, u.username, u.display_name FROM group_members m JOIN users u ON u.id = m.user_id
		WHERE m.group_id = @g AND m.user_id != @u
		ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, m.joined_at LIMIT 4`, g, me)
	if err != nil {
		return err
	}
	for rows.Next() {
		var p Person
		if err := rows.Scan(&p.ID, &p.Username, &p.DisplayName); err != nil {
			rows.Close()
			return err
		}
		b.Members = append(b.Members, p)
	}
	rows.Close()

	// New songs, newest first. A song both shared and in a shared library
	// counts once; versions of one song count once.
	rows, err = s.db.Query(`SELECT id, title, artist, artist_id, ug_song_id, MAX(at), uid, uname, udisp FROM (
		SELECT s.id, s.title, s.artist, s.artist_id, s.ug_song_id, gs.created_at AS at, o.id AS uid, o.username AS uname, o.display_name AS udisp
		FROM song_group_shares gs JOIN songs s ON s.id = gs.song_id JOIN users o ON o.id = s.owner_id
		WHERE gs.group_id = @g AND gs.created_at > @seen AND s.owner_id != @u
		UNION ALL
		SELECT s.id, s.title, s.artist, s.artist_id, s.ug_song_id, s.created_at, o.id, o.username, o.display_name
		FROM group_members m JOIN songs s ON s.owner_id = m.user_id JOIN users o ON o.id = s.owner_id
		WHERE m.group_id = @g AND m.share_library = 1 AND m.user_id != @u AND s.draft = 0 AND s.created_at > @seen
	) GROUP BY id ORDER BY MAX(at) DESC LIMIT 500`, g, me, seen)
	if err != nil {
		return err
	}
	grp := newSongGrouper()
	var songs []HomeNewsItem
	for rows.Next() {
		var c homeCand
		var by Person
		if err := rows.Scan(&c.id, &c.title, &c.artist, &c.artistID, &c.ugSongID, &c.at, &by.ID, &by.Username, &by.DisplayName); err != nil {
			rows.Close()
			return err
		}
		if grp.add(c) {
			b.NewSongs++
			songs = append(songs, HomeNewsItem{Kind: "song", ID: c.id, Title: c.title, Artist: c.artist, By: by, At: c.at})
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	rows, err = s.db.Query(`SELECT l.id, l.name, gx.created_at, o.id, o.username, o.display_name
		FROM setlist_group_shares gx JOIN setlists l ON l.id = gx.setlist_id JOIN users o ON o.id = l.owner_id
		WHERE gx.group_id = @g AND gx.created_at > @seen AND l.owner_id != @u ORDER BY gx.created_at DESC`, g, me, seen)
	if err != nil {
		return err
	}
	var lists []HomeNewsItem
	for rows.Next() {
		it := HomeNewsItem{Kind: "setlist"}
		if err := rows.Scan(&it.ID, &it.Title, &it.At, &it.By.ID, &it.By.Username, &it.By.DisplayName); err != nil {
			rows.Close()
			return err
		}
		b.NewSetlists++
		lists = append(lists, it)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	// The newest few of both.
	all := append(lists, songs...)
	slices.SortStableFunc(all, func(x, y HomeNewsItem) int { return strings.Compare(y.At, x.At) })
	if len(all) > homeNewsItems {
		all = all[:homeNewsItems]
	}
	b.Latest = append(b.Latest, all...)
	return nil
}

// MarkBandSeen records that the user has looked at the band's news.
func (s *Store) MarkBandSeen(user, gid int64) error {
	res, err := s.db.Exec("UPDATE group_members SET seen_at = ? WHERE group_id = ? AND user_id = ?", now(), gid, user)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// ---- HTTP ----

func (a *API) registerHome(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/home", a.home)
	mux.HandleFunc("POST /api/groups/{id}/seen", a.bandSeen)
}

func (a *API) home(w http.ResponseWriter, r *http.Request) {
	var live []LiveInvite
	if a.band != nil {
		var err error
		if live, err = a.band.Live(uid(r)); err != nil {
			a.fail(w, err)
			return
		}
	}
	h, err := a.store.Home(uid(r), a.media.Enabled(), live)
	if err != nil {
		a.fail(w, err)
		return
	}
	if err := a.store.homeSocial(uid(r), a.media.Enabled(), &h); err != nil {
		a.fail(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, h)
}

func (a *API) bandSeen(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if err := a.store.MarkBandSeen(uid(r), id); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// homeImports: my bulk imports of the last 60 days, newest first, each with
// a few of its songs.
func (s *Store) homeImports(user int64, since time.Time, covers bool) ([]HomeImport, error) {
	out := []HomeImport{}
	rows, err := s.db.Query(`SELECT id, imported, source, updated_at FROM file_imports
		WHERE owner_id = ? AND imported > ? AND updated_at >= ? ORDER BY updated_at DESC LIMIT 3`,
		user, homeBulkImport, since.Format(time.RFC3339))
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var x HomeImport
		if err := rows.Scan(&x.ID, &x.Count, &x.Source, &x.At); err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, x)
	}
	rows.Close()
	for i := range out {
		cands, err := s.homeCands(`SELECT `+homeCandCols+`, s.created_at FROM songs s WHERE s.owner_id = @u AND s.import_id = @imp
			ORDER BY s.id LIMIT 4`, sql.Named("u", user), sql.Named("imp", out[i].ID))
		if err != nil {
			return nil, err
		}
		if out[i].Songs, err = s.homeSongs(user, cands, covers); err != nil {
			return nil, err
		}
	}
	return out, nil
}
