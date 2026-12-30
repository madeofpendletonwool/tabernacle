package main

import (
	"database/sql"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const ugArtistURL = "https://www.ultimate-guitar.com/artist/ben_folds_33314"

func benFolds() map[string]any {
	return map[string]any{
		"ug_artist_id": 33314, "name": "Ben Folds", "url": ugArtistURL,
		"image":      "https://www.ultimate-guitar.com/static/s3/ugdb-p1/media/artist/cover/4/6/46873/primary-cover.jpg@300",
		"links":      []string{"http://www.benfolds.com/", "http://en.wikipedia.org/wiki/Ben_Folds", "javascript:alert(1)"},
		"discogs_id": 264737, "country": "US", "followers": 88,
	}
}

func tab(ugID, songID int64, title, typ string, version int) map[string]any {
	return map[string]any{
		"format": "ug", "content": "[ch]C[/ch] la la " + title, "ug_id": ugID, "title": title, "artist": "Ben Folds",
		"type": typ, "source_url": fmt.Sprintf("https://tabs.ultimate-guitar.com/tab/ben-folds/x-%d", ugID),
		"ug_song_id": songID, "version": version, "artist_url": ugArtistURL, "rating": 4.8, "votes": 12,
	}
}

type batchResp struct {
	ArtistID *int64       `json:"artist_id"`
	Results  []batchResult `json:"results"`
}

func TestBatchImportUpsertsArtistAndSongs(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()

	var r batchResp
	alice.mustDo(200, "POST", "/api/import/batch", map[string]any{
		"batch_id": "33314-1", "artist": benFolds(),
		"pending": []map[string]any{{"ug_id": 1, "song": "Brick"}, {"ug_id": 2, "song": "Brick"}, {"ug_id": 3, "song": "Landed"}, {"ug_id": 4, "song": "Zak"}},
	}, &r)
	if r.ArtistID == nil {
		t.Fatal("no artist id")
	}
	aid := *r.ArtistID
	alice.mustDo(200, "POST", "/api/import/batch", map[string]any{
		"batch_id": "33314-1", "artist": benFolds(),
		"items": []any{tab(1, 100, "Brick", "Chords", 1), tab(2, 100, "Brick", "Tabs", 1), tab(3, 101, "Landed", "Chords", 2),
			map[string]any{"content": "", "ug_id": 9, "title": "Empty"}},
	}, &r)
	if len(r.Results) != 4 || r.Results[0].ID == 0 || r.Results[3].Error != "content is empty" {
		t.Fatalf("results: %+v", r.Results)
	}

	// A resend (lost ack) and a later re-run update rather than duplicate.
	alice.mustDo(200, "POST", "/api/import/batch", map[string]any{
		"batch_id": "33314-2", "artist": benFolds(), "items": []any{tab(1, 100, "Brick", "Chords", 1)},
	}, &r)
	if !r.Results[0].Updated {
		t.Fatalf("re-run should update: %+v", r.Results)
	}
	var n int
	e.store.db.QueryRow("SELECT COUNT(*) FROM songs").Scan(&n)
	if n != 3 {
		t.Fatalf("songs = %d, want 3", n)
	}
	e.store.db.QueryRow("SELECT COUNT(*) FROM artists WHERE ug_artist_id = 33314").Scan(&n)
	if n != 1 {
		t.Fatalf("artists = %d", n)
	}

	// The end of the batch: what failed, with why.
	alice.mustDo(200, "POST", "/api/import/batch", map[string]any{
		"batch_id": "33314-1", "failed": []map[string]any{{"ug_id": 4, "url": "https://tabs.ultimate-guitar.com/tab/ben-folds/zak-4", "song": "Zak", "error": "HTTP 404"}},
	}, nil)

	var list []Artist
	alice.mustDo(200, "GET", "/api/artists", nil, &list)
	if len(list) != 1 || list[0].Name != "Ben Folds" || list[0].SongCount != 2 || list[0].VersionCount != 3 {
		t.Fatalf("artists: %+v", list)
	}
	a := list[0]
	if a.Country != "US" || a.DiscogsID == nil || *a.DiscogsID != 264737 || len(a.Links) != 2 || a.Slug != "ben_folds" {
		t.Fatalf("artist metadata: %+v", a)
	}

	var d ArtistDetail
	alice.mustDo(200, "GET", fmt.Sprintf("/api/artists/%d", aid), nil, &d)
	if len(d.Groups) != 2 || d.Groups[0].Title != "Brick" || len(d.Groups[0].Versions) != 2 || d.Groups[0].Versions[0].Type != "Chords" {
		t.Fatalf("groups: %+v", d.Groups)
	}
	if v := d.Groups[1].Versions[0]; v.Version == nil || *v.Version != 2 || v.UGSongID == nil || *v.UGSongID != 101 || v.ArtistID == nil || *v.ArtistID != aid {
		t.Fatalf("version fields: %+v", v)
	}
	// Planned but never sent (ug 9 was rejected, ug 4 failed); 1–3 arrived.
	if len(d.Failures) != 2 {
		t.Fatalf("failures: %+v", d.Failures)
	}
	for _, f := range d.Failures {
		if f.UGID == 4 && (f.Error != "HTTP 404" || f.URL == "") {
			t.Fatalf("failure: %+v", f)
		}
	}

	// Bob sees none of it; another user's artist page is a 404 for him.
	bob.mustDo(200, "GET", "/api/artists", nil, &list)
	if len(list) != 0 {
		t.Fatalf("bob's artists: %+v", list)
	}
	bob.mustDo(404, "GET", fmt.Sprintf("/api/artists/%d", aid), nil, nil)

	// Sharing one song shows the artist to him, with just that song.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.Groups[1].Versions[0].ID, bobID(t, alice)), map[string]string{"permission": "view"}, nil)
	bob.mustDo(200, "GET", "/api/artists", nil, &list)
	if len(list) != 1 || list[0].SongCount != 1 {
		t.Fatalf("bob after share: %+v", list)
	}
	bob.mustDo(200, "GET", fmt.Sprintf("/api/artists/%d", aid), nil, &d)
	if len(d.Groups) != 1 || len(d.Failures) != 0 {
		t.Fatalf("bob's view: %+v", d)
	}

	// Known UG ids: only the caller's own.
	var known struct{ Known []int64 }
	alice.mustDo(200, "POST", "/api/import/known", map[string]any{"ug_ids": []int64{1, 2, 3, 4, 5}}, &known)
	if len(known.Known) != 3 {
		t.Fatalf("known: %+v", known)
	}
	bob.mustDo(200, "POST", "/api/import/known", map[string]any{"ug_ids": []int64{1, 2, 3}}, &known)
	if len(known.Known) != 0 {
		t.Fatalf("bob known: %+v", known)
	}

	// Importing a failed tab later clears it; dismissing clears the rest.
	alice.mustDo(201, "POST", "/api/songs", tab(4, 102, "Zak", "Chords", 1), nil)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/artists/%d", aid), nil, &d)
	if len(d.Failures) != 1 || d.Failures[0].UGID != 9 {
		t.Fatalf("after manual import: %+v", d.Failures)
	}
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/artists/%d/failures", aid), nil, nil)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/artists/%d", aid), nil, &d)
	if len(d.Failures) != 0 {
		t.Fatalf("after dismiss: %+v", d.Failures)
	}
}

