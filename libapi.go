package main

// The library over HTTP, from the index in libindex.go:
//
//	GET /api/library         one page of song rows (every version of a song is one row)
//	GET /api/library/facets  how many songs each chip would show
//	GET /api/library/sync    the compact index for offline copies, or what changed in it
//
// See docs/architecture.md ("The library at scale") for the shapes.

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/json"
	"hash/fnv"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// LibraryRow is one song in the library: all its versions in the scope.
type LibraryRow struct {
	Group     string           `json:"group"`
	ID        int64            `json:"id"` // the version it opens
	Title     string           `json:"title"`
	Artist    string           `json:"artist"`
	ArtistID  *int64           `json:"artist_id"`
	Type      string           `json:"type"`
	Key       string           `json:"key"`
	Capo      int              `json:"capo"`
	Format    string           `json:"format"`
	Mine      bool             `json:"mine"`
	Owner     *Person          `json:"owner,omitempty"`
	ViaGroups []GroupRef       `json:"via_groups,omitempty"`
	ViaFriend bool             `json:"via_friend,omitempty"`
	Shared    bool             `json:"shared,omitempty"`
	Draft     bool             `json:"draft,omitempty"` // a song idea in the notebook
	Types     []string         `json:"types"`           // every version's type
	Favorite  bool             `json:"favorite"`
	FavIDs    []int64          `json:"fav_ids,omitempty"`
	Added     string           `json:"added"`
	Opened    *string          `json:"opened"`
	Plays     int              `json:"plays,omitempty"`
	Image     string           `json:"image,omitempty"`
	Versions  []LibraryVersion `json:"versions,omitempty"` // with expand=1
}

// LibraryVersion is one version of a row (expand=1).
type LibraryVersion struct {
	ID       int64    `json:"id"`
	Title    string   `json:"title"`
	Type     string   `json:"type"`
	Version  *int     `json:"version"`
	Rating   *float64 `json:"rating"`
	Votes    int      `json:"votes"`
	Mine     bool     `json:"mine"`
	Favorite bool     `json:"favorite"`
}

type LibraryPage struct {
	Rows     []LibraryRow     `json:"rows"`
	Total    int              `json:"total"`    // rows in the whole list
	Versions int              `json:"versions"` // versions in them
	Start    int              `json:"start"`    // index of rows[0]
	Next     string           `json:"next,omitempty"`
	Snap     string           `json:"snap"` // changes when the list was rebuilt (indexes may have moved)
	Sections []LibrarySection `json:"sections,omitempty"`
}

type cursorJSON struct {
	Sort int    `json:"o"`
	N1   int64  `json:"a,omitempty"`
	N2   int64  `json:"b,omitempty"`
	S1   string `json:"c,omitempty"`
	S2   string `json:"d,omitempty"`
	Key  string `json:"k"`
}

func encodeLibCursor(srt int, k libSortKey) string {
	b, _ := json.Marshal(cursorJSON{srt, k.n1, k.n2, k.s1, k.s2, k.key})
	return base64.RawURLEncoding.EncodeToString(b)
}

func decodeLibCursor(s string) (int, libSortKey, bool) {
	b, err := base64.RawURLEncoding.DecodeString(s)
	var c cursorJSON
	if err != nil || json.Unmarshal(b, &c) != nil {
		return 0, libSortKey{}, false
	}
	return c.Sort, libSortKey{c.N1, c.N2, c.S1, c.S2, c.Key}, true
}

func timeOrEmpty(sec int64) string {
	if sec == 0 {
		return ""
	}
	return time.Unix(sec, 0).UTC().Format(time.RFC3339)
}

func optFloat(f float64) *float64 {
	if f != f {
		return nil
	}
	return &f
}

