package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"
)

// ---- helpers ----

// partition turns id → key into sorted groups of ids, for comparing two
// groupings whatever their keys are called.
func partition(keys map[int64]string) [][]int64 {
	by := map[string][]int64{}
	for id, k := range keys {
		by[k] = append(by[k], id)
	}
	var out [][]int64
	for _, ids := range by {
		slices.Sort(ids)
		out = append(out, ids)
	}
	sort.Slice(out, func(a, b int) bool { return out[a][0] < out[b][0] })
	return out
}

func storedKeys(t testing.TB, s *Store) map[int64]string {
	t.Helper()
	if _, err := s.FixGroups(); err != nil {
		t.Fatal(err)
	}
	rows, err := s.db.Query("SELECT id, group_key FROM songs")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	out := map[int64]string{}
	for rows.Next() {
		var id int64
		var k string
		rows.Scan(&id, &k)
		out[id] = k
	}
	return out
}

// clientKeys groups songs as the client's groupLibrary does (artist by
// artist, then groupVersions, which artists.go mirrors).
func clientKeys(songs []Song) map[int64]string {
	byArtist := map[string][]Song{}
	for _, s := range songs {
		byArtist[groupBucket(s.ArtistID, s.Artist)] = append(byArtist[groupBucket(s.ArtistID, s.Artist)], s)
	}
	out := map[int64]string{}
	for b, list := range byArtist {
		for i, g := range groupVersions(list) {
			for _, v := range g.Versions {
				out[v.ID] = fmt.Sprintf("%s#%d", b, i)
			}
		}
	}
	return out
}

