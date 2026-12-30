package main

// Search across everything a person can see: songs (title, artist, lyrics,
// chords), setlists, artists, bands and their own notes.
//
// Songs come from the FTS5 index song_fts (migration 12, search_text.go).
// Who may see what is decided here, in SQL, with the same rules as the rest
// of the app (songVisible, songViaAnyGroup, setlistVisible): the index
// holds every song on the server, and a match only counts once the song is
// visible to the person searching. Sharing, unsharing and leaving a band
// therefore change results at once, with nothing to re-index.
//
// The query language (parseSearch):
//
//	plain words      all must match (prefix: "wond" finds Wonderwall), in the
//	                 title, artist or lyrics; a chord name ("Cadd9", "F#m")
//	                 also matches the chords
//	"a phrase"       those words in a row
//	-word            leave out songs with it
//	title: artist: lyrics: chords:   one field ("chords:G" or chords:"G D Em C")
//	type:chords|tab|bass|uke|drums   versions of that type
//	key:Am           songs in that key
//	in:mine|shared|band              whose songs
//	is:fav           favourites only
//
// Two or more chord names on their own ("G D Em C") are also searched as a
// progression. Anything else is taken as words: the user's text never
// reaches FTS5 unquoted, so no input is a syntax error.

import (
	"database/sql"
	"errors"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Highlight markers in titles and snippets. The client escapes the text and
// turns these into <mark>; they never occur in indexed text (cleanText).
const (
	markOpen  = "\x01"
	markClose = "\x02"
)

// ---- Parsing ----

type searchTerm struct {
	Text   string // the word or phrase as typed (no quotes)
	Field  string // "", title, artist, lyrics, chords
	Phrase bool
	Neg    bool
}

type searchQuery struct {
	Terms []searchTerm
	Types []string // song types (both spellings)
	Key   string
	In    string // mine, shared, band; "" = everything
	Fav   bool
}

var typeFilters = map[string][]string{
	"chords":  {"Chords"},
	"chord":   {"Chords"},
	"tab":     {"Tabs", "Tab"},
	"tabs":    {"Tabs", "Tab"},
	"guitar":  {"Chords", "Tabs", "Tab"},
	"bass":    {"Bass Tabs", "Bass"},
	"uke":     {"Ukulele Chords", "Ukulele"},
	"ukulele": {"Ukulele Chords", "Ukulele"},
	"drums":   {"Drum Tabs", "Drums"},
	"drum":    {"Drum Tabs", "Drums"},
	// Score files (Guitar Pro, MusicXML, alphaTex).
	"gp":         {"Guitar Pro"},
	"guitarpro":  {"Guitar Pro"},
	"guitar-pro": {"Guitar Pro"},
	"musicxml":   {"MusicXML"},
	"score":      {"Guitar Pro", "MusicXML", "alphaTex"},
	"file":       {"Guitar Pro", "MusicXML", "alphaTex"},
}

// parseSearch reads a query. It never fails: what it can't read as syntax
// it reads as words.
func parseSearch(q string) searchQuery {
	var out searchQuery
	rs := []rune(strings.TrimSpace(q))
	if len(rs) > 300 {
		rs = rs[:300]
	}
	i := 0
	for i < len(rs) {
		if unicode.IsSpace(rs[i]) {
			i++
			continue
		}
		neg := false
		if rs[i] == '-' && i+1 < len(rs) && !unicode.IsSpace(rs[i+1]) && rs[i+1] != '-' {
			neg = true
			i++
		}
		// field: prefix
		field := ""
		j := i
		for j < len(rs) && unicode.IsLetter(rs[j]) {
			j++
		}
		if j < len(rs) && j > i && rs[j] == ':' {
			switch name := strings.ToLower(string(rs[i:j])); name {
			case "title", "artist", "chords", "type", "key", "in", "is":
				field = name
			case "lyrics", "lyric":
				field = "lyrics"
			case "chord":
				field = "chords"
			case "by":
				field = "artist"
			}
			if field != "" {
				i = j + 1
			}
		}
		// value: a quoted phrase or a word
		var val string
		phrase := false
		if i < len(rs) && rs[i] == '"' {
			k := i + 1
			for k < len(rs) && rs[k] != '"' {
				k++
			}
			val, phrase = string(rs[i+1:k]), true
			i = k + 1
		} else {
			k := i
			for k < len(rs) && !unicode.IsSpace(rs[k]) {
				k++
			}
			val = string(rs[i:k])
			i = k
		}
		val = strings.TrimSpace(val)
		if val == "" {
			continue
		}
		switch field {
		case "type":
			out.Types = append(out.Types, typeFilters[strings.ToLower(val)]...)
			if typeFilters[strings.ToLower(val)] == nil {
				out.Types = append(out.Types, "\x00none") // an unknown type matches nothing
			}
			continue
		case "key":
			out.Key = val
			continue
		case "in":
			switch strings.ToLower(val) {
			case "mine", "me", "my", "own":
				out.In = "mine"
			case "shared":
				out.In = "shared"
			case "band", "bands", "group", "groups":
				out.In = "band"
			}
			continue
		case "is":
			if v := strings.ToLower(val); v == "fav" || v == "favorite" || v == "favourite" || v == "starred" {
				out.Fav = true
			}
			continue
		}
		if !hasWordChars(val) {
			continue
		}
		out.Terms = append(out.Terms, searchTerm{Text: val, Field: field, Phrase: phrase, Neg: neg})
	}
	return out
}

func hasWordChars(s string) bool {
	return strings.IndexFunc(s, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) >= 0
}

// wordsOf splits text the way the index's tokenizer does: runs of letters
// and digits.
func wordsOf(s string) []string {
	return strings.FieldsFunc(s, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
}

// chordish: a word that names a chord. Strictly as written ("Am", "G",
// "F#m7"), or lower case when it can't be an ordinary word ("cadd9",
// "f#m", "g7").
func chordish(w string) bool {
	if looksLikeChord(w) {
		return true
	}
	if w == "" || utf8.RuneCountInString(w) > 10 {
		return false
	}
	c := strings.ToUpper(w[:1]) + w[1:]
	return looksLikeChord(c) && strings.ContainsAny(w[1:], "0123456789#/+")
}

// progression: the query is only chord names, two or more of them.
func (q searchQuery) progression() []string {
	var out []string
	for _, t := range q.Terms {
		if t.Neg {
			continue
		}
		if t.Field != "" && t.Field != "chords" {
			return nil
		}
		for _, w := range strings.Fields(t.Text) {
			if !looksLikeChord(w) && !chordish(w) {
				return nil
			}
			out = append(out, w)
		}
	}
	if len(out) < 2 {
		return nil
	}
	return out
}

// plainWords are the words to look for outside songs (setlist names, artist
// names, bands, notes): everything not tied to a song field, not negated.
func (q searchQuery) plainWords() []string {
	var out []string
	for _, t := range q.Terms {
		if !t.Neg && t.Field == "" {
			out = append(out, t.Text)
		}
	}
	return out
}

func (q searchQuery) hasFilters() bool {
	return len(q.Types) > 0 || q.Key != "" || q.In != "" || q.Fav
}

func ftsQuote(s string) string { return `"` + strings.ReplaceAll(s, `"`, `""`) + `"` }

// prefixOK: a prefix search on this word is worth it (the last token has
// two letters or more; a one-letter prefix would match half the index).
func prefixOK(s string) bool {
	ws := wordsOf(s)
	return len(ws) > 0 && utf8.RuneCountInString(ws[len(ws)-1]) >= 2
}

func chordPhrase(words []string) string {
	toks := make([]string, 0, len(words))
	for _, w := range words {
		if w == "" {
			continue
		}
		if !looksLikeChord(w) && chordish(w) {
			w = strings.ToUpper(w[:1]) + w[1:]
		}
		if t := chordToken(w); t != "" {
			toks = append(toks, t)
		}
	}
	if len(toks) == 0 {
		return ""
	}
	return "chords : " + ftsQuote(strings.Join(toks, " "))
}

// termExpr is one term as an FTS5 expression, or "" when it has none.
// meta: only the title and artist columns (the "Songs" section). chordAlt:
// a chord name may also match the chords column (not when the whole query
// is a progression, which must match in order).
func termExpr(t searchTerm, meta, chordAlt bool) string {
	text := ftsQuote(t.Text)
	if !t.Phrase && prefixOK(t.Text) {
		text += "*"
	}
	switch t.Field {
	case "title", "artist":
		return t.Field + " : " + text
	case "lyrics":
		if meta {
			return ""
		}
		return "lyrics : " + text
	case "chords":
		if meta {
			return ""
		}
		return chordPhrase(strings.Fields(t.Text))
	}
	if meta {
		return "{title artist} : " + text
	}
	e := "{title artist lyrics} : " + text
	words := strings.Fields(t.Text)
	allChords := len(words) > 0
	for _, w := range words {
		if !chordish(w) {
			allChords = false
		}
	}
	if allChords && chordAlt {
		if c := chordPhrase(words); c != "" {
			e = "(" + e + ") OR (" + c + ")"
		}
	}
	return e
}

// ftsExpr is the whole query for FTS5 MATCH; "" when there's nothing to
// match (only filters, or only negations). meta restricts it to titles and
// artists, and is "" when a term needs another column.
func (q searchQuery) ftsExpr(meta bool) string {
	var pos, neg []string
	prog := q.progression()
	for _, t := range q.Terms {
		e := termExpr(t, meta, prog == nil || t.Neg)
		if e == "" {
			if meta && !t.Neg {
				return ""
			}
			continue
		}
		if t.Neg {
			neg = append(neg, "("+e+")")
		} else {
			pos = append(pos, "("+e+")")
		}
	}
	if len(pos) == 0 || meta && prog != nil {
		return ""
	}
	expr := strings.Join(pos, " AND ")
	if !meta && prog != nil {
		// Only chord names: it's a progression, matched in order. (Chord
		// names as words in a title are still found by the meta query.)
		if c := chordPhrase(prog); c != "" {
			expr = c
		}
	}
	if len(neg) > 0 {
		expr = "(" + expr + ") NOT (" + strings.Join(neg, " OR ") + ")"
	}
	return expr
}

// chordSeqs are the chord sequences the query looks for, as index tokens,
// longest first (for finding the matched chords in a song).
func (q searchQuery) chordSeqs() [][]string {
	var out [][]string
	add := func(words []string) {
		var seq []string
		for _, w := range words {
			if !looksLikeChord(w) && chordish(w) {
				w = strings.ToUpper(w[:1]) + w[1:]
			}
			if t := chordToken(w); t != "" {
				seq = append(seq, t)
			}
		}
		if len(seq) > 0 {
			out = append(out, seq)
		}
	}
	if p := q.progression(); p != nil {
		add(p)
	}
	for _, t := range q.Terms {
		if t.Neg {
			continue
		}
		words := strings.Fields(t.Text)
		switch {
		case t.Field == "chords":
			add(words)
		case t.Field == "":
			all := len(words) > 0
			for _, w := range words {
				all = all && chordish(w)
			}
			if all {
				add(words)
			}
		}
	}
	sort.SliceStable(out, func(a, b int) bool { return len(out[a]) > len(out[b]) })
	return out
}

// ---- Results ----

// SearchSongGroup is one song (its matching versions) in the results.
type SearchSongGroup struct {
	Key      string `json:"key"`
	Title    string `json:"title"`
	Artist   string `json:"artist"`
	ArtistID *int64 `json:"artist_id"`
	// The version to open, and the source line of the match in it (lyrics
	// and chord matches), for the reader to scroll to.
	Open int64 `json:"open"`
	Line *int  `json:"line,omitempty"`
	// Title and artist with the matched words between \x01 and \x02, and
	// for lyrics and chord matches the matched line, marked the same way.
	TitleHL  string  `json:"title_hl"`
	ArtistHL string  `json:"artist_hl"`
	Snippet  string  `json:"snippet,omitempty"`
	Versions []Song  `json:"versions"`
	Score    float64 `json:"score"`
}

type SearchSetlist struct {
	ID        int64      `json:"id"`
	Name      string     `json:"name"`
	NameHL    string     `json:"name_hl"`
	SongCount int        `json:"song_count"`
	Owner     Person     `json:"owner"`
	Access    string     `json:"access"`
	ViaGroups []GroupRef `json:"via_groups,omitempty"`
	// Matched through a song in it rather than its name: that song's title.
	Contains string `json:"contains,omitempty"`
}

type SearchArtist struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	NameHL    string `json:"name_hl"`
	ImageURL  string `json:"image_url"`
	SongCount int    `json:"song_count"`
}

type SearchBand struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	NameHL      string `json:"name_hl"`
	Emoji       string `json:"emoji"`
	Color       string `json:"color"`
	MemberCount int    `json:"member_count"`
}

