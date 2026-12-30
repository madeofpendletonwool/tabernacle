package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// ---- migration ----

func TestMigration19To20(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:19] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
		if f := migrationsGo[i]; f != nil {
			tx, _ := db.Begin()
			if err := f(tx); err != nil {
				t.Fatal(err)
			}
			tx.Commit()
		}
	}
	db.Exec("PRAGMA user_version = 19")
	db.Exec(`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`)
	if _, err := db.Exec(`INSERT INTO songs (owner_id, title, artist, content, created_at, updated_at)
		VALUES (1, 'Wonderwall', 'Oasis', '[ch]G[/ch]', '2026-01-01T00:00:00Z', 'x')`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var v, draft int
	s.db.QueryRow("PRAGMA user_version").Scan(&v)
	if v != len(migrations) {
		t.Fatalf("version %d", v)
	}
	if err := s.db.QueryRow("SELECT draft FROM songs WHERE title = 'Wonderwall'").Scan(&draft); err != nil || draft != 0 {
		t.Fatalf("existing song: draft %d, %v", draft, err)
	}
	for _, tbl := range []string{"song_drafts", "draft_revisions", "draft_ideas", "draft_clips"} {
		var n int
		s.db.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?", tbl).Scan(&n)
		if n != 1 {
			t.Fatalf("no table %s", tbl)
		}
	}
	// Flipping the flag gives the song a new rev and regroups it.
	var rev0, rev1 int64
	s.db.QueryRow("SELECT rev FROM songs WHERE id = 1").Scan(&rev0)
	if _, err := s.db.Exec("UPDATE songs SET draft = 1 WHERE id = 1"); err != nil {
		t.Fatal(err)
	}
	s.FixGroups()
	var gk string
	s.db.QueryRow("SELECT rev, group_key FROM songs WHERE id = 1").Scan(&rev1, &gk)
	if rev1 <= rev0 || !strings.Contains(gk, "|~draft1") {
		t.Fatalf("rev %d → %d, group %q", rev0, rev1, gk)
	}
}

// ---- the structure and the song's text ----

