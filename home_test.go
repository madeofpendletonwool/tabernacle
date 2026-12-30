package main

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

// fakeClock pins now() (and so created_at, last_opened_at…) for a test.
// It starts at the real time (session cookies are checked against it).
func fakeClock(t *testing.T) (time.Time, func(time.Duration)) {
	start := time.Now().UTC().Truncate(time.Second)
	cur := start
	clock = func() time.Time { return cur }
	t.Cleanup(func() { clock = time.Now })
	return start, func(d time.Duration) { cur = cur.Add(d) }
}

func homeIDs(list []HomeSong) []int64 {
	out := []int64{}
	for _, s := range list {
		out = append(out, s.ID)
	}
	return out
}

func hasID(list []HomeSong, id int64) bool {
	for _, s := range list {
		if s.ID == id {
			return true
		}
	}
	return false
}

// everyHomeSong is every song id anywhere on the home screen.
func everyHomeSong(h Home) map[int64]bool {
	m := map[int64]bool{}
	for _, l := range [][]HomeSong{h.Continue, h.Favorites, h.Recent, h.Rediscover} {
		for _, s := range l {
			m[s.ID] = true
		}
	}
	for _, b := range h.Bands {
		for _, it := range b.Latest {
			if it.Kind == "song" {
				m[it.ID] = true
			}
		}
	}
	return m
}

func (c *client) newTyped(title, artist, typ string) int64 {
	var s Song
	c.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": title, "artist": artist, "type": typ, "content": "[ch]G[/ch] la"}, &s)
	return s.ID
}

func TestHomeContentAndAccess(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, _ := e.threeUsers()
	aliceID := e.userID("alice")

	var h Home
	alice.mustDo(200, "GET", "/api/home", nil, &h)
	if len(h.Continue)+len(h.Favorites)+len(h.Recent)+len(h.Rediscover)+len(h.Setlists)+len(h.Bands)+len(h.Live) != 0 || h.Counts.Songs != 0 {
		t.Fatalf("new user's home isn't empty: %+v", h)
	}

	// Alice: two versions of one song, another song, a private song.
	chords := alice.newTyped("Wonderwall", "Oasis", "Chords")
	tick(time.Minute)
	tab := alice.newTyped("Wonderwall (ver 2)", "Oasis", "Tabs")
	tick(time.Minute)
	other := alice.newTyped("Creep", "Radiohead", "Chords")
	tick(time.Minute)
	private := alice.newTyped("Alice Secret", "Alice", "Chords")
	carolSecret := carol.newTyped("Carol Secret", "Carol", "Chords")
	tick(time.Minute)

	// A band with bob; bob shares one song with it and his library.
	g := alice.newGroup("Hounds")
	gp := fmt.Sprintf("/api/groups/%d", g)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)
	tick(time.Minute)
	bobShared := bob.newTyped("Bob Shared", "Bob", "Chords")
	bob.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/groups/%d", bobShared, g), map[string]any{"permission": "view"}, nil)
	bob.mustDo(200, "PATCH", gp+"/me", map[string]any{"share_library": true}, nil)
	tick(time.Minute)
	bobLib := bob.newTyped("Bob Library", "Bob", "Bass")
	tick(time.Minute)

	open := func(c *client, id int64) {
		c.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d?open=1", id), nil, nil)
		tick(time.Minute)
	}
	open(alice, chords)
	open(alice, other)
	open(alice, tab) // the same song as chords: Continue shows it once
	open(alice, bobShared)
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", tab), map[string]any{"transpose": 2, "my_capo": 3}, nil)
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", other), map[string]any{"favorite": true}, nil)
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", bobLib), map[string]any{"favorite": true}, nil)

	alice.mustDo(200, "GET", "/api/home", nil, &h)
	if got := homeIDs(h.Continue); fmt.Sprint(got) != fmt.Sprint([]int64{bobShared, tab, other}) {
		t.Fatalf("continue = %v, want [%d %d %d]", got, bobShared, tab, other)
	}
	if c := h.Continue[1]; c.Transpose != 2 || c.MyCapo == nil || *c.MyCapo != 3 || c.LastOpenedAt == nil {
		t.Fatalf("continue keeps the person's settings: %+v", c)
	}
	if !hasID(h.Favorites, other) || !hasID(h.Favorites, bobLib) || len(h.Favorites) != 2 || h.Counts.Favorites != 2 {
		t.Fatalf("favorites: %v", homeIDs(h.Favorites))
	}
	// Recently added skips what Continue shows: the private song, bob's library song.
	if !hasID(h.Recent, private) || !hasID(h.Recent, bobLib) || hasID(h.Recent, bobShared) || hasID(h.Recent, chords) {
		t.Fatalf("recent: %v", homeIDs(h.Recent))
	}
	for _, s := range h.Recent {
		if s.ID == bobLib && (len(s.ViaGroups) != 1 || s.ViaGroups[0].Name != "Hounds" || s.AddedAt == "") {
			t.Fatalf("band song in recent: %+v", s)
		}
	}
	if len(h.Bands) != 1 || h.Bands[0].Name != "Hounds" || h.Bands[0].MemberCount != 2 {
		t.Fatalf("bands: %+v", h.Bands)
	}
	if h.Counts.Songs != 4 {
		t.Fatalf("counts: %+v", h.Counts)
	}
	if everyHomeSong(h)[carolSecret] {
		t.Fatal("carol's private song on alice's home")
	}

	// Bob never sees alice's songs, she didn't share any.
	var hb Home
	bob.mustDo(200, "GET", "/api/home", nil, &hb)
	for id := range everyHomeSong(hb) {
		if id == private || id == chords || id == tab || id == other || id == carolSecret {
			t.Fatalf("bob's home shows someone else's private song %d", id)
		}
	}
	// Carol, in no band, sees only her own.
	var hc Home
	carol.mustDo(200, "GET", "/api/home", nil, &hc)
	for id := range everyHomeSong(hc) {
		if id != carolSecret {
			t.Fatalf("carol's home shows song %d", id)
		}
	}

	// Bob leaves the band: his library goes from alice's home, though her
	// settings for its songs (favourite) remain. The song he shared with the
	// band stays shared with it.
	bob.mustDo(204, "DELETE", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)
	alice.mustDo(200, "GET", "/api/home", nil, &h)
	all := everyHomeSong(h)
	if all[bobLib] || !all[bobShared] || h.Counts.Favorites != 1 {
		t.Fatalf("after a band-mate left: %v", all)
	}
	if len(h.Bands) != 1 || h.Bands[0].MemberCount != 1 {
		t.Fatalf("bands after bob left: %+v", h.Bands)
	}
	// Alice leaves (deletes) the band: it's gone.
	alice.mustDo(204, "DELETE", gp, nil, nil)
	alice.mustDo(200, "GET", "/api/home", nil, &h)
	if len(h.Bands) != 0 || everyHomeSong(h)[bobShared] {
		t.Fatalf("deleted band on home: %+v", h)
	}
	_ = aliceID
}

