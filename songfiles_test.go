package main

import (
	"archive/zip"
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// upload sends files (name → bytes) to an import and returns its answer.
func (c *client) upload(importID int64, files map[string][]byte) (int, uploadAnswer) {
	c.env.t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for name, data := range files {
		w, _ := mw.CreateFormFile("file", name)
		w.Write(data)
	}
	mw.Close()
	req, _ := http.NewRequest("POST", fmt.Sprintf("%s/api/files/imports/%d/files", c.env.srv.URL, importID), &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("X-Requested-With", "fetch")
	res, err := c.hc.Do(req)
	if err != nil {
		c.env.t.Fatal(err)
	}
	defer res.Body.Close()
	var out uploadAnswer
	json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

type uploadAnswer struct {
	Results []FileResult `json:"results"`
	Import  FileImport   `json:"import"`
	Error   string       `json:"error"`
}

func (c *client) startImport() int64 {
	var f FileImport
	c.mustDo(201, "POST", "/api/files/imports", map[string]any{"label": "test"}, &f)
	return f.ID
}

// uploadOne imports one file and returns its song id.
func (c *client) uploadOne(name string, data []byte) int64 {
	c.env.t.Helper()
	code, a := c.upload(c.startImport(), map[string][]byte{name: data})
	if code != 200 || len(a.Results) != 1 || a.Results[0].Status != "imported" {
		c.env.t.Fatalf("upload %s: %d %+v", name, code, a)
	}
	return a.Results[0].SongID
}

func (c *client) get(path string) (int, []byte, http.Header) {
	c.env.t.Helper()
	res, err := c.hc.Get(c.env.srv.URL + path)
	if err != nil {
		c.env.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, b, res.Header
}

func TestMigration17To18(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:17] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 17")
	db.Exec(`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`)
	if _, err := db.Exec(`INSERT INTO songs (owner_id, title, artist, content, created_at, updated_at) VALUES (1, 'Wonderwall', 'Oasis', '[ch]G[/ch] today is', '2026-01-01T00:00:00Z', 'x')`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var v int
	s.db.QueryRow("PRAGMA user_version").Scan(&v)
	if v != len(migrations) {
		t.Fatalf("version %d", v)
	}
	song, err := s.GetSong(1, 1)
	if err != nil || song.File != nil || song.Title != "Wonderwall" {
		t.Fatalf("old song: %+v %v", song, err)
	}
	var n int
	s.db.QueryRow("SELECT COUNT(*) FROM songs WHERE import_id IS NULL").Scan(&n)
	if n != 1 {
		t.Fatal("import_id column")
	}
}

func TestUploadDedupeAndSearch(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	imp := alice.startImport()
	code, a := alice.upload(imp, map[string][]byte{
		"The Testers/riff.gp5":     fixture(t, "riff.gp5"),
		"riff copy.gp5":            fixture(t, "riff.gp5"), // same bytes, same request
		"Choir/hymn.musicxml":      fixture(t, "song.musicxml"),
		"broken.gp5":               []byte("FICHIER GUITAR PRO v5.00 but nothing else really"),
		"notes.txt":                []byte("hello"),
		"Some Band/Great Song.gp5": fixture(t, "blank.gp5"),
		"Ana Example/waltz.gp4":    fixture(t, "waltz.gp4"),
	})
	if code != 200 {
		t.Fatalf("upload: %d %+v", code, a)
	}
	count := map[string]int{}
	for _, r := range a.Results {
		count[r.Status]++
	}
	if count["imported"] != 4 || count["duplicate"] != 1 || count["failed"] != 2 {
		t.Fatalf("results: %+v", a.Results)
	}
	if a.Import.Imported != 4 || a.Import.Duplicates != 1 || a.Import.Failed != 2 {
		t.Fatalf("import counts: %+v", a.Import)
	}
	// Again: everything is a duplicate now.
	_, again := alice.upload(alice.startImport(), map[string][]byte{"x/riff.gp5": fixture(t, "riff.gp5")})
	if again.Results[0].Status != "duplicate" || again.Results[0].SongID == 0 {
		t.Fatalf("re-upload: %+v", again.Results)
	}
	// Bob may import the same file: it's stored once.
	bob.uploadOne("riff.gp5", fixture(t, "riff.gp5"))
	var blobs int
	filepath.Walk(e.store.filesDir(), func(p string, fi os.FileInfo, err error) error {
		if err == nil && !fi.IsDir() {
			blobs++
		}
		return nil
	})
	if blobs != 4 {
		t.Fatalf("%d files on disk, want 4", blobs)
	}

	var f FileImport
	alice.mustDo(200, "GET", fmt.Sprintf("/api/files/imports/%d", imp), nil, &f)
	if len(f.Failures) != 2 {
		t.Fatalf("failures: %+v", f.Failures)
	}
	bob.mustDo(404, "GET", fmt.Sprintf("/api/files/imports/%d", imp), nil, nil)
	code, _ = bob.upload(imp, map[string][]byte{"x.gp5": fixture(t, "riff.gp5")})
	if code != 404 {
		t.Fatalf("bob uploading into alice's import: %d", code)
	}

	// The songs: names from the file, or from folders when the file has none.
	var songs []Song
	alice.mustDo(200, "GET", "/api/songs", nil, &songs)
	byTitle := map[string]Song{}
	for _, s := range songs {
		byTitle[s.Title] = s
	}
	riff := byTitle["Fixture Riff"]
	if riff.Type != "Guitar Pro" || riff.Format != "file" || riff.File == nil || riff.File.Format != "gp5" || riff.Artist != "The Testers" ||
		riff.BPM == nil || *riff.BPM != 132 || riff.BPMSource != "file" || riff.Tuning != "D A D G B E" || riff.Capo != 2 {
		t.Fatalf("riff: %+v", riff)
	}
	if g := byTitle["Great Song"]; g.Artist != "Some Band" {
		t.Fatalf("names from folders: %+v", byTitle)
	}
	if h := byTitle["Fixture Hymn"]; h.Type != "MusicXML" {
		t.Fatalf("hymn: %+v", h)
	}
	var full Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", riff.ID), nil, &full)
	if full.File.Meta == nil || len(full.File.Meta.Tracks) != 3 || !strings.Contains(full.Content, "Lead Guitar") {
		t.Fatalf("full: %+v", full)
	}
	// No tempo lookups for them.
	var next string
	e.store.db.QueryRow("SELECT tempo_next_at FROM songs WHERE id = ?", riff.ID).Scan(&next)
	if !strings.HasPrefix(next, "9999") {
		t.Fatalf("tempo_next_at %q", next)
	}

	// Search finds them by title, artist, track names and lyrics.
	for q, want := range map[string]string{"fixture riff": "Fixture Riff", "testers": "Fixture Riff", "lead guitar": "Fixture Riff",
		"hello fixture world": "Fixture Riff", "type:gp waltz": "Quiet Waltz", "amazing": "Fixture Hymn"} {
		var res SearchResult
		alice.mustDo(200, "GET", "/api/search?q="+strings.ReplaceAll(q, " ", "+"), nil, &res)
		found := false
		for _, h := range append(res.Songs, res.Lyrics...) {
			if h.Title == want {
				found = true
			}
		}
		if !found {
			t.Errorf("search %q: %+v", q, res.Songs)
		}
	}

	// Limits: an oversized file, and an oversized request.
	big := append(fixture(t, "riff.gp5"), make([]byte, maxScoreFile)...)
	_, a = alice.upload(alice.startImport(), map[string][]byte{"big.gp5": big})
	if len(a.Results) != 1 || a.Results[0].Status != "failed" || !strings.Contains(a.Results[0].Error, "too large") {
		t.Fatalf("big file: %+v", a)
	}
	many := map[string][]byte{}
	for i := 0; i < 8; i++ {
		many[fmt.Sprintf("f%d.gp5", i)] = make([]byte, 9<<20)
	}
	if code, _ := alice.upload(alice.startImport(), many); code != http.StatusRequestEntityTooLarge {
		t.Fatalf("huge request: %d", code)
	}
	// A finished import takes no more files.
	alice.mustDo(200, "POST", fmt.Sprintf("/api/files/imports/%d/finish", imp), nil, nil)
	if code, _ := alice.upload(imp, map[string][]byte{"x.gp4": fixture(t, "riff.gp4")}); code != http.StatusConflict {
		t.Fatalf("finished import: %d", code)
	}
}

func TestUploadZip(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, f := range map[string]string{"Tabs/The Testers/riff.gp4": "riff.gp4", "Tabs/Ana Example/waltz.gp4": "waltz.gp4",
		"Tabs/readme.txt": "", "__MACOSX/Tabs/._riff.gp4": "riff.gp4", "Tabs/Band X/Song Y.gp5": "blank.gp5"} {
		w, _ := zw.Create(name)
		if f != "" {
			w.Write(fixture(t, f))
		} else {
			w.Write([]byte("hi"))
		}
	}
	zw.Close()
	code, a := alice.upload(alice.startImport(), map[string][]byte{"collection.zip": buf.Bytes()})
	if code != 200 || a.Import.Imported != 3 || len(a.Results) != 3 {
		t.Fatalf("zip: %d %+v", code, a)
	}
	for _, r := range a.Results {
		if r.Title == "Song Y" && r.Artist != "Band X" {
			t.Fatalf("zip paths name songs: %+v", r)
		}
	}
}

func TestFileAccess(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, carolID := e.threeUsers()
	dave, _ := e.addUser(alice, "dave")
	aliceID := e.userID("alice")
	song := alice.uploadOne("riff.gp5", fixture(t, "riff.gp5"))
	path := fmt.Sprintf("/api/songs/%d/file", song)
	want := fixture(t, "riff.gp5")

	code, body, h := alice.get(path)
	if code != 200 || !bytes.Equal(body, want) || h.Get("Content-Type") != "application/x-guitar-pro" ||
		!strings.Contains(h.Get("Content-Disposition"), "riff.gp5") || h.Get("Cache-Control") != "private, no-cache" {
		t.Fatalf("owner: %d %v", code, h)
	}
	var s Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", song), nil, &s)
	_, _, h = alice.get(path + "?v=" + s.File.SHA256 + "&download=1")
	if h.Get("Cache-Control") != "private, max-age=31536000, immutable" || !strings.HasPrefix(h.Get("Content-Disposition"), "attachment") || h.Get("ETag") == "" {
		t.Fatalf("immutable: %v", h)
	}
	// Strangers: 404, like the song itself. Signed out: 401.
	for _, c := range []*client{bob, carol, dave} {
		if code, _, _ := c.get(path); code != 404 {
			t.Fatalf("stranger: %d", code)
		}
	}
	if code, _, _ := e.client().get(path); code != 401 {
		t.Fatalf("signed out: %d", code)
	}
	// Shared with bob directly.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", song, bobID), map[string]any{}, nil)
	if code, body, _ := bob.get(path); code != 200 || !bytes.Equal(body, want) {
		t.Fatalf("shared: %d", code)
	}
	// Through a band carol is in.
	g := alice.newGroup("Hounds")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/groups/%d/members/%d", g, carolID), nil, nil)
	if code, _, _ := carol.get(path); code != 404 {
		t.Fatal("band member before the share")
	}
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/groups/%d", song, g), map[string]any{}, nil)
	if code, _, _ := carol.get(path); code != 200 {
		t.Fatalf("band: %d", code)
	}
	// A friend, once alice shares her library with friends.
	daveID := e.userID("dave")
	befriend(t, alice, dave, aliceID, daveID)
	if code, _, _ := dave.get(path); code != 404 {
		t.Fatal("friend without library sharing")
	}
	alice.prefs(map[string]any{"share_library": true})
	if code, _, _ := dave.get(path); code != 200 {
		t.Fatalf("friend with sharing: %d", code)
	}
	// Public link: the song's file, nothing else.
	var link PublicLink
	alice.mustDo(200, "POST", fmt.Sprintf("/api/songs/%d/link", song), nil, &link)
	anon := e.client()
	var item PublicItem
	anon.mustDo(200, "GET", "/api/public/"+link.Token, nil, &item)
	if item.Song == nil || item.Song.File == nil || item.Song.File.Meta == nil || len(item.Song.File.Meta.Tracks) != 3 {
		t.Fatalf("public item: %+v", item.Song)
	}
	if code, body, _ := anon.get("/api/public/" + link.Token + "/file"); code != 200 || !bytes.Equal(body, want) {
		t.Fatalf("public file: %d", code)
	}
	if code, _, _ := anon.get("/api/public/nope/file"); code != 404 {
		t.Fatal("bad token")
	}
	// A public setlist covers its songs, and only those.
	other := alice.uploadOne("waltz.gp4", fixture(t, "waltz.gp4"))
	l := alice.newSetlist("Set", song)
	var sl PublicLink
	alice.mustDo(200, "POST", fmt.Sprintf("/api/setlists/%d/link", l), nil, &sl)
	if code, _, _ := anon.get(fmt.Sprintf("/api/public/%s/songs/%d/file", sl.Token, song)); code != 200 {
		t.Fatalf("setlist file: %d", code)
	}
	if code, _, _ := anon.get(fmt.Sprintf("/api/public/%s/songs/%d/file", sl.Token, other)); code != 404 {
		t.Fatal("song outside the setlist")
	}
	if code, _, _ := anon.get("/api/public/" + sl.Token + "/file"); code != 404 {
		t.Fatal("setlist link isn't a song link")
	}
	// No other way in: guessable paths aren't served.
	if _, body, _ := alice.get("/files/" + s.File.SHA256[:2] + "/" + s.File.SHA256[2:]); bytes.Equal(body, want) {
		t.Fatal("served by path")
	}
	// Taking the share back takes the file away.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d/shares/%d", song, bobID), nil, nil)
	if code, _, _ := bob.get(path); code != 404 {
		t.Fatal("unshared")
	}
}

func TestCopyAndDeleteCollectsFiles(t *testing.T) {
	old := fileGCGrace
	fileGCGrace = 0
	defer func() { fileGCGrace = old }()
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	bobID := e.userID("bob")
	song := alice.uploadOne("riff.gp5", fixture(t, "riff.gp5"))
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", song, bobID), map[string]any{}, nil)
	var r struct{ ID int64 }
	bob.mustDo(201, "POST", fmt.Sprintf("/api/songs/%d/copy", song), nil, &r)
	var copied Song
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", r.ID), nil, &copied)
	if copied.File == nil || copied.Access != "owner" {
		t.Fatalf("copy: %+v", copied)
	}
	// Copying again finds the copy.
	var r2 struct{ ID int64 }
	bob.do("POST", fmt.Sprintf("/api/songs/%d/copy", song), nil, &r2)
	if r2.ID != r.ID {
		t.Fatalf("second copy: %d vs %d", r2.ID, r.ID)
	}
	blob := blobPath(e.store.filesDir(), copied.File.SHA256)
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", song), nil, nil)
	e.store.collectFiles()
	if _, err := os.Stat(blob); err != nil {
		t.Fatal("file removed while bob's copy uses it")
	}
	bob.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", r.ID), nil, nil)
	if n, _ := e.store.collectFiles(); n != 1 {
		t.Fatalf("collected %d", n)
	}
	if _, err := os.Stat(blob); err == nil {
		t.Fatal("file kept")
	}
	// Deleting an account cascades too.
	again := bob.uploadOne("waltz.gp4", fixture(t, "waltz.gp4"))
	var s Song
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", again), nil, &s)
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/users/%d", bobID), nil, nil)
	e.store.collectFiles()
	if _, err := os.Stat(blobPath(e.store.filesDir(), s.File.SHA256)); err == nil {
		t.Fatal("deleted account's file kept")
	}
	// Strays (a file written, its import failed) are swept.
	stray := sha256Hex([]byte("stray"))
	putBlob(e.store.filesDir(), stray, []byte("stray"))
	if n, _ := e.store.sweepOrphanFiles(); n != 1 {
		t.Fatalf("swept %d", n)
	}
}

func TestBulkImportDoesNotFlood(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	aliceID, bobID := e.userID("alice"), e.userID("bob")
	befriend(t, alice, bob, aliceID, bobID)
	alice.prefs(map[string]any{"share_library": true})
	alice.importSong("Ordinary", "Someone", "[ch]G[/ch] words here")
	imp := alice.startImport()
	for batch := 0; batch < 3; batch++ {
		files := map[string][]byte{}
		for i := 0; i < 10; i++ {
			files[fmt.Sprintf("Artist %d/Song %d-%d.gp5", i, batch, i)] = makeGP5(gp5Song{title: fmt.Sprintf("Song %d-%d", batch, i), artist: fmt.Sprintf("Artist %d", i), tempo: 100,
				tracks: []gp5Track{{name: "Gtr", tuning: standard, prog: 29}}})
		}
		if code, a := alice.upload(imp, files); code != 200 || a.Import.Imported != 10*(batch+1) {
			t.Fatalf("batch %d: %d %+v", batch, code, a.Import)
		}
	}
	alice.mustDo(200, "POST", fmt.Sprintf("/api/files/imports/%d/finish", imp), nil, nil)
	var n int
	e.store.db.QueryRow("SELECT COUNT(*) FROM activity WHERE kind = ?", ActFilesImported).Scan(&n)
	if n != 1 {
		t.Fatalf("%d activity rows for one import", n)
	}
	e.store.db.QueryRow("SELECT COUNT(*) FROM activity WHERE kind = ? AND actor_id = ?", ActSongAdded, aliceID).Scan(&n)
	if n != 1 {
		t.Fatalf("%d song_added rows (want just the ordinary song)", n)
	}
	page := bob.feed()
	var card *FeedCard
	for i := range page.Cards {
		if page.Cards[i].Kind == ActFilesImported {
			card = &page.Cards[i]
		}
	}
	if card == nil || card.Count != 30 || len(card.Songs) != 6 || card.Songs[0].ID == nil {
		t.Fatalf("feed card: %+v", page.Cards)
	}
	// Home: one card for the import; Recently added keeps the ordinary song.
	var h Home
	alice.mustDo(200, "GET", "/api/home", nil, &h)
	if len(h.Imports) != 1 || h.Imports[0].Count != 30 || len(h.Imports[0].Songs) != 4 {
		t.Fatalf("home imports: %+v", h.Imports)
	}
	for _, s := range h.Recent {
		if s.Type == "Guitar Pro" {
			t.Fatalf("bulk import in Recently added: %+v", h.Recent)
		}
	}
	if len(h.Recent) != 1 || h.Recent[0].Title != "Ordinary" {
		t.Fatalf("recent: %+v", h.Recent)
	}
	// A small upload (one file) is an ordinary new song.
	alice.uploadOne("riff.gp5", fixture(t, "riff.gp5"))
	alice.mustDo(200, "GET", "/api/home", nil, &h)
	if len(h.Recent) != 2 || h.Recent[0].Title != "Fixture Riff" {
		t.Fatalf("recent after a single upload: %+v", h.Recent)
	}
}

func TestGPJoinsVersions(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	ug := alice.importSong("Fixture Riff", "the testers ", "[ch]E[/ch] la la")
	gp := alice.uploadOne("riff.gp5", fixture(t, "riff.gp5"))
	var vs []Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/versions", ug), nil, &vs)
	ids := map[int64]bool{}
	for _, v := range vs {
		ids[v.ID] = true
	}
	if !ids[gp] || !ids[ug] {
		t.Fatalf("versions: %+v", vs)
	}
	var a, b Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", ug), nil, &a)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", gp), nil, &b)
	if a.ArtistID == nil || b.ArtistID == nil || *a.ArtistID != *b.ArtistID {
		t.Fatalf("one artist: %v %v", a.ArtistID, b.ArtistID)
	}
}

func TestLibraryExportIncludesFiles(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	song := alice.uploadOne("The Testers/riff.gp5", fixture(t, "riff.gp5"))
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", song), map[string]any{"favorite": true, "transpose": 2}, nil)
	_, zipData, _ := alice.get("/api/library/export")
	zr, err := zip.NewReader(bytes.NewReader(zipData), int64(len(zipData)))
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, f := range zr.File {
		if strings.HasPrefix(f.Name, "originals/") {
			b, _ := zipEntry(f, maxScoreFile)
			found = bytes.Equal(b, fixture(t, "riff.gp5")) && strings.HasSuffix(f.Name, ".gp5")
		}
	}
	if !found {
		t.Fatal("original not in the export")
	}
	// Restored into bob's library: the song, its file and alice's settings.
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/library/import", bytes.NewReader(zipData))
	req.Header.Set("Content-Type", "application/zip")
	req.Header.Set("X-Requested-With", "fetch")
	res, err := bob.hc.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var r LibraryImportResult
	json.NewDecoder(res.Body).Decode(&r)
	res.Body.Close()
	if res.StatusCode != 200 || r.SongsCreated != 1 {
		t.Fatalf("import: %d %+v", res.StatusCode, r)
	}
	var songs []Song
	bob.mustDo(200, "GET", "/api/songs", nil, &songs)
	if len(songs) != 1 || songs[0].File == nil || !songs[0].Favorite || songs[0].Transpose != 2 {
		t.Fatalf("restored: %+v", songs)
	}
	if code, body, _ := bob.get(fmt.Sprintf("/api/songs/%d/file", songs[0].ID)); code != 200 || !bytes.Equal(body, fixture(t, "riff.gp5")) {
		t.Fatal("restored file")
	}
	// Twice: nothing new.
	res, _ = bob.hc.Do(func() *http.Request {
		q, _ := http.NewRequest("POST", e.srv.URL+"/api/library/import", bytes.NewReader(zipData))
		q.Header.Set("X-Requested-With", "fetch")
		return q
	}())
	json.NewDecoder(res.Body).Decode(&r)
	res.Body.Close()
	if r.SongsCreated != 0 || r.SongsUnchanged != 1 {
		t.Fatalf("second import: %+v", r)
	}
}

func TestBackupsIncludeFiles(t *testing.T) {
	copyDir := t.TempDir()
	e, b := newBackupEnv(t, func(c *BackupConfig) { c.CopyDir = copyDir })
	alice := e.client()
	alice.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	riff := alice.uploadOne("riff.gp5", fixture(t, "riff.gp5"))
	var s Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", riff), nil, &s)
	day := func(v string) time.Time { t, _ := time.ParseInLocation("2006-01-02 15:04", v, time.Local); return t }
	b.now = func() time.Time { return day("2026-12-01 03:30") }
	first, err := b.Run("manual")
	if err != nil {
		t.Fatal(err)
	}
	if first.Files != 1 {
		t.Fatalf("backup files: %+v", first)
	}
	store := filepath.Join(b.cfg.Dir, filesStoreDir)
	if _, err := os.Stat(blobPath(store, s.File.SHA256)); err != nil {
		t.Fatal("file not in the backup store")
	}
	if _, err := os.Stat(blobPath(filepath.Join(copyDir, filesStoreDir), s.File.SHA256)); err != nil {
		t.Fatal("file not in the copy folder's store")
	}
	if hs, _ := readSidecar(filepath.Join(b.cfg.Dir, sidecarName(first.Name))); len(hs) != 1 || hs[0] != s.File.SHA256 {
		t.Fatalf("sidecar: %v", hs)
	}
	// A second backup adds only what's new.
	waltz := alice.uploadOne("waltz.gp4", fixture(t, "waltz.gp4"))
	b.now = func() time.Time { return day("2026-12-02 03:30") }
	second, err := b.Run("manual")
	if err != nil || second.Files != 2 {
		t.Fatalf("second: %+v %v", second, err)
	}
	if v, err := b.Verify(second.Name); err != nil || v.Status != "verified" {
		t.Fatalf("verify: %+v %v", v, err)
	}
	// A damaged file in the store fails the check.
	var w Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", waltz), nil, &w)
	wp := blobPath(store, w.File.SHA256)
	good, _ := os.ReadFile(wp)
	os.Remove(wp) // a hard link: replace it rather than writing through to the live file
	os.WriteFile(wp, []byte("rot"), 0o644)
	if v, _ := b.Verify(second.Name); v.Status != "damaged" || !strings.Contains(v.Error, "score files") {
		t.Fatalf("damaged store: %+v", v)
	}
	os.Remove(wp)
	os.WriteFile(wp, good, 0o644)
	b.Verify(second.Name)

	// Delete both songs and their files, then restore the second backup: they come back.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", riff), nil, nil)
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", waltz), nil, nil)
	os.RemoveAll(e.store.filesDir())
	b.now = func() time.Time { return day("2026-12-02 04:00") }
	res, err := b.Restore(second.Name, "", "")
	if err != nil || res.MissingFiles != 0 {
		t.Fatalf("restore: %+v %v", res, err)
	}
	if code, body, _ := alice.get(fmt.Sprintf("/api/songs/%d/file", riff)); code != 200 && code != 401 || (code == 200 && !bytes.Equal(body, fixture(t, "riff.gp5"))) {
		t.Fatalf("after restore: %d", code)
	}
	if got, err := os.ReadFile(blobPath(e.store.filesDir(), s.File.SHA256)); err != nil || !bytes.Equal(got, fixture(t, "riff.gp5")) {
		t.Fatal("riff's file not restored")
	}

	// Rotation drops files no backup lists: delete everything but a backup without files.
	for _, n := range []string{first.Name, second.Name} {
		os.Remove(filepath.Join(b.cfg.Dir, n))
	}
	e.store.db.Exec("DELETE FROM songs")
	b.now = func() time.Time { return day("2026-12-03 03:30") }
	if _, err := b.Run("manual"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(blobPath(store, s.File.SHA256)); err == nil {
		t.Fatal("unneeded file kept in the backup store")
	}
	if _, err := os.Stat(filepath.Join(b.cfg.Dir, sidecarName(first.Name))); err == nil {
		t.Fatal("orphan sidecar kept")
	}
}

// An old backup (before score files) has no sidecar; it still restores, and
// rotation works out that it needs no files.
func TestOldBackupWithoutSidecar(t *testing.T) {
	e, b := newBackupEnv(t, nil)
	alice := e.client()
	alice.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	info, err := b.Run("manual")
	if err != nil {
		t.Fatal(err)
	}
	os.Remove(filepath.Join(b.cfg.Dir, sidecarName(info.Name)))
	if v, err := b.Verify(info.Name); err != nil || v.Status != "verified" {
		t.Fatalf("verify: %+v %v", v, err)
	}
	if _, err := os.Stat(filepath.Join(b.cfg.Dir, sidecarName(info.Name))); err != nil {
		t.Fatal("sidecar rebuilt")
	}
	if _, err := b.Restore(info.Name, "", ""); err != nil {
		t.Fatal(err)
	}
}
