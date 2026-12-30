package main

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

// addUser creates a signed-in user through the admin.
func (e *testEnv) addUser(admin *client, name string) (*client, int64) {
	var u User
	admin.mustDo(201, "POST", "/api/users", map[string]any{"username": name, "password": name + "-password"}, &u)
	c := e.client()
	c.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": name, "password": name + "-password"}, nil)
	return c, u.ID
}

func (c *client) newGroup(name string) int64 {
	var d GroupDetail
	c.mustDo(201, "POST", "/api/groups", map[string]any{"name": name, "emoji": "🎸", "color": "orange"}, &d)
	if d.Role != GroupOwner || d.MemberCount != 1 {
		c.env.t.Fatalf("new group: %+v", d)
	}
	return d.ID
}

func songIDs(songs []Song) map[int64]Song {
	m := map[int64]Song{}
	for _, s := range songs {
		m[s.ID] = s
	}
	return m
}

func TestMigration8To9(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:8] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 8")
	db.Exec(`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`)
	db.Exec(`INSERT INTO setlists (id, owner_id, name, created_at, updated_at) VALUES (1, 1, 'L', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`)
	if _, err := db.Exec(`INSERT INTO band_sessions (id, code, setlist_id, leader_id, created_at, active_at) VALUES ('s', 'ABCDEF', 1, 1, 'x', 'x')`); err != nil {
		t.Fatal(err)
	}
	db.Close()

	store, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	var v int
	store.db.QueryRow("PRAGMA user_version").Scan(&v)
	if v < 9 || v != len(migrations) {
		t.Fatalf("version %d", v)
	}
	var groups string
	if err := store.db.QueryRow("SELECT groups FROM band_sessions WHERE id = 's'").Scan(&groups); err != nil || groups != "[]" {
		t.Fatalf("band_sessions.groups: %q %v", groups, err)
	}
	for _, tbl := range []string{"groups", "group_members", "group_invites", "song_group_shares", "setlist_group_shares"} {
		var n int
		if err := store.db.QueryRow("SELECT COUNT(*) FROM " + tbl).Scan(&n); err != nil {
			t.Fatalf("%s: %v", tbl, err)
		}
	}
	// Old data still reads.
	if _, err := store.GetSetlist(1, 1); err != nil {
		t.Fatal(err)
	}
}

