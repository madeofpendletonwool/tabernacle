package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// ---- UG strummings ----
//
// strumFixtureParts is in UG's real shape (see strum.go and
// testdata/ug-strummings-wonderwall.json), with a stringy BPM thrown in.

const strumFixtureParts = `[
 {"part": "Intro", "bpm": 87, "denuminator": 8, "is_triplet": 0,
  "measures": [{"measure": 1}, {"measure": 101}, {"measure": 1}, {"measure": 101}]},
 {"part": "Verse", "bpm": 87, "denuminator": 16, "is_triplet": 0, "measures": []},
 {"part": "Chorus", "bpm": "174", "denuminator": 8, "measures": []}
]`

// Not UG's shape: the BPM walker copes with tempos nested anywhere.
const strumFixtureNested = `[
 {"part": {"name": "Verse"}, "pattern": {"tempo": 0, "meta": {"bpm": 9999}}},
 {"part": "Chorus", "pattern": {"tempo": 120.04}},
 {"part": "Bridge", "pattern": {"tempo": 118}}
]`

func TestBPMFromStrummings(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want float64
	}{
		{"parts, most common wins", strumFixtureParts, 87},
		{"nested, junk ignored, first on a tie", strumFixtureNested, 120},
		{"object wrapper", `{"strummings": [{"bpm": 140}]}`, 140},
		{"too slow and too fast", `[{"bpm": 12}, {"bpm": 400}]`, 0},
		{"empty", `[]`, 0},
		{"null", `null`, 0},
		{"not JSON", `{bpm: 1`, 0},
		{"string", `"120"`, 0},
		{"no bpm keys", `[{"part": "Verse", "measures": [1, 2, 3]}]`, 0},
	}
	for _, c := range cases {
		if got := bpmFromStrummings([]byte(c.raw)); got != c.want {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
	// An explicit tempo field wins over strummings, if sane.
	v := 96.0
	if got := importBPM(&v, json.RawMessage(strumFixtureParts)); got != 96 {
		t.Errorf("explicit: %v", got)
	}
	bad := 3.0
	if got := importBPM(&bad, json.RawMessage(strumFixtureParts)); got != 87 {
		t.Errorf("bad explicit falls back: %v", got)
	}
	if tidyStrummings(json.RawMessage(`"x"`)) != "" || tidyStrummings(json.RawMessage(`[1,`)) != "" {
		t.Error("bad strummings kept")
	}
	if tidyStrummings(json.RawMessage(`[ {"bpm": 1} ]`)) != `[{"bpm":1}]` {
		t.Error("strummings not compacted")
	}
	big := `[` + strings.Repeat(`{"bpm":100},`, maxStrummings/10) + `{"bpm":100}]`
	if tidyStrummings(json.RawMessage(big)) != "" {
		t.Error("oversized strummings kept")
	}
}

func TestImportStoresStrummingsAndUGTempo(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	payload := map[string]any{"format": "ug", "content": "[ch]Em7[/ch]\nToday", "ug_id": 27596, "title": "Wonderwall",
		"artist": "Oasis", "strummings": json.RawMessage(strumFixtureParts)}
	var r struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/songs", payload, &r)
	var s Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", r.ID), nil, &s)
	if s.BPM == nil || *s.BPM != 87 || s.BPMSource != "ug" {
		t.Fatalf("tempo: %v %q", s.BPM, s.BPMSource)
	}
	var stored string
	e.store.db.QueryRow("SELECT strummings FROM songs WHERE id = ?", r.ID).Scan(&stored)
	if !strings.Contains(stored, `"part":"Intro"`) {
		t.Fatalf("strummings not stored: %q", stored)
	}

	// Tapped by hand, then re-imported: the tapped BPM stays.
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", r.ID), map[string]any{"bpm": 90.04, "bpm_source": "tap"}, &s)
	if *s.BPM != 90 || s.BPMSource != "tap" {
		t.Fatalf("tap: %v %q", *s.BPM, s.BPMSource)
	}
	alice.mustDo(200, "POST", "/api/songs", payload, nil)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", r.ID), nil, &s)
	if *s.BPM != 90 || s.BPMSource != "tap" {
		t.Fatalf("re-import replaced a tapped BPM: %v %q", *s.BPM, s.BPMSource)
	}

	// An old bookmarklet (no tempo fields) still imports.
	alice.mustDo(201, "POST", "/api/songs", map[string]any{"format": "ug", "content": "x", "ug_id": 5, "title": "Old"}, &r)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", r.ID), nil, &s)
	if s.BPM != nil || s.BPMSource != "" {
		t.Fatalf("old payload: %+v", s)
	}

	// Batch imports carry them too.
	alice.mustDo(200, "POST", "/api/import/batch", map[string]any{"items": []map[string]any{{
		"format": "ug", "content": "x", "ug_id": 77, "title": "Batch", "artist": "Oasis", "bpm": 101,
		"strummings": json.RawMessage(strumFixtureNested)}}}, nil)
	var bpm float64
	var src string
	e.store.db.QueryRow("SELECT bpm, bpm_source FROM songs WHERE ug_id = 77").Scan(&bpm, &src)
	if bpm != 101 || src != "ug" {
		t.Fatalf("batch: %v %q", bpm, src)
	}
}

func TestTempoPatchRules(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	var s Song
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "Mine", "artist": "Me", "bpm": 100, "time_signature": "6/8", "duration_sec": 200}, &s)
	if s.BPM == nil || *s.BPM != 100 || s.BPMSource != "manual" || s.TimeSignature != "6/8" || s.DurationSec == nil || *s.DurationSec != 200 {
		t.Fatalf("created: %+v", s)
	}
	alice.mustDo(400, "POST", "/api/songs/new", map[string]any{"title": "x", "bpm": 1000}, nil)
	path := fmt.Sprintf("/api/songs/%d", s.ID)
	alice.mustDo(400, "PATCH", path, map[string]any{"bpm": 10}, nil)
	alice.mustDo(400, "PATCH", path, map[string]any{"bpm": 120, "bpm_source": "deezer"}, nil)
	alice.mustDo(400, "PATCH", path, map[string]any{"time_signature": "4/5"}, nil)
	alice.mustDo(400, "PATCH", path, map[string]any{"duration_sec": 0}, nil)
	alice.mustDo(400, "PATCH", path, map[string]any{"scroll_mode": "warp"}, nil)
	alice.mustDo(200, "PATCH", path, map[string]any{"time_signature": " 3 / 4 "}, &s)
	if s.TimeSignature != "3/4" {
		t.Fatalf("time sig: %q", s.TimeSignature)
	}
	// Clearing the BPM clears its source.
	alice.mustDo(200, "PATCH", path, map[string]any{"bpm": nil, "duration_sec": nil}, &s)
	if s.BPM != nil || s.BPMSource != "" || s.DurationSec != nil {
		t.Fatalf("cleared: %+v", s)
	}
	// Personal scroll settings.
	alice.mustDo(200, "PATCH", path, map[string]any{"scroll_mode": "tempo", "scroll_nudge": 500, "bars_per_line": 4}, &s)
	if s.ScrollMode != "tempo" || s.ScrollNudge != 100 || s.BarsPerLine == nil || *s.BarsPerLine != 4 {
		t.Fatalf("prefs: %+v", s)
	}

	// Shared view-only: can't change the tempo, can set their own scroll.
	var bobID int64
	e.store.db.QueryRow("SELECT id FROM users WHERE username = 'bob'").Scan(&bobID)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", s.ID, bobID), map[string]any{"permission": "view"}, nil)
	bob.mustDo(403, "PATCH", path, map[string]any{"bpm": 120, "bpm_source": "tap"}, nil)
	bob.mustDo(200, "PATCH", path, map[string]any{"scroll_mode": "length", "scroll_nudge": -10}, &s)
	if s.ScrollMode != "length" || s.ScrollNudge != -10 {
		t.Fatalf("bob prefs: %+v", s)
	}
	alice.mustDo(200, "GET", path, nil, &s)
	if s.ScrollMode != "tempo" {
		t.Fatal("bob's scroll mode leaked to alice")
	}
}

