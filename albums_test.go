package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// The browser works out the same facts from an open draft (facts.ts).
func TestSongFacts(t *testing.T) {
	raw, err := os.ReadFile("web/src/lib/write/album/facts.fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name      string
		Structure json.RawMessage
		Takes     map[string]takeTimes
		Mix       string
		Song      playedAs
		Print     string
		Want      SongFacts
	}
	if err := json.Unmarshal(raw, &cases); err != nil || len(cases) < 3 {
		t.Fatal(err, len(cases))
	}
	for _, c := range cases {
		st, err := readStoredStructure(string(c.Structure))
		if err != nil {
			t.Fatal(c.Name, err)
		}
		if got := songFacts(&st, takeDates{at: c.Takes, mix: c.Mix, print: c.Print}, c.Song); !reflect.DeepEqual(got, c.Want) {
			t.Errorf("%s:\n got %+v\nwant %+v", c.Name, got, c.Want)
		}
	}
}

func (c *client) newAlbum(p map[string]any) Album {
	c.env.t.Helper()
	var a Album
	c.mustDo(201, "POST", "/api/albums", p, &a)
	return a
}

func (c *client) onAlbum(want int, method string, id int64, path string, body any) Album {
	c.env.t.Helper()
	var a Album
	if want >= 400 {
		c.mustDo(want, method, fmt.Sprintf("/api/albums/%d%s", id, path), body, nil)
		return a
	}
	c.mustDo(want, method, fmt.Sprintf("/api/albums/%d%s", id, path), body, &a)
	return a
}

// titles: the running order, placeholders in brackets.
func titles(a Album) string {
	var out []string
	for _, t := range a.Tracks {
		switch {
		case t.Gone:
			out = append(out, "gone")
		case t.Song != nil:
			out = append(out, t.Song.Title)
		default:
			out = append(out, "["+t.Title+"]")
		}
	}
	return strings.Join(out, " ")
}

const setupJSON = `{"tracks":[{"name":"Vox","kind":"vocal","vol":0.9,"pan":0,"fx":{"reverb":{"on":true,"kind":"hall","mix":0.2}}},{"name":"Bass","kind":"bass","vol":1,"pan":-0.1}],
	"mix":{"vol":0.8,"limiter":true},"jam":{"parts":{"drums":{"pattern":"rock","vol":0.7}},"count_in":2,"click":true,"fills":false}}`