func TestHomeRediscover(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	played := alice.newTyped("Played Long Ago", "A", "Chords")
	fav := alice.newTyped("Old Favourite", "B", "Chords")
	never := alice.newTyped("Never Opened", "C", "Chords")
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d?open=1", played), nil, nil)
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", fav), map[string]any{"favorite": true}, nil)

	var h Home
	alice.mustDo(200, "GET", "/api/home", nil, &h)
	if len(h.Rediscover) != 0 {
		t.Fatalf("nothing is old yet: %v", homeIDs(h.Rediscover))
	}
	tick(90 * 24 * time.Hour)
	// The session ran out meanwhile.
	alice.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	recent := alice.newTyped("Fresh", "D", "Chords")
	alice.mustDo(200, "GET", "/api/home", nil, &h)
	got := homeIDs(h.Rediscover)
	sort.Slice(got, func(i, j int) bool { return got[i] < got[j] })
	// The one played long ago is still the last one played: it's in
	// Continue, so not here too.
	if fmt.Sprint(got) != fmt.Sprint([]int64{fav, never}) || !hasID(h.Continue, played) {
		t.Fatalf("rediscover = %v (want fav, never; not %d)", got, recent)
	}
	// Once something else has been played, it's one to rediscover.
	for range homeContinue {
		id := alice.newTyped(fmt.Sprintf("New %d", recent), "E", "Chords")
		recent++
		alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d?open=1", id), nil, nil)
	}
	alice.mustDo(200, "GET", "/api/home", nil, &h)
	if !hasID(h.Rediscover, played) {
		t.Fatalf("rediscover = %v, want %d in it", homeIDs(h.Rediscover), played)
	}
	// The same pick all day.
	var h2 Home
	alice.mustDo(200, "GET", "/api/home", nil, &h2)
	if fmt.Sprint(homeIDs(h.Rediscover)) != fmt.Sprint(homeIDs(h2.Rediscover)) {
		t.Fatal("rediscover changed within the day")
	}
}