// ---- Matching ----

func dz(id int64, title, version, artist string, dur int, rank int64) deezerTrack {
	t := deezerTrack{ID: id, Title: title, TitleShort: title, TitleVersion: version, Duration: dur, Rank: rank}
	if version != "" {
		t.Title = title + " " + version
	}
	t.Artist.Name = artist
	return t
}

func TestPickDeezer(t *testing.T) {
	// Shaped like a live Deezer search for "oasis wonderwall" (Dec 2026).
	res := []deezerTrack{
		dz(1540063342, "Wonderwall (Live at Knebworth, 10 August '96)", "", "Oasis", 244, 999999),
		dz(987053242, "Wonderwall", "(Remastered)", "Oasis", 258, 591942),
		dz(3418942591, "Wonderwall (Unplugged)", "", "Oasis", 251, 590260),
		dz(985745702, "Wonderwall", "", "Oasis", 258, 988464),
		dz(5, "Wonderwall", "", "Ryan Adams", 230, 2000000),
		dz(6, "Wonderwall (Karaoke Version)", "", "Oasis", 258, 3000000),
		dz(7, "Wonderwall", "", "Oasis", 1950, 1), // far too long: not plausible
	}
	got := pickDeezer("Wonderwall", "Oasis", res, 0)
	if got == nil || got.ID != 985745702 {
		t.Fatalf("picked %+v", got)
	}
	// The tab of the live version gets the live recording.
	got = pickDeezer("Wonderwall (Live at Knebworth)", "Oasis", res, 0)
	if got == nil || got.ID != 1540063342 {
		t.Fatalf("live pick %+v", got)
	}
	// Wrong songs are rejected outright.
	if got := pickDeezer("Champagne Supernova", "Oasis", res, 0); got != nil {
		t.Fatalf("wrong song accepted: %+v", got)
	}
	if got := pickDeezer("Wonderwall", "Blur", res, 0); got != nil {
		t.Fatalf("wrong artist accepted: %+v", got)
	}
	// A length typed by hand rules out a very different recording.
	if got := pickDeezer("Wonderwall", "Oasis", []deezerTrack{dz(9, "Wonderwall", "", "Oasis", 258, 1)}, 400); got != nil {
		t.Fatalf("implausible length accepted: %+v", got)
	}
	// Credits and accents.
	if got := pickDeezer("Despacito", "Luis Fonsi & Daddy Yankee", []deezerTrack{dz(10, "Despacito", "", "Luis Fonsi", 229, 1)}, 0); got == nil {
		t.Fatal("first credited artist not matched")
	}
	if got := pickDeezer("Pétalo de Sal", "Fito Páez", []deezerTrack{dz(11, "Petalo De Sal", "", "Fito Paez", 240, 1)}, 0); got == nil {
		t.Fatal("accents not folded")
	}
	if got := pickDeezer("The Scientist", "Coldplay", []deezerTrack{dz(12, "Scientist", "", "Coldplay", 309, 1)}, 0); got == nil {
		t.Fatal("leading 'the' not ignored")
	}
}