func TestAlbums(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	a := alice.newAlbum(map[string]any{"title": " Kitchen Songs ", "artist": "Me", "preset": "rpm-album", "start_date": "2027-02-01",
		"deadline": "2027-03-01T23:59:00-12:00", "goal": map[string]any{"min": 10, "sec": 2100}})
	if a.Title != "Kitchen Songs" || *a.StartDate != "2027-02-01" || *a.Deadline != "2027-03-02T11:59:00Z" || *a.Goal.Min != 10 || a.Goal.Max != nil || *a.Goal.Sec != 2100 {
		t.Fatalf("new album: %+v", a)
	}
	for _, bad := range []map[string]any{{"start_date": "Feb 1"}, {"deadline": "soon"}, {"goal": map[string]any{"min": 0}}, {"goal": map[string]any{"min": 5, "max": 4}}, {"preset": "x"}, {"template_id": 99}, {"dismiss": []string{"no spaces"}}} {
		alice.onAlbum(400, "PATCH", a.ID, "", bad)
	}

	// Songs and placeholders, in order.
	one, two := alice.newDraft("One"), alice.newDraft("Two")
	alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"song_id": one.ID})
	alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"title": "Closer", "note": "slow", "key": "Em", "bpm": 70, "energy": 1, "mood": "calm"})
	a = alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"song_id": two.ID, "position": 1})
	if titles(a) != "One Two [Closer]" || a.Tracks[0].Song.Facts == nil || a.Tracks[0].Song.Facts.Lines != 1 || !a.Tracks[0].Song.Written {
		t.Fatalf("tracks: %s %+v", titles(a), a.Tracks[0].Song)
	}
	alice.onAlbum(400, "POST", a.ID, "/tracks", map[string]any{"song_id": one.ID})
	alice.onAlbum(404, "POST", a.ID, "/tracks", map[string]any{"song_id": 9999})
	alice.onAlbum(400, "POST", a.ID, "/tracks", map[string]any{"title": "x", "energy": 6})
	if got := alice.onAlbum(200, "GET", a.ID, "", nil); titles(got) != titles(a) {
		t.Fatalf("a refused track left something: %s", titles(got))
	}
	ids := func(a Album) (out []int64) {
		for _, x := range a.Tracks {
			out = append(out, x.ID)
		}
		return
	}
	was := ids(a)
	// An order from before a track was added, with one that's gone: nothing is lost.
	a = alice.onAlbum(200, "PUT", a.ID, "/order", map[string]any{"tracks": []int64{was[2], 777, was[0], was[2]}})
	if titles(a) != "[Closer] One Two" {
		t.Fatalf("order: %s", titles(a))
	}

	// A song's stage is the song's; one not written here keeps it on the track.
	alice.onAlbum(400, "PATCH", a.ID, fmt.Sprintf("/tracks/%d", was[0]), map[string]any{"stage": "done"})
	plain := alice.newSong("Cover")
	a = alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"song_id": plain})
	last := a.Tracks[3]
	if last.Song.Written || last.Song.Facts != nil {
		t.Fatalf("a plain song: %+v", last.Song)
	}
	a = alice.onAlbum(200, "PATCH", a.ID, fmt.Sprintf("/tracks/%d", last.ID), map[string]any{"stage": "tracked", "mood": "warm"})
	if a.Tracks[3].Stage != "tracked" || a.Tracks[3].Mood != "warm" {
		t.Fatalf("track: %+v", a.Tracks[3])
	}
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/drafts/%d", one.ID), map[string]any{"base_rev": one.Rev, "stage": "mixed"}, nil)
	if a = alice.onAlbum(200, "GET", a.ID, "", nil); a.Tracks[1].Song.Stage != "mixed" {
		t.Fatalf("the song's stage: %+v", a.Tracks[1].Song)
	}

	// The brief: words one by one, references to songs and in words.
	a = alice.onAlbum(200, "PATCH", a.ID, "", map[string]any{"theme": "winter", "rules": []string{"no cymbals", " No Cymbals", ""}, "words": []string{"frost"},
		"refs": []map[string]any{{"text": "Big Star"}, {"song_id": plain, "text": "the drums"}}})
	a = alice.onAlbum(200, "PATCH", a.ID, "", map[string]any{"add_words": []string{"ember", "FROST"}})
	a = alice.onAlbum(200, "PATCH", a.ID, "", map[string]any{"drop_words": []string{"frost"}, "dismiss": []string{"no-quiet", "meter:4-4"}})
	if fmt.Sprint(a.Rules, a.Words, a.Dismissed) != "[no cymbals] [ember] [no-quiet meter:4-4]" || a.Theme != "winter" || a.Refs[1].Song.Title != "Cover" {
		t.Fatalf("brief: %+v", a)
	}

	// On a second album too. Taking a track off or deleting an album leaves the songs.
	b := alice.newAlbum(map[string]any{"title": "B-sides"})
	alice.onAlbum(200, "POST", b.ID, "/tracks", map[string]any{"song_id": one.ID})
	a = alice.onAlbum(200, "DELETE", a.ID, fmt.Sprintf("/tracks/%d", a.Tracks[2].ID), nil)
	alice.onAlbum(404, "DELETE", a.ID, "/tracks/12345", nil)
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/albums/%d", b.ID), nil, nil)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", one.ID), nil, nil)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", two.ID), nil, nil)

	// A deleted song leaves its title, key and tempo; a reference to one goes.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", one.ID), nil, nil)
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", plain), nil, nil)
	a = alice.onAlbum(200, "GET", a.ID, "", nil)
	if titles(a) != "[Closer] [One] [Cover]" || a.Tracks[1].Key != "G" || *a.Tracks[1].BPM != 96 || a.Tracks[2].Stage != "" || len(a.Refs) != 1 {
		t.Fatalf("after deleting songs: %s %+v", titles(a), a.Refs)
	}
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/albums/%d", a.ID), nil, nil)
	var n int
	e.store.db.QueryRow("SELECT (SELECT COUNT(*) FROM album_tracks) + (SELECT COUNT(*) FROM album_refs)").Scan(&n)
	var left int
	e.store.db.QueryRow("SELECT COUNT(*) FROM songs").Scan(&left)
	if n != 0 || left != 1 {
		t.Fatalf("%d rows left behind, %d songs", n, left)
	}
}

