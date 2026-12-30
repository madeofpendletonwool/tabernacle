package main

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
)

// ---- structure v2: the arrangement, riffs[], techniques ----

type contentCase struct {
	Name      string          `json:"name"`
	Structure json.RawMessage `json:"structure"`
	Content   string          `json:"content"`
}

func readContentCases(t *testing.T) []contentCase {
	t.Helper()
	raw, err := os.ReadFile("web/src/lib/testdata/draft-content.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []contentCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	return cases
}

// Every v1 structure moves to v2 with nothing changed in what it says: the
// same text, riffs moved into riffs, and the v2 form reads back the same.
func TestDraftV1Migration(t *testing.T) {
	v1 := 0
	for _, c := range readContentCases(t) {
		var head struct {
			V int `json:"v"`
		}
		json.Unmarshal(c.Structure, &head)
		if head.V != 1 {
			continue
		}
		v1++
		st, err := parseDraftStructure(c.Structure)
		if err != nil {
			t.Fatalf("%s: %v", c.Name, err)
		}
		if st.V != 2 || st.Arrangement != nil {
			t.Fatalf("%s: not v2: %+v", c.Name, st)
		}
		b, _ := json.Marshal(st)
		if strings.Contains(string(b), `"riff":`) {
			t.Fatalf("%s: v1 riff left in: %s", c.Name, b)
		}
		if strings.Contains(string(c.Structure), `"riff":`) && !strings.Contains(string(b), `"riffs":[{`) {
			t.Fatalf("%s: riff not in riffs: %s", c.Name, b)
		}
		again, err := parseDraftStructure(b)
		if err != nil {
			t.Fatalf("%s: v2 form refused: %v", c.Name, err)
		}
		b2, _ := json.Marshal(again)
		if string(b) != string(b2) || draftContent(&again) != c.Content {
			t.Fatalf("%s: v2 form reads differently:\n%s\n%s", c.Name, b, b2)
		}
		// The bars and the strip as before (no arrangement: sections in order).
		if totalBars(&again) == 0 && strings.Contains(c.Content, "[ch]") && !strings.Contains(string(c.Structure), `"lyrics":[{`) {
			t.Fatalf("%s: no bars", c.Name)
		}
	}
	if v1 < 6 {
		t.Fatalf("only %d v1 fixtures", v1)
	}
}

func TestDraftArrangementValidation(t *testing.T) {
	secs := `"sections":[{"id":"v","kind":"verse","chords":[["G","","",""],["D","","",""]],"lyrics":[]},{"id":"c","name":"Chorus","kind":"chorus","repeat":2,"chords":[["C","","",""]],"lyrics":[]}]`
	arr := func(items string) string { return `{"v":2,` + secs + `,"arrangement":[` + items + `]}` }
	good := arr(`{"id":"a1","section":"v"},{"id":"a2","section":"c","energy":4,"jam":{"drums":"four","density":4,"filltype":"build","crash":true,"mute":["keys"]}},` +
		`{"id":"a3","section":"v","tempo":120,"ts":"3/4","label":" (second) "},{"id":"a4","section":"c","label":"last","repeat":3,"transpose":2,"ramp":{"to":80,"bars":2},"hold":true,"coda":true}`)
	st, err := parseDraftStructure([]byte(good))
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Arrangement) != 4 || st.Arrangement[2].Label != "second" || st.Arrangement[1].Jam.Density != 4 {
		t.Fatalf("read: %+v", st.Arrangement)
	}
	// Played out: 2 + 1×2 + 2 + 1×3 bars; the strip in played order.
	if n := totalBars(&st); n != 9 {
		t.Fatalf("bars %d", n)
	}
	if s := structureStrip(&st); s != "V C V C" {
		t.Fatalf("strip %q", s)
	}
	// An empty arrangement is no arrangement.
	if st, err := parseDraftStructure([]byte(arr(``))); err != nil || st.Arrangement != nil {
		t.Fatalf("empty: %+v %v", st.Arrangement, err)
	}
	many := func(n int, f func(i int) string) string {
		var parts []string
		for i := 0; i < n; i++ {
			parts = append(parts, f(i))
		}
		return strings.Join(parts, ",")
	}
	long := `{"v":2,"sections":[{"id":"v","kind":"verse","repeat":16,"chords":[` + many(64, func(int) string { return `["G"]` }) + `],"lyrics":[]}],"arrangement":[`
	bad := map[string]string{
		"v1 arrangement":   `{"v":1,` + secs + `,"arrangement":[{"id":"a","section":"v"}]}`,
		"v2 riff field":    `{"v":2,"sections":[{"id":"v","kind":"verse","riff":{"inst":"guitar","tuning":[40,45,50,55,59,64],"capo":0,"cells":4,"den":4,"bars":1,"notes":[]}}]}`,
		"no section":       arr(`{"id":"a","section":"zz"}`),
		"bad id":           arr(`{"id":"a b","section":"v"}`),
		"duplicate id":     arr(`{"id":"a","section":"v"},{"id":"a","section":"c"}`),
		"unknown field":    arr(`{"id":"a","section":"v","key":"D"}`),
		"repeat":           arr(`{"id":"a","section":"v","repeat":17}`),
		"transpose":        arr(`{"id":"a","section":"v","transpose":12}`),
		"tempo":            arr(`{"id":"a","section":"v","tempo":20}`),
		"ramp to":          arr(`{"id":"a","section":"v","ramp":{"to":400,"bars":2}}`),
		"ramp bars":        arr(`{"id":"a","section":"v","ramp":{"to":80,"bars":0}}`),
		"time signature":   arr(`{"id":"a","section":"v","ts":"4/3"}`),
		"energy":           arr(`{"id":"a","section":"v","energy":6}`),
		"density":          arr(`{"id":"a","section":"v","jam":{"density":9}}`),
		"fill type":        arr(`{"id":"a","section":"v","jam":{"filltype":"bongos"}}`),
		"mute part":        arr(`{"id":"a","section":"v","jam":{"mute":["tuba"]}}`),
		"mute twice":       arr(`{"id":"a","section":"v","jam":{"mute":["bass","bass"]}}`),
		"jam value":        arr(`{"id":"a","section":"v","jam":{"riff":"Lead Guitar"}}`),
		"hold and stop":    arr(`{"id":"a","section":"v","hold":true,"stop":true}`),
		"label":            arr(`{"id":"a","section":"v","label":"` + strings.Repeat("x", 41) + `"}`),
		"too many items":   arr(many(129, func(i int) string { return fmt.Sprintf(`{"id":"a%d","section":"v"}`, i) })),
		"too long to play": long + many(2, func(i int) string { return fmt.Sprintf(`{"id":"a%d","section":"v"}`, i) }) + `]}`,
		"section jam":      `{"v":2,"sections":[{"id":"v","kind":"verse","jam":{"density":-1}}]}`,
	}
	for name, raw := range bad {
		if _, err := parseDraftStructure([]byte(raw)); err == nil {
			t.Errorf("%s: accepted", name)
		} else if _, ok := err.(userError); !ok {
			t.Errorf("%s: not a user error: %v", name, err)
		}
	}
	// 1024 bars as played is fine.
	if _, err := parseDraftStructure([]byte(long + `{"id":"a","section":"v"}]}`)); err != nil {
		t.Fatalf("1024 bars: %v", err)
	}
}

