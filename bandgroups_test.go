package main

import (
	"fmt"
	"net/url"
	"path/filepath"
	"testing"
)

func TestBandModeInviteGroup(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "test.db")
	e := newBandEnvAt(t, dbPath)
	alice, bob, carol, bobID, carolID := e.threeUsers()
	dave, daveID := e.addUser(alice, "dave")
	g := alice.newGroup("Hounds")
	gp := fmt.Sprintf("/api/groups/%d", g)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/members/%d", gp, daveID), nil, nil)
	other := carol.newGroup("Carol's band") // alice isn't in it

	s1 := alice.newSong("One")
	setlist := alice.newSetlist("Gig", s1)
	var v BandView
	alice.mustDo(201, "POST", "/api/band/sessions", map[string]any{"setlist_id": setlist}, &v)
	base := "/api/band/sessions/" + v.ID

	var live []LiveInvite
	bob.mustDo(200, "GET", "/api/band/live", nil, &live)
	if len(live) != 0 {
		t.Fatalf("live before invite: %+v", live)
	}
	// Bob can't reach the session yet (no access to the setlist).
	bob.mustDo(404, "GET", base, nil, nil)

	// Only the leader invites, and only a band they're in.
	alice.mustDo(400, "POST", base+"/groups", map[string]any{"group_id": other}, nil)
	alice.mustDo(400, "POST", base+"/groups", map[string]any{"group_id": 9999}, nil)

	// Inviting the band shares the leader's own setlist with it (view).
	var res struct {
		Session BandView
		Shared  bool
	}
	alice.mustDo(200, "POST", base+"/groups", map[string]any{"group_id": g}, &res)
	if !res.Shared || len(res.Session.Groups) != 1 || res.Session.Groups[0] != g {
		t.Fatalf("invite: %+v", res)
	}
	alice.mustDo(200, "POST", base+"/groups", map[string]any{"group_id": g}, &res) // again: no-op
	if res.Shared || len(res.Session.Groups) != 1 {
		t.Fatalf("invite again: %+v", res)
	}

	bob.mustDo(200, "GET", "/api/band/live", nil, &live)
	if len(live) != 1 || live[0].SessionID != v.ID || live[0].SetlistName != "Gig" || live[0].Group.Name != "Hounds" || live[0].LeaderName != "alice" {
		t.Fatalf("bob's live: %+v", live)
	}
	// The leader doesn't get a banner for their own session; outsiders get nothing.
	alice.mustDo(200, "GET", "/api/band/live", nil, &live)
	if len(live) != 0 {
		t.Fatalf("leader's live: %+v", live)
	}
	carol.mustDo(200, "GET", "/api/band/live", nil, &live)
	if len(live) != 0 {
		t.Fatalf("carol's live: %+v", live)
	}
	carol.mustDo(404, "GET", base, nil, nil)
	carol.mustDo(404, "POST", base+"/groups", map[string]any{"group_id": other}, nil)

	// Bob joins without a code: the session id is enough, now that the band can open the setlist.
	b := bob.sse(base + "/events")
	var hello struct{ You string }
	b.next("hello", &hello)
	if hello.You != memberIDForUser(bobID) {
		t.Fatalf("hello: %+v", hello)
	}
	snap := b.waitSession(func(v BandView) bool { return member(v, hello.You) != nil })
	if len(snap.Groups) != 1 {
		t.Fatalf("session groups: %+v", snap)
	}
	// Connected: no banner for bob any more.
	bob.mustDo(200, "GET", "/api/band/live", nil, &live)
	if len(live) != 0 {
		t.Fatalf("bob's live while connected: %+v", live)
	}
	// Non-leaders can't invite or uninvite.
	bob.mustDo(403, "POST", base+"/groups", map[string]any{"group_id": g}, nil)
	bob.mustDo(403, "DELETE", fmt.Sprintf("%s/groups/%d", base, g), nil, nil)

	// Dave left the band: no banner, no session.
	dave.mustDo(200, "GET", "/api/band/live", nil, &live)
	if len(live) != 1 {
		t.Fatalf("dave's live: %+v", live)
	}
	dave.mustDo(204, "DELETE", fmt.Sprintf("%s/members/%d", gp, daveID), nil, nil)
	dave.mustDo(200, "GET", "/api/band/live", nil, &live)
	if len(live) != 0 {
		t.Fatalf("dave's live after leaving: %+v", live)
	}
	dave.mustDo(404, "GET", base, nil, nil)

	// The invitation survives a restart.
	e.hub.Close()
	b.waitClosed()
	e.srv.Close()
	e.store.Close()
	e2 := newBandEnvAt(t, dbPath)
	oldURL, _ := url.Parse(e.srv.URL)
	newURL, _ := url.Parse(e2.srv.URL)
	for _, c := range []*client{alice, bob, carol} {
		c.hc.Jar.SetCookies(newURL, c.hc.Jar.Cookies(oldURL))
		c.env = e2.testEnv
	}
	bob.mustDo(200, "GET", "/api/band/live", nil, &live)
	if len(live) != 1 {
		t.Fatalf("live after restart: %+v", live)
	}
	alice.mustDo(200, "DELETE", fmt.Sprintf("%s/groups/%d", base, g), nil, &v)
	if len(v.Groups) != 0 {
		t.Fatalf("uninvite: %+v", v)
	}
	bob.mustDo(200, "GET", "/api/band/live", nil, &live)
	if len(live) != 0 {
		t.Fatalf("live after uninvite: %+v", live)
	}

	// A leader who doesn't own the setlist can't invite a band it isn't shared with.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/setlists/%d/shares/%d", setlist, carolID), map[string]any{"permission": "view"}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/groups/%d/members/%d", g, carolID), nil, nil)
	carolSet := carol.newSetlist("Carol's gig", carol.newSong("C"))
	carol.mustDo(200, "PUT", fmt.Sprintf("/api/setlists/%d/shares/%d", carolSet, bobID), map[string]any{"permission": "view"}, nil)
	var v2 BandView
	bob.mustDo(201, "POST", "/api/band/sessions", map[string]any{"setlist_id": carolSet}, &v2)
	bob.mustDo(400, "POST", "/api/band/sessions/"+v2.ID+"/groups", map[string]any{"group_id": g}, nil)
}