func TestAlbumStartFromTemplate(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	var list []SoundTemplate
	for _, bad := range []string{`{"tracks":[]}`, `{"tracks":[{"name":"x","kind":"kazoo","vol":1,"pan":0}]}`, `{"tracks":[{"name":"x","kind":"bass","vol":9,"pan":0}]}`,
		`{"tracks":[{"name":"x","kind":"bass","vol":1,"pan":0,"regions":[]}]}`, `{"tracks":[` + strings.Repeat(`{"name":"x","kind":"bass","vol":1,"pan":0},`, 8) + `{"name":"x","kind":"bass","vol":1,"pan":0}]}`} {
		alice.mustDo(400, "POST", "/api/templates", map[string]any{"name": "Bad", "setup": json.RawMessage(bad)}, nil)
	}
	alice.mustDo(400, "POST", "/api/templates", map[string]any{"name": " ", "setup": json.RawMessage(setupJSON)}, nil)
	alice.mustDo(200, "POST", "/api/templates", map[string]any{"name": "Living room", "setup": json.RawMessage(setupJSON)}, &list)
	id := list[0].ID

	a := alice.newAlbum(map[string]any{"title": "LP", "artist": "The Kitchen", "template_id": id})
	a = alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"title": "Closer", "key": "Em", "bpm": 70, "energy": 1, "mood": "calm", "note": "slow"})
	path := fmt.Sprintf("/tracks/%d/start", a.Tracks[0].ID)
	a = alice.onAlbum(200, "POST", a.ID, path, nil)
	x := a.Tracks[0]
	if x.Song == nil || x.Song.Title != "Closer" || *x.Energy != 1 || x.Mood != "calm" || x.Note != "slow" || !x.Song.Draft {
		t.Fatalf("started: %+v", x)
	}
	var d Draft
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", x.Song.ID), nil, &d)
	if d.Key != "Em" || *d.BPM != 70 || d.Artist != "The Kitchen" || d.Stage != "" || len(d.Structure.Tracks) != 2 || d.Structure.Tracks[0].Name != "Vox" ||
		d.Structure.Tracks[0].FX.Reverb == nil || d.Structure.Mix.Vol != 0.8 || d.Structure.Jam.CountIn != 2 || len(d.Structure.Sections) != 0 {
		t.Fatalf("draft: %+v", d)
	}
	alice.onAlbum(400, "POST", a.ID, path, nil)

	// Only its owner's: to see, use or change.
	var theirs []SoundTemplate
	bob.mustDo(200, "GET", "/api/templates", nil, &theirs)
	if len(theirs) != 0 {
		t.Fatal("bob sees a template")
	}
	bob.mustDo(404, "PATCH", fmt.Sprintf("/api/templates/%d", id), map[string]any{"name": "Mine"}, nil)
	bob.mustDo(404, "DELETE", fmt.Sprintf("/api/templates/%d", id), nil, nil)
	bob.mustDo(400, "POST", "/api/albums", map[string]any{"title": "x", "template_id": id}, nil)

	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/templates/%d", id), map[string]any{"name": "Attic"}, &list)
	if list[0].Name != "Attic" || len(list[0].Setup.Tracks) != 2 {
		t.Fatalf("renamed: %+v", list)
	}
	alice.mustDo(200, "DELETE", fmt.Sprintf("/api/templates/%d", id), nil, nil)
	if a = alice.onAlbum(200, "GET", a.ID, "", nil); a.TemplateID != nil || titles(a) != "Closer" {
		t.Fatalf("album after its template: %+v", a)
	}
}

