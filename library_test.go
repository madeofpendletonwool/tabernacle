package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

// raw sends a request with a non-JSON body.
func (c *client) raw(method, path string, body []byte, ctype string) (int, []byte) {
	c.env.t.Helper()
	req, _ := http.NewRequest(method, c.env.srv.URL+path, bytes.NewReader(body))
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	req.Header.Set("X-Requested-With", "fetch")
	res, err := c.hc.Do(req)
	if err != nil {
		c.env.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, b
}

func (c *client) exportLibrary() []byte {
	c.env.t.Helper()
	status, b := c.raw("GET", "/api/library/export", nil, "")
	if status != 200 {
		c.env.t.Fatalf("export: %d %s", status, b)
	}
	return b
}

func (c *client) importLibrary(zipData []byte) LibraryImportResult {
	c.env.t.Helper()
	status, b := c.raw("POST", "/api/library/import", zipData, "application/zip")
	if status != 200 {
		c.env.t.Fatalf("import: %d %s", status, b)
	}
	var r LibraryImportResult
	json.Unmarshal(b, &r)
	return r
}

func unzip(t *testing.T, data []byte) map[string]string {
	t.Helper()
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, f := range zr.File {
		rc, _ := f.Open()
		b, _ := io.ReadAll(rc)
		rc.Close()
		out[f.Name] = string(b)
	}
	return out
}

// seedBob gives bob a UG song with his settings, a hand-written one, a
// setlist holding both plus a song alice shares with him, and his notes on
// alice's song. Alice has private things too.
func seedLibrary(t *testing.T, e *testEnv) (alice, bob *client, bobUG, bobHand int64) {
	alice, bob, _, bobID, _ := e.threeUsers()
	var r struct{ ID int64 }
	bob.mustDo(201, "POST", "/api/songs", map[string]any{"format": "ug", "content": "[Verse]\n[ch]Em7[/ch]   [ch]G[/ch]\nSunday is gonna be",
		"ug_id": 27596, "title": "Wonderwall", "artist": "Oasis", "type": "Chords", "capo": 2,
		"source_url": "https://tabs.ultimate-guitar.com/tab/oasis/wonderwall-chords-27596", "ug_song_id": 1234, "version": 2,
		"artist_url": "https://www.ultimate-guitar.com/artist/oasis_6"}, &r)
	bobUG = r.ID
	instr := "piano"
	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", bobUG), map[string]any{"favorite": true, "transpose": -2, "my_capo": 4,
		"instrument": instr, "notes": "watch the bridge", "scroll_speed": 7}, nil)
	var s Song
	bob.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "My Tune", "artist": "Bob", "content": "[ch]C[/ch] hello\nla la"}, &s)
	bobHand = s.ID

	aliceShared := alice.newSong("Alice Shared")
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", aliceShared), map[string]any{"content": "SHARED-TEXT-SECRET", "notes": "alice-own-note"}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", aliceShared, bobID), map[string]any{}, nil)
	alicePrivate := alice.newSong("Alice Private")
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", alicePrivate), map[string]any{"content": "PRIVATE-TEXT", "notes": "private-note"}, nil)
	alice.newSetlist("Alice Gig", alicePrivate)

	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", aliceShared), map[string]any{"notes": "bob-notes-on-alice", "transpose": 3}, nil)
	bob.newSetlist("Friday", bobHand, bobUG)
	return alice, bob, bobUG, bobHand
}

