package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"unicode"
)

// Artist is public metadata about a performer, shared by everyone. UG
// supplies the basics at import time; MusicBrainz and Wikipedia add the rest
// in the background (see enrich.go).
type Artist struct {
	ID            int64    `json:"id"`
	UGArtistID    *int64   `json:"ug_artist_id"`
	Name          string   `json:"name"`
	Slug          string   `json:"slug"`
	UGURL         string   `json:"ug_url"`
	ImageURL      string   `json:"image_url"`    // our cached copy, or "" if there's none
	ImageSource   string   `json:"image_source"` // "wikipedia" or "ug"
	Links         []string `json:"links"`
	DiscogsID     *int64   `json:"discogs_id"`
	Country       string   `json:"country"`
	Followers     *int64   `json:"followers"`
	MusicBrainzID string   `json:"musicbrainz_id"`
	WikipediaURL  string   `json:"wikipedia_url"`
	Bio           string   `json:"bio"`
	Genres        []string `json:"genres"`
	Kind          string   `json:"kind"` // MusicBrainz type: Person, Group, …
	Area          string   `json:"area"`
	LifeBegin     string   `json:"life_begin"`
	LifeEnd       string   `json:"life_end"`
	EnrichedAt    *string  `json:"enriched_at"`
	CreatedAt     string   `json:"created_at"`
	UpdatedAt     string   `json:"updated_at"`

	// For the signed-in user: how many of the songs they can see are by this
	// artist (versions of one song count once), and how many rows that is.
	SongCount    int `json:"song_count"`
	VersionCount int `json:"version_count"`

	imagePath string
}

// SongGroup is one song with all the versions of it the user can see.
type SongGroup struct {
	Key      string `json:"key"`
	Title    string `json:"title"`
	UGSongID *int64 `json:"ug_song_id"`
	Versions []Song `json:"versions"`
}

// ImportFailure is a UG tab a batch import planned but didn't bring in.
type ImportFailure struct {
	UGID      int64  `json:"ug_id"`
	URL       string `json:"url"`
	Song      string `json:"song"`
	Type      string `json:"type"`
	Error     string `json:"error"`
	CreatedAt string `json:"created_at"`
}

type ArtistDetail struct {
	Artist
	Groups   []SongGroup     `json:"groups"`
	Failures []ImportFailure `json:"failures"`
	// Songs matching the page's query (all of them without one); Groups
	// may be a page of them.
	GroupsTotal int `json:"groups_total"`
}

const artistCols = `a.id, a.ug_artist_id, a.name, a.slug, a.ug_url, a.image_path, a.image_source, a.links,
	a.discogs_id, a.country, a.followers, a.musicbrainz_id, a.wikipedia_url, a.bio, a.genres, a.kind, a.area,
	a.life_begin, a.life_end, a.enriched_at, a.created_at, a.updated_at`

// artistImageURL is where the browser gets an artist's cached picture
// (versioned by its file name, so a new picture isn't served stale).
func artistImageURL(id int64, imagePath string) string {
	v := strings.TrimSuffix(imagePath, filepath.Ext(imagePath))
	return fmt.Sprintf("/api/artists/%d/image?v=%s", id, url.QueryEscape(v))
}

func scanArtist(row scanner, extra ...any) (Artist, error) {
	var a Artist
	var links, genres string
	dest := append([]any{&a.ID, &a.UGArtistID, &a.Name, &a.Slug, &a.UGURL, &a.imagePath, &a.ImageSource, &links,
		&a.DiscogsID, &a.Country, &a.Followers, &a.MusicBrainzID, &a.WikipediaURL, &a.Bio, &genres, &a.Kind, &a.Area,
		&a.LifeBegin, &a.LifeEnd, &a.EnrichedAt, &a.CreatedAt, &a.UpdatedAt}, extra...)
	if err := row.Scan(dest...); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			err = ErrNotFound
		}
		return a, err
	}
	a.Links, a.Genres = []string{}, []string{}
	json.Unmarshal([]byte(links), &a.Links)
	json.Unmarshal([]byte(genres), &a.Genres)
	if a.imagePath != "" {
		a.ImageURL = artistImageURL(a.ID, a.imagePath)
	} else {
		a.ImageSource = ""
	}
	return a, nil
}