type SearchNote struct {
	SongID  int64  `json:"song_id"`
	Title   string `json:"title"`
	Artist  string `json:"artist"`
	Snippet string `json:"snippet"`
}

type SearchResult struct {
	Query    string            `json:"query"`
	Songs    []SearchSongGroup `json:"songs"`
	Lyrics   []SearchSongGroup `json:"lyrics"`
	Chords   []SearchSongGroup `json:"chords"`
	Setlists []SearchSetlist   `json:"setlists"`
	Artists  []SearchArtist    `json:"artists"`
	Bands    []SearchBand      `json:"bands"`
	Notes    []SearchNote      `json:"notes"`
	// Nothing matched as typed: Songs holds close matches instead, and
	// Suggestion the query they suggest ("" if none).
	Fuzzy      bool    `json:"fuzzy"`
	Suggestion string  `json:"suggestion,omitempty"`
	TookMS     float64 `json:"took_ms"`
}

type SearchOptions struct {
	Q        string
	Limit    int    // song groups per section (default 8, at most 50)
	Scope    string // all (default), mine, shared, band; in: in the query wins
	ArtistID int64  // only this artist's songs, and nothing but songs
}

// candidate is a matching song version, before grouping.
type candidate struct {
	song  Song
	score float64
	meta  bool // matched on title/artist alone
}