func allSongs(t testing.TB, s *Store) []Song {
	t.Helper()
	rows, err := s.db.Query("SELECT id, title, artist, artist_id, ug_song_id, type, version, rating, votes FROM songs ORDER BY id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []Song
	for rows.Next() {
		var x Song
		rows.Scan(&x.ID, &x.Title, &x.Artist, &x.ArtistID, &x.UGSongID, &x.Type, &x.Version, &x.Rating, &x.Votes)
		out = append(out, x)
	}
	return out
}

func mustExec(t testing.TB, s *Store, q string, args ...any) sql.Result {
	t.Helper()
	res, err := s.db.Exec(q, args...)
	if err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	return res
}

func insertSong(t testing.TB, s *Store, owner int64, title, artist string, artistID, ug *int64, typ string) int64 {
	t.Helper()
	res := mustExec(t, s, `INSERT INTO songs (owner_id, title, artist, artist_id, ug_song_id, type, content, format, created_at, updated_at)
		VALUES (?,?,?,?,?,?,'','ug',?,?)`, owner, title, artist, artistID, ug, typ, now(), now())
	id, _ := res.LastInsertId()
	return id
}

func i64(v int64) *int64 { return &v }

// ---- migration ----

func TestMigration18To19GroupKeys(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:18] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 18")
	db.Exec(`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`)
	db.Exec(`INSERT INTO artists (id, name, created_at, updated_at) VALUES (7, 'Oasis', 'x', 'x')`)
	for _, r := range []struct {
		title  string
		artist any
		ug     any
	}{
		{"Wonderwall", 7, 100}, {"Wonderwal", 7, 100}, {"Wonderwall (live)", 7, nil}, // one song, bridged by UG id
		{"Champagne Supernova", 7, nil}, {"Live Forever", nil, nil}, {"live forever!", nil, nil},
	} {
		artist := "Oasis"
		if _, err := db.Exec(`INSERT INTO songs (owner_id, title, artist, artist_id, ug_song_id, content, created_at, updated_at)
			VALUES (1, ?, ?, ?, ?, '', '2026-01-01T00:00:00Z', 'x')`, r.title, artist, r.artist, r.ug); err != nil {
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
	if v != len(migrations) || v < 19 {
		t.Fatalf("version %d", v)
	}
	var dirty int
	s.db.QueryRow("SELECT COUNT(*) FROM group_dirty").Scan(&dirty)
	if dirty != 0 {
		t.Fatalf("%d buckets left dirty after the backfill", dirty)
	}
	keys := map[int64]string{}
	rows, _ := s.db.Query("SELECT id, group_key FROM songs")
	for rows.Next() {
		var id int64
		var k string
		rows.Scan(&id, &k)
		keys[id] = k
	}
	rows.Close()
	want := map[int64]string{1: "a7|wonderwal", 2: "a7|wonderwal", 3: "a7|wonderwal", 4: "a7|champagnesupernova", 5: "noasis|liveforever", 6: "noasis|liveforever"}
	if !reflect.DeepEqual(keys, want) {
		t.Fatalf("keys %v", keys)
	}
	if !reflect.DeepEqual(partition(keys), partition(clientKeys(allSongs(t, s)))) {
		t.Fatal("backfill disagrees with groupVersions")
	}
	var revs int
	s.db.QueryRow("SELECT COUNT(*) FROM songs WHERE rev > 0").Scan(&revs)
	if revs != 6 {
		t.Fatalf("revs stamped: %d", revs)
	}
}

// ---- maintenance ----

func TestGroupKeyMaintenance(t *testing.T) {
	s := newSearchStore(t)
	u := mkUser(t, s, "alice")
	key := func(id int64) string {
		t.Helper()
		return storedKeys(t, s)[id]
	}
	// Two titles, then a UG song id bridging them: one group (the smaller key).
	a := mkSong(t, s, u, "Wonderwall", "Oasis", "")
	b := mkSong(t, s, u, "Wonderwal", "Oasis", "")
	if key(a) == key(b) {
		t.Fatal("different titles shouldn't group yet")
	}
	mustExec(t, s, "UPDATE songs SET ug_song_id = 5 WHERE id IN (?, ?)", a, b)
	if key(a) != key(b) || !strings.HasSuffix(key(a), "|wonderwal") {
		t.Fatalf("merge: %q %q", key(a), key(b))
	}
	// A third joins by title.
	c := mkSong(t, s, u, "Wonderwall (acoustic)", "oasis", "")
	if key(c) != key(a) {
		t.Fatalf("joined by title: %q vs %q", key(c), key(a))
	}
	// Retitling the bridge splits... it doesn't here (the UG id still
	// bridges): retitle and drop the UG id.
	mustExec(t, s, "UPDATE songs SET ug_song_id = NULL WHERE id = ?", b)
	if key(b) == key(a) {
		t.Fatal("split after the bridge went")
	}
	if !strings.HasSuffix(key(a), "|wonderwall") {
		t.Fatalf("a's key after the split: %q", key(a))
	}
	// A rename through PatchSong moves a song to another artist's bucket.
	newArtist := "Noel Gallagher"
	if err := s.PatchSong(u, c, SongPatch{Artist: &newArtist}); err != nil {
		t.Fatal(err)
	}
	if key(c) == key(a) || !strings.HasSuffix(key(c), "|wonderwall") {
		t.Fatalf("after an artist change: %q", key(c))
	}
	// And a title edit through PatchSong.
	title := "Wonderwal"
	if err := s.PatchSong(u, a, SongPatch{Title: &title}); err != nil {
		t.Fatal(err)
	}
	if key(a) != key(b) {
		t.Fatalf("retitled into b's group: %q %q", key(a), key(b))
	}
	// Deleting songs and the bucket's songs still group right.
	if err := s.DeleteSong(u, b); err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(key(a), "|wonderwal") {
		t.Fatalf("after delete: %q", key(a))
	}
	var tomb int
	s.db.QueryRow("SELECT COUNT(*) FROM song_tombstones WHERE song_id = ?", b).Scan(&tomb)
	if tomb != 1 {
		t.Fatal("no tombstone")
	}
	// Imports (UpsertSong) and the import-files path (raw inserts in a
	// batch) are grouped the same way.
	ug := int64(77)
	id1, _, err := s.UpsertSong(u, Song{Title: "Creep", Artist: "Radiohead", Type: "Chords", UGSongID: &ug, Format: "ug", UGID: i64(1001)})
	if err != nil {
		t.Fatal(err)
	}
	id2, _, err := s.UpsertSong(u, Song{Title: "Creep (Acoustic)", Artist: "Radiohead", Type: "Tabs", UGSongID: &ug, Format: "ug", UGID: i64(1002)})
	if err != nil {
		t.Fatal(err)
	}
	if key(id1) != key(id2) {
		t.Fatal("import versions not grouped")
	}
	if !reflect.DeepEqual(partition(storedKeys(t, s)), partition(clientKeys(allSongs(t, s)))) {
		t.Fatal("stored keys disagree with groupVersions")
	}
}

// ---- parity with the client ----

const parityFixture = "web/src/lib/testdata/library-parity.json"

type parityFixtureFile struct {
	Note   string        `json:"note"`
	Songs  []paritySong  `json:"songs"`
	Groups [][]int64     `json:"groups"`
	Opens  []parityOpen  `json:"opens"`
	Folds  [][2]string   `json:"folds"`
	Order  []string      `json:"order"`
	Kinds  [][2]any      `json:"kinds"`
	Keys   map[int64]int `json:"-"`
}

type paritySong struct {
	ID       int64    `json:"id"`
	Title    string   `json:"title"`
	Artist   string   `json:"artist"`
	ArtistID *int64   `json:"artist_id"`
	UGSongID *int64   `json:"ug_song_id"`
	Type     string   `json:"type"`
	Version  *int     `json:"version"`
	Rating   *float64 `json:"rating"`
	Votes    *int64   `json:"votes"`
	GroupKey string   `json:"group_key"`
}

// parityOpen: which version a row opens, for an instrument and a type filter.
type parityOpen struct {
	Group []int64 `json:"group"`
	Part  string  `json:"part"`
	Type  string  `json:"type"`
	Open  int64   `json:"open"` // 0 = the row isn't shown
}

func parityCorpus(t testing.TB, s *Store, rng *rand.Rand, n int) {
	u := mkUser(t, s, "parity")
	for i := 1; i <= 6; i++ {
		mustExec(t, s, "INSERT INTO artists (id, name, created_at, updated_at) VALUES (?, ?, 'x', 'x')", i, fmt.Sprintf("Artist %d", i))
	}
	bases := []string{"Wonderwall", "Creep", "The Scientist", "Don't Look Back in Anger", "Hallelujah", "Señorita", "Ünder Pressure", "Fix You", "Yellow", "Champagne Supernova", "#9 Dream", "1979", "Über", "Æon"}
	variants := []func(string) string{
		func(x string) string { return x },
		func(x string) string { return strings.ToLower(x) },
		func(x string) string { return x + " (live)" },
		func(x string) string { return x + " [acoustic]" },
		func(x string) string { return strings.ReplaceAll(x, "'", "") },
		func(x string) string { return "The " + x },
		func(x string) string { return x[:len(x)-1] }, // a typo
		func(x string) string { return strings.ReplaceAll(x, " ", "") },
	}
	types := []string{"Chords", "Tabs", "Tab", "Bass Tabs", "Bass", "Ukulele Chords", "Drum Tabs", "Guitar Pro", "Lyrics", "Video", ""}
	names := []string{"Oasis", "oasis ", "OASIS", "Coldplay", "Björk", "", "Queen"}
	for range n {
		title := variants[rng.Intn(len(variants))](bases[rng.Intn(len(bases))])
		var aid, ug *int64
		if rng.Intn(3) > 0 {
			aid = i64(int64(1 + rng.Intn(6)))
		}
		if rng.Intn(2) == 0 {
			ug = i64(int64(1 + rng.Intn(25)))
		}
		var version, votes any
		var rating any
		if rng.Intn(2) == 0 {
			version = 1 + rng.Intn(3)
		}
		if rng.Intn(2) == 0 {
			votes = rng.Intn(40)
			rating = float64(rng.Intn(50)) / 10
		}
		mustExec(t, s, `INSERT INTO songs (owner_id, title, artist, artist_id, ug_song_id, type, version, rating, votes, content, format, created_at, updated_at)
			VALUES (?,?,?,?,?,?,?,?,?,'','ug',?,?)`, u, title, names[rng.Intn(len(names))], aid, ug, types[rng.Intn(len(types))], version, rating, votes, now(), now())
	}
}

func buildParityFixture(t *testing.T) parityFixtureFile {
	s := newSearchStore(t)
	rng := rand.New(rand.NewSource(19))
	parityCorpus(t, s, rng, 400)
	keys := storedKeys(t, s)
	songs := allSongs(t, s)
	if !reflect.DeepEqual(partition(keys), partition(clientKeys(songs))) {
		t.Fatal("server groups differ from groupVersions on the parity corpus")
	}
	f := parityFixtureFile{Note: "Generated by TestLibraryParityFixture (UPDATE_FIXTURES=1 go test -run ParityFixture). Server and client must agree on it."}
	byKey := map[string][]*idxSong{}
	for _, x := range songs {
		ps := paritySong{ID: x.ID, Title: x.Title, Artist: x.Artist, ArtistID: x.ArtistID, UGSongID: x.UGSongID, Type: x.Type, Version: x.Version,
			Rating: x.Rating, Votes: x.Votes, GroupKey: keys[x.ID]}
		f.Songs = append(f.Songs, ps)
		e := &idxSong{ID: x.ID, Title: x.Title, Type: x.Type, Rating: nanFloat, Version: noVersion}
		if x.Rating != nil {
			e.Rating = *x.Rating
		}
		if x.Votes != nil {
			e.Votes = int32(*x.Votes)
		}
		if x.Version != nil {
			e.Version = int32(*x.Version)
		}
		k := typeKindOf(e.Type)
		e.kind, e.part, e.canon = uint8(k), uint8(partOfKind(k)), canonicalTypeOf(e.Type)
		byKey[keys[x.ID]] = append(byKey[keys[x.ID]], e)
	}
	f.Groups = partition(keys)
	var gkeys []string
	for k := range byKey {
		gkeys = append(gkeys, k)
	}
	sort.Strings(gkeys)
	for _, k := range gkeys {
		vs := byKey[k]
		var ids []int64
		for _, e := range vs {
			ids = append(ids, e.ID)
		}
		slices.Sort(ids)
		for _, part := range []string{"", "guitar", "bass", "ukulele", "drums"} {
			for _, typ := range []string{"", "Tab", "Bass Tabs"} {
				open := openVersion(vs, partByName(part))
				if typ != "" {
					var of []*idxSong
					has := false
					for _, e := range vs {
						if e.canon == canonicalTypeOf(typ) {
							of = append(of, e)
							has = has || e == open
						}
					}
					switch {
					case len(of) == 0:
						open = nil
					case !has:
						open = bestOf(of)
					}
				}
				var id int64
				if open != nil {
					id = open.ID
				}
				f.Opens = append(f.Opens, parityOpen{Group: ids, Part: part, Type: typ, Open: id})
			}
		}
	}
	words := []string{"Beyoncé", "Björk", "ÆON", "Straße", "Señorita", "zebra", "Ångström", "#9 Dream", "1979", "élan", "Zoë", "apple", "Œuvre", "Łódź", "日本", "(What's the story)", "abc", "ABD"}
	for _, w := range words {
		f.Folds = append(f.Folds, [2]string{w, libFold(w)})
	}
	order := append([]string{}, words...)
	sort.SliceStable(order, func(a, b int) bool { return sortCompare(libFold(order[a]), libFold(order[b])) < 0 })
	f.Order = order
	for _, typ := range []string{"Chords", "chord", "Tabs", "guitar tab", "Bass", "bass tabs", "Ukulele", "uke chords", "ukes", "Drums", "drum tabs", "Guitar Pro", "MusicXML", "alphaTex", "Lyrics", "Video", ""} {
		f.Kinds = append(f.Kinds, [2]any{typ, canonicalTypeOf(typ)})
	}
	return f
}

// TestLibraryParityFixture: the fixture the client's tests read
// (library.test.ts) is what the server computes. Regenerate it with
// UPDATE_FIXTURES=1.
func TestLibraryParityFixture(t *testing.T) {
	f := buildParityFixture(t)
	got, _ := json.MarshalIndent(f, "", " ")
	if os.Getenv("UPDATE_FIXTURES") != "" {
		if err := os.WriteFile(parityFixture, append(got, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(parityFixture)
	if err != nil {
		t.Fatalf("%v (run with UPDATE_FIXTURES=1)", err)
	}
	if strings.TrimSpace(string(want)) != strings.TrimSpace(string(got)) {
		t.Fatal("library-parity.json is out of date: run UPDATE_FIXTURES=1 go test -run ParityFixture")
	}
}

// TestGroupKeysRandomized: many random corpora, edited at random; the
// stored keys always partition songs as groupVersions does.
func TestGroupKeysRandomized(t *testing.T) {
	for seed := range int64(6) {
		s := newSearchStore(t)
		rng := rand.New(rand.NewSource(seed))
		parityCorpus(t, s, rng, 150)
		for step := range 60 {
			songs := allSongs(t, s)
			x := songs[rng.Intn(len(songs))]
			switch rng.Intn(4) {
			case 0:
				mustExec(t, s, "UPDATE songs SET title = ? WHERE id = ?", songs[rng.Intn(len(songs))].Title+"", x.ID)
			case 1:
				mustExec(t, s, "UPDATE songs SET ug_song_id = ? WHERE id = ?", 1+rng.Intn(25), x.ID)
			case 2:
				mustExec(t, s, "UPDATE songs SET artist_id = ? WHERE id = ?", []any{nil, 1, 2, 3}[rng.Intn(4)], x.ID)
			case 3:
				mustExec(t, s, "DELETE FROM songs WHERE id = ?", x.ID)
			}
			if step%7 == 0 || step == 59 {
				if !reflect.DeepEqual(partition(storedKeys(t, s)), partition(clientKeys(allSongs(t, s)))) {
					t.Fatalf("seed %d step %d: stored keys disagree", seed, step)
				}
			}
		}
	}
}

// ---- visibility ----

func sqlVisible(t testing.TB, s *Store, u int64) []int64 {
	rows, err := s.db.Query("SELECT s.id FROM songs s WHERE "+songVisible+" ORDER BY s.id", sql.Named("u", u))
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		out = append(out, id)
	}
	return out
}

func indexVisible(t testing.TB, s *Store, u int64) []int64 {
	var out []int64
	err := s.withLibrary(u, func(c *libCache, v *libView) error {
		for _, e := range v.visibleIDs() {
			out = append(out, e.ID)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestLibraryVisibilityMatchesSQL(t *testing.T) {
	s := newSearchStore(t)
	rng := rand.New(rand.NewSource(4))
	var users []int64
	for i := range 6 {
		users = append(users, mkUser(t, s, fmt.Sprintf("v%d", i)))
	}
	var songs []int64
	for i := range 120 {
		songs = append(songs, mkSong(t, s, users[i%6], fmt.Sprintf("Song %d", i), fmt.Sprintf("Artist %d", i%9), ""))
	}
	name := "Band"
	g1, _ := s.CreateGroup(users[0], GroupInput{Name: &name})
	g2, _ := s.CreateGroup(users[3], GroupInput{Name: &name})
	check := func(step string) {
		t.Helper()
		for _, u := range users {
			if a, b := sqlVisible(t, s, u), indexVisible(t, s, u); !reflect.DeepEqual(a, b) {
				t.Fatalf("%s: user %d sees %d by SQL, %d by the index", step, u, len(a), len(b))
			}
		}
	}
	check("start")
	for step := range 80 {
		a, b := users[rng.Intn(6)], users[rng.Intn(6)]
		song := songs[rng.Intn(len(songs))]
		var owner int64
		s.db.QueryRow("SELECT owner_id FROM songs WHERE id = ?", song).Scan(&owner)
		g := []int64{g1, g2}[rng.Intn(2)]
		switch rng.Intn(10) {
		case 0:
			s.SetShare(kindSong, owner, song, b, "view")
		case 1:
			s.db.Exec("DELETE FROM song_shares WHERE song_id = ?", song) // unshare
		case 2:
			s.db.Exec("INSERT OR IGNORE INTO group_members (group_id, user_id, role, joined_at) VALUES (?,?,'member',?)", g, a, now())
		case 3:
			s.db.Exec("UPDATE group_members SET share_library = 1 - share_library WHERE group_id = ? AND user_id = ?", g, a)
		case 4:
			s.db.Exec("DELETE FROM group_members WHERE group_id = ? AND user_id = ? AND role != 'owner'", g, a)
		case 5:
			s.db.Exec("INSERT OR IGNORE INTO song_group_shares (song_id, group_id, permission, created_at) VALUES (?,?,'view',?)", song, g, now())
		case 6:
			if a != b {
				x, y := pair(a, b)
				s.db.Exec("INSERT OR REPLACE INTO friendships (user_a, user_b, status, requested_by, created_at, accepted_at) VALUES (?,?,'accepted',?,?,?)", x, y, x, now(), now())
				s.db.Exec("INSERT INTO social_prefs (user_id, share_library, updated_at) VALUES (?,1,?) ON CONFLICT DO UPDATE SET share_library = 1", a, now())
			}
		case 7:
			s.db.Exec("UPDATE social_prefs SET share_library = 0 WHERE user_id = ?", a)
		case 8:
			// A setlist shared with b, with one of its owner's songs.
			res, _ := s.db.Exec("INSERT INTO setlists (owner_id, name, created_at, updated_at) VALUES (?, 'Set', ?, ?)", owner, now(), now())
			lid, _ := res.LastInsertId()
			s.db.Exec("INSERT INTO setlist_songs (setlist_id, song_id, position) VALUES (?, ?, 0)", lid, song)
			s.db.Exec("INSERT INTO setlist_shares (setlist_id, user_id, permission, created_at) VALUES (?, ?, 'view', ?)", lid, b, now())
		case 9:
			s.db.Exec("DELETE FROM setlists WHERE id IN (SELECT id FROM setlists ORDER BY random() LIMIT 1)")
		}
		if step%4 == 0 {
			check(fmt.Sprintf("step %d", step))
		}
	}
	check("end")
}

// ---- pages ----

func pageAll(t testing.TB, s *Store, u int64, q LibraryQuery, limit int, between func(i int)) []LibraryRow {
	t.Helper()
	var out []LibraryRow
	q.Limit = limit
	for i := 0; ; i++ {
		p, err := s.Library(u, q)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, p.Rows...)
		if p.Next == "" {
			return out
		}
		q.Cursor = p.Next
		if between != nil {
			between(i)
		}
	}
}

func TestLibraryPagination(t *testing.T) {
	s := newSearchStore(t)
	u := mkUser(t, s, "pager")
	rng := rand.New(rand.NewSource(9))
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	tx, _ := s.db.Begin()
	for i := range 700 {
		title := fmt.Sprintf("%s %d", []string{"Alpha", "beta", "Gamma", "delta", "Écho", "9 Lives", "zulu"}[rng.Intn(7)], rng.Intn(300))
		ts := base.Add(time.Duration(rng.Intn(5000)) * time.Minute).Format(time.RFC3339) // ties too
		tx.Exec(`INSERT INTO songs (owner_id, title, artist, type, content, format, created_at, updated_at) VALUES (?,?,?,?,'','ug',?,?)`,
			u, title, fmt.Sprintf("Band %d", i%23), []string{"Chords", "Tabs", "Bass Tabs"}[i%3], ts, ts)
	}
	tx.Commit()
	rows, _ := s.db.Query("SELECT id FROM songs WHERE owner_id = ? ORDER BY random() LIMIT 300", u)
	var opened []int64
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		opened = append(opened, id)
	}
	rows.Close()
	for i, id := range opened {
		mustExec(t, s, "INSERT INTO user_song_prefs (user_id, song_id, favorite, last_opened_at) VALUES (?,?,?,?)", u, id, i%3 == 0,
			base.Add(time.Duration(i%50)*time.Hour).Format(time.RFC3339))
	}
	for _, srt := range sortNames {
		for _, fav := range []bool{false, true} {
			q := LibraryQuery{Sort: srt, Favorite: fav}
			full, err := s.Library(u, LibraryQuery{Sort: srt, Favorite: fav, Limit: 500})
			if err != nil {
				t.Fatal(err)
			}
			paged := pageAll(t, s, u, q, 37, nil)
			if len(paged) != full.Total {
				t.Fatalf("%s fav=%v: %d rows paged, total %d", srt, fav, len(paged), full.Total)
			}
			seen := map[string]bool{}
			for i, r := range paged {
				if seen[r.Group] {
					t.Fatalf("%s: %s twice", srt, r.Group)
				}
				seen[r.Group] = true
				if i < len(full.Rows) && full.Rows[i].Group != r.Group {
					t.Fatalf("%s: row %d differs between pages and one big page", srt, i)
				}
			}
			// Offsets cut the same list.
			p, _ := s.Library(u, LibraryQuery{Sort: srt, Favorite: fav, Offset: 74, Limit: 10})
			for i, r := range p.Rows {
				if paged[74+i].Group != r.Group {
					t.Fatalf("%s: offset page differs", srt)
				}
			}
		}
	}
	// Songs added and deleted while paging: nothing twice, nothing that was
	// there all along missed.
	for _, srt := range sortNames {
		before := pageAll(t, s, u, LibraryQuery{Sort: srt}, 500, nil)
		var deleted []string
		paged := pageAll(t, s, u, LibraryQuery{Sort: srt}, 41, func(i int) {
			title := fmt.Sprintf("%s new %d", []string{"Alpha", "zulu", "Mid"}[i%3], i)
			mkSong(t, s, u, title, "Band 1", "")
			if i%2 == 0 {
				// Delete a song that isn't one of the ones checked below.
				r := before[len(before)-1-i]
				mustExec(t, s, "DELETE FROM songs WHERE group_key = ?", r.Group)
				deleted = append(deleted, r.Group)
			}
		})
		seen := map[string]int{}
		for _, r := range paged {
			seen[r.Group]++
			if seen[r.Group] > 1 {
				t.Fatalf("%s: %s twice under concurrent changes", srt, r.Group)
			}
		}
		for _, r := range before {
			if seen[r.Group] == 0 && !slices.Contains(deleted, r.Group) {
				t.Fatalf("%s: %q (there all along) missed", srt, r.Title)
			}
		}
	}
	// Sections for the scrubber point at the first row of their letter.
	p, _ := s.Library(u, LibraryQuery{Sort: "title", Limit: 500})
	all := pageAll(t, s, u, LibraryQuery{Sort: "title"}, 500, nil)
	for _, sec := range p.Sections {
		r := all[sec.Index]
		f := libFold(r.Title)
		if sec.Label == "#" {
			if f[0] >= 'a' && f[0] <= 'z' {
				t.Fatalf("# section at %q", r.Title)
			}
		} else if strings.ToUpper(f[:1]) != sec.Label {
			t.Fatalf("section %s at %q", sec.Label, r.Title)
		}
	}
	if p.Sections[len(p.Sections)-1].Label != "#" || p.Sections[0].Label != "A" {
		t.Fatalf("sections %v", p.Sections)
	}
	if _, err := s.Library(u, LibraryQuery{Sort: "title", Cursor: encodeLibCursor(sortRecent, libSortKey{})}); err == nil {
		t.Fatal("a cursor from another sort should be refused")
	}
}

func TestLibraryRowsAndFilters(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	ug := int64(5)
	var a1, a2, a3 struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "Wonderwall", "artist": "Oasis", "type": "Chords"}, &a1)
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "Wonderwall (live)", "artist": "Oasis", "type": "Bass"}, &a2)
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "Creep", "artist": "Radiohead", "type": "Tab"}, &a3)
	_ = ug
	var page LibraryPage
	alice.mustDo(200, "GET", "/api/library?sort=title", nil, &page)
	if page.Total != 2 || page.Versions != 3 || page.Rows[0].Title != "Creep" || len(page.Rows[1].Types) != 2 {
		t.Fatalf("rows: %+v", page)
	}
	if page.Rows[1].ID != a1.ID {
		t.Fatal("a row opens guitar first")
	}
	alice.mustDo(200, "GET", "/api/library?sort=title&part=bass", nil, &page)
	if page.Rows[1].ID != a2.ID {
		t.Fatal("a bass player's row opens the bass version")
	}
	alice.mustDo(200, "GET", "/api/library?type=Bass+Tabs", nil, &page)
	if page.Total != 1 || page.Rows[0].ID != a2.ID {
		t.Fatalf("type filter: %+v", page.Rows)
	}
	alice.mustDo(200, "GET", "/api/library?instrument=guitar", nil, &page)
	if page.Total != 2 {
		t.Fatalf("instrument filter: %d", page.Total)
	}
	alice.mustDo(200, "GET", "/api/library?q=wonder", nil, &page)
	if page.Total != 1 {
		t.Fatalf("q: %d", page.Total)
	}
	// Favourites: ?filter=fav is everything I can see that I starred.
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", a2.ID), map[string]any{"favorite": true}, nil)
	alice.mustDo(200, "GET", "/api/library?filter=fav", nil, &page)
	if page.Total != 1 || !page.Rows[0].Favorite || !reflect.DeepEqual(page.Rows[0].FavIDs, []int64{a2.ID}) {
		t.Fatalf("fav: %+v", page.Rows)
	}
	// Bob sees nothing of alice's until she shares; then "shared" and the badge.
	var bp LibraryPage
	bob.mustDo(200, "GET", "/api/library?scope=all", nil, &bp)
	if bp.Total != 0 {
		t.Fatal("bob sees alice's songs")
	}
	bobID := e.userID("bob")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", a3.ID, bobID), map[string]string{"permission": "view"}, nil)
	bob.mustDo(200, "GET", "/api/library?scope=shared", nil, &bp)
	if bp.Total != 1 || bp.Rows[0].Mine || bp.Rows[0].Owner == nil || bp.Rows[0].Owner.Username != "alice" {
		t.Fatalf("shared: %+v", bp.Rows)
	}
	alice.mustDo(200, "GET", "/api/library?q=creep", nil, &page)
	if !page.Rows[0].Shared {
		t.Fatal("no shared badge")
	}
	var f LibraryFacets
	bob.mustDo(200, "GET", "/api/library/facets", nil, &f)
	if f.Scopes["shared"] != 1 || f.Scopes["mine"] != 0 || f.Scopes["all"] != 1 {
		t.Fatalf("facets %+v", f)
	}
	alice.mustDo(200, "GET", "/api/library/facets", nil, &f)
	if f.Scopes["mine"] != 2 || f.Scopes["fav"] != 1 || len(f.Types) != 3 || f.Versions["mine"] != 3 {
		t.Fatalf("alice's facets %+v", f)
	}
	// Unshared: gone at once.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d/shares/%d", a3.ID, bobID), nil, nil)
	bob.mustDo(200, "GET", "/api/library?scope=all", nil, &bp)
	if bp.Total != 0 {
		t.Fatal("still visible after unsharing")
	}
	// Artist pages page their songs.
	var ad ArtistDetail
	alice.mustDo(200, "GET", fmt.Sprintf("/api/artists/%d?limit=1", *mustSong(t, e.store, a1.ID).ArtistID), nil, &ad)
	if ad.GroupsTotal != 1 || len(ad.Groups) != 1 || len(ad.Groups[0].Versions) != 2 {
		t.Fatalf("artist page: %+v", ad.Groups)
	}
}