func (c *libCache) row(s *Store, v *libView, r *libRow, expand bool) LibraryRow {
	e := r.open
	out := LibraryRow{Group: r.g.key, ID: e.ID, Title: e.Title, Artist: e.Artist, Type: e.Type, Key: e.Key, Capo: int(e.Capo),
		Format: e.Format, Mine: e.Owner == v.user, Shared: e.Owner == v.user && e.Shared, Draft: e.Draft, Types: make([]string, 0, len(r.vs))}
	if e.ArtistID != 0 {
		id := e.ArtistID
		out.ArtistID = &id
		out.Image = c.artistImage(s, id)
	}
	if !out.Mine {
		p := c.idx.users[e.Owner]
		out.Owner = &p
		for _, g := range v.viaGroups(e) {
			if ref, ok := c.idx.groupRefs[g]; ok {
				out.ViaGroups = append(out.ViaGroups, ref)
			}
		}
		out.ViaFriend = v.viaFriend(e)
	}
	var added, opened int64
	var openedAt string
	for _, x := range r.vs {
		out.Types = append(out.Types, x.Type)
		p := v.prefs[x.ID]
		if p.fav {
			out.Favorite = true
			out.FavIDs = append(out.FavIDs, x.ID)
		}
		if p.opened > opened {
			opened, openedAt = p.opened, p.at
		}
		if x.Created > added {
			added = x.Created
			out.Added = x.CreatedAt
		}
		out.Plays += int(v.plays[x.ID])
		if expand {
			lv := LibraryVersion{ID: x.ID, Title: x.Title, Type: x.Type, Rating: optFloat(x.Rating), Votes: int(x.Votes),
				Mine: x.Owner == v.user, Favorite: p.fav}
			if x.Version != noVersion {
				n := int(x.Version)
				lv.Version = &n
			}
			out.Versions = append(out.Versions, lv)
		}
	}
	if out.Added == "" {
		out.Added = r.vs[0].CreatedAt
	}
	if openedAt != "" {
		out.Opened = &openedAt
	}
	return out
}

// Library is one page of the person's library.
func (s *Store) Library(u int64, q LibraryQuery) (LibraryPage, error) {
	var page LibraryPage
	err := s.withLibrary(u, func(c *libCache, v *libView) error {
		l := c.list(v, q)
		limit := q.Limit
		if limit <= 0 {
			limit = 60
		}
		limit = min(limit, 500)
		start := 0
		switch {
		case q.Cursor != "":
			srt, k, ok := decodeLibCursor(q.Cursor)
			if !ok || srt != l.sort {
				return userError("that page link is out of date: start from the top")
			}
			start = sort.Search(len(l.rows), func(i int) bool { return l.rows[i].k.compare(&k) > 0 })
		case q.Offset > 0:
			start = min(q.Offset, len(l.rows))
		}
		end := min(start+limit, len(l.rows))
		page = LibraryPage{Rows: make([]LibraryRow, 0, end-start), Total: len(l.rows), Versions: l.versions, Start: start,
			Snap: l.id, Sections: l.sections}
		for i := start; i < end; i++ {
			page.Rows = append(page.Rows, c.row(s, v, &l.rows[i], q.Expand))
		}
		if end < len(l.rows) && end > start {
			page.Next = encodeLibCursor(l.sort, l.rows[end-1].k)
		}
		return nil
	})
	return page, err
}

// ---- Facets ----

type LibraryFacet struct {
	ID    string `json:"id"`
	Count int    `json:"count"`
}

// LibraryFacets: songs (rows) per scope chip, and in the person's own
// library per type and instrument. Exact; cached until something they see
// changes.
type LibraryFacets struct {
	Scopes      map[string]int `json:"scopes"`
	Versions    map[string]int `json:"versions"`
	Types       []LibraryFacet `json:"types"`
	Instruments []LibraryFacet `json:"instruments"`
}

var scopeNames = map[int]string{scopeAll: "all", scopeMine: "mine", scopeShared: "shared", scopeGroups: "groups", scopeFriends: "friends"}