func TestDraftRiffsAndTechniques(t *testing.T) {
	riff := func(name, inst, notes string) string {
		tuning := `[40,45,50,55,59,64]`
		if inst == "bass" {
			tuning = `[28,33,38,43]`
		}
		return `{"name":"` + name + `","inst":"` + inst + `","tuning":` + tuning + `,"capo":0,"cells":4,"den":4,"bars":1,"notes":[` + notes + `]}`
	}
	sec := func(riffs ...string) string {
		return `{"v":2,"sections":[{"id":"v","kind":"verse","chords":[],"lyrics":[],"riffs":[` + strings.Join(riffs, ",") + `]}]}`
	}
	good := sec(riff("Lead (high)", "guitar", `{"start":0,"dur":6,"midi":45,"vel":100,"string":6,"fret":5,"tech":["h"]},{"start":6,"dur":6,"midi":47,"vel":100,"string":6,"fret":7,"tech":["b","~"],"bend":2},`+
		`{"start":12,"dur":12,"midi":47,"vel":100,"string":6,"fret":7,"tie":true},{"start":24,"dur":6,"midi":76,"vel":90,"string":1,"fret":12,"tech":["<>"]},{"start":30,"dur":3,"midi":40,"vel":90,"string":6,"fret":0,"tech":["x","pm"]}`),
		riff("Bass", "bass", `{"start":0,"dur":24,"midi":28,"vel":100,"string":4,"fret":0}`))
	st, err := parseDraftStructure([]byte(good))
	if err != nil {
		t.Fatal(err)
	}
	rs := st.Sections[0].Riffs
	if len(rs) != 2 || rs[0].Name != "Lead high" || !rs[0].Notes[2].Tie || rs[0].Notes[1].Bend != 2 {
		t.Fatalf("riffs: %+v", rs)
	}
	c := draftContent(&st)
	// Hammer-on after the 5, a bend after the 7 (the tied 7 isn't written again), a harmonic, a dead note.
	if !strings.Contains(c, "(Lead high)\n[tab]") || !strings.Contains(c, "e|-------<12>-----|") || !strings.Contains(c, "E|5h7b------x-----|") || !strings.Contains(c, "(Bass)\n[tab]\nG|") {
		t.Fatalf("content:\n%s", c)
	}
	note := func(extra string) string {
		return sec(riff("", "guitar", `{"start":0,"dur":6,"midi":40,"vel":100,"string":6,"fret":0`+extra+`}`))
	}
	bad := map[string]string{
		"five riffs":        sec(riff("", "guitar", ""), riff("", "guitar", ""), riff("", "guitar", ""), riff("", "guitar", ""), riff("", "guitar", "")),
		"riff name":         sec(riff(strings.Repeat("n", 41), "guitar", "")),
		"unknown technique": note(`,"tech":["tap"]`),
		"technique twice":   note(`,"tech":["h","h"]`),
		"bend without b":    note(`,"bend":2`),
		"bend too far":      note(`,"tech":["b"],"bend":5`),
		"too many":          note(`,"tech":["h","p","/","~","x","pm","<>"]`),
	}
	for name, raw := range bad {
		if _, err := parseDraftStructure([]byte(raw)); err == nil {
			t.Errorf("%s: accepted", name)
		} else if _, ok := err.(userError); !ok {
			t.Errorf("%s: not a user error: %v", name, err)
		}
	}
	if _, err := parseDraftStructure([]byte(note(`,"tech":["r"],"bend":1`))); err != nil {
		t.Fatalf("a release: %v", err)
	}
}