func bobID(t *testing.T, alice *client) int64 {
	var people []Person
	alice.mustDo(200, "GET", "/api/people?q=bob", nil, &people)
	return people[0].ID
}

func TestBatchImportValidation(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	many := make([]any, maxBatchItems+1)
	for i := range many {
		many[i] = tab(int64(i+1), 1, "x", "Chords", 1)
	}
	alice.mustDo(400, "POST", "/api/import/batch", map[string]any{"items": many}, nil)
	alice.mustDo(400, "POST", "/api/import/batch", map[string]any{"artist": map[string]any{"name": "No id"}}, nil)
	alice.mustDo(400, "POST", "/api/import/batch", map[string]any{"artist": map[string]any{"ug_artist_id": 5, "name": "  "}}, nil)
	alice.mustDo(400, "POST", "/api/import/batch", map[string]any{"batch_id": strings.Repeat("x", 101)}, nil)

	var r batchResp
	noID := tab(1, 1, "No id", "Chords", 1)
	delete(noID, "ug_id")
	huge := tab(2, 1, "Huge", "Chords", 1)
	huge["content"] = strings.Repeat("x", maxContent+1)
	weird := tab(3, 1, strings.Repeat("T", 1000), "Chords", 1)
	weird["source_url"] = "javascript:alert(1)"
	weird["capo"] = 99
	weird["version"] = -3
	alice.mustDo(200, "POST", "/api/import/batch", map[string]any{"items": []any{noID, huge, weird}}, &r)
	if r.Results[0].Error != "missing ug_id" || r.Results[1].Error != "content is too long" || r.Results[2].ID == 0 {
		t.Fatalf("results: %+v", r.Results)
	}
	var s Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", r.Results[2].ID), nil, &s)
	if len(s.Title) != 300 || s.SourceURL != "" || s.Capo != 0 || s.Version != nil {
		t.Fatalf("tidied: title %d, %q, capo %d, version %v", len(s.Title), s.SourceURL, s.Capo, s.Version)
	}
	// Without a batch artist, a tab's own artist URL links it.
	if s.ArtistID == nil {
		t.Fatal("not linked")
	}
	var ug sql.NullInt64
	e.store.db.QueryRow("SELECT ug_artist_id FROM artists WHERE id = ?", *s.ArtistID).Scan(&ug)
	if ug.Int64 != 33314 {
		t.Fatalf("linked to %v", ug)
	}
	// Signed out: nothing.
	anon := e.client()
	anon.mustDo(401, "POST", "/api/import/batch", map[string]any{}, nil)
	anon.mustDo(401, "GET", "/api/artists", nil, nil)
}