// An album is its owner's alone, and says nothing about a song they can't see.
func TestAlbumPrivacy(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	bobID := bob.me(t).ID
	a := alice.newAlbum(map[string]any{"title": "Mine"})
	a = alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"title": "x"})
	tid := a.Tracks[0].ID
	for _, c := range [][2]string{{"GET", ""}, {"PATCH", ""}, {"DELETE", ""}, {"PUT", "/order"}, {"POST", "/tracks"}, {"PATCH", fmt.Sprintf("/tracks/%d", tid)}, {"DELETE", fmt.Sprintf("/tracks/%d", tid)}, {"POST", fmt.Sprintf("/tracks/%d/start", tid)}} {
		bob.onAlbum(404, c[0], a.ID, c[1], map[string]any{})
	}
	if s := e.client().do("GET", fmt.Sprintf("/api/albums/%d", a.ID), nil, nil); s != 401 {
		t.Fatal("signed out:", s)
	}
	// A track of one album through another.
	b := bob.newAlbum(map[string]any{"title": "Bob's"})
	bob.onAlbum(404, "PATCH", b.ID, fmt.Sprintf("/tracks/%d", tid), map[string]any{"title": "y"})
	bob.onAlbum(404, "DELETE", b.ID, fmt.Sprintf("/tracks/%d", tid), nil)
	bob.onAlbum(404, "POST", b.ID, fmt.Sprintf("/tracks/%d/start", tid), nil)

	// Alice's song on Bob's album, while it's shared.
	d := alice.newDraft("Secret Title")
	bob.onAlbum(404, "POST", b.ID, "/tracks", map[string]any{"song_id": d.ID})
	bob.onAlbum(404, "PATCH", b.ID, "", map[string]any{"refs": []map[string]any{{"song_id": d.ID}}})
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, bobID), map[string]any{"permission": "view"}, nil)
	bob.onAlbum(200, "PATCH", b.ID, "", map[string]any{"refs": []map[string]any{{"text": "own words", "song_id": d.ID}}})
	b = bob.onAlbum(200, "POST", b.ID, "/tracks", map[string]any{"song_id": d.ID, "note": "for the end"})
	if titles(b) != "Secret Title" || b.Refs[0].Song == nil || b.Tracks[0].Song.Access != "view" {
		t.Fatalf("shared: %+v", b)
	}
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, bobID), nil, nil)
	b = bob.onAlbum(200, "GET", b.ID, "", nil)
	raw, _ := json.Marshal(b)
	if titles(b) != "gone" || !b.Refs[0].Gone || b.Tracks[0].Note != "for the end" || strings.Contains(string(raw), "Secret") || strings.Contains(string(raw), `"G"`) {
		t.Fatalf("unshared: %s", raw)
	}
	var h Home
	bob.mustDo(200, "GET", "/api/home", nil, &h)
	if h.Album == nil || titles(*h.Album) != "gone" {
		t.Fatalf("home: %+v", h.Album)
	}
	files := unzip(t, bob.exportLibrary())
	if strings.Contains(files["manifest.json"], "Secret") || !strings.Contains(files["manifest.json"], "Bob's") {
		t.Fatal(files["manifest.json"])
	}
	// A reference kept as it is while others change, though its song can't be named.
	b = bob.onAlbum(200, "PATCH", b.ID, "", map[string]any{"refs": []map[string]any{{"text": "new"}, {"text": "own words", "keep": 0}}})
	if len(b.Refs) != 2 || !b.Refs[1].Gone {
		t.Fatalf("refs: %+v", b.Refs)
	}
	// Deleted by its owner, it leaves an empty place, not its title.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", d.ID), nil, nil)
	if b = bob.onAlbum(200, "GET", b.ID, "", nil); titles(b) != "[]" || b.Tracks[0].Key != "" {
		t.Fatalf("deleted: %+v", b.Tracks[0])
	}
}