const searchCandidates = 240

// bigMatch: above this many matching songs (a word in nearly every song),
// ranking them all costs more than it's worth (bm25 reads each one's column
// sizes): only the title/artist matches are ranked, and lyric matches come
// newest first (see commonCandidates).
const bigMatch = 3000

// Search runs a query for user. Only what user may see is ever returned.
func (s *Store) Search(user int64, o SearchOptions) (SearchResult, error) {
	start := time.Now()
	res := SearchResult{Query: o.Q, Songs: []SearchSongGroup{}, Lyrics: []SearchSongGroup{}, Chords: []SearchSongGroup{},
		Setlists: []SearchSetlist{}, Artists: []SearchArtist{}, Bands: []SearchBand{}, Notes: []SearchNote{}}
	if o.Limit <= 0 {
		o.Limit = 8
	}
	o.Limit = min(o.Limit, 50)
	q := parseSearch(o.Q)
	if q.In == "" {
		switch o.Scope {
		case "mine", "shared", "band":
			q.In = o.Scope
		case "groups", "bands":
			q.In = "band"
		}
	}
	where, args := songFilters(user, q, o.ArtistID)
	words := q.plainWords()
	marks := markWords(q)

	expr := q.ftsExpr(false)
	switch {
	case expr != "":
		cands, err := s.candidates(expr, q.ftsExpr(true), where, args)
		if err != nil {
			return res, err
		}
		if len(cands) > 0 {
			boostTitles(q, cands)
			if err := s.buildSongSections(user, q, cands, marks, o.Limit, &res); err != nil {
				return res, err
			}
		}
	case len(q.Terms) == 0 && q.hasFilters():
		// Only filters ("type:bass in:band"): those songs, by title.
		if err := s.filteredSongs(user, where, args, marks, o.Limit, &res); err != nil {
			return res, err
		}
	}

	if o.ArtistID == 0 && len(words) > 0 {
		var err error
		if res.Setlists, err = s.searchSetlists(user, words, marks, res.Songs); err != nil {
			return res, err
		}
		if res.Artists, err = s.searchArtists(user, words, marks); err != nil {
			return res, err
		}
		if res.Bands, err = s.searchBands(user, words, marks); err != nil {
			return res, err
		}
		if res.Notes, err = s.searchNotes(user, words, marks); err != nil {
			return res, err
		}
	}

	if len(res.Songs)+len(res.Lyrics)+len(res.Chords) == 0 && len(q.Terms) > 0 {
		if err := s.fuzzySongs(user, q, where, args, o.Limit, &res); err != nil {
			return res, err
		}
	}
	// Lists are never null in the JSON.
	for _, sec := range []*[]SearchSongGroup{&res.Songs, &res.Lyrics, &res.Chords} {
		if *sec == nil {
			*sec = []SearchSongGroup{}
		}
	}
	res.TookMS = math.Round(float64(time.Since(start).Microseconds())/10) / 100
	return res, nil
}

// songFilters is the WHERE clause (on songs s, prefs p) for who may see a
// song and the query's filters.
func songFilters(user int64, q searchQuery, artistID int64) (string, []any) {
	args := []any{sql.Named("u", user)}
	var where []string
	switch q.In {
	case "mine":
		where = append(where, "s.owner_id = @u")
	case "shared":
		where = append(where, "EXISTS (SELECT 1 FROM song_shares x WHERE x.song_id = s.id AND x.user_id = @u)")
	case "band":
		where = append(where, "s.owner_id != @u AND "+songViaAnyGroup)
	default:
		where = append(where, songVisible)
	}
	if len(q.Types) > 0 {
		var ph []string
		for i, t := range q.Types {
			name := fmt.Sprintf("ty%d", i)
			ph = append(ph, "@"+name)
			args = append(args, sql.Named(name, t))
		}
		where = append(where, "s.type IN ("+strings.Join(ph, ", ")+")")
	}
	if q.Key != "" {
		key := strings.NewReplacer("♯", "#", "♭", "b").Replace(q.Key)
		where = append(where, "s.song_key = @key COLLATE NOCASE")
		args = append(args, sql.Named("key", key))
	}
	if q.Fav {
		where = append(where, "COALESCE(p.favorite, 0) = 1")
	}
	if artistID > 0 {
		where = append(where, "s.artist_id = @aid")
		args = append(args, sql.Named("aid", artistID))
	}
	return strings.Join(where, " AND "), args
}

