package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func readTestdata(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// strokes renders beats compactly for comparisons: D U - r p, accent as an
// upper-case-ish marker ">" before, mute as "x" after.
func strokes(bs []StrumBeat) string {
	var sb strings.Builder
	for _, b := range bs {
		if b.Accent {
			sb.WriteString(">")
		}
		switch b.Stroke {
		case StrokeRest:
			sb.WriteString("r")
		case StrokePM:
			sb.WriteString("p")
		default:
			sb.WriteString(b.Stroke)
		}
		if b.Mute {
			sb.WriteString("x")
		}
	}
	return sb.String()
}

func TestParseUGStrummingsRealPage(t *testing.T) {
	// Saved from a live UG page (Oasis - Wonderwall chords, ver 3):
	// page.data.tab_view.strummings, as the bookmarklet sends it.
	ps := parseUGStrummings(readTestdata(t, "ug-strummings-wonderwall.json"))
	if len(ps) != 2 {
		t.Fatalf("parts: %d", len(ps))
	}
	v := ps[0]
	if v.Name != "Verse" || v.Subdivision != 16 || v.Triplet || v.BPM == nil || *v.BPM != 88 || v.TimeSig != "" || len(v.Beats) != 32 {
		t.Fatalf("verse: %+v", v)
	}
	if got := strokes(v.Beats[:16]); got != "D-D->D--UDUD->D--U" {
		t.Fatalf("verse strokes: %s", got)
	}
	if !v.Beats[25].Accent || v.Beats[25].Stroke != StrokeUp {
		t.Fatalf("103 should be an accented up: %+v", v.Beats[25])
	}
	if ps[1].Name != "Chorus" || len(ps[1].Beats) != 16 {
		t.Fatalf("chorus: %+v", ps[1])
	}

	// House of the Rising Sun: eighths, three parts.
	ps = parseUGStrummings(readTestdata(t, "ug-strummings-house-of-the-rising-sun.json"))
	if len(ps) != 3 || ps[0].Subdivision != 8 || len(ps[0].Beats) != 12 || strokes(ps[0].Beats) != ">D-DUDU>D-DUDU" {
		t.Fatalf("hotrs: %+v", ps)
	}

	// The same data as tab_view.encode_strummings (a JSON string, plain numbers).
	enc := `"{\"patterns\":[{\"part\":\"Verse\",\"denuminator\":8,\"bpm\":88,\"is_triplet\":1,\"measures\":[1,2,102,201,203,202]}]}"`
	ps = parseUGStrummings(enc)
	if len(ps) != 1 || !ps[0].Triplet || strokes(ps[0].Beats) != "DDxUxpr-" {
		t.Fatalf("encoded: %+v / %s", ps, strokes(ps[0].Beats))
	}
}

func TestParseUGStrummingsTolerant(t *testing.T) {
	for _, raw := range []string{"", "  ", "null", "[]", "{}", `"x"`, "[1,", `{"bpm": 90}`, `[{"part": "V"}]`,
		`[{"measures": []}]`, `[{"measures": [{"measure": 999}]}]`, `[{"measures": [1.5]}]`, `[{"denuminator": 3, "measures": [1]}]`,
		`[{"measures": "1,2,3"}]`, `[["nested"]]`} {
		if ps := parseUGStrummings(raw); len(ps) != 0 {
			t.Errorf("%q: got %+v", raw, ps)
		}
	}
	// A bad part is skipped; good ones stay. Missing denominator = 16ths;
	// string numbers and bools are read; a silly BPM is dropped.
	ps := parseUGStrummings(`[{"part": "Bad", "measures": [1, 77]},
		{"part": "  Good  ", "bpm": "9999", "is_triplet": true, "measures": [{"measure": "101"}, {"measure": 3}]}]`)
	if len(ps) != 1 || ps[0].Name != "Good" || ps[0].Subdivision != 16 || !ps[0].Triplet || ps[0].BPM != nil || strokes(ps[0].Beats) != "U>D" {
		t.Fatalf("mixed: %+v", ps)
	}
	// A single part, not in an array; and an object wrapper.
	if ps := parseUGStrummings(`{"measures": [1], "denuminator": 8}`); len(ps) != 1 || ps[0].Subdivision != 8 {
		t.Fatalf("single: %+v", ps)
	}
	if ps := parseUGStrummings(`{"strummings": [{"measures": [202]}]}`); len(ps) != 1 {
		t.Fatalf("wrapped: %+v", ps)
	}
	// Too long: dropped rather than cut.
	long := `[{"measures": [` + strings.Repeat("1,", maxPatternBeats) + `1]}]`
	if ps := parseUGStrummings(long); len(ps) != 0 {
		t.Fatal("over-long part kept")
	}
}

func TestResolvePatterns(t *testing.T) {
	ug := readTestdata(t, "ug-strummings-wonderwall.json")
	if p, src := resolvePatterns(ug, ""); src != "ug" || len(p) != 2 {
		t.Fatalf("ug: %s %d", src, len(p))
	}
	if p, src := resolvePatterns(ug, "[]"); src != "user" || len(p) != 0 || p == nil {
		t.Fatalf("explicitly none: %s %v", src, p)
	}
	if p, src := resolvePatterns(ug, `[{"name":"Mine","subdivision":8,"beats":[{"stroke":"D"}]}]`); src != "user" || p[0].Name != "Mine" {
		t.Fatalf("user: %s %+v", src, p)
	}
	if p, src := resolvePatterns("junk", ""); src != "" || p == nil || len(p) != 0 {
		t.Fatalf("none: %q %v", src, p)
	}
}

func TestTidyPatterns(t *testing.T) {
	bpm := 90.04
	got, err := tidyPatterns([]StrumPattern{{Name: "  Verse ", BPM: &bpm, Subdivision: 8, TimeSig: " 6/8 ",
		Beats: []StrumBeat{{Stroke: "D", Accent: true}, {Stroke: "-", Accent: true, Mute: true}, {Stroke: "U", Mute: true}, {Stroke: "rest"}, {Stroke: "pm"}}}})
	if err != nil {
		t.Fatal(err)
	}
	want := `[{"name":"Verse","bpm":90,"subdivision":8,"triplet":false,"time_sig":"6/8","beats":[{"stroke":"D","accent":true},{"stroke":"-"},{"stroke":"U","mute":true},{"stroke":"rest"},{"stroke":"pm"}]}]`
	if got != want {
		t.Fatalf("tidy:\n got %s\nwant %s", got, want)
	}
	if got, err := tidyPatterns([]StrumPattern{}); err != nil || got != "[]" {
		t.Fatalf("empty: %q %v", got, err)
	}
	bad := 10.0
	for i, ps := range [][]StrumPattern{
		{{Subdivision: 12, Beats: []StrumBeat{{Stroke: "D"}}}},
		{{Subdivision: 8}},
		{{Subdivision: 8, Beats: []StrumBeat{{Stroke: "X"}}}},
		{{Subdivision: 8, TimeSig: "banana", Beats: []StrumBeat{{Stroke: "D"}}}},
		{{Subdivision: 8, BPM: &bad, Beats: []StrumBeat{{Stroke: "D"}}}},
		{{Subdivision: 8, Beats: make([]StrumBeat, maxPatternBeats+1)}},
		make([]StrumPattern, maxPatterns+1),
	} {
		if _, err := tidyPatterns(ps); err == nil {
			t.Errorf("case %d accepted", i)
		}
	}
}

func TestMigrationAddsPatterns(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:7] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 7")
	db.Exec(`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`)
	strum := readTestdata(t, "ug-strummings-wonderwall.json")
	if _, err := db.Exec(`INSERT INTO songs (id, owner_id, title, content, strummings, created_at, updated_at) VALUES (1, 1, 'Old', 'x', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`, strum); err != nil {
		t.Fatal(err)
	}
	db.Close()

	store, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	var v int
	var own string
	store.db.QueryRow("PRAGMA user_version").Scan(&v)
	store.db.QueryRow("SELECT patterns FROM songs WHERE id = 1").Scan(&own)
	if v != len(migrations) || own != "" {
		t.Fatalf("version %d, patterns %q", v, own)
	}
	// UG data captured before this version shows up straight away.
	s, err := store.GetSong(1, 1)
	if err != nil || s.PatternsSource != "ug" || len(s.Patterns) != 2 {
		t.Fatalf("song: %v %+v", err, s)
	}
}