// Feat. tabs (another artist's song featuring this one) link to their own artist.
func TestBatchFeatTabsLinkToTheirArtist(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	feat := tab(50, 500, "In Love", "Chords", 1)
	feat["artist"] = "Fear of Pop"
	feat["artist_url"] = "https://www.ultimate-guitar.com/artist/fear_of_pop_12345"
	var r batchResp
	alice.mustDo(200, "POST", "/api/import/batch", map[string]any{"artist": benFolds(), "items": []any{feat, tab(1, 1, "Brick", "Chords", 1)}}, &r)
	var list []Artist
	alice.mustDo(200, "GET", "/api/artists", nil, &list)
	if len(list) != 2 || list[0].Name != "Ben Folds" || list[1].Name != "Fear of Pop" || list[1].UGArtistID == nil || *list[1].UGArtistID != 12345 {
		t.Fatalf("artists: %+v", list)
	}
}

// Songs from before artists existed get linked by name, and a UG import of
// the same artist later adopts that row instead of making a second one.
func TestMigrationLinksExistingSongsByName(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v5.db")
	old, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5; i++ {
		if _, err := old.Exec(migrations[i]); err != nil {
			t.Fatal(err)
		}
	}
	ts := "2026-12-01T00:00:00Z"
	exec := func(q string, args ...any) {
		if _, err := old.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO users (id, username, password_hash, is_admin, created_at) VALUES (1, 'robin', ?, 1, ?)`, hashPassword("robin-password"), ts)
	exec(`INSERT INTO songs (id, owner_id, ug_id, title, artist, content, created_at, updated_at) VALUES
		(1, 1, 11, 'Brick', 'Ben Folds', 'x', ?, ?), (2, 1, NULL, 'Landed', ' ben folds ', 'x', ?, ?),
		(3, 1, NULL, 'Mine', '', 'x', ?, ?), (4, 1, NULL, 'Other', 'Radiohead', 'x', ?, ?)`, ts, ts, ts, ts, ts, ts, ts, ts)
	exec("PRAGMA user_version = 5")
	old.Close()

	e := newEnvAt(t, path, AuthConfig{})
	var n int
	e.store.db.QueryRow("SELECT COUNT(*) FROM artists").Scan(&n)
	if n != 2 {
		t.Fatalf("artists = %d", n)
	}
	var a1, a2 sql.NullInt64
	var a3 sql.NullInt64
	e.store.db.QueryRow("SELECT artist_id FROM songs WHERE id = 1").Scan(&a1)
	e.store.db.QueryRow("SELECT artist_id FROM songs WHERE id = 2").Scan(&a2)
	e.store.db.QueryRow("SELECT artist_id FROM songs WHERE id = 3").Scan(&a3)
	if !a1.Valid || a1 != a2 || a3.Valid {
		t.Fatalf("links: %v %v %v", a1, a2, a3)
	}

	c := e.client()
	c.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": "robin", "password": "robin-password"}, nil)
	var r batchResp
	c.mustDo(200, "POST", "/api/import/batch", map[string]any{"artist": benFolds(), "items": []any{tab(11, 100, "Brick", "Chords", 1)}}, &r)
	if *r.ArtistID != a1.Int64 {
		t.Fatalf("UG import made a new artist %d instead of adopting %d", *r.ArtistID, a1.Int64)
	}
	e.store.db.QueryRow("SELECT COUNT(*) FROM artists").Scan(&n)
	if n != 2 {
		t.Fatalf("artists after UG import = %d", n)
	}
	// The old hand-typed song joins the UG song's group by title… or not:
	// different titles stay apart.
	var d ArtistDetail
	c.mustDo(200, "GET", fmt.Sprintf("/api/artists/%d", a1.Int64), nil, &d)
	if len(d.Groups) != 2 {
		t.Fatalf("groups: %+v", d.Groups)
	}
}

func TestSongArtistLinkFollowsEdits(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	var s Song
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "Brick", "artist": "Ben Folds"}, &s)
	if s.ArtistID == nil {
		t.Fatal("hand-written song not linked")
	}
	first := *s.ArtistID
	// Same artist, different case: keeps its link.
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", s.ID), map[string]any{"artist": "ben folds"}, &s)
	if *s.ArtistID != first {
		t.Fatal("case change moved the link")
	}
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", s.ID), map[string]any{"artist": "Ben Folds Five"}, &s)
	if s.ArtistID == nil || *s.ArtistID == first {
		t.Fatal("not relinked")
	}
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", s.ID), map[string]any{"artist": ""}, &s)
	if s.ArtistID != nil {
		t.Fatal("empty artist should unlink")
	}
}

// Saving a copy of a shared UG song keeps its artist link and version fields.
func TestCopyKeepsArtistAndVersion(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	var r batchResp
	alice.mustDo(200, "POST", "/api/import/batch", map[string]any{"artist": benFolds(), "items": []any{tab(1, 100, "Brick", "Chords", 3)}}, &r)
	sid := r.Results[0].ID
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", sid, bobID(t, alice)), map[string]string{"permission": "view"}, nil)
	var c struct{ ID int64 }
	bob.mustDo(201, "POST", fmt.Sprintf("/api/songs/%d/copy", sid), nil, &c)
	var s Song
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", c.ID), nil, &s)
	if s.ArtistID == nil || *s.ArtistID != *r.ArtistID || s.Version == nil || *s.Version != 3 || s.UGSongID == nil || *s.UGSongID != 100 {
		t.Fatalf("copy: %+v", s)
	}
}

func TestGroupVersions(t *testing.T) {
	i64 := func(v int64) *int64 { return &v }
	ip := func(v int) *int { return &v }
	songs := []Song{
		{ID: 1, Title: "Brick", Type: "Tabs", UGSongID: i64(10), Version: ip(1)},
		{ID: 2, Title: "Brick", Type: "Chords", UGSongID: i64(10), Version: ip(2)},
		{ID: 3, Title: "Brick", Type: "Chords", UGSongID: i64(10), Version: ip(1)},
		{ID: 4, Title: "brick (live)", Type: "Chords"}, // hand-written: joins by title
		{ID: 5, Title: "Landed", Type: "Ukulele Chords", UGSongID: i64(11)},
		{ID: 6, Title: "Annie Waits", Type: ""},
		{ID: 7, Title: "Annie  waits!", Type: "Tabs"},
	}
	g := groupVersions(songs)
	if len(g) != 3 {
		t.Fatalf("groups: %+v", g)
	}
	if g[0].Title != "Annie Waits" || len(g[0].Versions) != 2 {
		t.Fatalf("annie: %+v", g[0])
	}
	b := g[1]
	if b.Title != "Brick" || len(b.Versions) != 4 || b.Versions[0].ID != 3 || b.Versions[1].ID != 2 || b.Versions[3].ID != 1 {
		ids := []int64{}
		for _, v := range b.Versions {
			ids = append(ids, v.ID)
		}
		t.Fatalf("brick order: %v", ids)
	}
	if normTitle("Don't Stop (ver 2)") != "don t stop" {
		t.Fatal(normTitle("Don't Stop (ver 2)"))
	}
}

func TestParseUGArtistURL(t *testing.T) {
	for _, c := range []struct {
		in   string
		id   int64
		slug string
		ok   bool
	}{
		{ugArtistURL, 33314, "ben_folds", true},
		{"https://www.ultimate-guitar.com/artist/33314", 33314, "", true},
		{"https://www.ultimate-guitar.com/artist/ac_dc_1234/", 1234, "ac_dc", true},
		{"https://www.ultimate-guitar.com/tab/ben-folds/brick-1", 0, "", false},
		{"javascript:/artist/x_1", 0, "", false},
	} {
		id, slug, ok := parseUGArtistURL(c.in)
		if id != c.id || slug != c.slug || ok != c.ok {
			t.Errorf("%s: %d %q %v", c.in, id, slug, ok)
		}
	}
}

// The batch page must not send Cross-Origin-Opener-Policy: it would cut the
// link to the UG tab that opened it, and the handshake would never finish.
func TestImportBatchPageHasNoCOOP(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	for _, p := range []string{"/import-batch", "/import-batch?x=1", "/"} {
		res, err := http.Get(e.srv.URL + p)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatalf("%s: %d", p, res.StatusCode)
		}
		for _, h := range []string{"Cross-Origin-Opener-Policy", "Cross-Origin-Opener-Policy-Report-Only", "Cross-Origin-Embedder-Policy"} {
			if v := res.Header.Get(h); v != "" {
				t.Fatalf("%s sends %s: %s", p, h, v)
			}
		}
	}
}

func TestArtistImageEndpoint(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	var r batchResp
	alice.mustDo(200, "POST", "/api/import/batch", map[string]any{"artist": benFolds(), "items": []any{tab(1, 100, "Brick", "Chords", 1)}}, &r)
	id := *r.ArtistID
	alice.mustDo(404, "GET", fmt.Sprintf("/api/artists/%d/image", id), nil, nil)

	os.MkdirAll(e.store.imageDir(), 0o755)
	name := fmt.Sprintf("%d-abc123.png", id)
	png := []byte("\x89PNG\r\n\x1a\n0000")
	os.WriteFile(filepath.Join(e.store.imageDir(), name), png, 0o644)
	e.store.db.Exec("UPDATE artists SET image_path = ?, image_source = 'ug' WHERE id = ?", name, id)

	var a ArtistDetail
	alice.mustDo(200, "GET", fmt.Sprintf("/api/artists/%d", id), nil, &a)
	if a.ImageURL == "" || !strings.Contains(a.ImageURL, "v=") || a.ImageSource != "ug" {
		t.Fatalf("image url: %q", a.ImageURL)
	}
	req, _ := http.NewRequest("GET", e.srv.URL+a.ImageURL, nil)
	res, err := alice.hc.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "image/png" || !strings.Contains(res.Header.Get("Cache-Control"), "immutable") {
		t.Fatalf("image: %d %v", res.StatusCode, res.Header)
	}
	// A path in the database can't escape the image folder.
	e.store.db.Exec("UPDATE artists SET image_path = '../tabernacle.db' WHERE id = ?", id)
	alice.mustDo(404, "GET", fmt.Sprintf("/api/artists/%d/image", id), nil, nil)
	// Signed out: no picture.
	anon := e.client()
	anon.mustDo(401, "GET", fmt.Sprintf("/api/artists/%d/image", id), nil, nil)
}

func TestRefreshArtistIsAdminOnly(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	var r batchResp
	alice.mustDo(200, "POST", "/api/import/batch", map[string]any{"artist": benFolds(), "items": []any{tab(1, 100, "Brick", "Chords", 1)}}, &r)
	bob.mustDo(403, "POST", fmt.Sprintf("/api/artists/%d/refresh", *r.ArtistID), nil, nil)
	// This test server has no enricher: details are off.
	alice.mustDo(409, "POST", fmt.Sprintf("/api/artists/%d/refresh", *r.ArtistID), nil, nil)
	alice.mustDo(404, "POST", "/api/artists/999/refresh", nil, nil)
}

func TestVersionKeyAndCrossIDGrouping(t *testing.T) {
	if versionKey("One Angry Dwarf An 200 Solemn Faces") != versionKey("One Angry Dwarf And 200 Solemn Faces") {
		t.Fatal("an/and")
	}
	if versionKey("There's Always Someone Cooler Than You") != versionKey("Theres Always Someone Cooler Than You") {
		t.Fatal("apostrophe")
	}
	if versionKey("You") == versionKey("Yes I Am") {
		t.Fatal("distinct titles merged")
	}
	id := func(n int64) *int64 { return &n }
	g := groupVersions([]Song{
		{ID: 1, Title: "One Angry Dwarf An 200 Solemn Faces", Type: "Bass Tabs", UGSongID: id(30)},
		{ID: 2, Title: "One Angry Dwarf And 200 Solemn Faces", Type: "Chords", UGSongID: id(31)},
		{ID: 3, Title: "One Angry Dwarf (live)", Type: "Tabs", UGSongID: id(31)},
		{ID: 4, Title: "Kate", Type: "Chords", UGSongID: id(32)},
	})
	if len(g) != 2 {
		t.Fatalf("want 2 groups, got %d", len(g))
	}
	for _, x := range g {
		if x.Title != "Kate" && len(x.Versions) != 3 {
			t.Fatalf("dwarf versions: %d", len(x.Versions))
		}
	}
}