func TestGroupSharePermissionMatrix(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, carolID := e.threeUsers()
	dave, _ := e.addUser(alice, "dave") // never in the band

	g := alice.newGroup("The Hounds")
	gp := fmt.Sprintf("/api/groups/%d", g)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/members/%d", gp, carolID), nil, nil)

	song := alice.newSong("Alice's song")
	sp := fmt.Sprintf("/api/songs/%d", song)
	// Not shared yet: members see nothing.
	bob.mustDo(404, "GET", sp, nil, nil)

	// Non-members can't see the band, nor share with it.
	dave.mustDo(404, "GET", gp, nil, nil)
	dave.mustDo(404, "GET", gp+"/songs", nil, nil)
	daveSong := dave.newSong("Dave's")
	dave.mustDo(400, "PUT", fmt.Sprintf("/api/songs/%d/groups/%d", daveSong, g), map[string]any{}, nil)
	// Only the owner shares the item.
	bob.mustDo(404, "PUT", fmt.Sprintf("%s/groups/%d", sp, g), map[string]any{}, nil)

	var info SharingInfo
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/groups/%d", sp, g), map[string]any{}, &info) // view
	if len(info.Groups) != 1 || info.Groups[0].Permission != "view" || info.Groups[0].Group.Name != "The Hounds" || !info.Groups[0].Member {
		t.Fatalf("sharing info: %+v", info)
	}
	alice.mustDo(400, "PUT", fmt.Sprintf("%s/groups/%d", sp, g), map[string]any{"permission": "owner"}, nil)

	var s Song
	bob.mustDo(200, "GET", sp, nil, &s)
	if s.Access != "view" || len(s.ViaGroups) != 1 || s.ViaGroups[0].Name != "The Hounds" || s.ShareCount != 0 {
		t.Fatalf("bob via band: %+v", s)
	}
	bob.mustDo(403, "PATCH", sp, map[string]any{"title": "nope"}, nil)
	bob.mustDo(200, "PATCH", sp, map[string]any{"transpose": 2}, nil)
	bob.mustDo(403, "DELETE", sp, nil, nil)
	bob.mustDo(403, "GET", sp+"/sharing", nil, nil)
	dave.mustDo(404, "GET", sp, nil, nil)

	// Owner's own copy shows the band in the share count, with no badge.
	var own Song
	alice.mustDo(200, "GET", sp, nil, &own)
	if own.ShareCount != 1 || own.ViaGroups != nil {
		t.Fatalf("alice: %+v", own)
	}

	// Effective permission is the max of direct and band shares.
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", sp, carolID), map[string]any{"permission": "edit"}, nil)
	carol.mustDo(200, "PATCH", sp, map[string]any{"title": "Edited by carol"}, &s)
	if s.Access != "edit" {
		t.Fatalf("carol direct edit + band view: %s", s.Access)
	}
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", sp, bobID), map[string]any{"permission": "view"}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/groups/%d", sp, g), map[string]any{"permission": "edit"}, nil)
	bob.mustDo(200, "GET", sp, nil, &s)
	if s.Access != "edit" {
		t.Fatalf("bob direct view + band edit: %s", s.Access)
	}
	bob.mustDo(200, "PATCH", sp, map[string]any{"key": "G"}, nil)

	// Lists: band songs are in "all" and "groups", not "shared" unless shared directly.
	alice.mustDo(204, "DELETE", fmt.Sprintf("%s/shares/%d", sp, bobID), nil, nil)
	var list []Song
	bob.mustDo(200, "GET", "/api/songs?scope=all", nil, &list)
	if _, ok := songIDs(list)[song]; !ok {
		t.Fatal("band song missing from all")
	}
	bob.mustDo(200, "GET", "/api/songs?scope=groups", nil, &list)
	if got := songIDs(list)[song]; got.ID == 0 || len(got.ViaGroups) != 1 {
		t.Fatalf("groups scope: %+v", list)
	}
	bob.mustDo(200, "GET", "/api/songs?scope=shared", nil, &list)
	if len(list) != 0 {
		t.Fatalf("shared scope: %+v", list)
	}
	dave.mustDo(200, "GET", "/api/songs?scope=all", nil, &list)
	if _, ok := songIDs(list)[song]; ok {
		t.Fatal("dave sees band song")
	}

	// Copy is allowed and survives leaving.
	var cp struct{ ID int64 }
	bob.mustDo(201, "POST", sp+"/copy", nil, &cp)

	// Leaving revokes access (but not the copy).
	bob.mustDo(204, "DELETE", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)
	bob.mustDo(404, "GET", sp, nil, nil)
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", cp.ID), nil, nil)
	bob.mustDo(404, "GET", gp, nil, nil)

	// Rejoining (as any new member would) sees what's already shared.
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)
	bob.mustDo(200, "GET", sp, nil, nil)

	// A band admin may take the item off the band; a plain member may not.
	carol.mustDo(403, "DELETE", fmt.Sprintf("%s/groups/%d", sp, g), nil, nil)
	alice.mustDo(200, "PATCH", fmt.Sprintf("%s/members/%d", gp, carolID), map[string]any{"role": "admin"}, nil)
	carol.mustDo(204, "DELETE", fmt.Sprintf("%s/groups/%d", sp, g), nil, nil)
	bob.mustDo(404, "GET", sp, nil, nil)
	dave.mustDo(404, "DELETE", fmt.Sprintf("%s/groups/%d", sp, g), nil, nil)

	// Deleting the band revokes everything shared with it.
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/groups/%d", sp, g), map[string]any{}, nil)
	bob.mustDo(200, "GET", sp, nil, nil)
	carol.mustDo(403, "DELETE", gp, nil, nil) // admin, not owner
	alice.mustDo(204, "DELETE", gp, nil, nil)
	bob.mustDo(404, "GET", sp, nil, nil)
	alice.mustDo(200, "GET", sp+"/sharing", nil, &info)
	if len(info.Groups) != 0 {
		t.Fatalf("shares left after delete: %+v", info.Groups)
	}
}