// ---- Linking songs to artists ----

// ErrBadArtist: an import described its artist in a way we can't use.
var ErrBadArtist = errors.New("bad artist")

type querier interface {
	QueryRow(string, ...any) *sql.Row
	Exec(string, ...any) (sql.Result, error)
}

// artistForName is the artist a song credited to name links to: an existing
// artist with that name (a UG one first), or a new name-only artist. An
// empty name links to nothing.
func artistForName(q querier, name string) (*int64, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, nil
	}
	var id int64
	err := q.QueryRow(`SELECT id FROM artists WHERE name = ? COLLATE NOCASE ORDER BY ug_artist_id IS NULL, id LIMIT 1`, name).Scan(&id)
	if err == nil {
		return &id, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	ts := now()
	if _, err := q.Exec(`INSERT INTO artists (name, created_at, updated_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`, name, ts, ts); err != nil {
		return nil, err
	}
	if err := q.QueryRow(`SELECT id FROM artists WHERE name = ? COLLATE NOCASE ORDER BY ug_artist_id IS NULL, id LIMIT 1`, name).Scan(&id); err != nil {
		return nil, err
	}
	return &id, nil
}

func (s *Store) artistForName(name string) (*int64, error) { return artistForName(s.db, name) }

// UGArtist is what an import knows about a UG artist.
type UGArtist struct {
	UGArtistID int64    `json:"ug_artist_id"`
	Name       string   `json:"name"`
	URL        string   `json:"url"`
	Image      string   `json:"image"`
	Links      []string `json:"links"`
	DiscogsID  *int64   `json:"discogs_id"`
	Country    *string  `json:"country"`
	Followers  *int64   `json:"followers"`
}

var ugArtistPath = regexp.MustCompile(`^/artist/([A-Za-z0-9_.%-]*?)_?(\d+)/?$`)

// parseUGArtistURL pulls the artist id and slug out of a UG artist URL
// (…/artist/ben_folds_33314).
func parseUGArtistURL(raw string) (id int64, slug string, ok bool) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return 0, "", false
	}
	m := ugArtistPath.FindStringSubmatch(u.Path)
	if m == nil {
		return 0, "", false
	}
	id, err = strconv.ParseInt(m[2], 10, 64)
	if err != nil || id <= 0 {
		return 0, "", false
	}
	return id, m[1], true
}

// httpURL keeps a URL only if it is plain http(s) and not absurdly long.
func httpURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if len(raw) > 2000 {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return ""
	}
	return u.String()
}

func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) <= n {
		return s
	}
	// Cut on a rune boundary.
	for n > 0 && !utf8RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

func utf8RuneStart(b byte) bool { return b&0xC0 != 0x80 }