func TestTransposeChordName(t *testing.T) {
	for in, want := range map[string]string{"G": "A", "Em7": "F#m7", "F#m7/C#": "G#m7/D#", "Bb": "C", "Eb/G": "F/A", "C6/9": "D6/9", "N.C.": "N.C.",
		"Dsus4": "E", "A/E": "B/F#", "Gbmaj7": "Abmaj7"} {
		if in == "Dsus4" {
			want = "Esus4"
		}
		if got := transposeChordName(in, 2); got != want {
			t.Errorf("%s +2 = %s, want %s", in, got, want)
		}
	}
	if got := transposeChordName("C", -1); got != "B" {
		t.Errorf("C -1 = %s", got)
	}
	if got := transposeChordName("Db", 11); got != "C" {
		t.Errorf("Db +11 = %s", got)
	}
}

// A draft stored as v1 (before the arranger) is served as v2 and saves
// back unchanged in meaning; the editor's length goes onto the song.
func TestDraftStoredV1AndDuration(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	d := alice.newDraft("Old one")
	v1 := `{"v":1,"sections":[{"id":"v1","name":"Verse","kind":"verse","repeat":2,"chords":[["E","","",""]],"lyrics":[],` +
		`"riff":{"inst":"guitar","tuning":[40,45,50,55,59,64],"capo":0,"cells":4,"den":4,"bars":1,"notes":[{"start":0,"dur":12,"midi":40,"vel":100,"string":6,"fret":0}]}}]}`
	if _, err := e.store.db.Exec("UPDATE song_drafts SET structure = ? WHERE song_id = ?", v1, d.ID); err != nil {
		t.Fatal(err)
	}
	var got Draft
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &got)
	if got.Structure.V != 2 || len(got.Structure.Sections[0].Riffs) != 1 || got.Structure.Sections[0].Riff != nil {
		t.Fatalf("served: %+v", got.Structure)
	}
	old, _ := parseDraftStructure([]byte(v1))
	want := draftContent(&old)
	var res SaveResult
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": got.Rev, "structure": got.Structure, "duration_sec": 187}, &res)
	var song Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", d.ID), nil, &song)
	if song.Content != want || song.DurationSec == nil || *song.DurationSec != 187 {
		t.Fatalf("saved back: %q (want %q), duration %v", song.Content, want, song.DurationSec)
	}
	// The notebook's summary follows the played order.
	var nb Notebook
	alice.mustDo(200, "GET", "/api/drafts", nil, &nb)
	if len(nb.Drafts) != 1 || nb.Drafts[0].Bars != 2 || nb.Drafts[0].Strip != "V" {
		t.Fatalf("summary: %+v", nb.Drafts)
	}
	alice.mustDo(400, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": res.Draft.Rev, "duration_sec": -1}, nil)
	// 0 = not known.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": res.Draft.Rev, "duration_sec": 0}, nil)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", d.ID), nil, &song)
	if song.DurationSec != nil {
		t.Fatalf("duration kept: %v", *song.DurationSec)
	}
}