func (s *Store) LibraryFacets(u int64) (LibraryFacets, error) {
	var out LibraryFacets
	err := s.withLibrary(u, func(c *libCache, v *libView) error {
		if v.facets != nil {
			out = *v.facets
			return nil
		}
		f := LibraryFacets{Scopes: map[string]int{}, Versions: map[string]int{}, Types: []LibraryFacet{}, Instruments: []LibraryFacet{}}
		types := map[string]int{}
		var parts [4]int
		var versions [5]int
		var seenT []string
		for _, g := range v.groups {
			var in [5]bool
			fav := false
			seenT = seenT[:0]
			var seenP [4]bool
			for _, e := range g.songs {
				if e.Owner == u {
					in[scopeMine], in[scopeAll] = true, true
					versions[scopeMine]++
					versions[scopeAll]++
				} else {
					for sc := range 5 {
						if sc != scopeMine && v.inScope(e, sc) {
							in[sc] = true
							versions[sc]++
						}
					}
				}
				if !fav && len(v.prefs) > 0 {
					fav = v.prefs[e.ID].fav
				}
				if e.Owner == u {
					if e.canon != "" && !slices.Contains(seenT, e.canon) {
						seenT = append(seenT, e.canon)
						types[e.canon]++
					}
					if !seenP[e.part] {
						seenP[e.part] = true
						parts[e.part]++
					}
				}
			}
			for sc := range 5 {
				if in[sc] {
					f.Scopes[scopeNames[sc]]++
				}
			}
			if fav {
				f.Scopes["fav"]++
			}
		}
		for sc, n := range versions {
			f.Versions[scopeNames[sc]] = n
		}
		for t, n := range types {
			f.Types = append(f.Types, LibraryFacet{t, n})
		}
		slices.SortFunc(f.Types, func(a, b LibraryFacet) int { return strings.Compare(a.ID, b.ID) })
		for p, n := range parts {
			if n > 0 {
				f.Instruments = append(f.Instruments, LibraryFacet{partNames[p], n})
			}
		}
		v.facets = &f
		out = f
		return nil
	})
	return out, err
}

// ---- Offline sync ----

// LibrarySyncQuery: what an offline copy has. Since is the rev it was last
// up to date with (0 = nothing), Sig its visibility signature.
type LibrarySyncQuery struct {
	Epoch string
	Since int64
	Sig   string
	After int64 // the next page: ids after this one
	Limit int
	Full  bool // every visible song (a reset, carried on to later pages)
	Vis   bool // every song not my own (visibility changed), likewise
}

// LibrarySync is a page of the compact index. Rows are arrays (see
// compactRow); Gone are ids to drop; IDs, when present, is every visible
// id (delta-encoded, base 36): drop what isn't in it.
type LibrarySync struct {
	Epoch  string            `json:"epoch"`
	Rev    int64             `json:"rev"`
	Full   bool              `json:"full"`
	Vis    bool              `json:"vis"`
	More   bool              `json:"more"`
	After  int64             `json:"after"`
	Total  int               `json:"total"` // visible songs
	Rows   json.RawMessage   `json:"rows"`
	Names  []string          `json:"names"` // artists, by index
	Types  []string          `json:"types"` // types, by index
	Gone   []int64           `json:"gone"`
	IDs    string            `json:"ids,omitempty"`
	Sig    string            `json:"sig"`
	People map[string]Person `json:"people"`
	Groups []GroupRef        `json:"groups"`
}

// Flags in a compact row.
const (
	libFlagFav     = 1
	libFlagFriend  = 2
	libFlagDirect  = 4
	libFlagShared  = 8
	libFlagFile    = 16
	libFlagDraft   = 32
	gidMask        = 1<<40 - 1
	defaultSyncMax = 20000
)

// libGID is a group key as a number (40 bits of FNV-1a): the offline copy
// groups by it.
func libGID(key string) int64 {
	h := fnv.New64a()
	h.Write([]byte(key))
	return int64(h.Sum64() & gidMask)
}