// ---- Fake services ----

type fakeTempoWeb struct {
	t        *testing.T
	srv      *httptest.Server
	mu       sync.Mutex
	times    []time.Time
	agents   []string
	paths    []string
	queries  []string
	fail     int // answer this many requests with 503 first
	quota    int // answer this many with Deezer's in-band quota error first
	tracks   map[int64]deezerTrack
	search   func(q string) []deezerTrack
	gsbItems map[string]string // "title|artist" -> raw "search" JSON
}

func newFakeTempoWeb(t *testing.T) *fakeTempoWeb {
	f := &fakeTempoWeb{t: t, tracks: map[int64]deezerTrack{}, gsbItems: map[string]string{}}
	f.search = func(q string) []deezerTrack {
		var out []deezerTrack
		ql := strings.ToLower(q)
		for _, tr := range f.tracks {
			if strings.Contains(ql, strings.ToLower(tr.TitleShort)) {
				out = append(out, tr)
			}
		}
		return out
	}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.times = append(f.times, time.Now())
		f.agents = append(f.agents, r.Header.Get("User-Agent"))
		f.paths = append(f.paths, r.URL.Path)
		f.queries = append(f.queries, r.URL.Query().Get("q")+r.URL.Query().Get("lookup"))
		fail, quota := f.fail > 0, f.fail == 0 && f.quota > 0
		if fail {
			f.fail--
		} else if quota {
			f.quota--
		}
		f.mu.Unlock()
		if fail {
			w.WriteHeader(503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if quota {
			fmt.Fprint(w, `{"error":{"type":"Exception","message":"Quota limit exceeded","code":4}}`)
			return
		}
		switch {
		case r.URL.Path == "/search":
			json.NewEncoder(w).Encode(map[string]any{"data": f.search(r.URL.Query().Get("q")), "total": 1})
		case strings.HasPrefix(r.URL.Path, "/track/"):
			var id int64
			fmt.Sscanf(strings.TrimPrefix(r.URL.Path, "/track/"), "%d", &id)
			tr, ok := f.tracks[id]
			if !ok {
				fmt.Fprint(w, `{"error":{"type":"DataException","message":"no data","code":800}}`)
				return
			}
			json.NewEncoder(w).Encode(tr)
		case r.URL.Path == "/gsb/search/":
			if r.URL.Query().Get("api_key") != "k3y" {
				w.WriteHeader(401)
				return
			}
			for k, v := range f.gsbItems {
				parts := strings.SplitN(k, "|", 2)
				if strings.Contains(r.URL.Query().Get("lookup"), "song:"+parts[0]) {
					fmt.Fprintf(w, `{"search": %s}`, v)
					return
				}
			}
			fmt.Fprint(w, `{"search": {"error": "no result"}}`)
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeTempoWeb) add(id int64, title, artist string, dur int, bpm float64) {
	tr := dz(id, title, "", artist, dur, 100)
	tr.BPM = bpm
	f.tracks[id] = tr
}

func (f *fakeTempoWeb) count(prefix string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, p := range f.paths {
		if strings.HasPrefix(p, prefix) {
			n++
		}
	}
	return n
}

func (f *fakeTempoWeb) cfg() TempoConfig {
	c := DefaultTempoConfig()
	c.DeezerURL = f.srv.URL
	c.GetSongBPMURL = f.srv.URL + "/gsb"
	c.Interval = 5 * time.Millisecond
	c.RetryBase = time.Millisecond
	c.Timeout = 5 * time.Second
	return c
}

func tempoStore(t *testing.T) (*Store, int64) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	u, err := store.CreateUser(NewUser{Username: "alice"})
	if err != nil {
		t.Fatal(err)
	}
	return store, u.ID
}

type songTempo struct {
	BPM       sql.NullFloat64
	Src       string
	TimeSig   string
	Dur       sql.NullInt64
	DurSrc    string
	CheckedAt sql.NullString
	NextAt    sql.NullString
	Note      string
}

func readTempo(t *testing.T, s *Store, id int64) songTempo {
	t.Helper()
	var x songTempo
	if err := s.db.QueryRow(`SELECT bpm, bpm_source, time_signature, duration_sec, duration_source, bpm_checked_at, tempo_next_at, tempo_note
		FROM songs WHERE id = ?`, id).Scan(&x.BPM, &x.Src, &x.TimeSig, &x.Dur, &x.DurSrc, &x.CheckedAt, &x.NextAt, &x.Note); err != nil {
		t.Fatal(err)
	}
	return x
}

func TestTempoLookupDeezer(t *testing.T) {
	f := newFakeTempoWeb(t)
	f.add(101, "Wonderwall", "Oasis", 258, 0) // Deezer often has no BPM
	f.add(102, "Smells Like Teen Spirit", "Nirvana", 301, 116.9)
	store, uid := tempoStore(t)
	w, _ := store.CreateSong(uid, Song{Title: "Wonderwall", Artist: "Oasis", Format: "ug"})
	w2, _ := store.CreateSong(uid, Song{Title: "wonderwall ", Artist: "OASIS", Format: "ug"}) // another version
	n, _ := store.CreateSong(uid, Song{Title: "Smells Like Teen Spirit", Artist: "Nirvana", Format: "ug"})
	x, _ := store.CreateSong(uid, Song{Title: "Nothing Like It", Artist: "Nobody", Format: "ug"})
	blank, _ := store.CreateSong(uid, Song{Title: "Untitled", Format: "ug"})

	lk := NewTempoLookup(store, f.cfg())
	if got := lk.RunDue(context.Background()); got != 3 {
		t.Fatalf("looked at %d songs, want 3 (one per title+artist; the untitled one skipped)", got)
	}
	ww := readTempo(t, store, w)
	if ww.BPM.Valid || ww.Src != "" || ww.Dur.Int64 != 258 || ww.DurSrc != "deezer" || !ww.CheckedAt.Valid || ww.Note != "Deezer has no BPM" {
		t.Fatalf("wonderwall: %+v", ww)
	}
	// Unknown BPM: looked at again in 30 days.
	next, _ := time.Parse(time.RFC3339, ww.NextAt.String)
	if d := time.Until(next); d < 29*24*time.Hour || d > 31*24*time.Hour {
		t.Fatalf("recheck in %v", d)
	}
	if w2t := readTempo(t, store, w2); w2t.Dur.Int64 != 258 {
		t.Fatalf("namesake not filled: %+v", w2t)
	}
	nn := readTempo(t, store, n)
	if nn.BPM.Float64 != 116.9 || nn.Src != "deezer" || nn.Dur.Int64 != 301 {
		t.Fatalf("nirvana: %+v", nn)
	}
	next, _ = time.Parse(time.RFC3339, nn.NextAt.String)
	if time.Until(next) < 300*24*time.Hour {
		t.Fatalf("known song rechecked too soon: %v", nn.NextAt)
	}
	if xx := readTempo(t, store, x); xx.Dur.Valid || xx.Note != "no Deezer match" || !xx.NextAt.Valid {
		t.Fatalf("no match: %+v", xx)
	}
	if b := readTempo(t, store, blank); b.CheckedAt.Valid {
		t.Fatal("untitled song looked up")
	}
	// Nothing is due now.
	if got := lk.RunDue(context.Background()); got != 0 {
		t.Fatalf("second run looked at %d", got)
	}
	for _, a := range f.agents {
		if !strings.HasPrefix(a, "Tabernacle/") || !strings.Contains(a, "(self-hosted chord library)") || strings.Contains(a, "@") {
			t.Fatalf("user agent %q", a)
		}
	}
	if f.count("/gsb") != 0 {
		t.Fatal("GetSongBPM used without a key")
	}
	// Advanced search first.
	if !strings.HasPrefix(f.queries[0], `artist:"Oasis" track:"Wonderwall"`) {
		t.Fatalf("query %q", f.queries[0])
	}
}

func TestTempoLookupNeverOverwrites(t *testing.T) {
	f := newFakeTempoWeb(t)
	f.add(1, "Hand", "Set", 200, 150)
	f.add(2, "From", "UG", 210, 150)
	f.add(3, "Typed", "Length", 125, 150)
	store, uid := tempoStore(t)
	bpm := 99.0
	hand, _ := store.CreateSong(uid, Song{Title: "Hand", Artist: "Set", BPM: &bpm, BPMSource: "tap"})
	ug, _, _ := store.UpsertSong(uid, Song{Title: "From", Artist: "UG", Content: "x", BPM: &bpm, BPMSource: "ug"})
	dur := 123
	typed, _ := store.CreateSong(uid, Song{Title: "Typed", Artist: "Length", DurationSec: &dur})
	NewTempoLookup(store, f.cfg()).RunDue(context.Background())

	if h := readTempo(t, store, hand); h.BPM.Float64 != 99 || h.Src != "tap" || h.Dur.Int64 != 200 {
		t.Fatalf("tapped: %+v", h)
	}
	if u := readTempo(t, store, ug); u.BPM.Float64 != 99 || u.Src != "ug" || u.Dur.Int64 != 210 {
		t.Fatalf("ug: %+v", u)
	}
	if ty := readTempo(t, store, typed); ty.Dur.Int64 != 123 || ty.DurSrc != "manual" || ty.BPM.Float64 != 150 {
		t.Fatalf("typed length: %+v", ty)
	}

	// A song set entirely by hand isn't looked up at all.
	store.db.Exec("UPDATE songs SET tempo_next_at = NULL")
	store.db.Exec("UPDATE songs SET bpm_source = 'manual', duration_source = 'manual' WHERE id = ?", hand)
	ids, _ := store.dueForTempo(10)
	for _, id := range ids {
		if id == hand {
			t.Fatal("hand-set song is due")
		}
	}
	// And a conditional write can't land over a value set mid-lookup.
	src, _ := store.tempoSource(typed)
	store.db.Exec("UPDATE songs SET bpm = 77, bpm_source = 'manual' WHERE id = ?", typed)
	if err := store.saveTempo(src, tempoResult{BPM: 180, BPMSource: "deezer"}, DefaultTempoConfig()); err != nil {
		t.Fatal(err)
	}
	if ty := readTempo(t, store, typed); ty.BPM.Float64 != 77 {
		t.Fatalf("overwrote a manual BPM: %+v", ty)
	}
}

func TestTempoLookupGetSongBPM(t *testing.T) {
	f := newFakeTempoWeb(t)
	f.add(1, "Hey Jude", "The Beatles", 431, 147) // Deezer's guess (double time)
	f.add(2, "Yesterday", "The Beatles", 125, 96)
	f.gsbItems["Hey Jude|The Beatles"] = `[{"id":"x","title":"Hey Jude","tempo":"74","time_sig":"4/4","artist":{"name":"The Beatles"}},
		{"id":"y","title":"Hey Jude (Live)","tempo":"80","time_sig":"4/4","artist":{"name":"Cover Band"}}]`
	store, uid := tempoStore(t)
	jude, _ := store.CreateSong(uid, Song{Title: "Hey Jude", Artist: "The Beatles"})
	yest, _ := store.CreateSong(uid, Song{Title: "Yesterday", Artist: "The Beatles"})

	// Without a key: Deezer only.
	NewTempoLookup(store, f.cfg()).RunDue(context.Background())
	if j := readTempo(t, store, jude); j.Src != "deezer" || j.BPM.Float64 != 147 {
		t.Fatalf("deezer only: %+v", j)
	}
	if f.count("/gsb") != 0 {
		t.Fatal("gsb called without key")
	}

	// With a key: GetSongBPM wins over Deezer's BPM; Deezer still gives the length.
	store.db.Exec("UPDATE songs SET tempo_next_at = NULL")
	cfg := f.cfg()
	cfg.GetSongBPMKey = "k3y"
	NewTempoLookup(store, cfg).RunDue(context.Background())
	j := readTempo(t, store, jude)
	if j.Src != "getsongbpm" || j.BPM.Float64 != 74 || j.TimeSig != "4/4" || j.Dur.Int64 != 431 {
		t.Fatalf("gsb: %+v", j)
	}
	// No GetSongBPM result: Deezer's BPM.
	if y := readTempo(t, store, yest); y.Src != "deezer" || y.BPM.Float64 != 96 || y.Note != "no GetSongBPM match" {
		t.Fatalf("gsb miss: %+v", y)
	}
	// Deezer never replaces GetSongBPM's BPM.
	src, _ := store.tempoSource(jude)
	store.saveTempo(src, tempoResult{BPM: 150, BPMSource: "deezer"}, cfg)
	if j := readTempo(t, store, jude); j.BPM.Float64 != 74 {
		t.Fatalf("deezer overwrote gsb: %+v", j)
	}
	// The key is sent only to GetSongBPM.
	f.mu.Lock()
	defer f.mu.Unlock()
	for i, p := range f.paths {
		if !strings.HasPrefix(p, "/gsb") && strings.Contains(f.queries[i], "k3y") {
			t.Fatal("key leaked to Deezer")
		}
	}
}

func TestTempoBackfillRateLimitAndRetry(t *testing.T) {
	f := newFakeTempoWeb(t)
	store, uid := tempoStore(t)
	for i := 0; i < 6; i++ {
		title := fmt.Sprintf("Song %c", 'A'+i)
		f.add(int64(i+1), title, "Band", 180+i, 100+float64(i))
		store.CreateSong(uid, Song{Title: title, Artist: "Band"})
	}
	f.fail = 2  // two 503s
	f.quota = 1 // then Deezer's in-band quota error
	cfg := f.cfg()
	cfg.Interval = 40 * time.Millisecond
	if n := NewTempoLookup(store, cfg).RunDue(context.Background()); n != 6 {
		t.Fatalf("looked at %d", n)
	}
	var known int
	store.db.QueryRow("SELECT COUNT(*) FROM songs WHERE bpm IS NOT NULL AND duration_sec IS NOT NULL").Scan(&known)
	if known != 6 {
		t.Fatalf("%d of 6 songs filled despite retries", known)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.times) < 12 {
		t.Fatalf("only %d requests", len(f.times))
	}
	for i := 1; i < len(f.times); i++ {
		if gap := f.times[i].Sub(f.times[i-1]); gap < 35*time.Millisecond {
			t.Fatalf("requests %d and %d only %v apart", i-1, i, gap)
		}
	}
}

func TestTempoLookupTemporaryFailureBacksOff(t *testing.T) {
	f := newFakeTempoWeb(t)
	f.fail = 1000
	store, uid := tempoStore(t)
	id, _ := store.CreateSong(uid, Song{Title: "Down", Artist: "Server"})
	cfg := f.cfg()
	cfg.Retries = 1
	lk := NewTempoLookup(store, cfg)
	if err := lk.LookupSong(context.Background(), id); err == nil {
		t.Fatal("no error")
	}
	x := readTempo(t, store, id)
	next, _ := time.Parse(time.RFC3339, x.NextAt.String)
	if d := time.Until(next); d < 50*time.Minute || d > 70*time.Minute || !strings.Contains(x.Note, "503") {
		t.Fatalf("backoff: %v %+v", d, x)
	}
	var tries int
	store.db.QueryRow("SELECT tempo_tries FROM songs WHERE id = ?", id).Scan(&tries)
	if tries != 1 {
		t.Fatalf("tries %d", tries)
	}
}

func TestTempoLookupDisabled(t *testing.T) {
	cfg := DefaultTempoConfig()
	cfg.Enabled = false
	lk := NewTempoLookup(nil, cfg)
	lk.Start()
	lk.Kick()
	lk.Close()
	var none *TempoLookup
	none.Kick() // a nil lookup (tests, no config) is a no-op
}

func TestMigrationAddsTempo(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:6] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 6")
	db.Exec(`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`)
	db.Exec(`INSERT INTO songs (id, owner_id, title, content, created_at, updated_at) VALUES (1, 1, 'Old', 'x', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`)
	db.Exec(`INSERT INTO user_song_prefs (user_id, song_id) VALUES (1, 1)`)
	db.Close()

	store, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	var v int
	store.db.QueryRow("PRAGMA user_version").Scan(&v)
	if v != len(migrations) || v < 7 {
		t.Fatalf("version %d", v)
	}
	s, err := store.GetSong(1, 1)
	if err != nil {
		t.Fatal(err)
	}
	if s.BPM != nil || s.BPMSource != "" || s.TimeSignature != "" || s.DurationSec != nil || s.ScrollMode != "" || s.ScrollNudge != 0 || s.BarsPerLine != nil {
		t.Fatalf("defaults: %+v", s)
	}
	ids, _ := store.dueForTempo(10)
	if len(ids) != 0 {
		t.Fatal("song without an artist is due") // no artist: nothing to search for
	}
}

func TestLibraryRoundTripKeepsTempo(t *testing.T) {
	store, uid := tempoStore(t)
	bpm := 128.0
	dur := 200
	id, _, _ := store.UpsertSong(uid, Song{Title: "T", Artist: "A", Content: "x", UGID: ptrInt(9), BPM: &bpm, BPMSource: "ug",
		Strummings: `[{"bpm":128}]`})
	store.db.Exec("UPDATE songs SET time_signature = '3/4', duration_sec = ?, duration_source = 'deezer' WHERE id = ?", dur, id)
	nudge := 15
	mode := "tempo"
	if err := store.PatchSong(uid, id, SongPatch{ScrollMode: &mode, ScrollNudge: &nudge}); err != nil {
		t.Fatal(err)
	}
	m, files, err := store.ExportLibrary(uid)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(m)
	var back libraryManifest
	json.Unmarshal(raw, &back)

	other, uid2 := tempoStore(t)
	_ = uid
	if _, err := other.ImportLibrary(uid2, back, files); err != nil {
		t.Fatal(err)
	}
	var got Song
	got, err = other.GetSong(uid2, 1)
	if err != nil {
		t.Fatal(err)
	}
	if got.BPM == nil || *got.BPM != 128 || got.BPMSource != "ug" || got.TimeSignature != "3/4" || got.DurationSec == nil || *got.DurationSec != 200 ||
		got.ScrollMode != "tempo" || got.ScrollNudge != 15 {
		t.Fatalf("round trip: %+v", got)
	}
	var strum, dsrc string
	other.db.QueryRow("SELECT strummings, duration_source FROM songs WHERE id = 1").Scan(&strum, &dsrc)
	if strum != `[{"bpm":128}]` || dsrc != "deezer" {
		t.Fatalf("strummings %q, duration source %q", strum, dsrc)
	}
}

func TestBandCountInUsesSongBPM(t *testing.T) {
	e := newBandEnv(t)
	alice, _, _, setlist := e.bandSetup()
	var v BandView
	alice.mustDo(201, "POST", "/api/band/sessions", map[string]any{"setlist_id": setlist}, &v)
	base := "/api/band/sessions/" + v.ID
	var st BandState
	// No song yet: 80.
	alice.mustDo(200, "POST", base+"/cue", map[string]any{"kind": "countin"}, &st)
	if st.Cue == nil || st.Cue.BPM != 80 {
		t.Fatalf("default: %+v", st.Cue)
	}
	alice.mustDo(200, "PATCH", "/api/songs/2", map[string]any{"bpm": 132, "bpm_source": "tap"}, nil)
	alice.mustDo(200, "POST", base+"/state", map[string]any{"pos": 1, "song_id": 2}, nil)
	alice.mustDo(200, "POST", base+"/cue", map[string]any{"kind": "countin"}, &st)
	if st.Cue.BPM != 132 {
		t.Fatalf("song bpm: %+v", st.Cue)
	}
	var nx BandState
	alice.mustDo(200, "POST", base+"/cue", map[string]any{"kind": "next"}, &nx)
	if nx.Cue == nil || nx.Cue.BPM != 0 {
		t.Fatalf("next cue has a bpm: %+v", st.Cue)
	}
}