func TestHomeBandNews(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, _ := e.threeUsers()
	g := alice.newGroup("Hounds")
	gp := fmt.Sprintf("/api/groups/%d", g)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)
	before := bob.newTyped("Before Joining", "Bob", "Chords")
	bob.mustDo(200, "PATCH", gp+"/me", map[string]any{"share_library": true}, nil)
	tick(time.Hour)

	band := func(c *client) HomeBand {
		t.Helper()
		var h Home
		c.mustDo(200, "GET", "/api/home", nil, &h)
		if len(h.Bands) != 1 {
			t.Fatalf("bands: %+v", h.Bands)
		}
		return h.Bands[0]
	}
	if b := band(alice); b.NewSongs != 0 || b.NewSetlists != 0 || len(b.Latest) != 0 {
		t.Fatalf("old songs aren't news: %+v", b)
	}

	// Bob adds two versions of a song to his shared library, shares one more
	// song with the band and a setlist.
	bob.newTyped("Come Together", "The Beatles", "Chords")
	tick(time.Second)
	bob.newTyped("Come Together", "The Beatles", "Bass")
	tick(time.Second)
	// A song of carol's that bob can't share isn't counted (she's not a member).
	carol.newTyped("Carol Song", "Carol", "Chords")
	shared := bob.newTyped("Shared One", "Bob", "Chords")
	tick(time.Second)
	bob.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/groups/%d", shared, g), map[string]any{"permission": "view"}, nil)
	sl := bob.newSetlist("Friday", shared)
	tick(time.Second)
	bob.mustDo(200, "PUT", fmt.Sprintf("/api/setlists/%d/groups/%d", sl, g), map[string]any{"permission": "view"}, nil)
	tick(time.Second)
	// Re-sharing what was in the library already counts once.
	bob.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/groups/%d", before, g), map[string]any{"permission": "view"}, nil)
	tick(time.Second)

	b := band(alice)
	if b.NewSongs != 3 || b.NewSetlists != 1 || len(b.Latest) != 3 {
		t.Fatalf("news: songs %d, setlists %d, latest %+v", b.NewSongs, b.NewSetlists, b.Latest)
	}
	if b.Latest[0].Kind != "song" || b.Latest[0].ID != before || b.Latest[1].Kind != "setlist" || b.Latest[1].Title != "Friday" || b.Latest[1].By.Username != "bob" {
		t.Fatalf("latest: %+v", b.Latest)
	}
	if len(b.Members) != 1 || b.Members[0].Username != "bob" {
		t.Fatalf("members: %+v", b.Members)
	}
	// Bob's own doings aren't news to him.
	if bb := band(bob); bb.NewSongs != 0 || bb.NewSetlists != 0 {
		t.Fatalf("bob's news: %+v", bb)
	}

	// Looking marks it seen; only for members.
	alice.mustDo(204, "POST", gp+"/seen", nil, nil)
	if b := band(alice); b.NewSongs != 0 || b.NewSetlists != 0 || len(b.Latest) != 0 {
		t.Fatalf("after seen: %+v", b)
	}
	carol.mustDo(404, "POST", gp+"/seen", nil, nil)
	tick(time.Second)
	bob.newTyped("Later", "Bob", "Chords")
	tick(time.Second)
	if b := band(alice); b.NewSongs != 1 || b.Latest[0].Title != "Later" {
		t.Fatalf("news after seen: %+v", b)
	}
	// Bob stops sharing his library: its songs aren't news (or visible) any more.
	bob.mustDo(200, "PATCH", gp+"/me", map[string]any{"share_library": false}, nil)
	if b := band(alice); b.NewSongs != 0 {
		t.Fatalf("news from an unshared library: %+v", b)
	}
}