// candidates picks the strategy: everything ranked, or for a very common
// query, the title/artist matches ranked plus the newest lyric matches.
func (s *Store) candidates(expr, meta, where string, args []any) ([]candidate, error) {
	if strings.HasPrefix(expr, "chords : ") {
		// A progression: an in-order phrase, never in every song. Rank it all.
		return s.searchCandidates(expr, meta, where, args)
	}
	var n int
	err := s.db.QueryRow("SELECT COUNT(*) FROM (SELECT rowid FROM song_fts WHERE song_fts MATCH ? LIMIT ?)", expr, bigMatch+1).Scan(&n)
	if err != nil {
		if isFTSQueryError(err) {
			return nil, nil
		}
		return nil, err
	}
	if n <= bigMatch {
		return s.searchCandidates(expr, meta, where, args)
	}
	var out []candidate
	seen := map[int64]bool{}
	if meta != "" {
		ranked, err := s.searchCandidates(meta, meta, where, args)
		if err != nil {
			return nil, err
		}
		for _, c := range ranked {
			c.meta = true
			seen[c.song.ID] = true
			out = append(out, c)
		}
	}
	newest, err := s.commonCandidates(expr, where, args)
	if err != nil {
		return nil, err
	}
	for _, c := range newest {
		if !seen[c.song.ID] {
			out = append(out, c)
		}
	}
	return out, nil
}

// commonCandidates: the newest visible songs matching expr, without ranking.
// FTS5 hands rows over in rowid order, so this stops as soon as it has enough.
func (s *Store) commonCandidates(expr, where string, args []any) ([]candidate, error) {
	args = append(args, sql.Named("m", expr), sql.Named("lim", searchCandidates))
	rows, err := s.db.Query(`SELECT s.id, s.owner_id, s.title, s.artist, s.type, s.artist_id, s.ug_song_id, s.version,
		COALESCE(p.favorite, 0)
		FROM song_fts f JOIN songs s ON s.id = f.rowid
		LEFT JOIN user_song_prefs p ON p.song_id = s.id AND p.user_id = @u
		WHERE song_fts MATCH @m AND `+where+`
		ORDER BY f.rowid DESC LIMIT @lim`, args...)
	if err != nil {
		if isFTSQueryError(err) {
			return nil, nil
		}
		return nil, err
	}
	defer rows.Close()
	var out []candidate
	for rows.Next() {
		var c candidate
		var fav int
		if err := rows.Scan(&c.song.ID, &c.song.OwnerID, &c.song.Title, &c.song.Artist, &c.song.Type, &c.song.ArtistID,
			&c.song.UGSongID, &c.song.Version, &fav); err != nil {
			return nil, err
		}
		c.song.Favorite = fav != 0
		// Below any ranked match; newer first, a favourite or one's own a little higher.
		c.score = 1e-9 * float64(searchCandidates-len(out)) * (1 + 0.5*float64(fav))
		out = append(out, c)
	}
	return out, rows.Err()
}

// searchCandidates: the best-ranked visible versions matching expr. Rank is
// bm25 with title ≫ artist > chords > lyrics, raised a little for one's own
// songs, favourites and songs opened in the last month.
//
// meta (may be "") is the query on titles and artists alone: matching it
// puts a song in the "Songs" section. It runs once, as an uncorrelated
// subquery (a rowid IN (…) list on song_fts would rerun the MATCH per id).
func (s *Store) searchCandidates(expr, meta, where string, args []any) ([]candidate, error) {
	recent := clock().UTC().AddDate(0, 0, -30).Format(time.RFC3339)
	args = append(args, sql.Named("m", expr), sql.Named("recent", recent), sql.Named("lim", searchCandidates))
	metaCol := "0"
	if meta != "" {
		metaCol = "s.id IN (SELECT rowid FROM song_fts WHERE song_fts MATCH @meta)"
		args = append(args, sql.Named("meta", meta))
	}
	rows, err := s.db.Query(`SELECT s.id, s.owner_id, s.title, s.artist, s.type, s.artist_id, s.ug_song_id, s.version,
		COALESCE(p.favorite, 0),
		-h.r * (1.0 + 0.25 * (s.owner_id = @u) + 0.5 * COALESCE(p.favorite, 0) + 0.3 * COALESCE(p.last_opened_at > @recent, 0)),
		`+metaCol+`
		FROM (SELECT rowid AS id, bm25(song_fts, 10.0, 5.0, 1.0, 2.0) AS r FROM song_fts WHERE song_fts MATCH @m) h
		JOIN songs s ON s.id = h.id
		LEFT JOIN user_song_prefs p ON p.song_id = s.id AND p.user_id = @u
		WHERE `+where+`
		ORDER BY 10 DESC LIMIT @lim`, args...)
	if err != nil {
		if isFTSQueryError(err) {
			return nil, nil // shouldn't happen (everything is quoted), but never a 500
		}
		return nil, err
	}
	defer rows.Close()
	var out []candidate
	for rows.Next() {
		var c candidate
		var fav int
		if err := rows.Scan(&c.song.ID, &c.song.OwnerID, &c.song.Title, &c.song.Artist, &c.song.Type, &c.song.ArtistID,
			&c.song.UGSongID, &c.song.Version, &fav, &c.score, &c.meta); err != nil {
			return nil, err
		}
		c.song.Favorite = fav != 0
		out = append(out, c)
	}
	return out, rows.Err()
}

func isFTSQueryError(err error) bool {
	m := err.Error()
	return strings.Contains(m, "fts5") || strings.Contains(m, "unterminated string") || strings.Contains(m, "malformed MATCH")
}

// boostTitles raises exact and prefix title matches among the "Songs".
func boostTitles(q searchQuery, cands []candidate) {
	text := foldText(strings.Join(q.plainWords(), " "))
	if text == "" {
		return
	}
	for i := range cands {
		c := &cands[i]
		if !c.meta {
			continue
		}
		switch t := foldText(c.song.Title); {
		case t == text:
			c.score *= 3
		case strings.HasPrefix(t, text):
			c.score *= 1.6
		}
	}
}