func TestHomeAlbum(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	home := func() string {
		var h Home
		alice.mustDo(200, "GET", "/api/home", nil, &h)
		if h.Album == nil {
			return ""
		}
		return h.Album.Title
	}
	in := func(d time.Duration) string { return time.Now().Add(d).UTC().Format(time.RFC3339) }
	if home() != "" {
		t.Fatal("an album out of nowhere")
	}
	alice.newAlbum(map[string]any{"title": "Long over", "deadline": in(-60 * 24 * time.Hour)})
	alice.newAlbum(map[string]any{"title": "Later", "deadline": in(60 * 24 * time.Hour)})
	soon := alice.newAlbum(map[string]any{"title": "Soon", "deadline": in(5 * 24 * time.Hour)})
	alice.newAlbum(map[string]any{"title": "Someday"})
	if h := home(); h != "Soon" {
		t.Fatal(h)
	}
	alice.onAlbum(200, "PATCH", soon.ID, "", map[string]any{"archived": true})
	if h := home(); h != "Later" {
		t.Fatal(h)
	}
}

func TestAlbumExportRoundTrip(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	var list []SoundTemplate
	alice.mustDo(200, "POST", "/api/templates", map[string]any{"name": "Living room", "setup": json.RawMessage(setupJSON)}, &list)
	d := alice.newDraft("One")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/drafts/%d", d.ID), map[string]any{"base_rev": d.Rev, "stage": "mixed"}, nil)
	a := alice.newAlbum(map[string]any{"title": "LP", "preset": "rpm-ep", "start_date": "2027-02-01", "deadline": "2027-03-02T11:59:00Z",
		"goal": map[string]any{"min": 4, "max": 9, "sec": 900}, "theme": "winter", "rules": []string{"no cymbals"}, "words": []string{"frost"},
		"refs": []map[string]any{{"song_id": d.ID}, {"text": "Big Star"}}, "template_id": list[0].ID})
	alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"title": "Closer", "note": "slow", "key": "Em", "bpm": 70, "energy": 1, "mood": "calm"})
	a = alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"song_id": d.ID, "energy": 4, "position": 0})
	zipped := alice.exportLibrary()

	// Back into the same library: nothing changes.
	if res := alice.importLibrary(zipped); res.AlbumsCreated+res.AlbumsUpdated+res.TemplatesAdded != 0 || len(res.Skipped) != 0 {
		t.Fatalf("again: %+v", res)
	}
	// Into another: all of it. (A draft arrives as a plain song; its stage stays on the track.)
	res := bob.importLibrary(zipped)
	if res.AlbumsCreated != 1 || res.TemplatesAdded != 1 || len(res.Skipped) != 0 {
		t.Fatalf("elsewhere: %+v", res)
	}
	var got []Album
	bob.mustDo(200, "GET", "/api/albums", nil, &got)
	b := got[0]
	if titles(b) != "One [Closer]" || b.Tracks[0].Stage != "mixed" || *b.Tracks[0].Energy != 4 || b.Tracks[1].Key != "Em" || *b.Tracks[1].BPM != 70 || b.Tracks[1].Mood != "calm" {
		t.Fatalf("tracks: %+v", b.Tracks)
	}
	if b.TemplateID == nil || *b.TemplateID == list[0].ID || b.Refs[0].Song == nil || b.Refs[0].Song.ID == d.ID || b.Refs[1].Text != "Big Star" {
		t.Fatalf("links: %+v", b)
	}
	b.ID, b.TemplateID, b.Refs, b.Tracks = a.ID, a.TemplateID, a.Refs, a.Tracks
	if !reflect.DeepEqual(a, b) {
		t.Fatalf("album:\n%+v\n%+v", a, b)
	}
	if res := bob.importLibrary(zipped); res.AlbumsCreated+res.AlbumsUpdated+res.TemplatesAdded != 0 {
		t.Fatalf("twice: %+v", res)
	}
}