func mustSong(t testing.TB, s *Store, id int64) Song {
	var x Song
	s.db.QueryRow("SELECT artist_id FROM songs WHERE id = ?", id).Scan(&x.ArtistID)
	return x
}

// ---- offline sync ----

type syncRow []any

func decodeSync(t testing.TB, res LibrarySync) []syncRow {
	var rows []syncRow
	if err := json.Unmarshal(res.Rows, &rows); err != nil {
		t.Fatalf("rows: %v %s", err, res.Rows)
	}
	return rows
}

// offlineCopy merges sync pages as the client does (data.svelte.ts).
type offlineCopy struct {
	epoch, sig string
	rev        int64
	rows       map[int64]syncRow
}

func (o *offlineCopy) sync(t testing.TB, s *Store, u int64) (pages int, sent int) {
	t.Helper()
	q := LibrarySyncQuery{Epoch: o.epoch, Since: o.rev, Sig: o.sig, Limit: 50}
	var newRev int64
	for {
		res, err := s.LibrarySync(u, q)
		if err != nil {
			t.Fatal(err)
		}
		pages++
		if q.After == 0 {
			newRev = res.Rev
			if res.Full {
				o.rows = map[int64]syncRow{}
			}
			if res.IDs != "" {
				keep := map[int64]bool{}
				var id int64
				for _, d := range strings.Split(res.IDs, ",") {
					var n int64
					fmt.Sscanf(d, "%v", &n)
					var x int64
					for _, c := range d {
						x = x*36 + int64(strings.IndexRune("0123456789abcdefghijklmnopqrstuvwxyz", c))
					}
					id += x
					keep[id] = true
				}
				for id := range o.rows {
					if !keep[id] {
						delete(o.rows, id)
					}
				}
			}
			for _, id := range res.Gone {
				delete(o.rows, id)
			}
			q.Full, q.Vis = res.Full, res.Vis
		}
		for _, r := range decodeSync(t, res) {
			// Names and types by value, as the client stores them.
			if len(r) > 3 {
				r[3] = res.Names[int(r[3].(float64))]
			}
			if len(r) > 4 {
				r[4] = res.Types[int(r[4].(float64))]
			}
			o.rows[int64(r[0].(float64))] = r
			sent++
		}
		o.epoch, o.sig = res.Epoch, res.Sig
		if !res.More {
			break
		}
		q.After = res.After
	}
	o.rev = newRev
	return pages, sent
}