// groupCandidates puts versions of one song together (groupVersions, artist
// by artist, as the library does), best first.
func groupCandidates(cands []candidate) []SearchSongGroup {
	byArtist := map[string][]Song{}
	var order []string
	score := map[int64]float64{}
	for _, c := range cands {
		k := "n" + strings.ToLower(strings.TrimSpace(c.song.Artist))
		if c.song.ArtistID != nil {
			k = "a" + strconv.FormatInt(*c.song.ArtistID, 10)
		}
		if _, ok := byArtist[k]; !ok {
			order = append(order, k)
		}
		byArtist[k] = append(byArtist[k], c.song)
		score[c.song.ID] = c.score
	}
	var out []SearchSongGroup
	for _, k := range order {
		for _, g := range groupVersions(byArtist[k]) {
			sg := SearchSongGroup{Key: g.Key + "|" + k, Title: g.Title, Versions: g.Versions}
			best := g.Versions[0]
			for _, v := range g.Versions {
				if score[v.ID] > score[best.ID] {
					best = v
				}
			}
			sg.Open, sg.Title, sg.Artist, sg.ArtistID, sg.Score = best.ID, best.Title, best.Artist, best.ArtistID, score[best.ID]
			out = append(out, sg)
		}
	}
	sort.SliceStable(out, func(a, b int) bool { return out[a].Score > out[b].Score })
	return out
}

// buildSongSections splits the candidates into Songs (title/artist matches),
// Lyrics and Chords, groups them, and fills in snippets and full versions.
func (s *Store) buildSongSections(user int64, q searchQuery, cands []candidate, marks []string, limit int, res *SearchResult) error {
	var meta, other []candidate
	for _, c := range cands {
		if c.meta {
			meta = append(meta, c)
		} else {
			other = append(other, c)
		}
	}
	songs := groupCandidates(meta)
	if len(songs) > limit {
		songs = songs[:limit]
	}
	for i := range songs {
		// A title match opens like a library row: the first version (chords
		// before tab, bass…), which the reader then swaps for the person's
		// instrument. Lyric and chord matches open the version that matched.
		songs[i].Open = songs[i].Versions[0].ID
		songs[i].TitleHL = markText(songs[i].Title, marks)
		songs[i].ArtistHL = markText(songs[i].Artist, marks)
	}
	// Lyrics and chord matches: look at the best few groups' text to see
	// which it was, and where.
	rest := groupCandidates(other)
	if len(rest) > 2*limit {
		rest = rest[:2*limit]
	}
	if err := s.placeMatches(q, rest, marks, limit, res); err != nil {
		return err
	}
	res.Songs = songs
	// Full song rows (badges, via-band, owner…) for everything shown.
	return s.fillVersions(user, res)
}