// visibleIDs: every song the person sees, in id order.
func (v *libView) visibleIDs() []*idxSong {
	var out []*idxSong
	for _, g := range v.groups {
		out = append(out, g.songs...)
	}
	slices.SortFunc(out, func(a, b *idxSong) int {
		if a.ID < b.ID {
			return -1
		}
		if a.ID > b.ID {
			return 1
		}
		return 0
	})
	return out
}

func (v *libView) signature(all []*idxSong) string {
	if v.sig != "" {
		return v.sig
	}
	h := fnv.New64a()
	var b []byte
	for _, e := range all {
		b = strconv.AppendInt(b[:0], e.ID, 36)
		for _, g := range v.viaGroups(e) {
			b = append(b, 'g')
			b = strconv.AppendInt(b, g, 36)
		}
		if v.viaFriend(e) {
			b = append(b, 'f')
		}
		if v.sharedDirect[e.ID] {
			b = append(b, 'd')
		}
		b = append(b, ',')
		h.Write(b)
	}
	v.sig = strconv.FormatUint(h.Sum64(), 36)
	return v.sig
}

// compactRow appends one song as a JSON array:
//
//	[id, gid, title, artist, type, rev, created, flags, owner, artist_id,
//	 opened, key, capo, version, rating, votes, [band ids]]
//
// artist and type are indexes into the page's Names and Types; owner is 0
// for my own; times are unix seconds (0 = never); version 0 = none; rating
// -1 = none (with votes). Trailing zeros and blanks are left out.
func compactRow(b []byte, v *libView, e *idxSong, artist, typ int) []byte {
	p := v.prefs[e.ID]
	flags := 0
	if p.fav {
		flags |= libFlagFav
	}
	if v.viaFriend(e) {
		flags |= libFlagFriend
	}
	if v.sharedDirect[e.ID] {
		flags |= libFlagDirect
	}
	if e.Owner == v.user && e.Shared {
		flags |= libFlagShared
	}
	if e.Format == "file" {
		flags |= libFlagFile
	}
	if e.Draft {
		flags |= libFlagDraft
	}
	owner := int64(0)
	if e.Owner != v.user {
		owner = e.Owner
	}
	version := int64(0)
	if e.Version != noVersion {
		version = int64(e.Version)
	}
	var rating any = 0
	if e.Votes > 0 {
		if e.Rating != e.Rating {
			rating = -1
		} else {
			rating = e.Rating
		}
	}
	fields := []any{e.ID, libGID(e.GroupKey), e.Title, artist, typ, max(e.Rev, p.rev), e.Created, flags, owner, e.ArtistID,
		p.opened, e.Key, int64(e.Capo), version, rating, int64(e.Votes), v.viaGroups(e)}
	n := len(fields)
	for n > 1 && isBlank(fields[n-1]) {
		n--
	}
	b = append(b, '[')
	for i, f := range fields[:n] {
		if i > 0 {
			b = append(b, ',')
		}
		switch x := f.(type) {
		case int64:
			b = strconv.AppendInt(b, x, 10)
		case int:
			b = strconv.AppendInt(b, int64(x), 10)
		case float64:
			b = strconv.AppendFloat(b, x, 'g', -1, 64)
		case string:
			b = appendJSONString(b, x)
		case []int64:
			b = append(b, '[')
			for j, g := range x {
				if j > 0 {
					b = append(b, ',')
				}
				b = strconv.AppendInt(b, g, 10)
			}
			b = append(b, ']')
		}
	}
	return append(b, ']')
}

func isBlank(f any) bool {
	switch x := f.(type) {
	case int64:
		return x == 0
	case int:
		return x == 0
	case string:
		return x == ""
	case []int64:
		return len(x) == 0
	}
	return false
}