func TestGroupSetlistShare(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, _ := e.threeUsers()
	g := alice.newGroup("Hounds")
	gp := fmt.Sprintf("/api/groups/%d", g)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)

	s1 := alice.newSong("One")
	l := alice.newSetlist("Gig", s1)
	lp := fmt.Sprintf("/api/setlists/%d", l)
	bob.mustDo(404, "GET", lp, nil, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/groups/%d", lp, g), map[string]any{"permission": "view"}, nil)

	var got Setlist
	bob.mustDo(200, "GET", lp, nil, &got)
	if got.Access != "view" || len(got.Songs) != 1 || len(got.ViaGroups) != 1 {
		t.Fatalf("bob setlist: %+v", got)
	}
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", s1), nil, nil) // through the setlist
	bob.mustDo(403, "PATCH", lp, map[string]any{"name": "x"}, nil)
	carol.mustDo(404, "GET", lp, nil, nil)

	var lists []Setlist
	bob.mustDo(200, "GET", "/api/setlists", nil, &lists)
	if len(lists) != 1 || lists[0].ID != l {
		t.Fatalf("bob's setlists: %+v", lists)
	}

	// Band edit: bob adds his own song; band members see it through the setlist.
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/groups/%d", lp, g), map[string]any{"permission": "edit"}, nil)
	bs := bob.newSong("Bob's")
	bob.mustDo(200, "PATCH", lp, map[string]any{"song_ids": []int64{s1, bs}}, nil)
	alice.mustDo(200, "GET", lp, nil, &got)
	if len(got.Songs) != 2 {
		t.Fatalf("songs after bob's edit: %+v", got.Songs)
	}
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", bs), nil, nil)

	// The band page lists it.
	var d GroupDetail
	bob.mustDo(200, "GET", gp, nil, &d)
	if len(d.Setlists) != 1 || d.Setlists[0].ID != l || d.Invites == nil || len(d.Invites) != 0 {
		t.Fatalf("band page: %+v", d)
	}

	// Bob leaves: the setlist and his song in it go for him and for alice.
	bob.mustDo(204, "DELETE", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)
	bob.mustDo(404, "GET", lp, nil, nil)
	alice.mustDo(200, "GET", lp, nil, &got)
	if len(got.Songs) != 1 {
		t.Fatalf("bob's song still shown after he left: %+v", got.Songs)
	}
	alice.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", bs), nil, nil)
}