func TestAlbumBackupRestore(t *testing.T) {
	e, _ := newBackupEnv(t, nil)
	alice, _ := e.adminAndUser()
	a := alice.newAlbum(map[string]any{"title": "LP"})
	alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"song_id": alice.newDraft("One").ID})
	var snap BackupInfo
	alice.mustDo(201, "POST", "/api/backups", nil, &snap)
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/albums/%d", a.ID), nil, nil)
	alice.mustDo(200, "POST", "/api/backups/"+snap.Name+"/restore", map[string]string{"confirm": snap.Name}, nil)
	if got := alice.onAlbum(200, "GET", a.ID, "", nil); titles(got) != "One" {
		t.Fatalf("restored: %+v", got)
	}
}

// Migration 23: the old status becomes the stage where it says something the song doesn't.
func TestMigration22To23(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	for i, m := range migrations[:22] {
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
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("PRAGMA user_version = 22")
	exec(`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`)
	tracks := `{"v":2,"sections":[],"tracks":[{"id":"t1","name":"","kind":"bass","vol":1,"pan":0,"regions":[]}]}`
	for i, d := range [][2]string{{"idea", `{"v":2,"sections":[]}`}, {"writing", `{"v":1,"sections":[]}`}, {"demo", `{"v":2,"sections":[]}`}, {"demo", tracks}, {"done", tracks}} {
		exec(`INSERT INTO songs (id, owner_id, title, artist, content, draft, created_at, updated_at) VALUES (?, 1, 'Idea', '', '', 1, 'x', 'x')`, i+1)
		exec(`INSERT INTO song_drafts (song_id, status, structure, created_at, updated_at) VALUES (?, ?, ?, 'x', 'x')`, i+1, d[0], d[1])
	}
	exec(`INSERT INTO draft_revisions (song_id, rev, snapshot, reason, saved_at) VALUES (1, 0, '{"title":"Was done","artist":"","key":"","capo":0,"bpm":null,"time_signature":"4/4","feel":"straight","status":"done","structure":{"v":1,"sections":[]}}', 'auto', 'x')`)
	db.Close()

	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for i, want := range []string{"", "", "arranged", "", "done"} {
		d, err := s.GetDraft(1, int64(i+1))
		if err != nil || d.Stage != want {
			t.Errorf("draft %d: %q, want %q (%v)", i+1, d.Stage, want, err)
		}
	}
	var statuses string
	s.db.QueryRow("SELECT group_concat(status, ' ') FROM song_drafts").Scan(&statuses)
	if statuses != "idea writing demo demo done" {
		t.Errorf("the old statuses: %s", statuses)
	}
	// A version from before stages: put back, it's done again.
	revs, err := s.DraftRevisions(1, 1)
	if err != nil || len(revs) != 2 {
		t.Fatal(revs, err)
	}
	if d, err := s.RestoreDraft(1, 1, revs[1].ID); err != nil || d.Stage != "done" || d.Title != "Was done" {
		t.Fatalf("restored: %+v %v", d, err)
	}
	// An app from before stages still saves.
	d, _ := s.GetDraft(1, 3)
	if r, err := s.SaveDraft(1, 3, DraftInput{BaseRev: d.Rev, Status: "writing"}); err != nil || r.Draft.Stage != "arranged" {
		t.Fatal(r, err)
	}
	d, _ = s.GetDraft(1, 3)
	if r, err := s.SaveDraft(1, 3, DraftInput{BaseRev: d.Rev, Status: "done"}); err != nil || r.Draft.Stage != "done" {
		t.Fatal(r, err)
	}
}
