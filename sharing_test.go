package main

import (
	"database/sql"
	"fmt"
	"net/http"
	"path/filepath"
	"testing"
)

// threeUsers: alice (admin), bob and carol, all signed in.
func (e *testEnv) threeUsers() (alice, bob, carol *client, bobID, carolID int64) {
	alice, bob = e.adminAndUser()
	var c User
	alice.mustDo(201, "POST", "/api/users", map[string]any{"username": "carol", "password": "carol-password"}, &c)
	carol = e.client()
	carol.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": "carol", "password": "carol-password"}, nil)
	var people []Person
	alice.mustDo(200, "GET", "/api/people?q=bo", nil, &people)
	if len(people) != 1 || people[0].Username != "bob" {
		e.t.Fatalf("people search: %+v", people)
	}
	return alice, bob, carol, people[0].ID, c.ID
}

func (c *client) newSong(title string) int64 {
	var r struct{ ID int64 }
	c.mustDo(201, "POST", "/api/songs", map[string]any{"content": "[ch]G[/ch]\nla", "title": title}, &r)
	return r.ID
}

func (c *client) newSetlist(name string, songs ...int64) int64 {
	var r struct{ ID int64 }
	c.mustDo(201, "POST", "/api/setlists", map[string]any{"name": name}, &r)
	if songs != nil {
		c.mustDo(200, "PATCH", fmt.Sprintf("/api/setlists/%d", r.ID), map[string]any{"song_ids": songs}, nil)
	}
	return r.ID
}