func TestGroupLibrarySharing(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, _ := e.threeUsers()
	dave, _ := e.addUser(alice, "dave")
	g := alice.newGroup("Hounds")
	gp := fmt.Sprintf("/api/groups/%d", g)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)

	old := bob.newSong("Bob old")
	bob.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", alice.newSong("Alice private")), nil, nil)
	alice.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", old), nil, nil)

	var lib GroupLibrary
	alice.mustDo(200, "GET", gp+"/songs", nil, &lib)
	if len(lib.Songs) != 0 {
		t.Fatalf("library before toggle: %+v", lib)
	}

	// Bob turns on library sharing: current and future songs, view only.
	var d GroupDetail
	bob.mustDo(200, "PATCH", gp+"/me", map[string]any{"share_library": true}, &d)
	if !d.ShareLibrary {
		t.Fatalf("toggle not reflected: %+v", d)
	}
	future := bob.newSong("Bob new")
	var s Song
	for _, id := range []int64{old, future} {
		alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", id), nil, &s)
		if s.Access != "view" || len(s.ViaGroups) != 1 {
			t.Fatalf("library song: %+v", s)
		}
		alice.mustDo(403, "PATCH", fmt.Sprintf("/api/songs/%d", id), map[string]any{"content": "x"}, nil)
	}
	alice.mustDo(200, "GET", gp+"/songs", nil, &lib)
	if len(lib.Songs) != 2 || len(lib.Shared) != 0 {
		t.Fatalf("library: %+v", lib)
	}
	// Bob's band library includes his own songs too, as owner.
	bob.mustDo(200, "GET", gp+"/songs", nil, &lib)
	if len(lib.Songs) != 2 || lib.Songs[0].Access != "owner" {
		t.Fatalf("bob's view of band library: %+v", lib)
	}
	// Alice's own (private) songs don't leak to bob: she didn't toggle.
	var list []Song
	bob.mustDo(200, "GET", "/api/songs?scope=all", nil, &list)
	for _, x := range list {
		if x.OwnerID != bobID {
			t.Fatalf("bob sees alice's private song: %+v", x)
		}
	}
	// Non-members get nothing.
	for _, c := range []*client{carol, dave} {
		c.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", old), nil, nil)
		c.mustDo(404, "GET", gp+"/songs", nil, nil)
		c.mustDo(404, "PATCH", gp+"/me", map[string]any{"share_library": true}, nil)
	}
	// Library sharing can't be laundered into a setlist alice owns.
	l := alice.newSetlist("Mine")
	alice.mustDo(400, "PATCH", fmt.Sprintf("/api/setlists/%d", l), map[string]any{"song_ids": []int64{old}}, nil)

	// Off again: gone.
	bob.mustDo(200, "PATCH", gp+"/me", map[string]any{"share_library": false}, nil)
	alice.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", old), nil, nil)
	alice.mustDo(200, "GET", gp+"/songs", nil, &lib)
	if len(lib.Songs) != 0 {
		t.Fatalf("library after off: %+v", lib)
	}
	// On, then bob leaves: gone too.
	bob.mustDo(200, "PATCH", gp+"/me", map[string]any{"share_library": true}, nil)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", old), nil, nil)
	bob.mustDo(204, "DELETE", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)
	alice.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", old), nil, nil)
}

