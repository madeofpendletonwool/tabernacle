package main

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime/pprof"
	"sort"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

// writeTree writes files (relative path → bytes) under dir.
func writeTree(t testing.TB, dir string, files map[string][]byte) {
	t.Helper()
	for rel, b := range files {
		p := filepath.Join(dir, filepath.FromSlash(rel))
		os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func genSong(i int) []byte {
	return makeGP5(gp5Song{title: fmt.Sprintf("Generated Song %05d", i), artist: fmt.Sprintf("Generated Artist %03d", i%997),
		tempo: 80 + i%100, bars: 4 + i%8, lyrics: fmt.Sprintf("words of song %d", i),
		tracks: []gp5Track{{name: "Guitar", tuning: standard, prog: 29}, {name: "Bass", tuning: []int{43, 38, 33, 28}, prog: 33}}})
}

func cli(t *testing.T, args ...string) (int, string) {
	t.Helper()
	var out, errb bytes.Buffer
	code := runImportFiles(args, &out, &errb)
	return code, out.String() + errb.String()
}

func TestImportFilesCLI(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "tabernacle.db")
	s, err := OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	owner := mkUser(t, s, "Robin")
	s.Close()

	src := filepath.Join(dir, "Tabs")
	files := map[string][]byte{
		"The Testers/riff.gp5":       fixture(t, "riff.gp5"),
		"The Testers/riff (1).gp5":   fixture(t, "riff.gp5"), // a copy
		"Some Band/Great Song.gp5":   fixture(t, "blank.gp5"),
		"Some Band - Other Song.gp4": fixture(t, "waltz.gp4"),
		"broken/bad.gp3":             []byte("FICHIER GUITAR PRO v3.00 and then nothing"),
		".hidden/skip.gp5":           fixture(t, "riff.gp4"),
		"notes.txt":                  []byte("not a score"),
		"hymns/song.musicxml":        fixture(t, "song.musicxml"),
		"gp7/riff.gp":                fixture(t, "riff.gp"),
		"gp7/blues.gp":               fixture(t, "blues.gp"),
	}
	for i := 0; i < 40; i++ {
		files[fmt.Sprintf("gen/Generated Artist/song %d.gp5", i)] = genSong(i)
	}
	writeTree(t, src, files)
	// A zip as well, with one file that's also in the folder.
	zp := filepath.Join(dir, "more.zip")
	zf, _ := os.Create(zp)
	zw := zip.NewWriter(zf)
	for name, b := range map[string][]byte{"More/Zip Artist/Zipped.gp3": fixture(t, "riff.gp3"), "More/dupe.gp5": genSong(3)} {
		w, _ := zw.Create(name)
		w.Write(b)
	}
	zw.Close()
	zf.Close()

	// Usage errors.
	if code, _ := cli(t, "--db", dbPath, src); code != 2 {
		t.Fatal("no --user")
	}
	if code, out := cli(t, "--db", dbPath, "--user", "nobody", src); code != 1 || !strings.Contains(out, "no user") {
		t.Fatal(out)
	}

	// Dry run: counts, changes nothing.
	code, out := cli(t, "--db", dbPath, "--user", "robin", "--dry-run", "--quiet", src, zp)
	if code != 0 || !strings.Contains(out, "dry run") || !strings.Contains(out, "47 imported, 2 already in the library, 1 failed") {
		t.Fatalf("dry run: %d %s", code, out)
	}
	s, _ = OpenStore(dbPath)
	var n int
	s.db.QueryRow("SELECT COUNT(*) FROM songs").Scan(&n)
	if n != 0 {
		t.Fatalf("dry run added %d songs", n)
	}
	if _, err := os.Stat(s.filesDir()); err == nil {
		ents, _ := os.ReadDir(s.filesDir())
		if len(ents) != 0 {
			t.Fatal("dry run stored files")
		}
	}
	s.Close()

	// For real, with 3 workers.
	fails := filepath.Join(dir, "fails.tsv")
	code, out = cli(t, "--db", dbPath, "--user", "robin", "--workers", "3", "--quiet", "--failures", fails, src, zp)
	if code != 0 || !strings.Contains(out, "47 imported, 2 already in the library, 1 failed") {
		t.Fatalf("import: %d %s", code, out)
	}
	fb, _ := os.ReadFile(fails)
	if !strings.Contains(string(fb), "Tabs/broken/bad.gp3") {
		t.Fatalf("failures file: %s", fb)
	}
	s, _ = OpenStore(dbPath)
	s.db.QueryRow("SELECT COUNT(*) FROM songs WHERE owner_id = ?", owner).Scan(&n)
	if n != 47 {
		t.Fatalf("%d songs", n)
	}
	names := map[string]string{}
	rows, _ := s.db.Query("SELECT title, artist FROM songs")
	for rows.Next() {
		var a, b string
		rows.Scan(&a, &b)
		names[a] = b
	}
	rows.Close()
	if names["Great Song"] != "Some Band" || names["Fixture Riff"] != "The Testers" || names["Generated Song 00007"] != "Generated Artist 007" {
		t.Fatalf("names: %v", names)
	}
	var imports, acts int
	s.db.QueryRow("SELECT COUNT(*) FROM file_imports WHERE finished = 1 AND source = 'cli'").Scan(&imports)
	s.db.QueryRow("SELECT COUNT(*) FROM activity WHERE kind = ?", ActFilesImported).Scan(&acts)
	if imports != 1 || acts != 1 {
		t.Fatalf("%d imports, %d activity rows", imports, acts)
	}
	s.Close()

	// Again (resuming, or run twice): nothing new, nothing broken.
	code, out = cli(t, "--db", dbPath, "--user", "robin", "--workers", "1", "--quiet", "--failures", fails, src, zp)
	if code != 0 || !strings.Contains(out, "0 imported, 49 already in the library, 1 failed") {
		t.Fatalf("again: %d %s", code, out)
	}
	s, _ = OpenStore(dbPath)
	s.db.QueryRow("SELECT COUNT(*) FROM songs").Scan(&n)
	if n != 47 {
		t.Fatalf("%d songs after the second run", n)
	}
	s.Close()
}

// An import cut off part way (the process killed) resumes into the same
// import, and files written before the cut aren't stored twice.
func TestImportFilesResume(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "tabernacle.db")
	s, _ := OpenStore(dbPath)
	owner := mkUser(t, s, "robin")
	src := filepath.Join(dir, "src")
	files := map[string][]byte{}
	for i := 0; i < 1200; i++ {
		files[fmt.Sprintf("Artist %d/Song %d.gp5", i%7, i)] = genSong(i)
	}
	writeTree(t, src, files)
	// The first 600 (as if the process died after one batch): store them by hand into an unfinished cli import.
	imp, err := s.StartFileImport(owner, "cli", src)
	if err != nil {
		t.Fatal(err)
	}
	var first []parsedFile
	keys := make([]string, 0, len(files))
	for k := range files {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys[:600] {
		first = append(first, prepareFile("src/"+k, files[k]))
	}
	if _, err := s.StoreFiles(owner, imp, first, false); err != nil {
		t.Fatal(err)
	}
	s.Close()
	code, out := cli(t, "--db", dbPath, "--user", "robin", "--quiet", src)
	if code != 0 || !strings.Contains(out, "600 imported, 600 already in the library") {
		t.Fatalf("resume: %s", out)
	}
	s, _ = OpenStore(dbPath)
	defer s.Close()
	var n, imports, acts int
	s.db.QueryRow("SELECT COUNT(*) FROM songs").Scan(&n)
	s.db.QueryRow("SELECT COUNT(*) FROM file_imports").Scan(&imports)
	s.db.QueryRow("SELECT COUNT(*) FROM activity WHERE kind = ?", ActFilesImported).Scan(&acts)
	if n != 1200 || imports != 1 || acts != 1 {
		t.Fatalf("%d songs, %d imports, %d activity rows", n, imports, acts)
	}
	var f FileImport
	f, _ = s.GetFileImport(owner, imp)
	if f.Imported != 1200 || !f.Finished {
		t.Fatalf("import: %+v", f)
	}
}

// The CLI next to a running server: both write the database (WAL) and
// neither fails.
func TestImportFilesBesideServer(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "tabernacle.db")
	e := newEnvAt(t, dbPath, AuthConfig{})
	alice, _ := e.adminAndUser()
	src := filepath.Join(dir, "src")
	files := map[string][]byte{}
	for i := 0; i < 1500; i++ {
		files[fmt.Sprintf("A/S%d.gp5", i)] = genSong(i)
	}
	writeTree(t, src, files)
	done := make(chan string)
	go func() {
		var out bytes.Buffer
		code := runImportFiles([]string{"--db", dbPath, "--user", "bob", "--quiet", src}, &out, &out)
		done <- fmt.Sprint(code, " ", out.String())
	}()
	for i := 0; ; i++ {
		select {
		case res := <-done:
			if !strings.HasPrefix(res, "0 ") || !strings.Contains(res, "1500 imported") {
				t.Fatal(res)
			}
			t.Logf("server wrote %d songs meanwhile", i)
			return
		default:
		}
		alice.newSong(fmt.Sprintf("Meanwhile %d", i))
	}
}

