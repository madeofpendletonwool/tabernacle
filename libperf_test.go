package main

import (
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"sort"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

// seedBigLibrary gives the corpus viewer n more songs of their own (an
// imported collection: 4000 artists, UG song ids shared by versions, every
// instrument), a friend sharing 5000, favourites, opened songs and plays.
func seedBigLibrary(t testing.TB, s *Store, viewer int64, n int) {
	rng := rand.New(rand.NewSource(100))
	friend := mkUser(t, s, "bigfriend")
	tx, err := s.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	ts := now()
	for i := range 4000 {
		tx.Exec("INSERT INTO artists (name, created_at, updated_at) VALUES (?, ?, ?)", fmt.Sprintf("Perf Artist %04d", i), ts, ts)
	}
	var firstArtist int64
	tx.QueryRow("SELECT MIN(id) FROM artists WHERE name LIKE 'Perf Artist %'").Scan(&firstArtist)
	stmt, _ := tx.Prepare(`INSERT INTO songs (owner_id, title, artist, artist_id, ug_song_id, type, version, rating, votes, song_key, content, format, created_at, updated_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
	words := strings.Fields("love night heart river golden summer highway broken angel wild fire rain road home dream light shadow thunder morning blue")
	types := []string{"Chords", "Chords", "Tabs", "Bass Tabs", "Ukulele Chords", "Guitar Pro", "Drum Tabs"}
	base := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	add := func(owner int64, i int) {
		a := rng.Intn(4000)
		song := i / 3 // about three versions a song
		title := fmt.Sprintf("%s %s %d", strings.Title(words[song%len(words)]), words[(song/20)%len(words)], song)
		format, content := "ug", "[ch]G[/ch] la la"
		typ := types[rng.Intn(len(types))]
		if typ == "Guitar Pro" {
			format, content = "file", "la la"
		}
		created := base.Add(time.Duration(i) * time.Minute).Format(time.RFC3339)
		if _, err := stmt.Exec(owner, title, fmt.Sprintf("Perf Artist %04d", a), firstArtist+int64(a), 1_000_000+song, typ,
			1+rng.Intn(2), 3+rng.Float64()*2, rng.Intn(200), "G", content, format, created, created); err != nil {
			t.Fatal(err)
		}
	}
	for i := range n {
		add(viewer, i)
	}
	for i := range 5000 {
		add(friend, i*7)
	}
	a, b := pair(viewer, friend)
	tx.Exec("INSERT INTO friendships (user_a, user_b, status, requested_by, created_at, accepted_at) VALUES (?,?,'accepted',?,?,?)", a, b, a, ts, ts)
	tx.Exec("INSERT INTO social_prefs (user_id, share_library, updated_at) VALUES (?,1,?) ON CONFLICT DO UPDATE SET share_library = 1", friend, ts)
	stmt.Close()
	// Hundreds opened, some favourites, plays.
	rows, _ := tx.Query("SELECT id FROM songs WHERE owner_id = ? ORDER BY random() LIMIT 3000", viewer)
	var ids []int64
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		ids = append(ids, id)
	}
	rows.Close()
	now := time.Now().UTC()
	for i, id := range ids {
		tx.Exec("INSERT INTO user_song_prefs (user_id, song_id, favorite, last_opened_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING", viewer, id, i%4 == 0,
			now.Add(-time.Duration(i)*time.Hour).Format(time.RFC3339))
		if i < 500 {
			tx.Exec("INSERT INTO activity (actor_id, kind, song_id, at) VALUES (?, 'practice', ?, ?)", viewer, id, now.Add(-time.Duration(i)*time.Hour).Format(time.RFC3339))
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if _, err := s.FixGroups(); err != nil {
		t.Fatal(err)
	}
	t.Logf("group keys for %d songs: %v", n+5000, time.Since(start).Round(time.Millisecond))
	s.db.Exec("ANALYZE")
}

// TestLibrarySpeed100k: a viewer who sees over 100k songs (an imported
// collection, a band, a friend's library), timed over HTTP: the library's
// pages, facets and offline sync, and the other busy endpoints.
// Skipped in -short runs. LIB_PERF_N sets the size of the collection.
func TestLibrarySpeed100k(t *testing.T) {
	if testing.Short() {
		t.Skip("slow")
	}
	n := 95000
	if v := os.Getenv("LIB_PERF_N"); v != "" {
		fmt.Sscan(v, &n)
	}
	s := newSearchStore(t)
	start := time.Now()
	viewer := seedSearchCorpus(t, s, 20000)
	seedBigLibrary(t, s, viewer, n)
	t.Logf("seeded in %v", time.Since(start).Round(time.Millisecond))
	var name string
	s.db.QueryRow("SELECT username FROM users WHERE id = ?", viewer).Scan(&name)
	s.SetPassword(viewer, hashPassword("perf-password"), "")
	s.db.Exec("UPDATE users SET is_admin = 1 WHERE id = ?", viewer)

	h, band := newHandlerWithBand(s, AuthConfig{}, fstest.MapFS{"index.html": {Data: []byte("app")}})
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	t.Cleanup(band.Close)
	jar, _ := cookiejar.New(nil)
	hc := &http.Client{Jar: jar, Transport: &http.Transport{DisableCompression: true}}
	c := &client{env: &testEnv{t: t, srv: srv, store: s}, hc: hc}
	c.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": name, "password": "perf-password"}, nil)

	get := func(path string, gz bool) (time.Duration, int, int, []byte) {
		req, _ := http.NewRequest("GET", srv.URL+path, nil)
		if gz {
			req.Header.Set("Accept-Encoding", "gzip")
		}
		t0 := time.Now()
		res, err := hc.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(res.Body)
		res.Body.Close()
		d := time.Since(t0)
		if res.StatusCode != 200 {
			t.Fatalf("%s: %d %s", path, res.StatusCode, raw)
		}
		body := raw
		if res.Header.Get("Content-Encoding") == "gzip" {
			zr, _ := gzip.NewReader(strings.NewReader(string(raw)))
			body, _ = io.ReadAll(zr)
		}
		return d, len(raw), len(body), body
	}
	results := map[string]time.Duration{}
	median := func(label, path string, gz bool, before func()) time.Duration {
		var times []time.Duration
		var wire, size int
		for range 7 {
			if before != nil {
				before()
			}
			d, w, sz, _ := get(path, gz)
			times = append(times, d)
			wire, size = w, sz
		}
		sort.Slice(times, func(a, b int) bool { return times[a] < times[b] })
		med := times[len(times)/2]
		extra := ""
		if wire != size {
			extra = fmt.Sprintf(", %s gzipped", formatBytes(int64(wire)))
		}
		t.Logf("%-40s median %7.1fms  max %7.1fms  (%s%s)", label, float64(med.Microseconds())/1000, float64(times[len(times)-1].Microseconds())/1000,
			formatBytes(int64(size)), extra)
		results[label] = med
		return med
	}

	// Cold: the first request after start loads the index.
	d, _, size, body := get("/api/library?limit=80", false)
	var first LibraryPage
	json.Unmarshal(body, &first)
	t.Logf("%-40s %7.1fms  (%s; %d songs, %d versions)", "GET /api/library (cold start)", float64(d.Microseconds())/1000, formatBytes(int64(size)), first.Total, first.Versions)
	if first.Total < 50000 {
		t.Fatalf("only %d songs", first.Total)
	}
	var all LibraryPage
	_, _, _, body = get("/api/library?scope=all&limit=1", false)
	json.Unmarshal(body, &all)
	t.Logf("visible: %d songs (%d versions) in scope all", all.Total, all.Versions)

	lib := median("GET /api/library (first page, 80)", "/api/library?limit=80", false, nil)
	median("GET /api/library?sort=title", "/api/library?sort=title&limit=80", false, nil)
	median("GET /api/library?sort=artist", "/api/library?sort=artist&limit=80", false, nil)
	median("GET /api/library?scope=all&sort=opened", "/api/library?scope=all&sort=opened&limit=80", false, nil)
	median("GET /api/library?sort=played", "/api/library?sort=played&limit=80", false, nil)
	median("GET /api/library?filter=fav", "/api/library?filter=fav&limit=80", false, nil)
	median("GET /api/library?type=Bass+Tabs", "/api/library?type=Bass+Tabs&limit=80", false, nil)
	// Scrolling: cursor pages deep in the list.
	_, _, _, body = get("/api/library?sort=title&limit=80&offset=40000", false)
	var deep LibraryPage
	json.Unmarshal(body, &deep)
	median("GET /api/library (scroll page, cursor)", "/api/library?sort=title&limit=80&cursor="+deep.Next, false, nil)
	median("GET /api/library (A–Z jump, offset)", "/api/library?sort=title&limit=80&offset=60000", false, nil)
	// A rebuilt list: after opening a song (prefs change) and after adding one.
	var someID int64
	s.db.QueryRow("SELECT id FROM songs WHERE owner_id = ? LIMIT 1", viewer).Scan(&someID)
	median("GET /api/library (after opening a song)", "/api/library?limit=80", false, func() { s.TouchOpened(viewer, someID) })
	median("GET /api/library?sort=opened (after open)", "/api/library?sort=opened&limit=80", false, func() { s.TouchOpened(viewer, someID) })
	k := 0
	median("GET /api/library (after adding a song)", "/api/library?limit=80", false, func() {
		k++
		mkSong(t, s, viewer, fmt.Sprintf("Fresh song %d", k), "Perf Artist 0001", "")
	})
	median("GET /api/library?q=river (search)", "/api/library?q=river+golden&limit=80", false, nil)
	var qt []time.Duration
	for _, q := range []string{"lo", "lov", "love", "love n", "love ni", "love nig", "love nigh"} {
		d, _, _, _ := get("/api/library?limit=80&q="+strings.ReplaceAll(q, " ", "+"), false)
		qt = append(qt, d)
	}
	sort.Slice(qt, func(a, b int) bool { return qt[a] < qt[b] })
	t.Logf("%-40s median %7.1fms  max %7.1fms", "GET /api/library?q=… (typing)", float64(qt[3].Microseconds())/1000, float64(qt[6].Microseconds())/1000)
	facets := median("GET /api/library/facets", "/api/library/facets", false, nil)
	median("GET /api/library/facets (after open)", "/api/library/facets", false, func() { s.TouchOpened(viewer, someID) })

	// Offline: a first sync (all pages), then an incremental one.
	t0 := time.Now()
	var res LibrarySync
	var wire, raw, pages int
	after := int64(0)
	for {
		path := "/api/library/sync?since=0&limit=20000"
		if after > 0 {
			path += fmt.Sprintf("&full=1&after=%d", after)
		}
		_, w, sz, body := get(path, true)
		json.Unmarshal(body, &res)
		wire += w
		raw += sz
		pages++
		if !res.More {
			break
		}
		after = res.After
	}
	full := time.Since(t0)
	t.Logf("%-40s %7.1fms  (%d pages, %s, %s gzipped; %d rows, %.0f bytes/row)", "offline sync: first (all pages)", float64(full.Microseconds())/1000,
		pages, formatBytes(int64(raw)), formatBytes(int64(wire)), res.Total, float64(raw)/float64(res.Total))
	for i := range 20 {
		title := fmt.Sprintf("Edited %d", i)
		var id int64
		s.db.QueryRow("SELECT id FROM songs WHERE owner_id = ? ORDER BY id LIMIT 1 OFFSET ?", viewer, i*97).Scan(&id)
		s.PatchSong(viewer, id, SongPatch{Title: &title})
	}
	median("offline sync: incremental (20 edits)", fmt.Sprintf("/api/library/sync?since=%d&epoch=%s&sig=%s", res.Rev, res.Epoch, res.Sig), true, nil)

	// The rest of the app at this size.
	home := median("GET /api/home", "/api/home", false, nil)
	median("GET /api/artists", "/api/artists", false, nil)
	median("GET /api/search (title)", "/api/search?q=golden+river", false, nil)
	median("GET /api/search (lyrics)", "/api/search?q=hello+love", false, nil)
	feed := median("GET /api/feed", "/api/feed?limit=20", false, nil)
	recs := median("GET /api/recommendations (cold)", "/api/recommendations", false, func() { s.forgetRecs(viewer) })
	median("GET /api/admin/stats", "/api/admin/stats", false, nil)
	median("GET /api/songs?sort=opened&limit=40 (picker)", "/api/songs?sort=opened&limit=40", false, nil)
	var aid int64
	s.db.QueryRow("SELECT artist_id FROM songs WHERE owner_id = ? AND artist_id IS NOT NULL LIMIT 1", viewer).Scan(&aid)
	median("GET /api/artists/{id}?limit=200", fmt.Sprintf("/api/artists/%d?limit=200", aid), false, nil)
	var sid int64
	s.db.QueryRow("SELECT id FROM songs WHERE owner_id = ? AND ug_song_id IS NOT NULL LIMIT 1", viewer).Scan(&sid)
	median("GET /api/songs/{id}/versions", fmt.Sprintf("/api/songs/%d/versions", sid), false, nil)

	if lib > 50*time.Millisecond {
		t.Errorf("library first page took %v (median), want < 50ms", lib)
	}
	if facets > 100*time.Millisecond {
		t.Errorf("facets took %v (median), want < 100ms", facets)
	}
	for name, d := range map[string]time.Duration{"home": home, "feed": feed, "recs": recs} {
		if d > 300*time.Millisecond {
			t.Errorf("%s took %v (median)", name, d)
		}
	}
}

// TestSeedDemoLibrary writes a database with a big, varied library to look
// at (LIB_SEED_DB=path; skipped otherwise): "demo" (password "demo-password")
// with LIB_PERF_N songs in about a third as many groups, a band sharing a
// member's library, a friend sharing theirs, favourites, opened songs.
func TestSeedDemoLibrary(t *testing.T) {
	path := os.Getenv("LIB_SEED_DB")
	if path == "" {
		t.Skip("LIB_SEED_DB not set")
	}
	n := 100_000
	if v := os.Getenv("LIB_PERF_N"); v != "" {
		fmt.Sscan(v, &n)
	}
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	mk := func(name, display string, admin bool) int64 {
		u, err := s.CreateUser(NewUser{Username: name, DisplayName: display, PasswordHash: hashPassword("demo-password"), IsAdmin: admin})
		if err != nil {
			t.Fatal(err)
		}
		return u.ID
	}
	demo := mk("demo", "Demo", true)
	sam := mk("sam", "Sam Rivera", false)
	jo := mk("jo", "Jo Park", false)
	rng := rand.New(rand.NewSource(7))
	first := strings.Fields("Across After Always Angel Autumn Back Bad Before Better Black Blue Broken Burning Call Can't Careless Changes City Cold Come Crazy Dancing Dark Dear Desert Don't Down Dream Electric Empty Every Fade Falling Fire Fly Forever Free Ghost Girl Give Gold Good Hey Highway Hold Home Hurricane I'm In Into Just Last Let Little Lonely Long Lost Love Lucky Mad Midnight Moon More Morning Never New Nothing Ocean Old One Only Over Paper Perfect Rain Ready Red River Road Run Sad Satellite Shadow Shine Silver Sleep Slow Small Smoke Some Song Stand Star Stay Still Summer Sun Sweet Take Tell That This Thunder Time Tonight Under Until Velvet Violet Waiting Walk Wild Wish Without Wonder Yellow Young Zero Ænima Él Über Ölü")
	second := strings.Fields("Away Again Alone Blues Boulevard Bridge Child Days Eyes Feeling Flowers Friend Garden Heart Hearts Heaven Hills Island Kids Lights Line Lines Machine Man Mind Mountain Night Nights Rain Rider Ride River Rose Sky Song Soul Stars Story Street Sunrise Town Train Water Waves Wind Window World Years")
	artistsA := strings.Fields("Arctic Black Blue Bright Cold Crystal Dead Electric Foo Golden Green Iron Lazy Little Neon Northern Old Pale Pearl Pink Queens Red Rolling Silver Smashing Stone Sweet The Velvet White Wild Young")
	artistsB := strings.Fields("Anchors Bandits Birds Brothers Cats Coyotes Daughters Dogs Engines Foxes Giants Horses Kings Lions Machines Monkeys Owls Pilots Pumpkins Rebels Riders Saints Sisters Tigers Wolves")
	tx, err := s.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	ts := now()
	const nArtists = 3000
	for i := range nArtists {
		name := fmt.Sprintf("%s %s", artistsA[i%len(artistsA)], artistsB[(i/len(artistsA))%len(artistsB)])
		if i >= len(artistsA)*len(artistsB) {
			name += fmt.Sprintf(" %d", i/(len(artistsA)*len(artistsB))+1)
		}
		tx.Exec("INSERT INTO artists (name, created_at, updated_at) VALUES (?, ?, ?)", name, ts, ts)
	}
	var firstArtist int64
	tx.QueryRow("SELECT MIN(id) FROM artists").Scan(&firstArtist)
	stmt, _ := tx.Prepare(`INSERT INTO songs (owner_id, title, artist, artist_id, ug_song_id, type, version, rating, votes, song_key, capo, content, format, created_at, updated_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
	types := []string{"Chords", "Chords", "Chords", "Tabs", "Tabs", "Bass Tabs", "Ukulele Chords", "Guitar Pro", "Drum Tabs"}
	keys := strings.Fields("G C D A E Am Em F Bm Dm")
	base := time.Now().UTC().Add(-time.Duration(n) * time.Minute)
	var name []string
	for i := range nArtists {
		var a string
		tx.QueryRow("SELECT name FROM artists WHERE id = ?", firstArtist+int64(i)).Scan(&a)
		name = append(name, a)
	}
	add := func(owner int64, i, song int) {
		a := song % nArtists
		title := first[(song*7)%len(first)] + " " + second[(song/len(first))%len(second)]
		if song/(len(first)*len(second)) > 0 {
			title += fmt.Sprintf(" (Part %d)", song/(len(first)*len(second))+1)
		}
		typ := types[rng.Intn(len(types))]
		format := "ug"
		if typ == "Guitar Pro" {
			format = "file"
		}
		created := base.Add(time.Duration(i) * time.Minute).Format(time.RFC3339)
		capo := 0
		if rng.Intn(5) == 0 {
			capo = 1 + rng.Intn(4)
		}
		if _, err := stmt.Exec(owner, title, name[a], firstArtist+int64(a), 2_000_000+song, typ, 1+rng.Intn(2), 3+rng.Float64()*2, rng.Intn(300),
			keys[rng.Intn(len(keys))], capo, "[ch]G[/ch] la la [ch]C[/ch] la", format, created, created); err != nil {
			t.Fatal(err)
		}
	}
	for i := range n {
		add(demo, i, i/3)
	}
	for i := range 3000 {
		add(sam, i, n/3+i)
	}
	for i := range 1500 {
		add(jo, i, n/3+5000+i)
	}
	stmt.Close()
	if _, err := tx.Exec("INSERT INTO groups (name, emoji, color, created_at, updated_at) VALUES ('The Hounds', '🐺', 'violet', ?, ?)", ts, ts); err != nil {
		t.Fatal(err)
	}
	var gid int64
	tx.QueryRow("SELECT MAX(id) FROM groups").Scan(&gid)
	tx.Exec("INSERT INTO group_members (group_id, user_id, role, share_library, joined_at) VALUES (?,?,'owner',0,?), (?,?,'member',1,?)", gid, demo, ts, gid, sam, ts)
	a, b := pair(demo, jo)
	tx.Exec("INSERT INTO friendships (user_a, user_b, status, requested_by, created_at, accepted_at) VALUES (?,?,'accepted',?,?,?)", a, b, a, ts, ts)
	tx.Exec("INSERT INTO social_prefs (user_id, share_library, updated_at) VALUES (?,1,?)", jo, ts)
	rows, _ := tx.Query("SELECT id FROM songs WHERE owner_id = ? ORDER BY random() LIMIT 2500", demo)
	var ids []int64
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		ids = append(ids, id)
	}
	rows.Close()
	for i, id := range ids {
		tx.Exec("INSERT INTO user_song_prefs (user_id, song_id, favorite, last_opened_at) VALUES (?,?,?,?)", demo, id, i%5 == 0,
			time.Now().UTC().Add(-time.Duration(i)*time.Hour).Format(time.RFC3339))
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if _, err := s.FixGroups(); err != nil {
		t.Fatal(err)
	}
	var songs, groups int
	s.db.QueryRow("SELECT COUNT(*), COUNT(DISTINCT group_key) FROM songs").Scan(&songs, &groups)
	t.Logf("seeded %d songs in %d groups (grouping took %v)", songs, groups, time.Since(start))
}