func TestGroupOwnerOnlyActions(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, carolID := e.threeUsers()
	dave, daveID := e.addUser(alice, "dave")
	g := alice.newGroup("Hounds")
	gp := fmt.Sprintf("/api/groups/%d", g)
	for _, id := range []int64{bobID, carolID} {
		alice.mustDo(200, "PUT", fmt.Sprintf("%s/members/%d", gp, id), nil, nil)
	}
	alice.mustDo(400, "POST", "/api/groups", map[string]any{"name": "  "}, nil)
	alice.mustDo(400, "PATCH", gp, map[string]any{"color": "url(javascript:x)"}, nil)

	// Members can't manage.
	bob.mustDo(403, "PATCH", gp, map[string]any{"name": "Bob's band"}, nil)
	bob.mustDo(403, "PUT", fmt.Sprintf("%s/members/%d", gp, daveID), nil, nil)
	bob.mustDo(403, "DELETE", fmt.Sprintf("%s/members/%d", gp, carolID), nil, nil)
	bob.mustDo(403, "DELETE", gp, nil, nil)
	bob.mustDo(403, "POST", gp+"/transfer", map[string]any{"user_id": bobID}, nil)
	bob.mustDo(403, "POST", gp+"/invites", map[string]any{}, nil)
	bob.mustDo(403, "PATCH", fmt.Sprintf("%s/members/%d", gp, bobID), map[string]any{"role": "admin"}, nil)
	dave.mustDo(404, "PATCH", gp, map[string]any{"name": "x"}, nil)

	// Admins manage members, not other admins or the owner; can't delete or transfer.
	alice.mustDo(200, "PATCH", fmt.Sprintf("%s/members/%d", gp, carolID), map[string]any{"role": "admin"}, nil)
	carol.mustDo(200, "PATCH", gp, map[string]any{"name": "The Hounds", "description": "Thursday nights"}, nil)
	carol.mustDo(200, "PUT", fmt.Sprintf("%s/members/%d", gp, daveID), nil, nil)
	carol.mustDo(204, "DELETE", fmt.Sprintf("%s/members/%d", gp, daveID), nil, nil)
	carol.mustDo(403, "DELETE", fmt.Sprintf("%s/members/%d", gp, e.userID("alice")), nil, nil)
	carol.mustDo(403, "PATCH", fmt.Sprintf("%s/members/%d", gp, bobID), map[string]any{"role": "admin"}, nil)
	carol.mustDo(403, "DELETE", gp, nil, nil)
	carol.mustDo(403, "POST", gp+"/transfer", map[string]any{"user_id": carolID}, nil)

	// The owner can't leave while others remain; transfers first.
	aliceID := e.userID("alice")
	alice.mustDo(400, "DELETE", fmt.Sprintf("%s/members/%d", gp, aliceID), nil, nil)
	alice.mustDo(400, "POST", gp+"/transfer", map[string]any{"user_id": daveID}, nil) // not a member
	var d GroupDetail
	alice.mustDo(200, "POST", gp+"/transfer", map[string]any{"user_id": bobID}, &d)
	if d.Role != GroupAdmin {
		t.Fatalf("old owner's role: %s", d.Role)
	}
	bob.mustDo(200, "GET", gp, nil, &d)
	if d.Role != GroupOwner || d.Name != "The Hounds" || d.Description != "Thursday nights" {
		t.Fatalf("new owner: %+v", d)
	}
	alice.mustDo(403, "DELETE", gp, nil, nil)
	alice.mustDo(204, "DELETE", fmt.Sprintf("%s/members/%d", gp, aliceID), nil, nil) // now she can leave
	alice.mustDo(404, "GET", gp, nil, nil)

	var gs []Group
	carol.mustDo(200, "GET", "/api/groups", nil, &gs)
	if len(gs) != 1 || gs[0].MemberCount != 2 || len(gs[0].Members) != 2 || gs[0].Members[0].Role != GroupOwner {
		t.Fatalf("carol's groups: %+v", gs)
	}

	// Deleting the owner's account hands the band to an admin.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/users/%d", bobID), nil, nil)
	carol.mustDo(200, "GET", gp, nil, &d)
	if d.Role != GroupOwner || d.MemberCount != 1 {
		t.Fatalf("after owner deleted: %+v", d)
	}
	// The last member leaving deletes the band.
	carol.mustDo(204, "DELETE", fmt.Sprintf("%s/members/%d", gp, carolID), nil, nil)
	var n int
	e.store.db.QueryRow("SELECT COUNT(*) FROM groups").Scan(&n)
	if n != 0 {
		t.Fatalf("%d groups left", n)
	}
}

func (e *testEnv) userID(name string) int64 {
	u, err := e.store.GetUserByUsername(name)
	if err != nil {
		e.t.Fatal(err)
	}
	return u.ID
}