func TestLibraryExportContentsAndScope(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	_, bob, _, _ := seedLibrary(t, e)
	data := bob.exportLibrary()
	files := unzip(t, data)

	if files["README.txt"] == "" {
		t.Fatal("no README")
	}
	wantSongs := []string{"songs/Bob - My Tune.txt", "songs/Oasis - Wonderwall (Chords) v2.txt"}
	for _, f := range wantSongs {
		if _, ok := files[f]; !ok {
			t.Fatalf("missing %s; have %v", f, keys(files))
		}
	}
	if len(files) != 4 {
		t.Fatalf("files: %v", keys(files))
	}
	if files["songs/Oasis - Wonderwall (Chords) v2.txt"] != "[Verse]\n[ch]Em7[/ch]   [ch]G[/ch]\nSunday is gonna be" {
		t.Fatalf("song text: %q", files["songs/Oasis - Wonderwall (Chords) v2.txt"])
	}
	var m libraryManifest
	if err := json.Unmarshal([]byte(files["manifest.json"]), &m); err != nil {
		t.Fatal(err)
	}
	if m.Format != libraryFormat || m.Version != 1 || m.User.Username != "bob" || len(m.Songs) != 2 || len(m.Setlists) != 1 {
		t.Fatalf("manifest: %+v", m)
	}
	var ww libSong
	for _, s := range m.Songs {
		if s.Title == "Wonderwall" {
			ww = s
		}
	}
	p := ww.Prefs
	if ww.UGID == nil || *ww.UGID != 27596 || ww.Capo != 2 || p == nil || !p.Favorite || p.Transpose != -2 ||
		p.MyCapo == nil || *p.MyCapo != 4 || p.Instrument == nil || *p.Instrument != "piano" || p.Notes != "watch the bridge" || p.ScrollSpeed != 7 {
		t.Fatalf("wonderwall: %+v prefs %+v", ww, p)
	}
	if ww.ArtistRef == "" || len(m.Artists) != 2 {
		t.Fatalf("artists: %+v", m.Artists)
	}
	for _, a := range m.Artists {
		if a.Name == "Oasis" && (a.UGArtistID == nil || *a.UGArtistID != 6) {
			t.Fatalf("oasis: %+v", a)
		}
	}
	if len(m.SharedSongs) != 1 || m.SharedSongs[0].Owner != "alice" || m.SharedSongs[0].Prefs == nil ||
		m.SharedSongs[0].Prefs.Notes != "bob-notes-on-alice" || m.SharedSongs[0].Prefs.Transpose != 3 {
		t.Fatalf("shared: %+v", m.SharedSongs)
	}
	if l := m.Setlists[0]; l.Name != "Friday" || len(l.Songs) != 2 {
		t.Fatalf("setlist: %+v", l)
	}

	// Nothing of anyone else's beyond what bob can already see: no text of
	// alice's songs, none of her notes, none of her private songs or setlists.
	all := string(data) + strings.Join(values(files), "\n")
	for _, secret := range []string{"SHARED-TEXT-SECRET", "PRIVATE-TEXT", "alice-own-note", "private-note", "Alice Private", "Alice Gig", "carol"} {
		if strings.Contains(all, secret) {
			t.Fatalf("export leaks %q", secret)
		}
	}

	// Signed out: no export.
	if status, _ := e.client().raw("GET", "/api/library/export", nil, ""); status != 401 {
		t.Fatalf("anonymous export: %d", status)
	}
}

func keys(m map[string]string) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}

func values(m map[string]string) []string {
	var out []string
	for _, v := range m {
		out = append(out, v)
	}
	return out
}