// Perf: 50k Guitar Pro songs imported by the CLI into one account (whose
// friend shares their library, and who is in a band), then the busy
// endpoints, timed over HTTP.
func TestPerfFiftyThousandFiles(t *testing.T) {
	if testing.Short() {
		t.Skip("slow")
	}
	n := 50000
	if v := os.Getenv("PERF_FILES"); v != "" {
		fmt.Sscan(v, &n)
	}
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "tabernacle.db")
	store, err := OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	viewer := seedSearchCorpus(t, store, 20000) // 20k chord sheets across 40 people, a band
	friend := mkUser(t, store, "friend")
	a, b := pair(viewer, friend)
	store.db.Exec("INSERT INTO friendships (user_a, user_b, status, requested_by, created_at, accepted_at) VALUES (?,?,'accepted',?,?,?)", a, b, a, now(), now())
	store.db.Exec("INSERT INTO social_prefs (user_id, share_library, practice_since, show_private_titles, updated_at) VALUES (?,1,'',0,?)", friend, now())
	store.db.Exec("INSERT INTO social_prefs (user_id, share_library, practice_since, show_private_titles, updated_at) VALUES (?,1,'',0,?)", viewer, now())
	var viewerName string
	store.db.QueryRow("SELECT username FROM users WHERE id = ?", viewer).Scan(&viewerName)
	store.SetPassword(viewer, hashPassword("perf-password"), "")

	// The files: written once to a zip (fast to make, and the CLI reads zips too).
	start := time.Now()
	zp := filepath.Join(dir, "collection.zip")
	zf, _ := os.Create(zp)
	zw := zip.NewWriter(zf)
	for i := 0; i < n; i++ {
		w, _ := zw.CreateHeader(&zip.FileHeader{Name: fmt.Sprintf("Collection/Artist %03d/Song %05d.gp5", i%997, i), Method: zip.Store})
		w.Write(genSong(i))
	}
	zw.Close()
	zf.Close()
	t.Logf("made %d files in %v", n, time.Since(start))

	st, err := importFiles(store, viewer, []string{zp}, importOptions{Workers: 0, Progress: io.Discard})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("CLI import: %d files in %v (%.0f files/s, %s)", st.Seen, st.Elapsed.Round(time.Millisecond), float64(st.Seen)/st.Elapsed.Seconds(), formatBytes(st.Bytes))
	if st.Imported != n {
		t.Fatalf("imported %d", st.Imported)
	}
	// And a smaller import into the friend's library.
	if _, err := importFiles(store, friend, []string{zp}, importOptions{Progress: io.Discard}); err != nil {
		t.Fatal(err)
	}
	store.db.Exec("ANALYZE")

	h, band := newHandlerWithBand(store, AuthConfig{}, fstest.MapFS{"index.html": {Data: []byte("app")}})
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	t.Cleanup(band.Close)
	jar, _ := cookiejar.New(nil)
	hc := &http.Client{Jar: jar}
	env := &testEnv{t: t, srv: srv, store: store}
	c := &client{env: env, hc: hc}
	c.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": viewerName, "password": "perf-password"}, nil)

	median := func(name, path string, before ...func()) time.Duration {
		var times []time.Duration
		var size int
		for range 7 {
			for _, f := range before {
				f()
			}
			start := time.Now()
			res, err := hc.Get(srv.URL + path)
			if err != nil {
				t.Fatal(err)
			}
			body, _ := io.ReadAll(res.Body)
			res.Body.Close()
			if res.StatusCode != 200 {
				t.Fatalf("%s: %d %s", path, res.StatusCode, body)
			}
			size = len(body)
			times = append(times, time.Since(start))
		}
		sort.Slice(times, func(a, b int) bool { return times[a] < times[b] })
		med := times[len(times)/2]
		t.Logf("%-28s median %7.1fms  max %7.1fms  (%s)", name, float64(med.Microseconds())/1000, float64(times[len(times)-1].Microseconds())/1000, formatBytes(int64(size)))
		return med
	}
	if p := os.Getenv("PERF_PROFILE"); p != "" {
		f, _ := os.Create(p)
		pprof.StartCPUProfile(f)
		defer pprof.StopCPUProfile()
	}
	home := median("GET /api/home", "/api/home")
	feed := median("GET /api/feed", "/api/feed?limit=20")
	recs := median("GET /api/recommendations (cold)", "/api/recommendations", func() { store.forgetRecs(viewer) })
	median("GET /api/recommendations (cached)", "/api/recommendations")
	search := median("GET /api/search (title)", "/api/search?q=generated+song+04")
	median("GET /api/search (lyrics)", "/api/search?q=words+of+song")
	median("GET /api/search type:gp", "/api/search?q=type:gp+artist+123")
	// The library page asks for a page at a time (see libapi.go).
	lib := median("GET /api/library (first page)", "/api/library?limit=80")
	median("GET /api/library?type=Guitar+Pro", "/api/library?type=Guitar+Pro&limit=80")
	median("GET /api/library/facets", "/api/library/facets")
	for name, d := range map[string]time.Duration{"home": home, "feed": feed, "recs": recs, "search": search} {
		if d > 300*time.Millisecond {
			t.Errorf("%s took %v (median)", name, d)
		}
	}
	if lib > 100*time.Millisecond {
		t.Errorf("library page took %v", lib)
	}
}
