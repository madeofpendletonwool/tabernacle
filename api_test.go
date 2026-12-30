package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"testing/fstest"
	"time"
)

type testEnv struct {
	t     *testing.T
	srv   *httptest.Server
	store *Store
}

func newEnv(t *testing.T, cfg AuthConfig) *testEnv {
	t.Helper()
	return newEnvAt(t, filepath.Join(t.TempDir(), "test.db"), cfg)
}

func newEnvAt(t *testing.T, dbPath string, cfg AuthConfig) *testEnv {
	t.Helper()
	store, err := OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	dist := fstest.MapFS{"index.html": {Data: []byte("<!doctype html>app")}}
	h, band := newHandlerWithBand(store, cfg, dist)
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	t.Cleanup(band.Close)
	return &testEnv{t: t, srv: srv, store: store}
}

// client is a browser-like session with its own cookie jar.
type client struct {
	env *testEnv
	hc  *http.Client
}

func (e *testEnv) client() *client {
	jar, _ := cookiejar.New(nil)
	return &client{env: e, hc: &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}}
}

func (c *client) do(method, path string, body any, out any) int {
	c.env.t.Helper()
	var buf bytes.Buffer
	if body != nil {
		json.NewEncoder(&buf).Encode(body)
	}
	req, _ := http.NewRequest(method, c.env.srv.URL+path, &buf)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	} else if method != "GET" {
		req.Header.Set("X-Requested-With", "fetch")
	}
	res, err := c.hc.Do(req)
	if err != nil {
		c.env.t.Fatal(err)
	}
	defer res.Body.Close()
	if out != nil {
		json.NewDecoder(res.Body).Decode(out)
	}
	return res.StatusCode
}

func (c *client) mustDo(want int, method, path string, body any, out any) {
	c.env.t.Helper()
	if got := c.do(method, path, body, out); got != want {
		c.env.t.Fatalf("%s %s: got %d, want %d", method, path, got, want)
	}
}

// adminAndUser returns a signed-in admin ("alice") and a signed-in user ("bob").
func (e *testEnv) adminAndUser() (*client, *client) {
	alice := e.client()
	alice.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	alice.mustDo(201, "POST", "/api/users", map[string]any{"username": "bob", "password": "bob-password"}, nil)
	bob := e.client()
	bob.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": "bob", "password": "bob-password"}, nil)
	return alice, bob
}

func TestSetupOnlyOnce(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	c := e.client()
	var st stateResponse
	c.mustDo(200, "GET", "/api/auth/state", nil, &st)
	if !st.SetupNeeded || st.User != nil {
		t.Fatalf("fresh state: %+v", st)
	}
	c.mustDo(400, "POST", "/api/auth/setup", map[string]string{"username": "a", "password": "short"}, nil)
	var u User
	c.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, &u)
	if !u.IsAdmin {
		t.Fatal("setup user should be admin")
	}
	c.mustDo(200, "GET", "/api/auth/state", nil, &st)
	if st.SetupNeeded || st.User == nil || st.User.Username != "alice" {
		t.Fatalf("after setup: %+v", st)
	}
	e.client().mustDo(409, "POST", "/api/auth/setup", map[string]string{"username": "mallory", "password": "mallory-password"}, nil)
}

func TestLoginLogoutAndSessions(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	e.client().mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)

	anon := e.client()
	anon.mustDo(401, "GET", "/api/songs", nil, nil)
	anon.mustDo(401, "POST", "/api/auth/login", map[string]string{"username": "alice", "password": "wrong-password"}, nil)
	anon.mustDo(401, "POST", "/api/auth/login", map[string]string{"username": "nobody", "password": "whatever-pw"}, nil)
	// Usernames are case-insensitive.
	anon.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": "ALICE", "password": "alice-password"}, nil)
	anon.mustDo(200, "GET", "/api/songs", nil, nil)
	anon.mustDo(204, "POST", "/api/auth/logout", nil, nil)
	anon.mustDo(401, "GET", "/api/songs", nil, nil)
}

func TestSessionExpiryAndSliding(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	c := e.client()
	c.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)

	start := time.Now()
	t.Cleanup(func() { clock = time.Now })
	// Active use keeps the session alive past the original 30 days.
	for d := 10; d <= 50; d += 10 {
		clock = func() time.Time { return start.Add(time.Duration(d) * 24 * time.Hour) }
		c.mustDo(200, "GET", "/api/songs", nil, nil)
	}
	// 31 idle days later it's gone.
	clock = func() time.Time { return start.Add(81 * 24 * time.Hour) }
	c.mustDo(401, "GET", "/api/songs", nil, nil)
}