// UpsertUGArtist creates or refreshes an artist from UG's data and returns its
// id. A name-only artist with the same name is adopted rather than duplicated.
// What enrichment found is left alone.
func (s *Store) UpsertUGArtist(in UGArtist) (int64, error) {
	if in.UGArtistID <= 0 {
		return 0, fmt.Errorf("%w: it needs a UG id", ErrBadArtist)
	}
	in.Name = clip(in.Name, 300)
	if in.Name == "" {
		return 0, fmt.Errorf("%w: it needs a name", ErrBadArtist)
	}
	in.URL = httpURL(in.URL)
	_, slug, _ := parseUGArtistURL(in.URL)
	links := []string{}
	for _, l := range in.Links {
		if u := httpURL(l); u != "" && len(links) < 20 {
			links = append(links, u)
		}
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var id int64
	err = tx.QueryRow("SELECT id FROM artists WHERE ug_artist_id = ?", in.UGArtistID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		// A name-only artist from earlier songs becomes this UG artist, and
		// gets enriched again with the better keys UG gives.
		err = tx.QueryRow("SELECT id FROM artists WHERE ug_artist_id IS NULL AND name = ? COLLATE NOCASE", in.Name).Scan(&id)
		if err == nil {
			_, err = tx.Exec("UPDATE artists SET ug_artist_id = ?, enrich_next_at = NULL, enrich_tries = 0 WHERE id = ?", in.UGArtistID, id)
		}
	}
	ts := now()
	if errors.Is(err, sql.ErrNoRows) {
		var res sql.Result
		res, err = tx.Exec("INSERT INTO artists (ug_artist_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)", in.UGArtistID, in.Name, ts, ts)
		if err == nil {
			id, err = res.LastInsertId()
		}
	}
	if err != nil {
		return 0, err
	}
	var st setter
	st.add("name", in.Name)
	st.add("updated_at", ts)
	if in.URL != "" {
		st.add("ug_url", in.URL)
	}
	if slug != "" {
		st.add("slug", slug)
	}
	if img := httpURL(in.Image); img != "" {
		st.add("ug_image_url", img)
	}
	if len(links) > 0 {
		b, _ := json.Marshal(links)
		st.add("links", string(b))
	}
	if in.DiscogsID != nil && *in.DiscogsID > 0 {
		st.add("discogs_id", *in.DiscogsID)
	}
	if in.Country != nil && len(*in.Country) <= 8 {
		st.add("country", strings.ToUpper(strings.TrimSpace(*in.Country)))
	}
	if in.Followers != nil && *in.Followers >= 0 {
		st.add("followers", *in.Followers)
	}
	if _, err := tx.Exec("UPDATE artists SET "+strings.Join(st.sets, ", ")+" WHERE id = ?", append(st.args, id)...); err != nil {
		return 0, err
	}
	return id, tx.Commit()
}

// artistForImport links an imported tab: to the UG artist named by its
// artist URL when there is one, otherwise by name.
func (s *Store) artistForImport(name, artistURL string) (*int64, error) {
	if ugID, _, ok := parseUGArtistURL(artistURL); ok && strings.TrimSpace(name) != "" {
		id, err := s.UpsertUGArtist(UGArtist{UGArtistID: ugID, Name: name, URL: artistURL})
		if err != nil {
			return nil, err
		}
		return &id, nil
	}
	return s.artistForName(name)
}

// ---- Grouping versions ----

var bracketed = regexp.MustCompile(`\([^)]*\)|\[[^\]]*\]`)

// normTitle folds a song title for matching versions: case, punctuation and
// anything in brackets ("(ver 2)", "(live)") don't count.
func normTitle(t string) string {
	t = bracketed.ReplaceAllString(strings.ToLower(t), " ")
	var b strings.Builder
	space := false
	for _, r := range t {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			if space && b.Len() > 0 {
				b.WriteByte(' ')
			}
			b.WriteRune(r)
			space = false
		} else {
			space = true
		}
	}
	if b.Len() == 0 {
		return strings.TrimSpace(strings.ToLower(t))
	}
	return b.String()
}

// typeRank orders versions within a song the way people look for them, in
// the song page's instrument order: guitar (chords, tab), bass, ukulele, drums.
func typeRank(t string) int {
	switch t {
	case "Chords":
		return 0
	case "Tabs", "Tab":
		return 1
	case "Bass Tabs", "Bass":
		return 2
	case "Ukulele Chords", "Ukulele":
		return 3
	case "Drum Tabs", "Drums":
		return 4
	case "Guitar Pro", "MusicXML", "alphaTex":
		return 5
	}
	return 6
}

// versionKey folds a title more loosely than normTitle, only for telling
// whether two entries are versions of the same song: apostrophes vanish
// ("There's" = "Theres"), filler words don't count ("An" = "And", a leading
// "The"), and spacing is ignored ("Weird Fishes/Arpeggi" = "Weird Fishes
// Arpeggi"). Mirrors versionKey in web/src/lib/artists.ts.
func versionKey(t string) string {
	vkMemo.RLock()
	k, ok := vkMemo.m[t]
	vkMemo.RUnlock()
	if ok {
		return k
	}
	k = versionKeyOf(t)
	vkMemo.Lock()
	if len(vkMemo.m) >= 200000 {
		vkMemo.m = map[string]string{}
	}
	vkMemo.m[t] = k
	vkMemo.Unlock()
	return k
}