func TestLibrarySyncIncremental(t *testing.T) {
	s := newSearchStore(t)
	alice, bob := mkUser(t, s, "alice"), mkUser(t, s, "bob")
	var mine []int64
	for i := range 230 {
		mine = append(mine, mkSong(t, s, alice, fmt.Sprintf("Song %d", i), "Band", ""))
	}
	bobSong := mkSong(t, s, bob, "Bob's song", "Bob", "")
	o := &offlineCopy{rows: map[int64]syncRow{}}
	pages, sent := o.sync(t, s, alice)
	if len(o.rows) != 230 || pages != 5 || sent != 230 {
		t.Fatalf("first sync: %d rows, %d pages", len(o.rows), pages)
	}
	// Nothing changed: nothing sent.
	if _, sent := o.sync(t, s, alice); sent != 0 {
		t.Fatalf("idle sync sent %d", sent)
	}
	// An edit, a favourite, a delete, a new song, someone else's change.
	title := "Renamed"
	s.PatchSong(alice, mine[3], SongPatch{Title: &title})
	fav := true
	s.PatchSong(alice, mine[4], SongPatch{Favorite: &fav})
	s.DeleteSong(alice, mine[5])
	n := mkSong(t, s, alice, "New one", "Band", "")
	s.PatchSong(bob, bobSong, SongPatch{Title: &title})
	if _, sent := o.sync(t, s, alice); sent != 3 {
		t.Fatalf("incremental sync sent %d, want 3", sent)
	}
	if o.rows[mine[3]][2] != "Renamed" || int(o.rows[mine[4]][7].(float64))&libFlagFav == 0 || o.rows[mine[5]] != nil || o.rows[n] == nil {
		t.Fatal("incremental changes not applied")
	}
	// Bob shares with alice: visibility changed (the signature), his song
	// arrives; unshared, it goes.
	s.SetShare(kindSong, bob, bobSong, alice, "view")
	o.sync(t, s, alice)
	if o.rows[bobSong] == nil || int(o.rows[bobSong][7].(float64))&libFlagDirect == 0 {
		t.Fatal("shared song didn't arrive")
	}
	s.RemoveShare(kindSong, bob, bobSong, alice)
	o.sync(t, s, alice)
	if o.rows[bobSong] != nil {
		t.Fatal("unshared song still in the copy")
	}
	// The copy equals a fresh one.
	fresh := &offlineCopy{rows: map[int64]syncRow{}}
	fresh.sync(t, s, alice)
	if !reflect.DeepEqual(fresh.rows, o.rows) {
		t.Fatal("incremental copy differs from a fresh one")
	}
	// A restore (new epoch) starts again.
	s.newLibraryEpoch()
	if _, sent := o.sync(t, s, alice); sent != 230 {
		t.Fatalf("after a new epoch sent %d", sent)
	}
	// Tombstones pruned past the copy's rev: starts again too.
	s.DeleteSong(alice, mine[6])
	clock = func() time.Time { return time.Now().Add(100 * 24 * time.Hour) }
	defer func() { clock = time.Now }()
	if err := s.pruneTombstones(tombstoneKeep); err != nil {
		t.Fatal(err)
	}
	old := &offlineCopy{rows: map[int64]syncRow{}, rev: 3, epoch: o.epoch, sig: o.sig}
	if _, sent := old.sync(t, s, alice); sent != 229 {
		t.Fatalf("a copy older than the tombstones kept: sent %d", sent)
	}
}