func TestLoginRateLimit(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	e.client().mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	c := e.client()
	for i := 0; i < 10; i++ {
		c.mustDo(401, "POST", "/api/auth/login", map[string]string{"username": "alice", "password": "nope-nope"}, nil)
	}
	c.mustDo(429, "POST", "/api/auth/login", map[string]string{"username": "alice", "password": "alice-password"}, nil)
}

func TestCSRFRequiresHeader(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	c := e.client()
	c.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	// A plain form post, as a cross-site page could send.
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/setlists", bytes.NewBufferString("name=evil"))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := c.hc.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 403 {
		t.Fatalf("form post: got %d, want 403", res.StatusCode)
	}
	req, _ = http.NewRequest("DELETE", e.srv.URL+"/api/songs/1", nil)
	res, _ = c.hc.Do(req)
	res.Body.Close()
	if res.StatusCode != 403 {
		t.Fatalf("bare DELETE: got %d, want 403", res.StatusCode)
	}
}

func TestOwnershipIsolation(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()

	var bobSong struct{ ID int64 }
	bob.mustDo(201, "POST", "/api/songs", map[string]any{"content": "[ch]G[/ch]", "title": "Bob's"}, &bobSong)
	var aliceSet struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/setlists", map[string]string{"name": "Alice gig"}, &aliceSet)

	path := fmt.Sprintf("/api/songs/%d", bobSong.ID)
	alice.mustDo(404, "GET", path, nil, nil)
	alice.mustDo(404, "PATCH", path, map[string]any{"favorite": true}, nil)
	alice.mustDo(404, "DELETE", path, nil, nil)
	var list []Song
	alice.mustDo(200, "GET", "/api/songs", nil, &list)
	if len(list) != 0 {
		t.Fatalf("alice sees bob's songs: %+v", list)
	}
	// Can't smuggle Bob's song into Alice's setlist.
	alice.mustDo(400, "PATCH", fmt.Sprintf("/api/setlists/%d", aliceSet.ID), map[string]any{"song_ids": []int64{bobSong.ID}}, nil)
	// Bob can't see or change Alice's setlist.
	bob.mustDo(404, "GET", fmt.Sprintf("/api/setlists/%d", aliceSet.ID), nil, nil)
	bob.mustDo(404, "PATCH", fmt.Sprintf("/api/setlists/%d", aliceSet.ID), map[string]any{"name": "hijacked"}, nil)
	bob.mustDo(404, "DELETE", fmt.Sprintf("/api/setlists/%d", aliceSet.ID), nil, nil)
	// Bob's song is untouched.
	var s Song
	bob.mustDo(200, "GET", path, nil, &s)
	if s.Favorite || s.Title != "Bob's" {
		t.Fatalf("bob's song changed: %+v", s)
	}
}

func TestImportUpsertIsPerOwner(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	payload := map[string]any{"format": "ug", "content": "[ch]Em7[/ch]\r\nToday", "ug_id": 27596, "title": "Wonderwall", "capo": 2}

	var a1, a2, b1 struct {
		ID      int64
		Updated bool
	}
	alice.mustDo(201, "POST", "/api/songs", payload, &a1)
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", a1.ID), map[string]any{"favorite": true, "transpose": -2}, nil)
	// The same tab for Bob is a separate song.
	bob.mustDo(201, "POST", "/api/songs", payload, &b1)
	if b1.ID == a1.ID || b1.Updated {
		t.Fatalf("bob's import collided with alice's: %+v %+v", a1, b1)
	}
	// Alice re-importing updates her copy and keeps her settings.
	payload["content"] = "[ch]G[/ch]\nnew version"
	alice.mustDo(200, "POST", "/api/songs", payload, &a2)
	if a2.ID != a1.ID || !a2.Updated {
		t.Fatalf("re-import: %+v", a2)
	}
	var s Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d?open=1", a1.ID), nil, &s)
	if s.Content != "[ch]G[/ch]\nnew version" || !s.Favorite || s.Transpose != -2 || s.LastOpenedAt == nil {
		t.Fatalf("unexpected song: %+v", s)
	}
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", b1.ID), nil, &s)
	if s.Content != "[ch]Em7[/ch]\nToday" {
		t.Fatalf("bob's copy changed: %q", s.Content)
	}
}

func TestSetlists(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	c := e.client()
	c.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	ids := []int64{}
	for _, title := range []string{"A", "B", "C"} {
		var r struct{ ID int64 }
		c.mustDo(201, "POST", "/api/songs", map[string]any{"content": "x", "title": title}, &r)
		ids = append(ids, r.ID)
	}
	var created struct{ ID int64 }
	c.mustDo(201, "POST", "/api/setlists", map[string]any{"name": "Gig"}, &created)
	sp := fmt.Sprintf("/api/setlists/%d", created.ID)

	var l Setlist
	c.mustDo(200, "PATCH", sp, map[string]any{"song_ids": []int64{ids[2], ids[0], ids[2]}}, &l)
	if len(l.Songs) != 3 || l.Songs[0].Title != "C" || l.Songs[1].Title != "A" {
		t.Fatalf("setlist order: %+v", l.Songs)
	}
	c.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", ids[2]), nil, nil)
	c.mustDo(200, "GET", sp, nil, &l)
	if len(l.Songs) != 1 || l.Songs[0].Title != "A" {
		t.Fatalf("after delete: %+v", l.Songs)
	}
	c.mustDo(204, "DELETE", sp, nil, nil)
	c.mustDo(404, "GET", sp, nil, nil)
}