func TestGroupInviteLinks(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, _, _ := e.threeUsers()
	g := alice.newGroup("Hounds")
	gp := fmt.Sprintf("/api/groups/%d", g)
	song := alice.newSong("Shared")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/groups/%d", song, g), map[string]any{}, nil)

	var inv GroupInvite
	alice.mustDo(201, "POST", gp+"/invites", map[string]any{}, &inv)
	if inv.Token == "" || inv.ExpiresAt != nil {
		t.Fatalf("invite: %+v", inv)
	}
	alice.mustDo(400, "POST", gp+"/invites", map[string]any{"expires_in_hours": -1}, nil)

	// Signed out: nothing.
	anon := e.client()
	anon.mustDo(401, "GET", "/api/group-invites/"+inv.Token, nil, nil)
	anon.mustDo(401, "POST", "/api/group-invites/"+inv.Token, nil, nil)

	var p InvitePreview
	bob.mustDo(200, "GET", "/api/group-invites/"+inv.Token, nil, &p)
	if p.Group.Name != "Hounds" || p.Member || p.MemberCount != 1 {
		t.Fatalf("preview: %+v", p)
	}
	bob.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", song), nil, nil)
	var joined struct{ ID int64 }
	bob.mustDo(200, "POST", "/api/group-invites/"+inv.Token, nil, &joined)
	if joined.ID != g {
		t.Fatalf("joined %d", joined.ID)
	}
	bob.mustDo(200, "POST", "/api/group-invites/"+inv.Token, nil, nil) // idempotent
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", song), nil, nil)
	var d GroupDetail
	bob.mustDo(200, "GET", gp, nil, &d)
	if d.Role != GroupMember || len(d.Invites) != 0 { // members don't see invite links
		t.Fatalf("bob: %+v", d)
	}
	alice.mustDo(200, "GET", gp, nil, &d)
	if len(d.Invites) != 1 || d.Invites[0].CreatedBy == nil || d.Invites[0].CreatedBy.Username != "alice" {
		t.Fatalf("alice invites: %+v", d.Invites)
	}

	// Revoked: carol can't use it.
	bob.mustDo(403, "DELETE", gp+"/invites/"+inv.Token, nil, nil)
	alice.mustDo(204, "DELETE", gp+"/invites/"+inv.Token, nil, nil)
	carol.mustDo(404, "GET", "/api/group-invites/"+inv.Token, nil, nil)
	carol.mustDo(404, "POST", "/api/group-invites/"+inv.Token, nil, nil)
	carol.mustDo(404, "POST", "/api/group-invites/not-a-token", nil, nil)

	// Expiry.
	alice.mustDo(201, "POST", gp+"/invites", map[string]any{"expires_in_hours": 2}, &inv)
	if inv.ExpiresAt == nil {
		t.Fatal("no expiry")
	}
	real := clock
	clock = func() time.Time { return real().Add(3 * time.Hour) }
	defer func() { clock = real }()
	carol.mustDo(400, "POST", "/api/group-invites/"+inv.Token, nil, nil)
	carol.mustDo(404, "GET", gp, nil, nil)
	alice.mustDo(200, "GET", gp, nil, &d)
	if len(d.Invites) != 0 {
		t.Fatalf("expired invite still listed: %+v", d.Invites)
	}
	clock = real
	carol.mustDo(200, "POST", "/api/group-invites/"+inv.Token, nil, nil)
	carol.mustDo(200, "GET", gp, nil, nil)
}

func TestGroupPublicLinksAndExportUnaffected(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, _, bobID, _ := e.threeUsers()
	g := alice.newGroup("Hounds")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/groups/%d/members/%d", g, bobID), nil, nil)
	song := alice.newSong("Shared")
	sp := fmt.Sprintf("/api/songs/%d", song)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/groups/%d", sp, g), map[string]any{"permission": "edit"}, nil)
	// A band editor still can't make public links or re-share.
	bob.mustDo(403, "POST", sp+"/link", nil, nil)
	bob.mustDo(403, "GET", sp+"/sharing", nil, nil)
	// Bob's export is his own data: the band song appears only as settings on someone else's song.
	bob.mustDo(200, "PATCH", sp, map[string]any{"transpose": 1}, nil)
	m, files, err := e.store.ExportLibrary(bobID)
	if err != nil {
		t.Fatal(err)
	}
	if len(m.Songs) != 0 || len(m.SharedSongs) != 1 || len(files) != 0 {
		t.Fatalf("export: %d songs, %d shared, %d files", len(m.Songs), len(m.SharedSongs), len(files))
	}
}