// vkMemo remembers versionKey's answers: the feed, home screen and
// recommendations fold the same titles over and over.
var vkMemo = struct {
	sync.RWMutex
	m map[string]string
}{m: map[string]string{}}

func versionKeyOf(t string) string {
	t = strings.NewReplacer("'", "", "’", "", "`", "").Replace(t)
	var b strings.Builder
	for _, w := range strings.Fields(normTitle(t)) {
		switch w {
		case "a", "an", "and", "n", "the", "of":
			continue
		}
		b.WriteString(w)
	}
	if b.Len() == 0 {
		return strings.ReplaceAll(normTitle(t), " ", "")
	}
	return b.String()
}

// groupVersions puts versions of the same song together: those sharing a UG
// song id, or a versionKey (UG sometimes files one song under two ids, often
// with a typo in one title), merged transitively. Callers pass one artist's
// songs. Mirrors groupVersions in web/src/lib/artists.ts.
func groupVersions(songs []Song) []SongGroup {
	parent := make([]int, len(songs))
	for i := range parent {
		parent[i] = i
	}
	var find func(int) int
	find = func(i int) int {
		for parent[i] != i {
			parent[i] = parent[parent[i]]
			i = parent[i]
		}
		return i
	}
	first := map[string]int{}
	link := func(key string, i int) {
		if j, ok := first[key]; ok {
			if a, b := find(i), find(j); a != b {
				parent[a] = b
			}
		} else {
			first[key] = i
		}
	}
	for i, s := range songs {
		if s.UGSongID != nil && *s.UGSongID > 0 {
			link("u"+strconv.FormatInt(*s.UGSongID, 10), i)
		}
		link("k"+versionKey(s.Title), i)
	}
	var groups []*SongGroup
	byRoot := map[int]*SongGroup{}
	for i, s := range songs {
		r := find(i)
		g := byRoot[r]
		if g == nil {
			g = &SongGroup{Title: s.Title}
			byRoot[r] = g
			groups = append(groups, g)
		}
		g.Versions = append(g.Versions, s)
		if g.UGSongID == nil && s.UGSongID != nil && *s.UGSongID > 0 {
			g.UGSongID = s.UGSongID
		}
	}
	for _, g := range groups {
		if g.UGSongID != nil {
			g.Key = "u" + strconv.FormatInt(*g.UGSongID, 10)
		} else {
			g.Key = "t" + normTitle(g.Title)
		}
	}
	return sortGroups(groups)
}

// sortGroups orders each group's versions (by instrument, then UG version)
// and the groups by title.
func sortGroups(groups []*SongGroup) []SongGroup {
	out := make([]SongGroup, len(groups))
	for i, g := range groups {
		sort.SliceStable(g.Versions, func(a, b int) bool {
			va, vb := g.Versions[a], g.Versions[b]
			if ra, rb := typeRank(va.Type), typeRank(vb.Type); ra != rb {
				return ra < rb
			}
			if va.Type != vb.Type {
				return va.Type < vb.Type
			}
			x, y := 1<<30, 1<<30 // without a version number: after UG's
			if va.Version != nil {
				x = *va.Version
			}
			if vb.Version != nil {
				y = *vb.Version
			}
			return x < y
		})
		out[i] = *g
	}
	sort.SliceStable(out, func(a, b int) bool {
		return strings.ToLower(out[a].Title) < strings.ToLower(out[b].Title)
	})
	return out
}

// groupByKey groups songs by their stored group key (libgroup.go), as the
// library does; songs without one yet fall back to groupVersions.
func groupByKey(songs []Song) []SongGroup {
	for _, s := range songs {
		if s.GroupKey == "" {
			return groupVersions(songs)
		}
	}
	var groups []*SongGroup
	byKey := map[string]*SongGroup{}
	for _, s := range songs {
		g := byKey[s.GroupKey]
		if g == nil {
			g = &SongGroup{Key: s.GroupKey, Title: s.Title}
			byKey[s.GroupKey] = g
			groups = append(groups, g)
		}
		g.Versions = append(g.Versions, s)
		if g.UGSongID == nil && s.UGSongID != nil && *s.UGSongID > 0 {
			g.UGSongID = s.UGSongID
		}
	}
	return sortGroups(groups)
}