func TestSetlistGig(t *testing.T) {
	base, _ := fakeClock(t)
	day := func(n int) string { return base.AddDate(0, 0, n).Format("2006-01-02") }
	e := newEnv(t, AuthConfig{})
	alice, bob, _, bobID, _ := e.threeUsers()
	song := alice.newSong("Song")

	var l Setlist
	var r struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/setlists", map[string]any{"name": "Pub", "gig_date": day(3) + "T20:30", "venue": " The Crown "}, &r)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/setlists/%d", r.ID), nil, &l)
	if l.GigDate == nil || *l.GigDate != day(3)+"T20:30" || l.Venue != "The Crown" || l.Notes != "" {
		t.Fatalf("created gig: %+v", l)
	}
	pub := r.ID
	alice.mustDo(400, "POST", "/api/setlists", map[string]any{"name": "Bad", "gig_date": "18/12/2026"}, nil)

	wedding := alice.newSetlist("Wedding", song)
	path := fmt.Sprintf("/api/setlists/%d", wedding)
	alice.mustDo(200, "PATCH", path, map[string]any{"gig_date": day(1), "notes": "first dance: Creep"}, &l)
	if l.GigDate == nil || *l.GigDate != day(1) || l.Notes != "first dance: Creep" || l.SongCount != 1 {
		t.Fatalf("patched gig: %+v", l)
	}
	for _, bad := range []string{"2026-02-30", day(1) + "T25:00", "tomorrow", "2026-1-1"} {
		alice.mustDo(400, "PATCH", path, map[string]any{"gig_date": bad}, nil)
	}
	// Seconds and a zone are dropped; the name and songs stay.
	alice.mustDo(200, "PATCH", path, map[string]any{"gig_date": day(1) + "T19:00:00Z"}, &l)
	if *l.GigDate != day(1)+"T19:00" || l.Name != "Wedding" || len(l.Songs) != 1 {
		t.Fatalf("normalised: %+v", l)
	}
	past := alice.newSetlist("Last Month")
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/setlists/%d", past), map[string]any{"gig_date": day(-25)}, nil)
	yesterday := alice.newSetlist("Yesterday")
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/setlists/%d", yesterday), map[string]any{"gig_date": day(-1)}, nil)
	undated := alice.newSetlist("Practice")

	// Viewers can't change it.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/setlists/%d/shares/%d", wedding, bobID), map[string]any{"permission": "view"}, nil)
	bob.mustDo(403, "PATCH", path, map[string]any{"gig_date": day(20)}, nil)
	var bl Setlist
	bob.mustDo(200, "GET", path, nil, &bl)
	if bl.GigDate == nil || *bl.GigDate != day(1)+"T19:00" {
		t.Fatalf("bob's view: %+v", bl)
	}

	// Home: gigs from yesterday on, soonest first, then undated; last month's is gone.
	var h Home
	alice.mustDo(200, "GET", "/api/home", nil, &h)
	var names []string
	for _, x := range h.Setlists {
		names = append(names, x.Name)
	}
	if strings.Join(names, ",") != "Yesterday,Wedding,Pub,Practice" {
		t.Fatalf("home setlists: %v", names)
	}
	if h.Setlists[1].FirstSongID == nil || *h.Setlists[1].FirstSongID != song || h.Setlists[2].FirstSongID != nil {
		t.Fatalf("first songs: %+v", h.Setlists)
	}
	// Bob sees the shared gig too.
	var hb Home
	bob.mustDo(200, "GET", "/api/home", nil, &hb)
	if len(hb.Setlists) != 1 || hb.Setlists[0].ID != wedding {
		t.Fatalf("bob's setlists: %+v", hb.Setlists)
	}
	_ = undated
	_ = pub

	// Clearing.
	alice.mustDo(200, "PATCH", path, map[string]any{"gig_date": nil, "venue": ""}, &l)
	if l.GigDate != nil {
		t.Fatalf("cleared: %+v", l)
	}
	alice.mustDo(200, "PATCH", path, map[string]any{"gig_date": day(1)}, nil)

	// Export and import keep the gig.
	data := alice.exportLibrary()
	if !strings.Contains(unzip(t, data)["manifest.json"], `"gig_date": "`+day(3)+`T20:30"`) {
		t.Fatalf("manifest lacks the gig: %s", unzip(t, data)["manifest.json"])
	}
	e2 := newEnv(t, AuthConfig{})
	dana := e2.client()
	dana.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "dana", "password": "dana-password"}, nil)
	if res := dana.importLibrary(data); res.SetlistsCreated != 5 {
		t.Fatalf("import: %+v", res)
	}
	var lists []Setlist
	dana.mustDo(200, "GET", "/api/setlists", nil, &lists)
	got := map[string]string{}
	for _, x := range lists {
		d := ""
		if x.GigDate != nil {
			d = *x.GigDate
		}
		got[x.Name] = d + "|" + x.Venue + "|" + x.Notes
	}
	if got["Pub"] != day(3)+"T20:30|The Crown|" || got["Wedding"] != day(1)+"||first dance: Creep" || got["Practice"] != "||" {
		t.Fatalf("imported gigs: %v", got)
	}
}