func TestDraftContentFixtures(t *testing.T) {
	raw, err := os.ReadFile("web/src/lib/testdata/draft-content.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name      string          `json:"name"`
		Structure json.RawMessage `json:"structure"`
		Content   string          `json:"content"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) < 4 {
		t.Fatalf("%d cases", len(cases))
	}
	for _, c := range cases {
		st, err := parseDraftStructure(c.Structure)
		if err != nil {
			t.Fatalf("%s: %v", c.Name, err)
		}
		if got := draftContent(&st); got != c.Content {
			t.Errorf("%s:\ngot  %q\nwant %q", c.Name, got, c.Content)
		}
	}
}

func TestDraftStructureValidation(t *testing.T) {
	ok := `{"v":1,"sections":[{"id":"a","name":"Verse","kind":"verse","repeat":1,"chords":[["G","","",""]],"lyrics":[]}]}`
	if _, err := parseDraftStructure([]byte(ok)); err != nil {
		t.Fatal(err)
	}
	st, err := parseDraftStructure([]byte(`{"sections":[{"id":"a","name":" [Verse] ","kind":"","chords":[],"lyrics":[{"text":"hi\tthere  ","chords":[{"at":3,"chord":"D"},{"at":0,"chord":" G "}]}]}]}`))
	if err != nil {
		t.Fatal(err)
	}
	sec := st.Sections[0]
	if st.V != 2 || sec.Name != "Verse" || sec.Kind != "other" || sec.Repeat != 1 || sec.Lyrics[0].Text != "hi there" ||
		sec.Lyrics[0].Chords[0].Chord != "G" || sec.Lyrics[0].Chords[1].At != 3 {
		t.Fatalf("tidied: %+v", st)
	}
	// The word bank: tidied (trimmed, one line, no blanks or repeats), and not in the song's text.
	st, err = parseDraftStructure([]byte(`{"v":1,"sections":[{"id":"a","kind":"verse","lyrics":[{"text":"hello","chords":[]}]}],"words":["  fire\naway ","","Fire away","ember"]}`))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(st.Words, "|") != "fire away|ember" {
		t.Fatalf("word bank tidied: %q", st.Words)
	}
	plain, _ := parseDraftStructure([]byte(`{"v":1,"sections":[{"id":"a","kind":"verse","lyrics":[{"text":"hello","chords":[]}]}]}`))
	if got, want := draftContent(&st), draftContent(&plain); got != want || strings.Contains(got, "ember") {
		t.Fatalf("word bank changed the song text: %q vs %q", got, want)
	}
	if st, err := parseDraftStructure([]byte(`{"v":1,"sections":[],"words":["", " "]}`)); err != nil || st.Words != nil {
		t.Fatalf("blank word bank: %+v %v", st.Words, err)
	}
	if st, err := parseDraftStructure(nil); err != nil || st.Sections == nil {
		t.Fatalf("empty: %+v %v", st, err)
	}
	many := func(n int, f func(i int) string) string {
		var parts []string
		for i := 0; i < n; i++ {
			parts = append(parts, f(i))
		}
		return strings.Join(parts, ",")
	}
	sec1 := func(body string) string {
		return `{"v":1,"sections":[{"id":"a","name":"x","kind":"verse","repeat":1,"chords":[],"lyrics":[]` + body + `}]}`
	}
	bad := map[string]string{
		"unknown field":   `{"v":1,"sections":[],"bogus":1}`,
		"version":         `{"v":3,"sections":[]}`,
		"bad id":          `{"v":1,"sections":[{"id":"a b","kind":"verse","chords":[],"lyrics":[]}]}`,
		"duplicate id":    `{"v":1,"sections":[{"id":"a","kind":"verse"},{"id":"a","kind":"chorus"}]}`,
		"kind":            `{"v":1,"sections":[{"id":"a","kind":"refrain"}]}`,
		"repeat":          `{"v":1,"sections":[{"id":"a","kind":"verse","repeat":17}]}`,
		"chord name":      `{"v":1,"sections":[{"id":"a","kind":"verse","chords":[["H"]]}]}`,
		"chord injection": `{"v":1,"sections":[{"id":"a","kind":"verse","chords":[["G[/ch]x"]]}]}`,
		"empty bar":       `{"v":1,"sections":[{"id":"a","kind":"verse","chords":[[]]}]}`,
		"wide bar":        `{"v":1,"sections":[{"id":"a","kind":"verse","chords":[[` + many(17, func(int) string { return `""` }) + `]]}]}`,
		"too many bars":   `{"v":1,"sections":[{"id":"a","kind":"verse","chords":[` + many(65, func(int) string { return `["G"]` }) + `]}]}`,
		"sections":        `{"v":1,"sections":[` + many(49, func(i int) string { return fmt.Sprintf(`{"id":"s%d","kind":"verse"}`, i) }) + `]}`,
		"long line":       sec1(`,"lyrics":[{"text":"` + strings.Repeat("a", 201) + `","chords":[]}]`),
		"chord far away":  sec1(`,"lyrics":[{"text":"a","chords":[{"at":301,"chord":"G"}]}]`),
		"bad lyric chord": sec1(`,"lyrics":[{"text":"a","chords":[{"at":0,"chord":"xyz"}]}]`),
		"of missing":      `{"v":1,"sections":[{"id":"a","kind":"verse","of":"zz"}]}`,
		"of a repeat":     `{"v":1,"sections":[{"id":"a","kind":"verse"},{"id":"b","kind":"verse","of":"a"},{"id":"c","kind":"verse","of":"b"}]}`,
		"jam value":       sec1(`,"jam":{"drums":"Rock Beat"}`),
		"jam part":        `{"v":1,"sections":[],"jam":{"parts":{"tuba":{"vol":1}},"count_in":1,"click":false,"fills":true}}`,
		"jam volume":      `{"v":1,"sections":[],"jam":{"parts":{"drums":{"vol":3}},"count_in":1,"click":false,"fills":true}}`,
		"too big":         `{"v":1,"sections":[],"x":"` + strings.Repeat("a", maxDraftJSON) + `"}`,
		"bank entry":      `{"v":1,"sections":[],"words":["` + strings.Repeat("a", 81) + `"]}`,
		"bank size":       `{"v":1,"sections":[],"words":[` + many(201, func(i int) string { return fmt.Sprintf(`"w%d"`, i) }) + `]}`,
		"bank type":       `{"v":1,"sections":[],"words":[1]}`,
	}
	for name, raw := range bad {
		if _, err := parseDraftStructure([]byte(raw)); err == nil {
			t.Errorf("%s: accepted", name)
		} else if _, ok := err.(userError); !ok {
			t.Errorf("%s: not a user error: %v", name, err)
		}
	}
}

func TestDraftRiffValidation(t *testing.T) {
	riff := func(fields, notes string) string {
		if fields == "" {
			fields = `"inst":"guitar","tuning":[40,45,50,55,59,64],"capo":0,"cells":4,"den":4,"bars":2`
		}
		return `{"v":1,"sections":[{"id":"a","kind":"verse","chords":[],"lyrics":[],"riff":{` + fields + `,"notes":[` + notes + `]}}]}`
	}
	good := riff("", `{"start":0,"dur":6,"midi":40,"vel":100,"string":6,"fret":0},{"start":90,"dur":6,"midi":76,"vel":1,"string":1,"fret":12},{"start":12,"dur":3,"midi":52,"vel":127}`)
	st, err := parseDraftStructure([]byte(good))
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Sections[0].Riffs) != 1 || st.Sections[0].Riff != nil {
		t.Fatalf("v1 riff not moved into riffs: %+v", st.Sections[0])
	}
	r := &st.Sections[0].Riffs[0]
	if len(r.Notes) != 3 || r.Notes[2].String != nil || *r.Notes[1].Fret != 12 {
		t.Fatalf("riff read: %+v", r)
	}
	// It goes round as it came (no fields added or lost), and into the song's text as tab.
	b, _ := json.Marshal(st)
	if !strings.Contains(string(b), `{"start":12,"dur":3,"midi":52,"vel":127}`) {
		t.Fatalf("round trip: %s", b)
	}
	if c := draftContent(&st); !strings.Contains(c, "[tab]\ne|") || !strings.Contains(c, "E|0-") {
		t.Fatalf("content: %q", c)
	}
	// Drop D under a capo, a 4-string bass, and the jam's riff part.
	for _, ok := range []string{
		riff(`"inst":"guitar","tuning":[38,45,50,55,59,64],"capo":2,"cells":6,"den":8,"bars":1`, `{"start":0,"dur":12,"midi":40,"vel":90,"string":6,"fret":0}`),
		riff(`"inst":"bass","tuning":[28,33,38,43],"capo":0,"cells":4,"den":4,"bars":1`, `{"start":0,"dur":12,"midi":28,"vel":90,"string":4,"fret":0}`),
		`{"v":1,"sections":[],"jam":{"parts":{"riff":{"pattern":"bass","vol":0.8}},"count_in":1,"click":false,"fills":true}}`,
	} {
		if _, err := parseDraftStructure([]byte(ok)); err != nil {
			t.Errorf("refused %s: %v", ok, err)
		}
	}
	note := `{"start":0,"dur":6,"midi":40,"vel":100}`
	many := func(n int, f func(i int) string) string {
		var parts []string
		for i := 0; i < n; i++ {
			parts = append(parts, f(i))
		}
		return strings.Join(parts, ",")
	}
	long := `"inst":"guitar","tuning":[40,45,50,55,59,64],"capo":0,"cells":16,"den":16,"bars":64`
	bad := map[string]string{
		"instrument":          riff(`"inst":"banjo","tuning":[40,45,50,55,59,64],"capo":0,"cells":4,"den":4,"bars":2`, note),
		"too few strings":     riff(`"inst":"guitar","tuning":[40,45,50],"capo":0,"cells":4,"den":4,"bars":2`, note),
		"too many strings":    riff(`"inst":"bass","tuning":[23,28,33,38,43,48,53],"capo":0,"cells":4,"den":4,"bars":2`, note),
		"string out of range": riff(`"inst":"guitar","tuning":[10,45,50,55,59,64],"capo":0,"cells":4,"den":4,"bars":2`, note),
		"capo":                riff(`"inst":"guitar","tuning":[40,45,50,55,59,64],"capo":13,"cells":4,"den":4,"bars":2`, note),
		"cells":               riff(`"inst":"guitar","tuning":[40,45,50,55,59,64],"capo":0,"cells":17,"den":4,"bars":2`, note),
		"den":                 riff(`"inst":"guitar","tuning":[40,45,50,55,59,64],"capo":0,"cells":4,"den":3,"bars":2`, note),
		"bars":                riff(`"inst":"guitar","tuning":[40,45,50,55,59,64],"capo":0,"cells":4,"den":4,"bars":65`, note),
		"after the end":       riff("", `{"start":96,"dur":6,"midi":40,"vel":100}`),
		"before the start":    riff("", `{"start":-1,"dur":6,"midi":40,"vel":100}`),
		"no length":           riff("", `{"start":0,"dur":0,"midi":40,"vel":100}`),
		"pitch":               riff("", `{"start":0,"dur":6,"midi":128,"vel":100}`),
		"velocity":            riff("", `{"start":0,"dur":6,"midi":40,"vel":0}`),
		"string, no fret":     riff("", `{"start":0,"dur":6,"midi":40,"vel":100,"string":6}`),
		"string 7 of 6":       riff("", `{"start":0,"dur":6,"midi":40,"vel":100,"string":7,"fret":0}`),
		"fret 25":             riff("", `{"start":0,"dur":6,"midi":65,"vel":100,"string":6,"fret":25}`),
		"wrong fret":          riff("", `{"start":0,"dur":6,"midi":41,"vel":100,"string":6,"fret":0}`),
		"unknown note field":  riff("", `{"start":0,"dur":6,"midi":40,"vel":100,"slap":2}`),
		"too many notes":      riff(long, many(4097, func(i int) string { return fmt.Sprintf(`{"start":%d,"dur":1,"midi":40,"vel":9}`, i) })),
		"too many in all": `{"v":1,"sections":[` + many(3, func(s int) string {
			return fmt.Sprintf(`{"id":"s%d","kind":"verse","riff":{`+long+`,"notes":[`, s) + many(3000, func(i int) string { return fmt.Sprintf(`{"start":%d,"dur":1,"midi":40,"vel":9}`, i) }) + `]}}`
		}) + `]}`,
	}
	for name, raw := range bad {
		if _, err := parseDraftStructure([]byte(raw)); err == nil {
			t.Errorf("%s: accepted", name)
		} else if _, ok := err.(userError); !ok {
			t.Errorf("%s: not a user error: %v", name, err)
		}
	}
	// A full riff fits within the size limit.
	if _, err := parseDraftStructure([]byte(riff(long, many(4096, func(i int) string {
		return fmt.Sprintf(`{"start":%d,"dur":12,"midi":76,"vel":100,"string":1,"fret":12}`, i*3)
	})))); err != nil {
		t.Fatalf("a full riff: %v", err)
	}
}

// ---- drafts over HTTP ----

func structureJSON(sections ...string) json.RawMessage {
	return json.RawMessage(`{"v":1,"sections":[` + strings.Join(sections, ",") + `]}`)
}

const verseG = `{"id":"v1","name":"Verse","kind":"verse","repeat":1,"chords":[["G","","",""],["D","","",""]],"lyrics":[{"text":"secret words here","chords":[{"at":0,"chord":"G"}]}]}`

func (c *client) newDraft(title string) Draft {
	c.env.t.Helper()
	var d Draft
	c.mustDo(201, "POST", "/api/drafts", map[string]any{"title": title, "key": "G", "bpm": 96, "time_signature": "4/4",
		"structure": structureJSON(verseG)}, &d)
	return d
}

func TestDraftCRUDAndRevisions(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	bobID := e.userID("bob")

	d := alice.newDraft("Night drive")
	if !d.Draft || d.Stage != "" || d.Feel != "straight" || d.Rev != 1 || d.Key != "G" || d.BPM == nil || *d.BPM != 96 ||
		len(d.Structure.Sections) != 1 || d.Access != AccessOwner {
		t.Fatalf("created: %+v", d)
	}
	// The song's text is made from the structure.
	var song Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", d.ID), nil, &song)
	if !song.Draft || !song.Written || !strings.Contains(song.Content, "[Verse]\n[ch]G[/ch]\nsecret words here") || song.Type != "Chords" {
		t.Fatalf("song: %+v", song)
	}
	// Editing the text by hand doesn't fight the notebook.
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", d.ID), map[string]any{"content": "hand edit"}, &song)
	if strings.Contains(song.Content, "hand edit") {
		t.Fatal("content patch went through on a notebook song")
	}

	// Save: new structure, title, feel.
	chorus := `{"id":"c1","name":"Chorus","kind":"chorus","repeat":2,"chords":[["C","","",""]],"lyrics":[]}`
	var res SaveResult
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": 1, "title": "Night Drive", "feel": "swing",
		"stage": "written", "structure": structureJSON(verseG, chorus)}, &res)
	if res.Draft.Rev != 2 || res.Draft.Title != "Night Drive" || res.Draft.Feel != "swing" || len(res.Draft.Structure.Sections) != 2 {
		t.Fatalf("saved: %+v", res)
	}
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", d.ID), nil, &song)
	if !strings.Contains(song.Content, "[Chorus x2]\n| [ch]C[/ch] |") || song.Title != "Night Drive" {
		t.Fatalf("content after save: %q", song.Content)
	}
	// Bad input.
	alice.mustDo(400, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": 2, "structure": json.RawMessage(`{"v":1,"sections":[{"id":"a","kind":"nope"}]}`)}, nil)
	alice.mustDo(400, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": 2, "bpm": 900}, nil)
	alice.mustDo(400, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": 2, "time_signature": "four"}, nil)

	// Bob can't see or save it.
	bob.mustDo(404, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, nil)
	bob.mustDo(404, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": 2}, nil)
	// Shared to view: he can read, not save. To edit: he saves.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, bobID), map[string]string{"permission": "view"}, nil)
	bob.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, nil)
	bob.mustDo(403, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": 2}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, bobID), map[string]string{"permission": "edit"}, nil)
	tick(time.Minute)
	bob.mustDo(200, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": 2, "title": "Bob's take"}, &res)
	if res.Draft.Rev != 3 || res.Draft.UpdatedBy == nil || res.Draft.UpdatedBy.ID != bobID {
		t.Fatalf("bob's save: %+v", res)
	}
	// Alice's save is based on what was there before his: turned away, with
	// his version to merge into. The merge picks her title; his is kept.
	var stale struct{ Draft Draft }
	alice.mustDo(409, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": 2, "title": "Alice's take"}, &stale)
	if stale.Draft.Title != "Bob's take" || stale.Draft.Rev != 3 {
		t.Fatalf("stale: %+v", stale)
	}
	alice.mustDo(409, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"title": "No base"}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": 3, "keep_other": true, "title": "Alice's take"}, &res)
	if res.Draft.Title != "Alice's take" || res.Draft.Rev != 4 {
		t.Fatalf("merged: %+v", res)
	}

	// History: created, then (5 minutes on) an automatic snapshot, the
	// conflict's overwritten version; restore one.
	tick(6 * time.Minute)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": 4, "title": "Later"}, &res)
	var revs []DraftRevision
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d/revisions", d.ID), nil, &revs)
	reasons := map[string]DraftRevision{}
	for _, r := range revs {
		if _, ok := reasons[r.Reason]; !ok {
			reasons[r.Reason] = r
		}
	}
	if _, ok := reasons["created"]; !ok || reasons["conflict"].Title != "Bob's take" || reasons["auto"].Title != "Later" {
		t.Fatalf("revisions: %+v", revs)
	}
	if reasons["created"].Preview != "V" || reasons["created"].Bars != 2 {
		t.Fatalf("created revision: %+v", reasons["created"])
	}
	var restored Draft
	alice.mustDo(200, "POST", fmt.Sprintf("/api/drafts/%d/revisions/%d/restore", d.ID, reasons["created"].ID), nil, &restored)
	if restored.Title != "Night drive" || len(restored.Structure.Sections) != 1 || restored.Feel != "straight" {
		t.Fatalf("restored: %+v", restored)
	}
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d/revisions", d.ID), nil, &revs)
	// ("Later" was the newest entry already, so there's no second one of it.)
	if revs[0].Reason != "now" || len(revs[0].Changes) != 0 || revs[1].Reason != "restore" || revs[2].Title != "Later" {
		t.Fatalf("after restore: %+v", revs[:3])
	}
	bob.mustDo(404, "POST", fmt.Sprintf("/api/drafts/%d/revisions/%d/restore", d.ID, 999999), nil, nil)
	// Only so many revisions are kept.
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &res.Draft)
	for i := 0; i < maxAutoRevs+45; i++ {
		tick(draftSnapEvery)
		alice.mustDo(200, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": res.Draft.Rev, "title": fmt.Sprintf("v%d", i)}, &res)
	}
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d/revisions", d.ID), nil, &revs)
	if len(revs) < keepNewestRevs || len(revs) > keepNewestRevs+15 {
		t.Fatalf("%d revisions kept", len(revs))
	}

	// The notebook lists it, with a preview.
	var nb Notebook
	alice.mustDo(200, "GET", "/api/drafts", nil, &nb)
	if len(nb.Drafts) != 1 || nb.Drafts[0].Strip != "V" || len(nb.Drafts[0].Preview) != 2 || !nb.Drafts[0].Shared || !nb.Drafts[0].Mine {
		t.Fatalf("notebook: %+v", nb)
	}
	bob.mustDo(200, "GET", "/api/drafts", nil, &nb)
	if len(nb.Drafts) != 0 || len(nb.Shared) != 1 || nb.Shared[0].Access != AccessEdit {
		t.Fatalf("bob's notebook: %+v", nb)
	}

	// Promote: an ordinary song now (owner only); and back.
	bob.mustDo(403, "POST", fmt.Sprintf("/api/drafts/%d/promote", d.ID), nil, nil)
	var pd Draft
	alice.mustDo(200, "POST", fmt.Sprintf("/api/drafts/%d/promote", d.ID), nil, &pd)
	if pd.Draft || pd.Stage != "done" {
		t.Fatalf("promoted: %+v", pd)
	}
	alice.mustDo(200, "POST", fmt.Sprintf("/api/drafts/%d/promote", d.ID), map[string]bool{"draft": true}, &pd)
	if !pd.Draft {
		t.Fatalf("back to draft: %+v", pd)
	}
	// An ordinary song isn't a notebook song.
	plain := alice.newSong("Plain")
	alice.mustDo(404, "GET", fmt.Sprintf("/api/drafts/%d", plain), nil, nil)
	alice.mustDo(404, "POST", fmt.Sprintf("/api/drafts/%d/promote", plain), nil, nil)

	// Saving a copy of a shared idea puts it in your own notebook, private.
	var cp struct{ ID int64 }
	bob.mustDo(201, "POST", fmt.Sprintf("/api/songs/%d/copy", d.ID), nil, &cp)
	var bd Draft
	bob.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", cp.ID), nil, &bd)
	if !bd.Draft || bd.Access != AccessOwner || len(bd.Structure.Sections) == 0 {
		t.Fatalf("copy: %+v", bd)
	}
	// Deleting the song deletes its notebook data.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", d.ID), nil, nil)
	var n int
	e.store.db.QueryRow("SELECT (SELECT COUNT(*) FROM song_drafts WHERE song_id = ?) + (SELECT COUNT(*) FROM draft_revisions WHERE song_id = ?)", d.ID, d.ID).Scan(&n)
	if n != 0 {
		t.Fatalf("%d notebook rows left", n)
	}
}

// ---- privacy ----

func TestDraftPrivacy(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, carolID := e.threeUsers()
	aliceID := e.userID("alice")
	// Bob is alice's friend, and she shares her library with friends;
	// carol is in her band, which she shares her library with.
	befriend(t, alice, bob, aliceID, bobID)
	alice.prefs(map[string]any{"share_library": true, "activity": true, "adds": true, "favorites": true, "practice": true})
	gid := alice.newGroup("Hounds")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/groups/%d/members/%d", gid, carolID), nil, nil)
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/groups/%d/me", gid), map[string]any{"share_library": true}, nil)
	tick(time.Minute)

	song := alice.importSong("Public Tune", "Alice Band", "[ch]G[/ch]\nzebra lyric")
	d := alice.newDraft("Secret Idea")
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d?open=1", d.ID), nil, nil) // practice
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", d.ID), map[string]any{"favorite": true}, nil)
	tick(time.Minute)

	type view struct {
		song, lib, search, feedAny, home, versions bool
	}
	look := func(c *client, id int64) view {
		t.Helper()
		var v view
		v.song = c.do("GET", fmt.Sprintf("/api/songs/%d", id), nil, nil) == 200
		var page LibraryPage
		c.mustDo(200, "GET", "/api/library?scope=all&limit=200", nil, &page)
		for _, r := range page.Rows {
			if r.ID == id {
				v.lib = true
			}
		}
		var sr SearchResult
		c.mustDo(200, "GET", "/api/search?q=secret", nil, &sr)
		for _, g := range append(append(sr.Songs, sr.Lyrics...), sr.Chords...) {
			if g.Open == id {
				v.search = true
			}
		}
		for _, card := range c.feed().Cards {
			for _, s := range card.Songs {
				if s.ID != nil && *s.ID == id || s.Title == "Secret Idea" {
					v.feedAny = true
				}
			}
		}
		var h Home
		c.mustDo(200, "GET", "/api/home", nil, &h)
		v.home = everyHomeSong(h)[id]
		var vs []Song
		v.versions = c.do("GET", fmt.Sprintf("/api/songs/%d/versions", id), nil, &vs) == 200 && len(vs) > 0
		return v
	}
	// Friends and bandmates see the song, not the draft.
	for name, c := range map[string]*client{"friend": bob, "bandmate": carol} {
		if v := look(c, song); !v.song || !v.lib {
			t.Fatalf("%s can't see the ordinary song: %+v", name, v)
		}
		if v := look(c, d.ID); v != (view{}) {
			t.Fatalf("%s sees the draft: %+v", name, v)
		}
		var g GroupLibrary
		if name == "bandmate" {
			c.mustDo(200, "GET", fmt.Sprintf("/api/groups/%d/songs", gid), nil, &g)
			for _, s := range g.Songs {
				if s.ID == d.ID {
					t.Fatal("the draft is in the band's library")
				}
			}
		}
		var recs Recommendations
		c.mustDo(200, "GET", "/api/recommendations", nil, &recs)
		for _, r := range recs.Songs {
			if r.Song.ID == d.ID {
				t.Fatalf("%s is recommended the draft", name)
			}
		}
		var prof Profile
		c.mustDo(200, "GET", "/api/profile/alice", nil, &prof)
		if b, _ := json.Marshal(prof); strings.Contains(string(b), "Secret Idea") {
			t.Fatalf("%s sees the draft on alice's profile", name)
		}
	}
	// Alice sees her own draft everywhere but Home's "recently added".
	if v := look(alice, d.ID); !v.song || !v.lib || !v.search {
		t.Fatalf("alice: %+v", v)
	}
	var h Home
	alice.mustDo(200, "GET", "/api/home", nil, &h)
	if hasID(h.Recent, d.ID) {
		t.Fatal("the draft is in alice's recently added")
	}

	// Shared with bob (one by one): he sees it, and one "shared a song
	// idea" item, never adds/favourites/practice of it. Carol still doesn't.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, bobID), map[string]string{"permission": "view"}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, bobID), map[string]string{"permission": "edit"}, nil)
	if v := look(bob, d.ID); !v.song || !v.lib || !v.search {
		t.Fatalf("bob after the share: %+v", v)
	}
	ideaCards := 0
	for _, c := range bob.feed().Cards {
		for _, s := range c.Songs {
			if s.ID != nil && *s.ID == d.ID {
				if c.Kind != ActIdeaShared {
					t.Fatalf("bob's feed has a %s card for the draft", c.Kind)
				}
				ideaCards++
			}
		}
	}
	if ideaCards != 1 {
		t.Fatalf("%d idea cards", ideaCards)
	}
	if v := look(carol, d.ID); v.song || v.lib || v.feedAny {
		t.Fatalf("carol after bob's share: %+v", v)
	}
	// With the band: carol too.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/groups/%d", d.ID, gid), map[string]string{"permission": "view"}, nil)
	if v := look(carol, d.ID); !v.song || !v.lib {
		t.Fatalf("carol after the band share: %+v", v)
	}
	var n int
	e.store.db.QueryRow("SELECT COUNT(*) FROM activity WHERE song_id = ? AND kind = ?", d.ID, ActIdeaShared).Scan(&n)
	if n != 1 {
		t.Fatalf("%d idea_shared rows", n)
	}

	// Another draft, never shared, promoted: friends see it as a new song.
	d2 := alice.newDraft("Finished Song")
	if v := look(bob, d2.ID); v.song {
		t.Fatal("bob sees the second draft")
	}
	tick(time.Minute)
	alice.mustDo(200, "POST", fmt.Sprintf("/api/drafts/%d/promote", d2.ID), nil, nil)
	if v := look(bob, d2.ID); !v.song || !v.lib {
		t.Fatalf("bob after the promotion: %+v", v)
	}
	if feedSongs(bob.feed())[ActSongAdded+":Finished Song"] == nil {
		t.Fatalf("no new-song item after the promotion: %v", feedSongs(bob.feed()))
	}
	// And the library index agrees with SQL throughout.
	checkLibraryAgainstSQL(t, e, []int64{aliceID, bobID, carolID})
}

// checkLibraryAgainstSQL: everyone's library (the in-memory index) is
// exactly the songs songVisible gives them.
func checkLibraryAgainstSQL(t *testing.T, e *testEnv, users []int64) {
	t.Helper()
	for _, u := range users {
		want := map[int64]bool{}
		rows, err := e.store.db.Query("SELECT s.id FROM songs s WHERE "+songVisible, sql.Named("u", u))
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var id int64
			rows.Scan(&id)
			want[id] = true
		}
		rows.Close()
		got := map[int64]bool{}
		e.store.withLibrary(u, func(c *libCache, v *libView) error {
			for _, g := range v.groups {
				for _, s := range g.songs {
					got[s.ID] = true
				}
			}
			return nil
		})
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("user %d: index %v, SQL %v", u, got, want)
		}
	}
}

// ---- ideas and recordings ----

// A few bytes that sniff as WebM.
var fakeWebM = append([]byte{0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01}, bytes.Repeat([]byte("opus"), 300)...)

func (c *client) uploadClip(fields map[string]string, data []byte) (int, Clip) {
	c.env.t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for k, v := range fields {
		mw.WriteField(k, v)
	}
	fw, _ := mw.CreateFormFile("file", "riff.webm")
	fw.Write(data)
	mw.Close()
	req, _ := http.NewRequest("POST", c.env.srv.URL+"/api/clips", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("X-Requested-With", "fetch")
	res, err := c.hc.Do(req)
	if err != nil {
		c.env.t.Fatal(err)
	}
	defer res.Body.Close()
	var cl Clip
	json.NewDecoder(res.Body).Decode(&cl)
	return res.StatusCode, cl
}

func (c *client) getRaw(path string) (int, string, []byte) {
	c.env.t.Helper()
	req, _ := http.NewRequest("GET", c.env.srv.URL+path, nil)
	res, err := c.hc.Do(req)
	if err != nil {
		c.env.t.Fatal(err)
	}
	defer res.Body.Close()
	var b bytes.Buffer
	b.ReadFrom(res.Body)
	return res.StatusCode, res.Header.Get("Content-Type"), b.Bytes()
}

func TestClipsAndIdeas(t *testing.T) {
	fileGCGrace = 0
	t.Cleanup(func() { fileGCGrace = time.Hour })
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	bobID := e.userID("bob")
	d := alice.newDraft("Riffs")

	// A recording on a section of the draft.
	code, cl := alice.uploadClip(map[string]string{"song_id": fmt.Sprint(d.ID), "section_id": "v1", "name": "Main riff", "duration_ms": "4200"}, fakeWebM)
	if code != 201 || cl.Mime != "audio/webm" || cl.SectionID != "v1" || cl.Name != "Main riff" || cl.DurationMs != 4200 || !cl.Mine {
		t.Fatalf("upload: %d %+v", code, cl)
	}
	code, ct, body := alice.getRaw(cl.URL)
	if code != 200 || ct != "audio/webm" || !bytes.Equal(body, fakeWebM) {
		t.Fatalf("serve: %d %s %d bytes", code, ct, len(body))
	}
	var dd Draft
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &dd)
	if len(dd.Clips) != 1 || dd.Clips[0].ID != cl.ID {
		t.Fatalf("draft clips: %+v", dd.Clips)
	}
	// Not for bob until it's shared; then to hear, not to delete.
	if code, _, _ := bob.getRaw(cl.URL); code != 404 {
		t.Fatalf("bob hears it: %d", code)
	}
	if code, _ := bob.uploadClip(map[string]string{"song_id": fmt.Sprint(d.ID)}, fakeWebM); code != 404 {
		t.Fatalf("bob uploads to it: %d", code)
	}
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, bobID), map[string]string{"permission": "view"}, nil)
	if code, _, _ := bob.getRaw(cl.URL); code != 200 {
		t.Fatalf("bob after the share: %d", code)
	}
	bob.mustDo(403, "DELETE", fmt.Sprintf("/api/clips/%d", cl.ID), nil, nil)
	bob.mustDo(403, "PATCH", fmt.Sprintf("/api/clips/%d", cl.ID), map[string]string{"name": "mine now"}, nil)
	if code, _ := bob.uploadClip(map[string]string{"song_id": fmt.Sprint(d.ID)}, fakeWebM); code != 403 {
		t.Fatalf("viewer uploads: %d", code)
	}
	// Public links never carry recordings.
	var link PublicLink
	alice.mustDo(200, "POST", fmt.Sprintf("/api/songs/%d/link", d.ID), nil, &link)
	if code, _, _ := e.client().getRaw(cl.URL); code != 401 && code != 404 {
		t.Fatalf("signed out: %d", code)
	}

	// Not audio, nothing to attach to, both.
	if code, _ := alice.uploadClip(map[string]string{"song_id": fmt.Sprint(d.ID)}, []byte("<html>hello</html>")); code != 400 {
		t.Fatalf("html accepted: %d", code)
	}
	if code, _ := alice.uploadClip(map[string]string{}, fakeWebM); code != 400 {
		t.Fatalf("unattached accepted: %d", code)
	}
	plain := alice.newSong("Plain song")
	if code, _ := alice.uploadClip(map[string]string{"song_id": fmt.Sprint(plain)}, fakeWebM); code != 403 {
		t.Fatalf("clip on an ordinary song: %d", code)
	}

	// Rename and move to another section.
	var renamed Clip
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/clips/%d", cl.ID), map[string]string{"name": "Riff A", "section_id": "c1"}, &renamed)
	if renamed.Name != "Riff A" || renamed.SectionID != "c1" {
		t.Fatalf("renamed: %+v", renamed)
	}

	// The inbox: a voice memo idea, then into the draft.
	var idea Idea
	alice.mustDo(201, "POST", "/api/ideas", map[string]any{"kind": "audio", "title": "Hum in the car"}, &idea)
	if code, _ := alice.uploadClip(map[string]string{"idea_id": fmt.Sprint(idea.ID)}, append([]byte("OggS"), fakeWebM[4:]...)); code != 201 {
		t.Fatalf("idea upload: %d", code)
	}
	if code, _ := bob.uploadClip(map[string]string{"idea_id": fmt.Sprint(idea.ID)}, fakeWebM); code != 404 {
		t.Fatalf("bob uploads to alice's idea: %d", code)
	}
	var prog Idea
	alice.mustDo(201, "POST", "/api/ideas", map[string]any{"kind": "progression", "body": "G D Em C", "key": "G"}, &prog)
	alice.mustDo(400, "POST", "/api/ideas", map[string]any{"kind": "video"}, nil)
	var nb Notebook
	alice.mustDo(200, "GET", "/api/drafts", nil, &nb)
	if len(nb.Ideas) != 2 || len(nb.Ideas[1].Clips) != 1 || nb.Ideas[1].Clips[0].Mime != "audio/ogg" || nb.Usage.Count != 2 || nb.Usage.Bytes == 0 {
		t.Fatalf("inbox: %+v usage %+v", nb.Ideas, nb.Usage)
	}
	bob.mustDo(200, "GET", "/api/ideas", nil, &[]Idea{})
	bob.mustDo(404, "DELETE", fmt.Sprintf("/api/ideas/%d", idea.ID), nil, nil)
	alice.mustDo(204, "POST", fmt.Sprintf("/api/ideas/%d/use", idea.ID), map[string]any{"song_id": d.ID, "section_id": "v1"}, nil)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &dd)
	if len(dd.Clips) != 2 || dd.Clips[1].SectionID != "v1" || dd.Clips[1].IdeaID != nil {
		t.Fatalf("after using the idea: %+v", dd.Clips)
	}
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/ideas/%d", prog.ID), map[string]any{"body": "G C D"}, &prog)
	if prog.Body != "G C D" {
		t.Fatalf("patched idea: %+v", prog)
	}
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/ideas/%d", prog.ID), nil, nil)

	// Backups list the recordings' files.
	hashes, err := queryFileHashes(e.store.db)
	if err != nil {
		t.Fatal(err)
	}
	have := map[string]bool{}
	for _, h := range hashes {
		have[h] = true
	}
	if !have[sha256Hex(fakeWebM)] || len(hashes) != 2 {
		t.Fatalf("backup hashes: %v", hashes)
	}

	// The quota.
	t.Setenv("TABERNACLE_AUDIO_QUOTA_MB", "0")
	if code, _ := alice.uploadClip(map[string]string{"song_id": fmt.Sprint(d.ID)}, fakeWebM); code != 400 {
		t.Fatalf("over quota: %d", code)
	}
	var usage ClipUsage
	alice.mustDo(200, "GET", "/api/clips/usage", nil, &usage)
	if usage.Quota != 0 || usage.Bytes == 0 {
		t.Fatalf("usage: %+v", usage)
	}
	var st Stats
	alice.mustDo(200, "GET", "/api/admin/stats", nil, &st)
	if st.Storage.Audio != usage.Bytes || st.Storage.AudioClips != 2 || st.Storage.Drafts != 1 {
		t.Fatalf("admin storage: %+v", st.Storage)
	}

	// Deleting: the file goes once nothing uses it.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/clips/%d", cl.ID), nil, nil)
	if _, err := e.store.collectFiles(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(blobPath(e.store.filesDir(), sha256Hex(fakeWebM))); !os.IsNotExist(err) {
		t.Fatalf("the deleted recording's file is still there: %v", err)
	}
	if _, err := os.Stat(blobPath(e.store.filesDir(), hashes[0])); err != nil && hashes[0] != sha256Hex(fakeWebM) {
		t.Fatal("the other recording's file went too")
	}
}