func TestPatternsAPI(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, carolID := e.threeUsers()
	ug := json.RawMessage(readTestdata(t, "ug-strummings-wonderwall.json"))
	payload := map[string]any{"format": "ug", "content": "[ch]Em7[/ch]\nToday", "ug_id": 39144, "title": "Wonderwall",
		"artist": "Oasis", "strummings": ug}
	var r struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/songs", payload, &r)
	sp := fmt.Sprintf("/api/songs/%d", r.ID)

	var s Song
	alice.mustDo(200, "GET", sp, nil, &s)
	if s.PatternsSource != "ug" || len(s.Patterns) != 2 || s.Patterns[0].Name != "Verse" || s.BPM == nil || *s.BPM != 88 {
		t.Fatalf("imported: %q %+v", s.PatternsSource, s.Patterns)
	}
	// Lists don't carry them.
	var list []map[string]any
	alice.mustDo(200, "GET", "/api/songs", nil, &list)
	if _, ok := list[0]["patterns"]; ok {
		t.Fatal("patterns in the song list")
	}

	// An edit wins over UG's...
	mine := []map[string]any{{"name": "Verse", "subdivision": 8, "time_sig": "4/4",
		"beats": []map[string]any{{"stroke": "D", "accent": true}, {"stroke": "-"}, {"stroke": "D"}, {"stroke": "U"}}}}
	alice.mustDo(200, "PATCH", sp, map[string]any{"patterns": mine}, &s)
	if s.PatternsSource != "user" || !s.PatternsUG || len(s.Patterns) != 1 || strokes(s.Patterns[0].Beats) != ">D-DU" {
		t.Fatalf("edited: %q %+v", s.PatternsSource, s.Patterns)
	}
	// ...and survives a re-import that brings new UG data.
	alice.mustDo(200, "POST", "/api/songs", payload, nil)
	alice.mustDo(200, "GET", sp, nil, &s)
	if s.PatternsSource != "user" || len(s.Patterns) != 1 {
		t.Fatalf("re-import clobbered the edit: %+v", s.Patterns)
	}

	// Bad patterns are refused, and change nothing.
	for _, bad := range []any{"x", []map[string]any{{"subdivision": 5, "beats": []map[string]any{{"stroke": "D"}}}},
		[]map[string]any{{"subdivision": 8, "beats": []map[string]any{{"stroke": "Q"}}}}} {
		alice.mustDo(400, "PATCH", sp, map[string]any{"patterns": bad}, nil)
	}

	// Viewers can't edit them; editors can.
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", sp, bobID), map[string]any{}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", sp, carolID), map[string]any{"permission": "edit"}, nil)
	bob.mustDo(403, "PATCH", sp, map[string]any{"patterns": mine}, nil)
	bob.mustDo(200, "GET", sp, nil, &s)
	if s.PatternsSource != "user" || len(s.Patterns) != 1 {
		t.Fatalf("viewer sees: %+v", s.Patterns)
	}

	// [] hides UG's too; null goes back to them.
	s = Song{} // omitted (empty) fields don't reset a reused struct
	carol.mustDo(200, "PATCH", sp, map[string]any{"patterns": []any{}}, &s)
	if s.PatternsSource != "user" || len(s.Patterns) != 0 {
		t.Fatalf("none: %q %+v", s.PatternsSource, s.Patterns)
	}
	carol.mustDo(200, "PATCH", sp, map[string]any{"patterns": nil}, &s)
	if s.PatternsSource != "ug" || len(s.Patterns) != 2 {
		t.Fatalf("back to UG: %q %+v", s.PatternsSource, s.Patterns)
	}

	// A copy keeps both.
	alice.mustDo(200, "PATCH", sp, map[string]any{"patterns": mine}, nil)
	var c struct{ ID int64 }
	bob.mustDo(201, "POST", sp+"/copy", nil, &c)
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", c.ID), nil, &s)
	if s.PatternsSource != "user" || len(s.Patterns) != 1 {
		t.Fatalf("copy: %+v", s.Patterns)
	}
	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", c.ID), map[string]any{"patterns": nil}, &s)
	if s.PatternsSource != "ug" {
		t.Fatalf("copy lost UG's: %q", s.PatternsSource)
	}

	// Public links show them.
	var link PublicLink
	alice.mustDo(200, "POST", sp+"/link", nil, &link)
	var item PublicItem
	e.client().mustDo(200, "GET", "/api/public/"+link.Token, nil, &item)
	if item.Song == nil || item.Song.PatternsSource != "user" || len(item.Song.Patterns) != 1 {
		t.Fatalf("public: %+v", item.Song)
	}

	// A hand-written song can start with patterns; bad ones are refused.
	s = Song{}
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "New", "patterns": mine}, &s)
	if s.PatternsSource != "user" || s.PatternsUG || len(s.Patterns) != 1 {
		t.Fatalf("new: %+v", s)
	}
	alice.mustDo(400, "POST", "/api/songs/new", map[string]any{"title": "Bad", "patterns": []map[string]any{{"subdivision": 8}}}, nil)
	s = Song{}
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "Plain"}, &s)
	if s.PatternsSource != "" || len(s.Patterns) != 0 {
		t.Fatalf("plain: %+v", s)
	}
}