func TestSongShareAccessMatrix(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, carolID := e.threeUsers()
	song := alice.newSong("Alice's song")
	sp := fmt.Sprintf("/api/songs/%d", song)

	// Stranger (and anyone, before sharing) gets 404 everywhere.
	for _, c := range []*client{bob, carol} {
		c.mustDo(404, "GET", sp, nil, nil)
		c.mustDo(404, "PATCH", sp, map[string]any{"transpose": 2}, nil)
		c.mustDo(404, "DELETE", sp, nil, nil)
		c.mustDo(404, "GET", sp+"/sharing", nil, nil)
	}

	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", sp, bobID), map[string]any{}, nil) // default: view
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", sp, carolID), map[string]any{"permission": "edit"}, nil)
	alice.mustDo(400, "PUT", fmt.Sprintf("%s/shares/%d", sp, bobID), map[string]any{"permission": "admin"}, nil)

	var s Song
	bob.mustDo(200, "GET", sp, nil, &s)
	if s.Access != "view" || s.Owner.Username != "alice" || s.ShareCount != 0 {
		t.Fatalf("bob's view: %+v", s)
	}
	// Viewer: personal settings yes, content no, delete no, re-share no.
	bob.mustDo(200, "PATCH", sp, map[string]any{"transpose": 3, "favorite": true, "my_capo": 4, "notes": "bob"}, nil)
	bob.mustDo(403, "PATCH", sp, map[string]any{"title": "Bob was here"}, nil)
	bob.mustDo(403, "DELETE", sp, nil, nil)
	bob.mustDo(403, "GET", sp+"/sharing", nil, nil)
	bob.mustDo(403, "PUT", fmt.Sprintf("%s/shares/%d", sp, carolID), map[string]any{}, nil)
	bob.mustDo(403, "POST", sp+"/link", nil, nil)

	// Editor: content yes, delete/re-share no.
	carol.mustDo(200, "PATCH", sp, map[string]any{"content": "[ch]Am[/ch]\nedited"}, &s)
	if s.Access != "edit" || s.Content != "[ch]Am[/ch]\nedited" {
		t.Fatalf("carol's edit: %+v", s)
	}
	carol.mustDo(403, "DELETE", sp, nil, nil)
	carol.mustDo(403, "PUT", fmt.Sprintf("%s/shares/%d", sp, bobID), map[string]any{"permission": "edit"}, nil)

	// Per-person settings are isolated.
	alice.mustDo(200, "GET", sp, nil, &s)
	if s.Transpose != 0 || s.Favorite || s.MyCapo != nil || s.Notes != "" || s.Content != "[ch]Am[/ch]\nedited" || s.ShareCount != 2 {
		t.Fatalf("alice's view after others changed settings: %+v", s)
	}
	bob.mustDo(200, "GET", sp, nil, &s)
	if s.Transpose != 3 || !s.Favorite || s.MyCapo == nil || *s.MyCapo != 4 || s.Notes != "bob" {
		t.Fatalf("bob's settings: %+v", s)
	}
	// my_capo can be cleared with null.
	bob.mustDo(200, "PATCH", sp, map[string]any{"my_capo": nil}, &s)
	if s.MyCapo != nil {
		t.Fatalf("my_capo not cleared: %+v", s.MyCapo)
	}

	// Library scopes.
	var list []Song
	bob.mustDo(200, "GET", "/api/songs", nil, &list)
	if len(list) != 0 {
		t.Fatalf("shared song in bob's own library: %+v", list)
	}
	bob.mustDo(200, "GET", "/api/songs?scope=shared", nil, &list)
	if len(list) != 1 || list[0].ID != song {
		t.Fatalf("shared with me: %+v", list)
	}
	bob.mustDo(200, "GET", "/api/songs?scope=all&favorite=1", nil, &list)
	if len(list) != 1 {
		t.Fatalf("bob's favorites: %+v", list)
	}
	alice.mustDo(200, "GET", "/api/songs?favorite=1", nil, &list)
	if len(list) != 0 {
		t.Fatalf("bob's favorite leaked to alice: %+v", list)
	}

	// Sharing info for the owner.
	var info SharingInfo
	alice.mustDo(200, "GET", sp+"/sharing", nil, &info)
	if len(info.Shares) != 2 || info.Shares[0].User.Username != "bob" || info.Shares[1].Permission != "edit" || info.Link != nil {
		t.Fatalf("sharing info: %+v", info)
	}

	// Revoking takes access away; a recipient can also leave.
	alice.mustDo(204, "DELETE", fmt.Sprintf("%s/shares/%d", sp, bobID), nil, nil)
	bob.mustDo(404, "GET", sp, nil, nil)
	carol.mustDo(204, "DELETE", fmt.Sprintf("%s/shares/%d", sp, carolID), nil, nil)
	carol.mustDo(404, "GET", sp, nil, nil)

	// Owner can delete.
	alice.mustDo(204, "DELETE", sp, nil, nil)
}