// placeMatches finds the matched lyric line (FTS5 highlight) or chords of
// each group's best version, and files the group under Lyrics or Chords.
func (s *Store) placeMatches(q searchQuery, groups []SearchSongGroup, marks []string, limit int, res *SearchResult) error {
	if len(groups) == 0 {
		return nil
	}
	ids := make([]string, len(groups))
	for i, g := range groups {
		ids[i] = strconv.FormatInt(g.Open, 10)
	}
	type text struct {
		lyrics          string
		content, format string
	}
	texts := map[int64]text{}
	// FTS5 runs the MATCH once per id in a rowid IN (…) list: cheap for
	// whole words, but a prefix term (word*) is gathered from the index
	// anew each time. Then "+f.rowid" checks the ids as rows come instead.
	// Either way, highlights (which read the text back through the view)
	// are only worked out for these rows.
	expr := q.ftsExpr(false)
	rowidTest := "f.rowid"
	if strings.Contains(expr, "*") {
		rowidTest = "+f.rowid"
	}
	rows, err := s.db.Query(`SELECT f.rowid, highlight(song_fts, 2, char(1), char(2)), s.content, s.format
		FROM song_fts f JOIN songs s ON s.id = f.rowid
		WHERE song_fts MATCH ? AND `+rowidTest+` IN (`+strings.Join(ids, ",")+`)`, expr)
	if err != nil {
		if isFTSQueryError(err) {
			return nil
		}
		return err
	}
	for rows.Next() {
		var id int64
		var t text
		if err := rows.Scan(&id, &t.lyrics, &t.content, &t.format); err != nil {
			rows.Close()
			return err
		}
		texts[id] = t
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	seqs := q.chordSeqs()
	for _, g := range groups {
		t, ok := texts[g.Open]
		if !ok {
			continue
		}
		g.TitleHL, g.ArtistHL = markText(g.Title, marks), markText(g.Artist, marks)
		if line, snip := lyricSnippet(t.lyrics); snip != "" {
			if len(res.Lyrics) < limit {
				g.Line, g.Snippet = &line, snip
				res.Lyrics = append(res.Lyrics, g)
			}
			continue
		}
		if line, snip := chordSnippet(songChordList(t.content, t.format), seqs); snip != "" && len(res.Chords) < limit {
			g.Line, g.Snippet = &line, snip
			res.Chords = append(res.Chords, g)
		}
	}
	return nil
}

// lyricSnippet is the best marked line of highlighted lyrics (the one with
// the most distinct matched words; the first of those), as its source line
// number and its text trimmed around the match.
func lyricSnippet(hl string) (int, string) {
	open := false // a phrase marked across a line break
	bestLine, best, bestN := 0, "", 0
	for i, l := range strings.Split(hl, "\n") {
		startOpen := open
		if o, c := strings.LastIndex(l, markOpen), strings.LastIndex(l, markClose); o > c {
			open = true
		} else if c > o {
			open = false
		}
		if !strings.Contains(l, markOpen) && !startOpen {
			continue
		}
		if startOpen {
			l = markOpen + l
		}
		if strings.Count(l, markOpen) > strings.Count(l, markClose) {
			l += markClose
		}
		if n := distinctMarks(l); n > bestN {
			bestLine, best, bestN = i, l, n
		}
	}
	if bestN == 0 {
		return 0, ""
	}
	return bestLine, clipAround(strings.TrimSpace(best), 120)
}

// distinctMarks counts the different words marked in a line.
func distinctMarks(l string) int {
	seen := map[string]bool{}
	for _, part := range strings.Split(l, markOpen)[1:] {
		if end := strings.Index(part, markClose); end >= 0 {
			seen[foldText(part[:end])] = true
		}
	}
	return len(seen)
}

// clipAround shortens a marked line to about n runes, keeping the first match in view.
func clipAround(l string, n int) string {
	rs := []rune(l)
	if len(rs) <= n {
		return l
	}
	at := 0
	for i, r := range rs {
		if string(r) == markOpen {
			at = i
			break
		}
	}
	from := max(0, at-n/3)
	to := min(len(rs), from+n)
	from = max(0, to-n)
	// Don't cut a marked word in half: move to a space.
	for from > 0 && from < at && !unicode.IsSpace(rs[from-1]) {
		from++
	}
	out := string(rs[from:to])
	if strings.Count(out, markOpen) > strings.Count(out, markClose) {
		out += markClose
	}
	if c, o := strings.Index(out, markClose), strings.Index(out, markOpen); c >= 0 && (o < 0 || c < o) {
		out = markOpen + out
	}
	if from > 0 {
		out = "…" + out
	}
	if to < len(rs) {
		out += "…"
	}
	return out
}

// chordSnippet finds the first place in the song's chords where one of the
// sequences appears; returns its line and the chords around it, matched
// ones marked.
func chordSnippet(list []chordAt, seqs [][]string) (int, string) {
	toks := make([]string, len(list))
	for i, c := range list {
		toks[i] = chordToken(c.Name)
	}
	for _, seq := range seqs {
		for i := 0; i+len(seq) <= len(toks); i++ {
			ok := true
			for j, t := range seq {
				if toks[i+j] != t {
					ok = false
					break
				}
			}
			if !ok {
				continue
			}
			from, to := max(0, i-2), min(len(list), i+len(seq)+3)
			var b strings.Builder
			if from > 0 {
				b.WriteString("… ")
			}
			for k := from; k < to; k++ {
				if k > from {
					b.WriteByte(' ')
				}
				if k == i {
					b.WriteString(markOpen)
				}
				b.WriteString(cleanText(list[k].Name))
				if k == i+len(seq)-1 {
					b.WriteString(markClose)
				}
			}
			if to < len(list) {
				b.WriteString(" …")
			}
			return list[i].Line, b.String()
		}
	}
	return 0, ""
}

// fillVersions replaces the skeleton versions of every shown group with the
// person's full song rows (in the same order).
func (s *Store) fillVersions(user int64, res *SearchResult) error {
	var ids []string
	for _, sec := range [][]SearchSongGroup{res.Songs, res.Lyrics, res.Chords} {
		for _, g := range sec {
			for _, v := range g.Versions {
				ids = append(ids, strconv.FormatInt(v.ID, 10))
			}
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := s.db.Query(songSelect+songFrom+" WHERE s.id IN ("+strings.Join(ids, ",")+") AND "+songVisible, sql.Named("u", user))
	if err != nil {
		return err
	}
	list, err := scanSongs(rows)
	if err != nil {
		return err
	}
	full := map[int64]Song{}
	for _, song := range list {
		full[song.ID] = song
	}
	for _, sec := range []*[]SearchSongGroup{&res.Songs, &res.Lyrics, &res.Chords} {
		for i := range *sec {
			g := &(*sec)[i]
			vs := g.Versions[:0:0]
			for _, v := range g.Versions {
				if f, ok := full[v.ID]; ok {
					vs = append(vs, f)
				}
			}
			g.Versions = vs
		}
		// A song that stopped being visible between the two queries goes.
		kept := (*sec)[:0]
		for _, g := range *sec {
			if len(g.Versions) > 0 {
				kept = append(kept, g)
			}
		}
		*sec = kept
	}
	return nil
}

// filteredSongs: a query of filters only lists those songs by title.
func (s *Store) filteredSongs(user int64, where string, args []any, marks []string, limit int, res *SearchResult) error {
	rows, err := s.db.Query(`SELECT s.id, s.owner_id, s.title, s.artist, s.type, s.artist_id, s.ug_song_id, s.version
		FROM songs s LEFT JOIN user_song_prefs p ON p.song_id = s.id AND p.user_id = @u
		WHERE `+where+` ORDER BY s.title COLLATE NOCASE LIMIT `+strconv.Itoa(searchCandidates), args...)
	if err != nil {
		return err
	}
	var cands []candidate
	for rows.Next() {
		var c candidate
		if err := rows.Scan(&c.song.ID, &c.song.OwnerID, &c.song.Title, &c.song.Artist, &c.song.Type, &c.song.ArtistID,
			&c.song.UGSongID, &c.song.Version); err != nil {
			rows.Close()
			return err
		}
		c.score = float64(searchCandidates - len(cands))
		cands = append(cands, c)
	}
	rows.Close()
	groups := groupCandidates(cands)
	if len(groups) > limit {
		groups = groups[:limit]
	}
	for i := range groups {
		groups[i].TitleHL, groups[i].ArtistHL = groups[i].Title, groups[i].Artist
	}
	res.Songs = groups
	return s.fillVersions(user, res)
}

// ---- Everything else: setlists, artists, bands, notes ----

func likeEscape(s string) string {
	return "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s) + "%"
}

// likeAll: every word appears in col (case-insensitive for ASCII).
func likeAll(col string, words []string, args *[]any) string {
	var parts []string
	for i, w := range words {
		name := fmt.Sprintf("w%d", i)
		parts = append(parts, col+" LIKE @"+name+` ESCAPE '\'`)
		*args = append(*args, sql.Named(name, likeEscape(w)))
	}
	return "(" + strings.Join(parts, " AND ") + ")"
}

func (s *Store) searchSetlists(user int64, words, marks []string, songs []SearchSongGroup) ([]SearchSetlist, error) {
	args := []any{sql.Named("u", user)}
	cond := likeAll("l.name", words, &args)
	// Setlists with one of the top matching songs in them count too.
	var songIDs []string
	title := map[int64]string{}
	for i, g := range songs {
		if i >= 5 {
			break
		}
		for _, v := range g.Versions {
			songIDs = append(songIDs, strconv.FormatInt(v.ID, 10))
			title[v.ID] = v.Title
		}
	}
	contains := "NULL"
	if len(songIDs) > 0 {
		in := strings.Join(songIDs, ",")
		contains = `(SELECT ls.song_id FROM setlist_songs ls WHERE ls.setlist_id = l.id AND ls.song_id IN (` + in + `) ORDER BY ls.position LIMIT 1)`
		cond = "(" + cond + " OR " + contains + " IS NOT NULL)"
	}
	rows, err := s.db.Query(`SELECT l.id, l.name, o.id, o.username, o.display_name,
		CASE WHEN l.owner_id = @u THEN 'owner' ELSE 'view' END,
		(SELECT COUNT(*) FROM setlist_songs ls JOIN songs s ON s.id = ls.song_id WHERE ls.setlist_id = l.id AND `+songInSetlistOK+`),
		CASE WHEN l.owner_id = @u THEN '' ELSE
			(SELECT json_group_array(json_object('id', g.id, 'name', g.name, 'emoji', g.emoji, 'color', g.color))
			FROM setlist_group_shares gx JOIN group_members gxm ON gxm.group_id = gx.group_id JOIN groups g ON g.id = gx.group_id
			WHERE gx.setlist_id = l.id AND gxm.user_id = @u) END,
		`+contains+`
		FROM setlists l JOIN users o ON o.id = l.owner_id
		WHERE `+cond+` AND `+setlistVisible+`
		ORDER BY l.owner_id != @u, l.updated_at DESC LIMIT 5`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SearchSetlist{}
	for rows.Next() {
		var l SearchSetlist
		var via sql.NullString
		var song sql.NullInt64
		if err := rows.Scan(&l.ID, &l.Name, &l.Owner.ID, &l.Owner.Username, &l.Owner.DisplayName, &l.Access, &l.SongCount, &via, &song); err != nil {
			return nil, err
		}
		l.ViaGroups = parseGroupRefs(via.String)
		l.NameHL = markText(l.Name, marks)
		if song.Valid && !strings.Contains(l.NameHL, markOpen) {
			l.Contains = title[song.Int64]
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

func (s *Store) searchArtists(user int64, words, marks []string) ([]SearchArtist, error) {
	args := []any{sql.Named("u", user)}
	rows, err := s.db.Query(`SELECT a.id, a.name, a.image_path, COUNT(*)
		FROM artists a JOIN songs s ON s.artist_id = a.id
		WHERE `+likeAll("a.name", words, &args)+` AND `+songVisible+`
		GROUP BY a.id ORDER BY COUNT(*) DESC, a.name COLLATE NOCASE LIMIT 5`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SearchArtist{}
	for rows.Next() {
		var a SearchArtist
		var img string
		if err := rows.Scan(&a.ID, &a.Name, &img, &a.SongCount); err != nil {
			return nil, err
		}
		if img != "" {
			a.ImageURL = artistImageURL(a.ID, img)
		}
		a.NameHL = markText(a.Name, marks)
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) searchBands(user int64, words, marks []string) ([]SearchBand, error) {
	args := []any{sql.Named("u", user)}
	rows, err := s.db.Query(`SELECT g.id, g.name, g.emoji, g.color, (SELECT COUNT(*) FROM group_members c WHERE c.group_id = g.id)
		FROM groups g JOIN group_members me ON me.group_id = g.id AND me.user_id = @u
		WHERE `+likeAll("g.name", words, &args)+` ORDER BY g.name COLLATE NOCASE LIMIT 5`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SearchBand{}
	for rows.Next() {
		var b SearchBand
		if err := rows.Scan(&b.ID, &b.Name, &b.Emoji, &b.Color, &b.MemberCount); err != nil {
			return nil, err
		}
		b.NameHL = markText(b.Name, marks)
		out = append(out, b)
	}
	return out, rows.Err()
}

// searchNotes: the person's own notes on songs they can still see.
func (s *Store) searchNotes(user int64, words, marks []string) ([]SearchNote, error) {
	args := []any{sql.Named("u", user)}
	rows, err := s.db.Query(`SELECT s.id, s.title, s.artist, p.notes
		FROM user_song_prefs p JOIN songs s ON s.id = p.song_id
		WHERE p.user_id = @u AND p.notes != '' AND `+likeAll("p.notes", words, &args)+` AND `+songVisible+`
		ORDER BY p.last_opened_at IS NULL, p.last_opened_at DESC LIMIT 5`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SearchNote{}
	for rows.Next() {
		var n SearchNote
		var notes string
		if err := rows.Scan(&n.SongID, &n.Title, &n.Artist, &notes); err != nil {
			return nil, err
		}
		n.Snippet = noteSnippet(notes, marks)
		out = append(out, n)
	}
	return out, rows.Err()
}

// noteSnippet: the first line of the note with a match, marked.
func noteSnippet(notes string, marks []string) string {
	lines := strings.Split(cleanTextKeepLines(notes), "\n")
	for _, l := range lines {
		if m := markText(l, marks); strings.Contains(m, markOpen) {
			return clipAround(strings.TrimSpace(m), 120)
		}
	}
	return clipAround(strings.TrimSpace(lines[0]), 120)
}

func cleanTextKeepLines(s string) string {
	parts := strings.Split(s, "\n")
	for i, p := range parts {
		parts[i] = cleanText(p)
	}
	return strings.Join(parts, "\n")
}

// ---- Marking matched words (titles, names, notes) ----

// markWords are the query's words to mark in titles and names.
func markWords(q searchQuery) []string {
	if q.progression() != nil {
		// "G D Em C" is chords: don't light up the D of "Down" in a title.
		return nil
	}
	var out []string
	for _, t := range q.Terms {
		if t.Neg || t.Field == "lyrics" || t.Field == "chords" {
			continue
		}
		for _, w := range wordsOf(t.Text) {
			out = append(out, foldText(w))
		}
	}
	return out
}

// markText marks the words of text that start with one of the (folded)
// words.
func markText(text string, words []string) string {
	text = cleanText(text)
	if len(words) == 0 {
		return text
	}
	var b strings.Builder
	rs := []rune(text)
	for i := 0; i < len(rs); {
		if !unicode.IsLetter(rs[i]) && !unicode.IsDigit(rs[i]) {
			b.WriteRune(rs[i])
			i++
			continue
		}
		j := i
		for j < len(rs) && (unicode.IsLetter(rs[j]) || unicode.IsDigit(rs[j])) {
			j++
		}
		word := string(rs[i:j])
		f := foldText(word)
		hit := 0
		for _, w := range words {
			if w != "" && strings.HasPrefix(f, w) {
				hit = max(hit, utf8.RuneCountInString(w))
			}
		}
		if hit > 0 {
			// Mark the matched prefix only ("Wond|erwall"), in the word's own spelling.
			n := min(hit, j-i)
			b.WriteString(markOpen + string(rs[i:i+n]) + markClose + string(rs[i+n:j]))
		} else {
			b.WriteString(word)
		}
		i = j
	}
	return b.String()
}

// foldText: lower case without accents, like the index's tokenizer.
func foldText(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if f, ok := foldMap[r]; ok {
			b.WriteRune(f)
		} else {
			b.WriteRune(r)
		}
	}
	return strings.TrimSpace(b.String())
}

var foldMap = func() map[rune]rune {
	m := map[rune]rune{}
	for base, list := range map[rune]string{
		'a': "àáâãäåāăą", 'c': "çćĉċč", 'd': "ďđ", 'e': "èéêëēĕėęě", 'g': "ĝğġģ", 'h': "ĥħ",
		'i': "ìíîïĩīĭįı", 'j': "ĵ", 'k': "ķ", 'l': "ĺļľŀł", 'n': "ñńņňŉ", 'o': "òóôõöøōŏő",
		'r': "ŕŗř", 's': "śŝşšș", 't': "ţťŧț", 'u': "ùúûüũūŭůűų", 'w': "ŵ", 'y': "ýÿŷ", 'z': "źżž",
	} {
		for _, r := range list {
			m[r] = base
		}
	}
	return m
}()

// ---- Typo-tolerant fallback ----

// fuzzySongs runs when nothing matched: titles and artists that share
// trigrams with the query words (song_tri), kept only when every word is
// within a small edit distance of a word there. Bounded: at most a few
// hundred candidates are looked at.
func (s *Store) fuzzySongs(user int64, q searchQuery, where string, args []any, limit int, res *SearchResult) error {
	var qwords []string
	for _, t := range q.Terms {
		if t.Neg || t.Field == "lyrics" || t.Field == "chords" {
			continue
		}
		for _, w := range wordsOf(t.Text) {
			qwords = append(qwords, foldText(w))
		}
	}
	seen := map[string]bool{}
	var grams []string
	for _, w := range qwords {
		rs := []rune(w)
		for i := 0; i+3 <= len(rs) && len(grams) < 40; i++ {
			g := string(rs[i : i+3])
			if !seen[g] {
				seen[g] = true
				grams = append(grams, ftsQuote(g))
			}
		}
	}
	if len(grams) == 0 {
		return nil
	}
	args = append(args, sql.Named("m", strings.Join(grams, " OR ")))
	rows, err := s.db.Query(`SELECT s.id, s.owner_id, s.title, s.artist, s.type, s.artist_id, s.ug_song_id, s.version
		FROM (SELECT rowid AS id, rank AS r FROM song_tri WHERE song_tri MATCH @m) h
		JOIN songs s ON s.id = h.id
		LEFT JOIN user_song_prefs p ON p.song_id = s.id AND p.user_id = @u
		WHERE `+where+` ORDER BY h.r LIMIT 300`, args...)
	if err != nil {
		if isFTSQueryError(err) {
			return nil
		}
		return err
	}
	var cands []candidate
	bestScore, suggestion := 0.0, ""
	for rows.Next() {
		var c candidate
		if err := rows.Scan(&c.song.ID, &c.song.OwnerID, &c.song.Title, &c.song.Artist, &c.song.Type, &c.song.ArtistID,
			&c.song.UGSongID, &c.song.Version); err != nil {
			rows.Close()
			return err
		}
		cw := wordsOf(foldText(c.song.Title + " " + c.song.Artist))
		total, ok := 0.0, true
		fixed := make([]string, len(qwords))
		for i, w := range qwords {
			sim, word := bestWord(w, cw)
			if sim < fuzzyMin(w) {
				ok = false
				break
			}
			total += sim
			fixed[i] = word
		}
		if !ok {
			continue
		}
		c.score = total / float64(len(qwords))
		if c.score > bestScore {
			bestScore, suggestion = c.score, strings.Join(fixed, " ")
		}
		cands = append(cands, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if len(cands) == 0 {
		return nil
	}
	groups := groupCandidates(cands)
	if len(groups) > limit {
		groups = groups[:limit]
	}
	marks := strings.Fields(suggestion)
	for i := range groups {
		groups[i].TitleHL = markText(groups[i].Title, marks)
		groups[i].ArtistHL = markText(groups[i].Artist, marks)
	}
	res.Songs, res.Fuzzy = groups, true
	if suggestion != strings.Join(qwords, " ") {
		res.Suggestion = suggestion
	}
	return s.fillVersions(user, res)
}

// fuzzyMin: how similar a word must be: one typo in a short word, about one
// in four letters in a long one.
func fuzzyMin(w string) float64 {
	n := utf8.RuneCountInString(w)
	switch {
	case n <= 3:
		return 1
	case n <= 5:
		return 1 - 1.0/float64(n) - 0.001
	}
	return 0.72
}

// bestWord: the candidate word most like w (a prefix counts as close), and
// how alike they are (0–1).
func bestWord(w string, words []string) (float64, string) {
	best, word := 0.0, ""
	for _, c := range words {
		var sim float64
		switch {
		case c == w:
			sim = 1
		case utf8.RuneCountInString(w) >= 3 && strings.HasPrefix(c, w):
			sim = 0.95
		default:
			d := editDistance(w, c)
			sim = 1 - float64(d)/float64(max(utf8.RuneCountInString(w), utf8.RuneCountInString(c)))
		}
		if sim > best {
			best, word = sim, c
		}
	}
	return best, word
}

// editDistance: Damerau–Levenshtein (optimal string alignment), so a swapped
// pair of letters is one typo.
func editDistance(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	if len(ra) > 40 || len(rb) > 40 {
		return max(len(ra), len(rb))
	}
	d := make([][]int, len(ra)+1)
	for i := range d {
		d[i] = make([]int, len(rb)+1)
		d[i][0] = i
	}
	for j := range d[0] {
		d[0][j] = j
	}
	for i := 1; i <= len(ra); i++ {
		for j := 1; j <= len(rb); j++ {
			cost := 1
			if ra[i-1] == rb[j-1] {
				cost = 0
			}
			d[i][j] = min(d[i-1][j]+1, d[i][j-1]+1, d[i-1][j-1]+cost)
			if i > 1 && j > 1 && ra[i-1] == rb[j-2] && ra[i-2] == rb[j-1] {
				d[i][j] = min(d[i][j], d[i-2][j-2]+1)
			}
		}
	}
	return d[len(ra)][len(rb)]
}

// ---- HTTP ----

func (a *API) registerSearch(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/search", a.search)
}

func (a *API) search(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	artistID, _ := strconv.ParseInt(q.Get("artist_id"), 10, 64)
	res, err := a.store.Search(uid(r), SearchOptions{Q: q.Get("q"), Limit: limit, Scope: q.Get("scope"), ArtistID: artistID})
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeJSON(w, http.StatusOK, res)
			return
		}
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}