func TestAdminGuards(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()

	bob.mustDo(403, "GET", "/api/users", nil, nil)
	bob.mustDo(403, "POST", "/api/users", map[string]any{"username": "eve", "password": "eve-password"}, nil)

	var users []User
	alice.mustDo(200, "GET", "/api/users", nil, &users)
	if len(users) != 2 {
		t.Fatalf("users: %+v", users)
	}
	aliceID, bobID := users[0].ID, users[1].ID

	alice.mustDo(409, "DELETE", fmt.Sprintf("/api/users/%d", aliceID), nil, nil) // self
	alice.mustDo(409, "PATCH", fmt.Sprintf("/api/users/%d", aliceID), map[string]any{"is_admin": false}, nil)
	alice.mustDo(409, "POST", "/api/users", map[string]any{"username": "BOB", "password": "another-pw"}, nil)

	// Promote bob; now alice can be demoted, but bob can't delete the last admin left.
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/users/%d", bobID), map[string]any{"is_admin": true}, nil)
	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/users/%d", aliceID), map[string]any{"is_admin": false}, nil)
	if err := e.store.DeleteUser(bobID); err != ErrLastAdmin {
		t.Fatalf("deleting last admin: %v", err)
	}

	// Password reset signs alice out and the new password works.
	var song struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/songs", map[string]any{"content": "x", "title": "alice song"}, &song)
	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/users/%d", aliceID), map[string]any{"password": "brand-new-pw"}, nil)
	alice.mustDo(401, "GET", "/api/songs", nil, nil)
	alice.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": "alice", "password": "brand-new-pw"}, nil)

	// Deleting a user removes their songs.
	bob.mustDo(204, "DELETE", fmt.Sprintf("/api/users/%d", aliceID), nil, nil)
	var n int
	e.store.db.QueryRow("SELECT COUNT(*) FROM songs").Scan(&n)
	if n != 0 {
		t.Fatalf("songs left after deleting user: %d", n)
	}
}

func TestChangeOwnPassword(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	c := e.client()
	c.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	other := e.client()
	other.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": "alice", "password": "alice-password"}, nil)

	c.mustDo(400, "POST", "/api/auth/password", map[string]string{"current": "wrong", "new": "new-password"}, nil)
	c.mustDo(204, "POST", "/api/auth/password", map[string]string{"current": "alice-password", "new": "new-password"}, nil)
	c.mustDo(200, "GET", "/api/songs", nil, nil)     // this session survives
	other.mustDo(401, "GET", "/api/songs", nil, nil) // other sessions are signed out
}

func TestSignup(t *testing.T) {
	off := newEnv(t, AuthConfig{})
	off.client().mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	off.client().mustDo(403, "POST", "/api/auth/signup", map[string]string{"username": "carol", "password": "carol-password"}, nil)

	on := newEnv(t, AuthConfig{AllowSignup: true})
	on.client().mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	var u User
	c := on.client()
	c.mustDo(201, "POST", "/api/auth/signup", map[string]string{"username": "carol", "password": "carol-password"}, &u)
	if u.IsAdmin {
		t.Fatal("signed-up user must not be admin")
	}
	c.mustDo(200, "GET", "/api/songs", nil, nil)
}

func TestSPAIsPublic(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	res, err := http.Get(e.srv.URL + "/song/1")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("SPA: %d", res.StatusCode)
	}
}