func TestMigration12To13(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:12] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 12")
	for _, q := range []string{
		`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z'), (2, 'mate', '2026-01-01T00:00:00Z')`,
		`INSERT INTO setlists (id, owner_id, name, created_at, updated_at) VALUES (1, 1, 'L', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
		`INSERT INTO groups (id, name, created_at, updated_at) VALUES (1, 'G', 'x', 'x')`,
		`INSERT INTO group_members (group_id, user_id, role, share_library, joined_at) VALUES (1, 1, 'owner', 0, '2026-01-01T00:00:00Z'), (1, 2, 'member', 1, '2026-01-01T00:00:00Z')`,
		`INSERT INTO songs (owner_id, title, content, created_at, updated_at) VALUES (2, 'Old news', 'x', strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 day'), 'x')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()

	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var v int
	s.db.QueryRow("PRAGMA user_version").Scan(&v)
	if v < 13 || v != len(migrations) {
		t.Fatalf("version %d", v)
	}
	l, err := s.GetSetlist(1, 1)
	if err != nil || l.GigDate != nil || l.Venue != "" || l.Notes != "" {
		t.Fatalf("setlist after migration: %+v, %v", l, err)
	}
	// Existing members start with nothing new.
	h, err := s.Home(1, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(h.Bands) != 1 || h.Bands[0].NewSongs != 0 || h.Bands[0].SeenAt == "" {
		t.Fatalf("bands after migration: %+v", h.Bands)
	}
	if !hasID(h.Recent, 1) {
		t.Fatalf("band-mate's library song in recent: %+v", h.Recent)
	}
}

// TestHomeSpeed20k times the home screen on a big server: 20k songs from 40
// people, a band sharing libraries, a person with hundreds of opened songs,
// favourites and setlists.
func TestHomeSpeed20k(t *testing.T) {
	if testing.Short() {
		t.Skip("slow")
	}
	s := newSearchStore(t)
	u := seedSearchCorpus(t, s, 20000)
	ts := time.Now().UTC()
	tx, _ := s.db.Begin()
	rows, _ := tx.Query("SELECT id FROM songs WHERE owner_id = ? ORDER BY id", u)
	var own []int64
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		own = append(own, id)
	}
	rows.Close()
	// The band: everything visible through it, some opened.
	rows, _ = tx.Query(`SELECT s.id FROM songs s WHERE s.owner_id IN (SELECT user_id FROM group_members WHERE share_library = 1) LIMIT 400`)
	var band []int64
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		band = append(band, id)
	}
	rows.Close()
	all := append(append([]int64{}, own...), band...)
	for i, id := range all {
		opened := ts.Add(-time.Duration(i) * 7 * time.Hour).Format(time.RFC3339)
		fav := 0
		if i%5 == 0 {
			fav = 1
		}
		if _, err := tx.Exec("INSERT INTO user_song_prefs (user_id, song_id, favorite, last_opened_at) VALUES (?,?,?,?)", u, id, fav, opened); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 40 {
		res, _ := tx.Exec("INSERT INTO setlists (owner_id, name, created_at, updated_at, gig_date) VALUES (?,?,?,?,?)",
			u, fmt.Sprintf("Gig %d", i), ts.Format(time.RFC3339), ts.Format(time.RFC3339), ts.AddDate(0, 0, i-20).Format("2006-01-02"))
		lid, _ := res.LastInsertId()
		for p := range 15 {
			tx.Exec("INSERT INTO setlist_songs (setlist_id, song_id, position) VALUES (?,?,?)", lid, own[(i*15+p)%len(own)], p)
		}
	}
	tx.Exec("UPDATE group_members SET seen_at = ?", ts.AddDate(0, 0, -30).Format(time.RFC3339))
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	s.db.Exec("ANALYZE")
	t.Logf("%d own songs, %d prefs", len(own), len(all))

	var times []time.Duration
	var h Home
	for range 9 {
		start := time.Now()
		var err error
		if h, err = s.Home(u, true, nil); err != nil {
			t.Fatal(err)
		}
		times = append(times, time.Since(start))
	}
	sort.Slice(times, func(a, b int) bool { return times[a] < times[b] })
	med := times[len(times)/2]
	t.Logf("home: median %.2fms, max %.2fms (continue %d, favorites %d, recent %d, rediscover %d, setlists %d, bands %d)",
		float64(med.Microseconds())/1000, float64(times[len(times)-1].Microseconds())/1000,
		len(h.Continue), len(h.Favorites), len(h.Recent), len(h.Rediscover), len(h.Setlists), len(h.Bands))
	if len(h.Continue) != homeContinue || len(h.Favorites) != homeFavorites || len(h.Recent) != homeRecent || len(h.Setlists) == 0 {
		t.Fatalf("sections not full: %+v", h.Counts)
	}
	if med > 30*time.Millisecond {
		t.Fatalf("home took %v (median), want < 30ms", med)
	}
}