func TestSetlistShareGivesSongAccess(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, carolID := e.threeUsers()
	s1, s2, other := alice.newSong("One"), alice.newSong("Two"), alice.newSong("Not in setlist")
	list := alice.newSetlist("Gig", s1, s2)
	lp := fmt.Sprintf("/api/setlists/%d", list)

	bob.mustDo(404, "GET", lp, nil, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", lp, bobID), map[string]any{"permission": "view"}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", lp, carolID), map[string]any{"permission": "edit"}, nil)

	var l Setlist
	bob.mustDo(200, "GET", lp, nil, &l)
	if l.Access != "view" || len(l.Songs) != 2 || l.Owner.Username != "alice" {
		t.Fatalf("bob's setlist: %+v", l)
	}
	var lists []Setlist
	bob.mustDo(200, "GET", "/api/setlists", nil, &lists)
	if len(lists) != 1 || lists[0].Access != "view" || lists[0].SongCount != 2 {
		t.Fatalf("bob's setlists: %+v", lists)
	}
	// Songs in it are readable (and get personal settings), others are not.
	var s Song
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", s1), nil, &s)
	if s.Access != "view" {
		t.Fatalf("via setlist: %+v", s)
	}
	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", s1), map[string]any{"transpose": 5}, nil)
	bob.mustDo(403, "PATCH", fmt.Sprintf("/api/songs/%d", s1), map[string]any{"content": "x"}, nil)
	bob.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", other), nil, nil)

	// Viewer can't reorder, rename or delete; editor can reorder but not delete or share.
	bob.mustDo(403, "PATCH", lp, map[string]any{"song_ids": []int64{s2, s1}}, nil)
	bob.mustDo(403, "PATCH", lp, map[string]any{"name": "mine now"}, nil)
	bob.mustDo(403, "DELETE", lp, nil, nil)
	carol.mustDo(200, "PATCH", lp, map[string]any{"song_ids": []int64{s2, s1}}, &l)
	if l.Songs[0].ID != s2 {
		t.Fatalf("carol's reorder: %+v", l.Songs)
	}
	carol.mustDo(403, "DELETE", lp, nil, nil)
	carol.mustDo(403, "PUT", fmt.Sprintf("%s/shares/%d", lp, bobID), map[string]any{"permission": "edit"}, nil)

	// Editor can't pull in an owner song they can't see, but can add their own,
	// which everyone in the setlist can then read.
	carol.mustDo(400, "PATCH", lp, map[string]any{"song_ids": []int64{s2, s1, other}}, nil)
	carolSong := carol.newSong("Carol's")
	carol.mustDo(200, "PATCH", lp, map[string]any{"song_ids": []int64{s2, s1, carolSong}}, nil)
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", carolSong), nil, nil)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", carolSong), nil, nil)

	// Removing a song from the setlist takes away access through it.
	alice.mustDo(200, "PATCH", lp, map[string]any{"song_ids": []int64{s2, carolSong}}, nil)
	bob.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", s1), nil, nil)

	// Carol losing edit hides her song from others, but it isn't dropped.
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", lp, carolID), map[string]any{"permission": "view"}, nil)
	bob.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", carolSong), nil, nil)
	alice.mustDo(200, "GET", lp, nil, &l)
	if len(l.Songs) != 1 {
		t.Fatalf("hidden contributor song still listed: %+v", l.Songs)
	}
	alice.mustDo(200, "PATCH", lp, map[string]any{"song_ids": []int64{s2}}, nil) // reorder without it
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", lp, carolID), map[string]any{"permission": "edit"}, nil)
	alice.mustDo(200, "GET", lp, nil, &l)
	if len(l.Songs) != 2 || l.Songs[1].ID != carolSong {
		t.Fatalf("contributor song should come back: %+v", l.Songs)
	}

	// Revoking the setlist share removes everything.
	alice.mustDo(204, "DELETE", fmt.Sprintf("%s/shares/%d", lp, bobID), nil, nil)
	bob.mustDo(404, "GET", lp, nil, nil)
	bob.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", s2), nil, nil)
}

// A song shared with you can't be kept visible by parking it in your own
// setlist after the owner unshares it.
func TestNoLaunderingThroughOwnSetlist(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, _, bobID, _ := e.threeUsers()
	song := alice.newSong("Alice's")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", song, bobID), map[string]any{}, nil)
	var r struct{ ID int64 }
	bob.mustDo(201, "POST", "/api/setlists", map[string]any{"name": "Bob's"}, &r)
	bob.mustDo(400, "PATCH", fmt.Sprintf("/api/setlists/%d", r.ID), map[string]any{"song_ids": []int64{song}}, nil)
}