// A database from before accounts existed keeps its songs and setlists, and
// the first account created claims them.
func TestMigratePreAuthDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	old, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := old.Exec(migrations[0]); err != nil { // exactly the pre-auth schema
		t.Fatal(err)
	}
	ts := "2026-12-01T00:00:00Z"
	mustExec := func(q string, args ...any) {
		if _, err := old.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	mustExec(`INSERT INTO songs (id, ug_id, title, artist, content, favorite, transpose, created_at, updated_at)
		VALUES (7, 555, 'Dogs', 'Pink Floyd', '[ch]Dm[/ch]', 1, 3, ?, ?)`, ts, ts)
	mustExec(`INSERT INTO songs (id, title, content, created_at, updated_at) VALUES (8, 'Other', 'x', ?, ?)`, ts, ts)
	mustExec(`INSERT INTO setlists (id, name, created_at, updated_at) VALUES (2, 'Animals', ?, ?)`, ts, ts)
	mustExec(`INSERT INTO setlist_songs (setlist_id, song_id, position) VALUES (2, 7, 0), (2, 8, 1)`)
	old.Close() // user_version is still 0, like a real pre-versioning database

	e := newEnvAt(t, path, AuthConfig{})
	var v int
	e.store.db.QueryRow("PRAGMA user_version").Scan(&v)
	if v != len(migrations) {
		t.Fatalf("user_version = %d", v)
	}

	c := e.client()
	c.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "robin", "password": "robin-password"}, nil)
	var s Song
	c.mustDo(200, "GET", "/api/songs/7", nil, &s)
	if s.Title != "Dogs" || !s.Favorite || s.Transpose != 3 || s.UGID == nil || *s.UGID != 555 {
		t.Fatalf("migrated song: %+v", s)
	}
	var l Setlist
	c.mustDo(200, "GET", "/api/setlists/2", nil, &l)
	if len(l.Songs) != 2 || l.Songs[0].ID != 7 {
		t.Fatalf("migrated setlist: %+v", l)
	}
	// A second user gets none of it.
	c.mustDo(201, "POST", "/api/users", map[string]any{"username": "friend", "password": "friend-password"}, nil)
	f := e.client()
	f.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": "friend", "password": "friend-password"}, nil)
	var list []Song
	f.mustDo(200, "GET", "/api/songs", nil, &list)
	if len(list) != 0 {
		t.Fatalf("friend sees claimed songs: %+v", list)
	}
	// Re-importing the migrated tab updates it rather than duplicating.
	var r struct {
		ID      int64
		Updated bool
	}
	c.mustDo(200, "POST", "/api/songs", map[string]any{"content": "[ch]Dm[/ch] v2", "ug_id": 555, "title": "Dogs"}, &r)
	if r.ID != 7 || !r.Updated {
		t.Fatalf("re-import after migration: %+v", r)
	}

	// Reopening an up-to-date database is a no-op.
	e.store.Close()
	again, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	again.Close()
}

func TestPasswordHash(t *testing.T) {
	h := hashPassword("correct horse")
	if !verifyPassword("correct horse", h) || verifyPassword("correct horsE", h) || verifyPassword("x", "garbage") {
		t.Fatal("argon2id verify mismatch")
	}
}

func TestCreateSongFromScratch(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()

	// A blank song is fine (unlike an import), and gets a title.
	var blank Song
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "  "}, &blank)
	if blank.ID == 0 || blank.Title != "Untitled" || blank.Content != "" || blank.Format != "ug" || blank.Access != "owner" {
		t.Fatalf("blank song: %+v", blank)
	}

	in := map[string]any{
		"title": " New Tune ", "artist": "Me", "type": "Chords", "key": "Em", "capo": 3,
		"tuning": "D A D G B E", "tuning_name": "Drop D", "difficulty": "novice",
		"content": "[Verse]\r\n[ch]Em[/ch]\r\nHello",
	}
	var s Song
	alice.mustDo(201, "POST", "/api/songs/new", in, &s)
	if s.Title != "New Tune" || s.Artist != "Me" || s.Type != "Chords" || s.Key != "Em" || s.Capo != 3 ||
		s.Tuning != "D A D G B E" || s.TuningName != "Drop D" || s.Difficulty != "novice" ||
		s.Content != "[Verse]\n[ch]Em[/ch]\nHello" || s.UGID != nil || s.SourceURL != "" {
		t.Fatalf("created song: %+v", s)
	}
	// Creating the same thing twice makes two songs: no upsert.
	var again Song
	alice.mustDo(201, "POST", "/api/songs/new", in, &again)
	if again.ID == s.ID {
		t.Fatal("second create reused the first song")
	}
	// It belongs to its creator only.
	bob.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", s.ID), nil, nil)
	alice.mustDo(400, "POST", "/api/songs/new", map[string]any{"capo": 30}, nil)

	// Signed out: no.
	anon := e.client()
	if code := anon.do("POST", "/api/songs/new", map[string]any{"title": "x"}, nil); code != 401 {
		t.Fatalf("anonymous create: %d", code)
	}
}

func TestPatchSongMetadata(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	id := alice.newSong("Old")
	var s Song
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", id), map[string]any{
		"title": "  ", "tuning_name": "Open G", "difficulty": "advanced", "tuning": "D G D G B D", "type": "Tab",
	}, &s)
	if s.Title != "Untitled" || s.TuningName != "Open G" || s.Difficulty != "advanced" || s.Tuning != "D G D G B D" || s.Type != "Tab" {
		t.Fatalf("patched: %+v", s)
	}
	alice.mustDo(400, "PATCH", fmt.Sprintf("/api/songs/%d", id), map[string]any{"capo": -1}, nil)
}