func TestLibraryRoundTripKeepsPatterns(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	ug := json.RawMessage(readTestdata(t, "ug-strummings-wonderwall.json"))
	var r struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/songs", map[string]any{"format": "ug", "content": "x", "ug_id": 39144, "title": "Wonderwall", "strummings": ug}, &r)
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", r.ID), map[string]any{"patterns": []map[string]any{
		{"name": "Reggae", "subdivision": 8, "beats": []map[string]any{{"stroke": "-"}, {"stroke": "U", "mute": true}}}}}, nil)
	var s Song
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "Hand"}, &s)

	export := alice.exportLibrary()
	files := unzip(t, export)
	var m libraryManifest
	if err := json.Unmarshal([]byte(files["manifest.json"]), &m); err != nil {
		t.Fatal(err)
	}
	for _, x := range m.Songs {
		switch x.Title {
		case "Wonderwall":
			if !strings.Contains(string(x.Patterns), `"Reggae"`) || !strings.Contains(string(x.Strummings), `"denuminator"`) {
				t.Fatalf("export: %s / %s", x.Patterns, x.Strummings)
			}
		case "Hand":
			if x.Patterns != nil {
				t.Fatalf("hand-written song exported patterns: %s", x.Patterns)
			}
		}
	}

	e2 := newEnv(t, AuthConfig{})
	dana := e2.client()
	dana.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "dana", "password": "dana-password"}, nil)
	dana.importLibrary(export)
	var songs []Song
	dana.mustDo(200, "GET", "/api/songs?sort=title", nil, &songs)
	for _, x := range songs {
		s = Song{}
		dana.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", x.ID), nil, &s)
		switch s.Title {
		case "Wonderwall":
			if s.PatternsSource != "user" || s.Patterns[0].Name != "Reggae" || strokes(s.Patterns[0].Beats) != "-Ux" {
				t.Fatalf("imported: %+v", s.Patterns)
			}
			dana.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", s.ID), map[string]any{"patterns": nil}, &s)
			if s.PatternsSource != "ug" {
				t.Fatal("UG data not imported")
			}
		case "Hand":
			if s.PatternsSource != "" {
				t.Fatalf("hand: %+v", s.Patterns)
			}
		}
	}

	// Junk patterns in a file don't stop the song importing.
	m.Songs[0].Patterns = json.RawMessage(`[{"subdivision": 7}]`)
	if x, _ := m.Songs[0].tidy("x"); x.patternsRaw != "" {
		t.Fatalf("junk kept: %q", x.patternsRaw)
	}
}