func TestLibraryRoundTrip(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	_, bob, bobUG, bobHand := seedLibrary(t, e)
	export := bob.exportLibrary()

	// Into an empty account on another server.
	e2 := newEnv(t, AuthConfig{})
	dana := e2.client()
	dana.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "dana", "password": "dana-password"}, nil)
	r := dana.importLibrary(export)
	if r.SongsCreated != 2 || r.SetlistsCreated != 1 || r.SongsUpdated != 0 {
		t.Fatalf("first import: %+v", r)
	}
	// Alice's song isn't on this server: the settings for it are skipped.
	if r.SettingsApplied != 0 || len(r.Skipped) != 1 || !strings.Contains(r.Skipped[0], "alice") {
		t.Fatalf("skipped: %+v", r.Skipped)
	}
	var songs []Song
	dana.mustDo(200, "GET", "/api/songs?sort=title", nil, &songs)
	if len(songs) != 2 {
		t.Fatalf("songs: %+v", songs)
	}
	var full Song
	for _, s := range songs {
		if s.Title == "Wonderwall" {
			dana.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", s.ID), nil, &full)
		}
	}
	if full.Content != "[Verse]\n[ch]Em7[/ch]   [ch]G[/ch]\nSunday is gonna be" || full.UGID == nil || *full.UGID != 27596 ||
		!full.Favorite || full.Transpose != -2 || full.MyCapo == nil || *full.MyCapo != 4 || full.Instrument == nil || *full.Instrument != "piano" ||
		full.Notes != "watch the bridge" || full.Capo != 2 || full.Version == nil || *full.Version != 2 || full.ArtistID == nil {
		t.Fatalf("wonderwall after import: %+v", full)
	}
	var art ArtistDetail
	dana.mustDo(200, "GET", fmt.Sprintf("/api/artists/%d", *full.ArtistID), nil, &art)
	if art.UGArtistID == nil || *art.UGArtistID != 6 {
		t.Fatalf("artist: %+v", art.Artist)
	}
	var lists []Setlist
	dana.mustDo(200, "GET", "/api/setlists", nil, &lists)
	var friday Setlist
	dana.mustDo(200, "GET", fmt.Sprintf("/api/setlists/%d", lists[0].ID), nil, &friday)
	if len(lists) != 1 || len(friday.Songs) != 2 || friday.Songs[0].Title != "My Tune" || friday.Songs[1].Title != "Wonderwall" {
		t.Fatalf("setlist: %+v", friday)
	}

	// Again: nothing new, nothing duplicated.
	r = dana.importLibrary(export)
	if r.SongsCreated != 0 || r.SongsUnchanged != 2 || r.SetlistsCreated != 0 || r.SetlistsUnchanged != 1 {
		t.Fatalf("re-import: %+v", r)
	}
	dana.mustDo(200, "GET", "/api/songs", nil, &songs)
	dana.mustDo(200, "GET", "/api/setlists", nil, &lists)
	if len(songs) != 2 || len(lists) != 1 {
		t.Fatalf("duplicates: %d songs, %d setlists", len(songs), len(lists))
	}

	// Back into bob's own account: everything matches what's there.
	r = bob.importLibrary(export)
	if r.SongsCreated != 0 || r.SongsUnchanged != 2 || r.SetlistsUnchanged != 1 || r.SettingsApplied != 0 {
		t.Fatalf("own re-import: %+v", r)
	}
	bob.mustDo(200, "GET", "/api/songs", nil, &songs)
	if len(songs) != 2 {
		t.Fatalf("bob's songs: %d", len(songs))
	}

	// An older export never overwrites newer edits...
	clock = func() time.Time { return time.Now().Add(time.Hour) }
	defer func() { clock = time.Now }()
	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", bobHand), map[string]any{"content": "edited later"}, nil)
	bob.importLibrary(export)
	var s Song
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", bobHand), nil, &s)
	if s.Content != "edited later" {
		t.Fatalf("old export clobbered an edit: %q", s.Content)
	}
	// ...but a newer one updates, and a deleted song comes back.
	newer := bob.exportLibrary()
	bob.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", bobUG), nil, nil)
	r = dana.importLibrary(newer)
	if r.SongsUpdated != 1 || r.SongsCreated != 0 {
		t.Fatalf("newer export into dana: %+v", r)
	}
	r = bob.importLibrary(newer)
	if r.SongsCreated != 1 || r.SongsUnchanged != 1 {
		t.Fatalf("restore deleted: %+v", r)
	}
}