// TestLibraryCachedAcrossOthersChanges: other people's private changes
// don't rebuild my lists; mine do.
func TestLibraryCachedAcrossOthersChanges(t *testing.T) {
	s := newSearchStore(t)
	alice, bob := mkUser(t, s, "alice"), mkUser(t, s, "bob")
	for i := range 20 {
		mkSong(t, s, alice, fmt.Sprintf("A %d", i), "X", "")
	}
	p1, _ := s.Library(alice, LibraryQuery{})
	mkSong(t, s, bob, "Bob private", "Y", "")
	p2, _ := s.Library(alice, LibraryQuery{})
	if p1.Snap != p2.Snap {
		t.Fatal("bob's song rebuilt alice's list")
	}
	mkSong(t, s, alice, "A new", "X", "")
	p3, _ := s.Library(alice, LibraryQuery{})
	if p3.Snap == p2.Snap || p3.Total != 21 {
		t.Fatal("alice's own song didn't rebuild her list")
	}
	if s.libCache().idx.loads != 1 {
		t.Fatalf("index loaded %d times", s.libCache().idx.loads)
	}
}

// TestLibraryPatchEqualsRebuild: lists patched after each change (songs
// added, edited, regrouped, deleted, starred, opened) are what a fresh
// build gives.
func TestLibraryPatchEqualsRebuild(t *testing.T) {
	dir := t.TempDir()
	s, err := OpenStore(filepath.Join(dir, "lib.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	fresh, err := OpenStore(filepath.Join(dir, "lib.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer fresh.Close()
	u, other := mkUser(t, s, "alice"), mkUser(t, s, "bob")
	rng := rand.New(rand.NewSource(3))
	titles := []string{"Alpha", "Beta", "Gamma", "Delta", "Écho", "Zulu", "9 Lives"}
	var ids []int64
	for i := range 120 {
		ids = append(ids, mkSong(t, s, u, titles[i%7]+fmt.Sprint(i%40), fmt.Sprint("Band ", i%5), ""))
	}
	queries := []LibraryQuery{{}, {Sort: "title"}, {Sort: "artist", Part: "bass"}, {Sort: "opened", Scope: "all"}, {Sort: "played"},
		{Favorite: true, Scope: "all"}, {Type: "Chords", Sort: "title"}, {Q: "al"}}
	for step := range 80 {
		id := ids[rng.Intn(len(ids))]
		switch rng.Intn(7) {
		case 0:
			ids = append(ids, mkSong(t, s, u, titles[rng.Intn(7)]+fmt.Sprint(rng.Intn(40)), fmt.Sprint("Band ", rng.Intn(5)), ""))
		case 1:
			title := titles[rng.Intn(7)] + fmt.Sprint(rng.Intn(40))
			s.PatchSong(u, id, SongPatch{Title: &title})
		case 2:
			s.DeleteSong(u, id)
		case 3:
			fav := rng.Intn(2) == 0
			s.PatchSong(u, id, SongPatch{Favorite: &fav})
		case 4:
			s.TouchOpened(u, id)
		case 5:
			typ := []string{"Tabs", "Bass", "Chords"}[rng.Intn(3)]
			s.PatchSong(u, id, SongPatch{Type: &typ})
		case 6:
			mkSong(t, s, other, "Not mine", "X", "")
		}
		for _, q := range queries {
			got := pageAll(t, s, u, q, 500, nil)
			fresh.resetLibrary()
			want := pageAll(t, fresh, u, q, 500, nil)
			if len(got) != len(want) {
				t.Fatalf("step %d %+v: %d rows patched, %d fresh", step, q, len(got), len(want))
			}
			for i := range got {
				if !reflect.DeepEqual(got[i], want[i]) {
					t.Fatalf("step %d %+v row %d:\n patched %+v\n fresh   %+v", step, q, i, got[i], want[i])
				}
			}
		}
	}
}