func TestCopySharedSong(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, _, bobID, _ := e.threeUsers()
	var a struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/songs", map[string]any{"content": "[ch]D[/ch]", "title": "Tab", "ug_id": 42}, &a)
	sp := fmt.Sprintf("/api/songs/%d", a.ID)
	bob.mustDo(404, "POST", sp+"/copy", nil, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", sp, bobID), map[string]any{}, nil)
	bob.mustDo(200, "PATCH", sp, map[string]any{"transpose": -1, "instrument": "piano"}, nil)

	var c struct {
		ID      int64
		Existed bool
	}
	bob.mustDo(201, "POST", sp+"/copy", nil, &c)
	var s Song
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", c.ID), nil, &s)
	if s.Access != "owner" || s.Content != "[ch]D[/ch]" || s.Transpose != -1 || s.UGID == nil || *s.UGID != 42 ||
		s.Instrument == nil || *s.Instrument != "piano" {
		t.Fatalf("copy: %+v", s)
	}
	// Copying again (or re-importing the same tab) finds the copy.
	bob.mustDo(200, "POST", sp+"/copy", nil, &c)
	if !c.Existed || c.ID != s.ID {
		t.Fatalf("second copy: %+v", c)
	}
	var imp struct {
		ID      int64
		Updated bool
	}
	bob.mustDo(200, "POST", "/api/songs", map[string]any{"content": "new", "ug_id": 42, "title": "Tab"}, &imp)
	if imp.ID != s.ID {
		t.Fatalf("re-import should update bob's copy, got %+v", imp)
	}
	alice.mustDo(200, "GET", sp, nil, &s)
	if s.Content != "[ch]D[/ch]" {
		t.Fatalf("bob's import touched alice's song: %q", s.Content)
	}
}

func TestPublicLinks(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, _, _, _ := e.threeUsers()
	s1, s2, secret := alice.newSong("One"), alice.newSong("Two"), alice.newSong("Secret")
	list := alice.newSetlist("Gig", s1, s2)

	var link PublicLink
	bob.mustDo(404, "POST", fmt.Sprintf("/api/songs/%d/link", s1), nil, nil)
	alice.mustDo(200, "POST", fmt.Sprintf("/api/songs/%d/link", s1), nil, &link)
	if len(link.Token) < 22 {
		t.Fatalf("token too short: %q", link.Token)
	}
	var again PublicLink
	alice.mustDo(200, "POST", fmt.Sprintf("/api/songs/%d/link", s1), nil, &again)
	if again.Token != link.Token {
		t.Fatal("creating a link twice should return the same link")
	}

	anon := e.client()
	var item PublicItem
	anon.mustDo(200, "GET", "/api/public/"+link.Token, nil, &item)
	if item.Kind != "song" || item.Song == nil || item.Song.Title != "One" || item.Song.Content == "" {
		t.Fatalf("public song: %+v", item)
	}
	res, _ := http.Get(e.srv.URL + "/api/public/" + link.Token)
	res.Body.Close()
	if res.Header.Get("X-Robots-Tag") == "" {
		t.Fatal("public API missing X-Robots-Tag")
	}
	res, _ = http.Get(e.srv.URL + "/s/" + link.Token)
	res.Body.Close()
	if res.StatusCode != 200 || res.Header.Get("X-Robots-Tag") == "" {
		t.Fatalf("public page: %d %v", res.StatusCode, res.Header)
	}
	// A song link isn't a setlist link.
	anon.mustDo(404, "GET", fmt.Sprintf("/api/public/%s/songs/%d", link.Token, s1), nil, nil)
	anon.mustDo(404, "GET", "/api/public/not-a-real-token", nil, nil)

	// Setlist link exposes that setlist's songs only.
	var ll PublicLink
	alice.mustDo(200, "POST", fmt.Sprintf("/api/setlists/%d/link", list), nil, &ll)
	anon.mustDo(200, "GET", "/api/public/"+ll.Token, nil, &item)
	if item.Kind != "setlist" || item.Setlist.Name != "Gig" || len(item.Setlist.Songs) != 2 || item.Setlist.Songs[0].Content != "" {
		t.Fatalf("public setlist: %+v", item)
	}
	var ps PublicSong
	anon.mustDo(200, "GET", fmt.Sprintf("/api/public/%s/songs/%d", ll.Token, s2), nil, &ps)
	if ps.Title != "Two" || ps.Content == "" {
		t.Fatalf("public setlist song: %+v", ps)
	}
	anon.mustDo(404, "GET", fmt.Sprintf("/api/public/%s/songs/%d", ll.Token, secret), nil, nil)

	// The owner sees the link; revoking kills it.
	var info SharingInfo
	alice.mustDo(200, "GET", fmt.Sprintf("/api/setlists/%d/sharing", list), nil, &info)
	if info.Link == nil || info.Link.Token != ll.Token {
		t.Fatalf("sharing info link: %+v", info)
	}
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/setlists/%d/link", list), nil, nil)
	anon.mustDo(404, "GET", "/api/public/"+ll.Token, nil, nil)
	anon.mustDo(404, "GET", fmt.Sprintf("/api/public/%s/songs/%d", ll.Token, s2), nil, nil)
	// A new link is a new token.
	var fresh PublicLink
	alice.mustDo(200, "POST", fmt.Sprintf("/api/setlists/%d/link", list), nil, &fresh)
	if fresh.Token == ll.Token {
		t.Fatal("revoked token came back")
	}
	// Deleting the song kills its link.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", s1), nil, nil)
	anon.mustDo(404, "GET", "/api/public/"+link.Token, nil, nil)
}

func TestDeleteUserCleansUpSharing(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, _, bobID, _ := e.threeUsers()
	song := alice.newSong("Shared")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", song, bobID), map[string]any{}, nil)
	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", song), map[string]any{"transpose": 2}, nil)
	bobSong := bob.newSong("Bob's own")
	list := alice.newSetlist("Band")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/setlists/%d/shares/%d", list, bobID), map[string]any{"permission": "edit"}, nil)
	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/setlists/%d", list), map[string]any{"song_ids": []int64{bobSong}}, nil)

	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/users/%d", bobID), nil, nil)
	for _, q := range []string{
		"SELECT COUNT(*) FROM song_shares", "SELECT COUNT(*) FROM setlist_shares",
		"SELECT COUNT(*) FROM user_song_prefs WHERE user_id = " + fmt.Sprint(bobID),
		"SELECT COUNT(*) FROM setlist_songs",
	} {
		var n int
		e.store.db.QueryRow(q).Scan(&n)
		if n != 0 {
			t.Fatalf("%s = %d after deleting bob", q, n)
		}
	}
	var info SharingInfo
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/sharing", song), nil, &info)
	if len(info.Shares) != 0 {
		t.Fatalf("stale shares: %+v", info.Shares)
	}
}

// Upgrading a database from the accounts version moves each owner's settings
// off the songs table into user_song_prefs.
func TestMigrateSettingsToPrefs(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v2.db")
	old, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range migrations[:2] {
		if _, err := old.Exec(m); err != nil {
			t.Fatal(err)
		}
	}
	ts := "2026-12-01T00:00:00Z"
	exec := func(q string, args ...any) {
		if _, err := old.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO users (id, username, password_hash, is_admin, created_at) VALUES (1, 'robin', ?, 1, ?)`,
		hashPassword("robin-password"), ts)
	exec(`INSERT INTO songs (id, owner_id, ug_id, title, content, favorite, transpose, scroll_speed, notes, last_opened_at, created_at, updated_at)
		VALUES (7, 1, 555, 'Dogs', '[ch]Dm[/ch]', 1, 3, 6, 'slow intro', ?, ?, ?)`, ts, ts, ts)
	exec(`INSERT INTO songs (id, owner_id, title, content, created_at, updated_at) VALUES (8, 1, 'Plain', 'x', ?, ?)`, ts, ts)
	exec("PRAGMA user_version = 2")
	old.Close()

	e := newEnvAt(t, path, AuthConfig{})
	c := e.client()
	c.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": "robin", "password": "robin-password"}, nil)
	var s Song
	c.mustDo(200, "GET", "/api/songs/7", nil, &s)
	if !s.Favorite || s.Transpose != 3 || s.ScrollSpeed != 6 || s.Notes != "slow intro" || s.LastOpenedAt == nil || s.MyCapo != nil ||
		s.Instrument != nil {
		t.Fatalf("migrated settings: %+v", s)
	}
	var list []Song
	c.mustDo(200, "GET", "/api/songs?sort=opened", nil, &list)
	if len(list) != 2 || list[0].ID != 7 {
		t.Fatalf("sorted by opened: %+v", list)
	}
}

func TestInstrumentPref(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, _, bobID, _ := e.threeUsers()
	song := alice.newSong("Uke song")
	sp := fmt.Sprintf("/api/songs/%d", song)

	var s Song
	alice.mustDo(200, "GET", sp, nil, &s)
	if s.Instrument != nil {
		t.Fatalf("default instrument should be null, got %q", *s.Instrument)
	}

	// A viewer can pick their own instrument; it's theirs alone.
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", sp, bobID), map[string]any{}, nil)
	bob.mustDo(200, "PATCH", sp, map[string]any{"instrument": "ukulele"}, &s)
	if s.Instrument == nil || *s.Instrument != "ukulele" {
		t.Fatalf("bob's instrument: %+v", s.Instrument)
	}
	alice.mustDo(200, "PATCH", sp, map[string]any{"instrument": "piano", "transpose": 2}, &s)
	if s.Instrument == nil || *s.Instrument != "piano" || s.Transpose != 2 {
		t.Fatalf("alice's instrument: %+v", s)
	}
	bob.mustDo(200, "GET", sp, nil, &s)
	if s.Instrument == nil || *s.Instrument != "ukulele" || s.Transpose != 0 {
		t.Fatalf("bob's settings after alice changed hers: %+v", s)
	}

	// Other settings leave it alone; unknown values are rejected without side effects.
	bob.mustDo(200, "PATCH", sp, map[string]any{"my_capo": 3}, &s)
	if s.Instrument == nil || *s.Instrument != "ukulele" {
		t.Fatalf("instrument lost on capo change: %+v", s.Instrument)
	}
	bob.mustDo(400, "PATCH", sp, map[string]any{"instrument": "banjo", "transpose": 5}, nil)
	bob.mustDo(400, "PATCH", sp, map[string]any{"instrument": 3}, nil)
	bob.mustDo(200, "GET", sp, nil, &s)
	if *s.Instrument != "ukulele" || s.Transpose != 0 {
		t.Fatalf("rejected patch changed settings: %+v", s)
	}

	// null goes back to the viewer's default.
	bob.mustDo(200, "PATCH", sp, map[string]any{"instrument": nil}, &s)
	if s.Instrument != nil {
		t.Fatalf("instrument not cleared: %q", *s.Instrument)
	}

	// Listed songs carry it too.
	var list []Song
	alice.mustDo(200, "GET", "/api/songs", nil, &list)
	if len(list) != 1 || list[0].Instrument == nil || *list[0].Instrument != "piano" {
		t.Fatalf("list: %+v", list)
	}
}

// The editor's metadata fields follow the same rules as the body: editors
// may change them, viewers may not.
func TestSharedEditMetadata(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, carolID := e.threeUsers()
	id := alice.newSong("Shared")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", id, bobID), map[string]any{"permission": "edit"}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", id, carolID), map[string]any{"permission": "view"}, nil)
	path := fmt.Sprintf("/api/songs/%d", id)
	bob.mustDo(200, "PATCH", path, map[string]any{"difficulty": "intermediate", "content": "[ch]A[/ch]\nnew"}, nil)
	carol.mustDo(http.StatusForbidden, "PATCH", path, map[string]any{"difficulty": "x"}, nil)
	carol.mustDo(http.StatusForbidden, "PATCH", path, map[string]any{"tuning_name": "x"}, nil)
	var s Song
	alice.mustDo(200, "GET", path, nil, &s)
	if s.Difficulty != "intermediate" || s.Content != "[ch]A[/ch]\nnew" {
		t.Fatalf("after bob's edit: %+v", s)
	}
}