func TestLibraryImportSharedSettings(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, _, _ := seedLibrary(t, e)
	export := bob.exportLibrary()
	// Bob's settings on alice's song are lost (e.g. he cleared them); the
	// import puts them back, because it's still shared with him.
	var shared []Song
	bob.mustDo(200, "GET", "/api/songs?scope=shared", nil, &shared)
	e.store.db.Exec("DELETE FROM user_song_prefs WHERE song_id = ? AND user_id = (SELECT id FROM users WHERE username = 'bob')", shared[0].ID)
	r := bob.importLibrary(export)
	if r.SettingsApplied != 1 {
		t.Fatalf("result: %+v", r)
	}
	var s Song
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", shared[0].ID), nil, &s)
	if s.Notes != "bob-notes-on-alice" || s.Transpose != 3 {
		t.Fatalf("settings: %+v", s)
	}
	// Alice's own settings and text are untouched.
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", shared[0].ID), nil, &s)
	if s.Notes != "alice-own-note" || s.Content != "SHARED-TEXT-SECRET" {
		t.Fatalf("alice's song changed: %+v", s)
	}
	// Carol importing bob's export can't reach alice's song: not shared with her.
	carol := e.client()
	carol.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": "carol", "password": "carol-password"}, nil)
	r = carol.importLibrary(export)
	if r.SettingsApplied != 0 || r.SongsCreated != 2 {
		t.Fatalf("carol: %+v", r)
	}
	carol.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", shared[0].ID), nil, nil)
}

func TestLibraryImportRejectsBadFiles(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	mk := func(files map[string]string) []byte {
		var buf bytes.Buffer
		zw := zip.NewWriter(&buf)
		for n, c := range files {
			w, _ := zw.Create(n)
			w.Write([]byte(c))
		}
		zw.Close()
		return buf.Bytes()
	}
	cases := map[string][]byte{
		"not a zip":   []byte("hello"),
		"no manifest": mk(map[string]string{"songs/a.txt": "x"}),
		"bad json":    mk(map[string]string{"manifest.json": "{"}),
		"wrong kind":  mk(map[string]string{"manifest.json": `{"format":"other","version":1}`}),
		"too new":     mk(map[string]string{"manifest.json": `{"format":"tabernacle-library","version":99}`}),
	}
	for name, data := range cases {
		if status, b := alice.raw("POST", "/api/library/import", data, "application/zip"); status != 400 {
			t.Errorf("%s: %d %s", name, status, b)
		}
	}
	// A re-zipped folder still works, and missing song files are reported.
	r := alice.importLibrary(mk(map[string]string{
		"export/manifest.json": `{"format":"tabernacle-library","version":1,"songs":[
			{"ref":"s1","file":"songs/a.txt","title":"A","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"},
			{"ref":"s2","file":"songs/b.txt","title":"B"}]}`,
		"export/songs/a.txt": "[ch]G[/ch]",
	}))
	if r.SongsCreated != 1 || len(r.Skipped) != 1 {
		t.Fatalf("re-zipped: %+v", r)
	}
	// Writes need the CSRF header, and a session.
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/library/import", bytes.NewReader([]byte("x")))
	req.Header.Set("Content-Type", "application/zip")
	res, _ := alice.hc.Do(req)
	if res.StatusCode != 403 {
		t.Fatalf("no CSRF header: %d", res.StatusCode)
	}
	if status, _ := e.client().raw("POST", "/api/library/import", mk(nil), "application/zip"); status != 401 {
		t.Fatalf("anonymous: %d", status)
	}
}

func TestSongFileNames(t *testing.T) {
	v := 3
	cases := map[string]string{
		songFileName("AC/DC", "Back In Black", "Tabs", nil):     "AC_DC - Back In Black (Tabs)",
		songFileName("", "  ", "", nil):                         "Untitled",
		songFileName("A", "What?: <x>", "Chords", &v):           "A - What__ _x_ (Chords) v3",
		songFileName("", "..\\..\\etc", "", nil):                "_.._etc",
		songFileName("", "tab\x00\nline", "", nil):              "tabline",
		songFileName("", strings.Repeat("é", 300), "", nil)[:4]: "éé",
	}
	for got, want := range cases {
		if got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
	used := map[string]bool{}
	if a, b := uniqueName(used, "songs/X", ".txt"), uniqueName(used, "songs/x", ".txt"); a != "songs/X.txt" || b != "songs/x (2).txt" {
		t.Fatalf("unique: %s %s", a, b)
	}
}