// ---- Reading artists ----

// ListArtists returns the artists of songs the user can see, with counts
// (from the library index: songs are its groups).
func (s *Store) ListArtists(user int64) ([]Artist, error) {
	type count struct{ songs, versions int }
	perArtist := map[int64]*count{}
	err := s.withLibrary(user, func(c *libCache, v *libView) error {
		for _, g := range v.groups {
			aid := g.songs[0].ArtistID
			if aid == 0 {
				continue
			}
			n := perArtist[aid]
			if n == nil {
				n = &count{}
				perArtist[aid] = n
			}
			n.songs++
			n.versions += len(g.songs)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	out := []Artist{}
	if len(perArtist) == 0 {
		return out, nil
	}
	ids := make([]string, 0, len(perArtist))
	for id := range perArtist {
		ids = append(ids, strconv.FormatInt(id, 10))
	}
	rows, err := s.db.Query(`SELECT ` + artistCols + ` FROM artists a WHERE a.id IN (` + strings.Join(ids, ",") + `)
		ORDER BY a.name COLLATE NOCASE`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		a, err := scanArtist(rows)
		if err != nil {
			return nil, err
		}
		a.VersionCount = perArtist[a.ID].versions
		a.SongCount = perArtist[a.ID].songs
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) getArtist(id int64) (Artist, error) {
	return scanArtist(s.db.QueryRow(`SELECT `+artistCols+` FROM artists a WHERE a.id = ?`, id))
}

// ArtistPage is which of an artist's songs to return: a page of groups
// (Limit 0 = all), optionally only titles matching Q.
type ArtistPage struct {
	Limit, Offset int
	Q             string
}

// GetArtist returns an artist with the user's songs by them, grouped by
// song, and the user's failed imports for them. ErrNotFound unless the user
// has something there.
func (s *Store) GetArtist(user, id int64) (ArtistDetail, error) {
	return s.GetArtistPage(user, id, ArtistPage{})
}

// GetArtistPage is GetArtist with a page of its songs (GroupsTotal says how
// many there are).
func (s *Store) GetArtistPage(user, id int64, pg ArtistPage) (ArtistDetail, error) {
	if _, err := s.FixGroups(); err != nil {
		return ArtistDetail{}, err
	}
	a, err := s.getArtist(id)
	if err != nil {
		return ArtistDetail{}, err
	}
	rows, err := s.db.Query(songSelect+songFrom+` WHERE s.artist_id = @id AND `+songVisible+` ORDER BY s.title COLLATE NOCASE`,
		sql.Named("u", user), sql.Named("id", id))
	if err != nil {
		return ArtistDetail{}, err
	}
	songs, err := scanSongs(rows)
	if err != nil {
		return ArtistDetail{}, err
	}
	fails, err := s.importFailures(user, id)
	if err != nil {
		return ArtistDetail{}, err
	}
	if len(songs) == 0 && len(fails) == 0 {
		return ArtistDetail{}, ErrNotFound
	}
	d := ArtistDetail{Artist: a, Groups: groupByKey(songs), Failures: fails}
	if d.Groups == nil {
		d.Groups = []SongGroup{}
	}
	d.VersionCount = len(songs)
	d.SongCount = len(d.Groups)
	if terms := strings.Fields(libFold(pg.Q)); len(terms) > 0 {
		var keep []SongGroup
		for _, g := range d.Groups {
			for _, v := range g.Versions {
				t, ok := libFold(v.Title), true
				for _, w := range terms {
					ok = ok && strings.Contains(t, w)
				}
				if ok {
					keep = append(keep, g)
					break
				}
			}
		}
		d.Groups = append([]SongGroup{}, keep...)
	}
	d.GroupsTotal = len(d.Groups)
	if pg.Offset > 0 || pg.Limit > 0 {
		lo := min(pg.Offset, len(d.Groups))
		hi := len(d.Groups)
		if pg.Limit > 0 {
			hi = min(lo+pg.Limit, hi)
		}
		d.Groups = d.Groups[lo:hi]
	}
	return d, nil
}

func (s *Store) importFailures(user, artistID int64) ([]ImportFailure, error) {
	rows, err := s.db.Query(`SELECT f.ug_id, f.url, f.song, f.type, f.error, f.created_at FROM import_failures f
		WHERE f.owner_id = ? AND f.artist_id = ?
		AND NOT EXISTS (SELECT 1 FROM songs s WHERE s.owner_id = f.owner_id AND s.ug_id = f.ug_id)
		ORDER BY f.song COLLATE NOCASE`, user, artistID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ImportFailure{}
	for rows.Next() {
		var f ImportFailure
		if err := rows.Scan(&f.UGID, &f.URL, &f.Song, &f.Type, &f.Error, &f.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// DismissFailures forgets the user's failed imports for an artist.
func (s *Store) DismissFailures(user, artistID int64) error {
	_, err := s.db.Exec("DELETE FROM import_failures WHERE owner_id = ? AND artist_id = ?", user, artistID)
	return err
}

// ---- Image files ----

func (s *Store) imageDir() string { return filepath.Join(s.dir, "artist-images") }

// ---- HTTP ----

func (a *API) registerArtists(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/artists", a.listArtists)
	mux.HandleFunc("GET /api/artists/{id}", a.getArtistHandler)
	mux.HandleFunc("GET /api/artists/{id}/image", a.artistImage)
	mux.HandleFunc("POST /api/artists/{id}/refresh", a.refreshArtist)
	mux.HandleFunc("DELETE /api/artists/{id}/failures", a.dismissFailures)
	mux.HandleFunc("POST /api/import/batch", a.importBatch)
	mux.HandleFunc("POST /api/import/known", a.knownImports)
}

func (a *API) listArtists(w http.ResponseWriter, r *http.Request) {
	list, err := a.store.ListArtists(uid(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (a *API) getArtistHandler(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	d, err := a.store.GetArtistPage(uid(r), id, ArtistPage{Limit: qInt(q.Get("limit")), Offset: qInt(q.Get("offset")), Q: q.Get("q")})
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}

// artistImage serves the cached artist picture. Its URL changes with the
// picture, so browsers (and the service worker) may keep it for a year.
func (a *API) artistImage(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	art, err := a.store.getArtist(id)
	if err != nil || art.imagePath == "" || filepath.Base(art.imagePath) != art.imagePath {
		writeErr(w, http.StatusNotFound, "no image")
		return
	}
	f, err := os.Open(filepath.Join(a.store.imageDir(), art.imagePath))
	if err != nil {
		writeErr(w, http.StatusNotFound, "no image")
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		a.fail(w, err)
		return
	}
	if v := r.URL.Query().Get("v"); v != "" && v == strings.TrimSuffix(art.imagePath, filepath.Ext(art.imagePath)) {
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "private, max-age=86400")
	}
	w.Header().Set("Content-Type", imageTypes[filepath.Ext(art.imagePath)])
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", st.ModTime(), f)
}

func (a *API) refreshArtist(w http.ResponseWriter, r *http.Request) {
	if !currentUser(r).IsAdmin {
		writeErr(w, http.StatusForbidden, "admins only")
		return
	}
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if _, err := a.store.getArtist(id); err != nil {
		a.fail(w, err)
		return
	}
	if !a.enricher.Enabled() {
		writeErr(w, http.StatusConflict, "artist details are turned off on this server (TABERNACLE_ENRICH=false)")
		return
	}
	if err := a.store.scheduleEnrichNow(id); err != nil {
		a.fail(w, err)
		return
	}
	a.enricher.Kick()
	writeJSON(w, http.StatusAccepted, map[string]bool{"queued": true})
}

func (a *API) dismissFailures(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if err := a.store.DismissFailures(uid(r), id); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