func appendJSONString(b []byte, s string) []byte {
	const hex = "0123456789abcdef"
	b = append(b, '"')
	for i := 0; i < len(s); {
		c := s[i]
		if c < utf8.RuneSelf {
			switch {
			case c == '"' || c == '\\':
				b = append(b, '\\', c)
			case c < 0x20:
				b = append(b, '\\', 'u', '0', '0', hex[c>>4], hex[c&0xf])
			default:
				b = append(b, c)
			}
			i++
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		if r == utf8.RuneError && size == 1 {
			b = append(b, `\ufffd`...)
		} else {
			b = append(b, s[i:i+size]...)
		}
		i += size
	}
	return append(b, '"')
}

// LibrarySync is a page of the person's compact index: everything (a new
// copy, another epoch after a restore, or one too old for the tombstones
// kept), or what changed since q.Since.
func (s *Store) LibrarySync(u int64, q LibrarySyncQuery) (LibrarySync, error) {
	var out LibrarySync
	err := s.withLibrary(u, func(c *libCache, v *libView) error {
		x := &c.idx
		var floor int64
		if err := s.db.QueryRow("SELECT floor FROM lib_rev WHERE id = 1").Scan(&floor); err != nil {
			return err
		}
		all := v.visibleIDs()
		sig := v.signature(all)
		out = LibrarySync{Epoch: x.epoch, Rev: x.rev, Sig: sig, Gone: []int64{}, Total: len(all), Full: q.Full, Vis: q.Vis,
			People: map[string]Person{}, Groups: []GroupRef{}}
		first := q.After == 0
		if first {
			if q.Epoch != x.epoch || q.Since <= 0 || q.Since > x.rev || q.Since < floor {
				out.Full = true
			} else if q.Sig != sig {
				out.Vis = true
			}
		}
		if first && !out.Full {
			rows, err := s.db.Query("SELECT song_id FROM song_tombstones WHERE rev > ? ORDER BY song_id", q.Since)
			if err != nil {
				return err
			}
			for rows.Next() {
				var id int64
				rows.Scan(&id)
				if e := x.songs[id]; e == nil || !v.visible(e) {
					out.Gone = append(out.Gone, id)
				}
			}
			rows.Close()
		}
		if first && out.Vis {
			var b []byte
			last := int64(0)
			for i, e := range all {
				if i > 0 {
					b = append(b, ',')
				}
				b = strconv.AppendInt(b, e.ID-last, 36)
				last = e.ID
			}
			out.IDs = string(b)
		}
		limit := q.Limit
		if limit <= 0 || limit > 50000 {
			limit = defaultSyncMax
		}
		i := sort.Search(len(all), func(i int) bool { return all[i].ID > q.After })
		buf := bytes.NewBuffer(make([]byte, 0, 1<<16))
		buf.WriteByte('[')
		n := 0
		var row []byte
		owners := map[int64]bool{}
		names, types := map[string]int{}, map[string]int{}
		out.Names, out.Types = []string{}, []string{}
		for ; i < len(all); i++ {
			e := all[i]
			if n == limit {
				out.More = true
				break
			}
			if !(out.Full || (out.Vis && e.Owner != u) || max(e.Rev, v.prefs[e.ID].rev) > q.Since) {
				continue
			}
			if n > 0 {
				buf.WriteByte(',')
			}
			ai, ok := names[e.Artist]
			if !ok {
				ai = len(out.Names)
				names[e.Artist] = ai
				out.Names = append(out.Names, e.Artist)
			}
			ti, ok := types[e.Type]
			if !ok {
				ti = len(out.Types)
				types[e.Type] = ti
				out.Types = append(out.Types, e.Type)
			}
			row = compactRow(row[:0], v, e, ai, ti)
			buf.Write(row)
			out.After = e.ID
			if e.Owner != u {
				owners[e.Owner] = true
			}
			n++
		}
		buf.WriteByte(']')
		out.Rows = buf.Bytes()
		if !out.More {
			out.After = 0
		}
		// Everyone whose songs I see, and my bands, for the labels.
		for o := range v.friendOwners {
			owners[o] = true
		}
		for o := range v.bandOwners {
			owners[o] = true
		}
		for o := range owners {
			if o != u {
				out.People[strconv.FormatInt(o, 10)] = x.users[o]
			}
		}
		gs := map[int64]bool{}
		for _, l := range v.ownerGroups {
			for _, g := range l {
				gs[g] = true
			}
		}
		for _, l := range v.songGroups {
			for _, g := range l {
				gs[g] = true
			}
		}
		for g := range gs {
			if ref, ok := x.groupRefs[g]; ok {
				out.Groups = append(out.Groups, ref)
			}
		}
		slices.SortFunc(out.Groups, func(a, b GroupRef) int { return int(a.ID - b.ID) })
		return nil
	})
	return out, err
}

// newLibraryEpoch: after a restore, offline copies were taken from other
// data and start again.
func (s *Store) newLibraryEpoch() {
	s.db.Exec("UPDATE lib_rev SET epoch = lower(hex(randomblob(8))) WHERE id = 1")
	s.resetLibrary()
}

// pruneTombstones forgets deleted songs older than keep; offline copies
// older than that start again (lib_rev.floor).
func (s *Store) pruneTombstones(keep time.Duration) error {
	cut := clock().Add(-keep).UTC().Format(time.RFC3339)
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var top *int64
	if err := tx.QueryRow("SELECT MAX(rev) FROM song_tombstones WHERE at < ?", cut).Scan(&top); err != nil || top == nil {
		return err
	}
	if _, err := tx.Exec("DELETE FROM song_tombstones WHERE rev <= ?", *top); err != nil {
		return err
	}
	if _, err := tx.Exec("UPDATE lib_rev SET floor = MAX(floor, ?) WHERE id = 1", *top); err != nil {
		return err
	}
	return tx.Commit()
}

// ---- HTTP ----

func (a *API) registerLibraryIndex(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/library", a.library)
	mux.HandleFunc("GET /api/library/facets", a.libraryFacets)
	mux.HandleFunc("GET /api/library/sync", a.librarySync)
}

func qInt(q string) int {
	n, _ := strconv.Atoi(q)
	return n
}

func (a *API) library(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	filter := q.Get("filter")
	lq := LibraryQuery{Scope: q.Get("scope"), Type: q.Get("type"), Instrument: q.Get("instrument"), Q: q.Get("q"),
		Sort: q.Get("sort"), Part: q.Get("part"), Limit: qInt(q.Get("limit")), Cursor: q.Get("cursor"),
		Offset: qInt(q.Get("offset")), Expand: q.Get("expand") == "1",
		Favorite: q.Get("favorite") == "1" || q.Get("favorite") == "true" || filter == "fav"}
	if filter == "fav" && lq.Scope == "" {
		lq.Scope = "all"
	}
	if v := q.Get("artist"); v != "" {
		lq.Artist, _ = strconv.ParseInt(v, 10, 64)
	}
	page, err := a.store.Library(uid(r), lq)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSONGzip(w, r, page)
}

func (a *API) libraryFacets(w http.ResponseWriter, r *http.Request) {
	f, err := a.store.LibraryFacets(uid(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, f)
}

func (a *API) librarySync(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	since, _ := strconv.ParseInt(q.Get("since"), 10, 64)
	after, _ := strconv.ParseInt(q.Get("after"), 10, 64)
	res, err := a.store.LibrarySync(uid(r), LibrarySyncQuery{Epoch: q.Get("epoch"), Since: since, Sig: q.Get("sig"), After: after,
		Limit: qInt(q.Get("limit")), Full: q.Get("full") == "1", Vis: q.Get("vis") == "1"})
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSONGzip(w, r, res)
}

// writeJSONGzip is writeJSON (200), compressed when the client takes gzip
// and it's worth it: a phone on mobile data syncing a big library.
func writeJSONGzip(w http.ResponseWriter, r *http.Request, v any) {
	body, err := json.Marshal(v)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Add("Vary", "Accept-Encoding")
	if len(body) < 4096 || !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Write(append(body, '\n'))
		return
	}
	w.Header().Set("Content-Encoding", "gzip")
	gz, _ := gzip.NewWriterLevel(w, gzip.BestSpeed)
	gz.Write(body)
	gz.Close()
}
