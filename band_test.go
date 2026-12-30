package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"
)

// ---- helpers ----

type bandEnv struct {
	*testEnv
	hub *BandHub
}

func newBandEnvAt(t *testing.T, dbPath string) *bandEnv {
	t.Helper()
	store, err := OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	dist := fstest.MapFS{"index.html": {Data: []byte("<!doctype html>app")}}
	h, hub := newHandlerWithBand(store, AuthConfig{}, dist)
	// Through logRequests, as in production: the stream must still flush.
	srv := httptest.NewServer(logRequests(h))
	t.Cleanup(srv.Close)
	t.Cleanup(hub.Close) // runs first: ends streams so Close doesn't wait on them
	return &bandEnv{testEnv: &testEnv{t: t, srv: srv, store: store}, hub: hub}
}

func newBandEnv(t *testing.T) *bandEnv {
	return newBandEnvAt(t, filepath.Join(t.TempDir(), "test.db"))
}

type sseEv struct {
	name string
	data string
}

type sseStream struct {
	t      *testing.T
	status int
	events chan sseEv
	pings  chan struct{}
	cancel context.CancelFunc
	closed chan struct{}
}

// sse opens an event stream the way a browser would and parses it.
func (c *client) sse(path string) *sseStream {
	c.env.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, "GET", c.env.srv.URL+path, nil)
	req.Header.Set("Accept", "text/event-stream")
	res, err := c.hc.Do(req)
	if err != nil {
		cancel()
		c.env.t.Fatal(err)
	}
	s := &sseStream{t: c.env.t, status: res.StatusCode, events: make(chan sseEv, 100), pings: make(chan struct{}, 100),
		cancel: cancel, closed: make(chan struct{})}
	c.env.t.Cleanup(cancel)
	if res.StatusCode != 200 {
		res.Body.Close()
		cancel()
		close(s.closed)
		return s
	}
	if ct := res.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		c.env.t.Errorf("content type %q", ct)
	}
	if res.Header.Get("X-Accel-Buffering") != "no" || !strings.Contains(res.Header.Get("Cache-Control"), "no-store") {
		c.env.t.Errorf("stream headers: %v", res.Header)
	}
	go func() {
		defer close(s.closed)
		defer res.Body.Close()
		sc := bufio.NewScanner(res.Body)
		sc.Buffer(make([]byte, 64<<10), 1<<20)
		var ev sseEv
		for sc.Scan() {
			line := sc.Text()
			switch {
			case line == "":
				if ev.name == "ping" {
					s.pings <- struct{}{}
				} else if ev.name != "" || ev.data != "" {
					s.events <- ev
				}
				ev = sseEv{}
			case strings.HasPrefix(line, "event: "):
				ev.name = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: "):
				ev.data += strings.TrimPrefix(line, "data: ")
			}
		}
	}()
	return s
}

// next waits for the next event called name (skipping others) and decodes it.
func (s *sseStream) next(name string, out any) {
	s.t.Helper()
	timeout := time.After(3 * time.Second)
	for {
		select {
		case ev := <-s.events:
			if ev.name != name {
				continue
			}
			if out != nil {
				if err := json.Unmarshal([]byte(ev.data), out); err != nil {
					s.t.Fatalf("decode %s: %v", name, err)
				}
			}
			return
		case <-s.closed:
			// Drain anything parsed before the close.
			select {
			case ev := <-s.events:
				if ev.name == name {
					if out != nil {
						json.Unmarshal([]byte(ev.data), out)
					}
					return
				}
				continue
			default:
			}
			s.t.Fatalf("stream closed waiting for %q", name)
		case <-timeout:
			s.t.Fatalf("timed out waiting for %q", name)
		}
	}
}

// waitSession waits for a "session" event that satisfies ok.
func (s *sseStream) waitSession(ok func(BandView) bool) BandView {
	s.t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		var v BandView
		s.next("session", &v)
		if ok(v) {
			return v
		}
	}
	s.t.Fatal("no matching session event")
	return BandView{}
}

func (s *sseStream) waitClosed() {
	s.t.Helper()
	select {
	case <-s.closed:
	case <-time.After(3 * time.Second):
		s.t.Fatal("stream still open")
	}
}

func member(v BandView, id string) *BandMemberView {
	for i := range v.Members {
		if v.Members[i].ID == id {
			return &v.Members[i]
		}
	}
	return nil
}

// bandSetup: alice owns a 3-song setlist shared (view) with bob; carol has no access.
func (e *bandEnv) bandSetup() (alice, bob, carol *client, setlist int64) {
	alice, bob, carol, bobID, _ := e.threeUsers()
	s1, s2, s3 := alice.newSong("One"), alice.newSong("Two"), alice.newSong("Three")
	setlist = alice.newSetlist("Gig", s1, s2, s3)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/setlists/%d/shares/%d", setlist, bobID), map[string]any{"permission": "view"}, nil)
	return
}

// ---- tests ----

func TestBandSessionLifecycleAndSync(t *testing.T) {
	e := newBandEnv(t)
	alice, bob, carol, setlist := e.bandSetup()

	// Nothing live yet.
	var live struct{ Session *BandView }
	bob.mustDo(200, "GET", fmt.Sprintf("/api/band/setlists/%d", setlist), nil, &live)
	if live.Session != nil {
		t.Fatal("unexpected session")
	}

	// A view-only member can start one too; here alice does.
	var v BandView
	alice.mustDo(201, "POST", "/api/band/sessions", map[string]any{"setlist_id": setlist}, &v)
	if v.Leader != "u1" || v.LeaderName != "alice" || len(v.Code) != 6 || v.State.Pos != -1 {
		t.Fatalf("started: %+v", v)
	}
	// Starting again joins the same one instead of a second.
	var again BandView
	bob.mustDo(200, "POST", "/api/band/sessions", map[string]any{"setlist_id": setlist}, &again)
	if again.ID != v.ID {
		t.Fatal("second session on one setlist")
	}
	carol.mustDo(404, "POST", "/api/band/sessions", map[string]any{"setlist_id": setlist}, nil)

	// The banner query sees it; outsiders don't.
	bob.mustDo(200, "GET", fmt.Sprintf("/api/band/setlists/%d", setlist), nil, &live)
	if live.Session == nil || live.Session.ID != v.ID || live.Session.LeaderName != "alice" {
		t.Fatalf("banner: %+v", live.Session)
	}
	carol.mustDo(404, "GET", fmt.Sprintf("/api/band/setlists/%d", setlist), nil, nil)
	carol.mustDo(404, "GET", "/api/band/sessions/"+v.ID, nil, nil)

	base := "/api/band/sessions/" + v.ID
	a := alice.sse(base + "/events")
	var hello struct{ You string }
	a.next("hello", &hello)
	if hello.You != "u1" {
		t.Fatalf("hello: %+v", hello)
	}
	a.next("session", nil)

	// The leader moves before bob connects: bob's snapshot has it.
	var st BandState
	alice.mustDo(200, "POST", base+"/state", map[string]any{"pos": 1, "song_id": 2, "transpose": 2}, &st)
	if st.Pos != 1 || st.Transpose != 2 {
		t.Fatalf("state: %+v", st)
	}
	a.next("state", nil)

	b := bob.sse(base + "/events")
	b.next("hello", &hello)
	if hello.You != "u2" {
		t.Fatalf("bob hello: %+v", hello)
	}
	var snap BandView
	b.next("session", &snap)
	if snap.State.Pos != 1 || snap.State.SongID != 2 || snap.State.Transpose != 2 || len(snap.Members) != 2 {
		t.Fatalf("snapshot: %+v", snap)
	}
	// Alice sees bob arrive.
	a.waitSession(func(v BandView) bool { m := member(v, "u2"); return m != nil && m.Connected })

	// Leader pages: everyone gets it.
	alice.mustDo(200, "POST", base+"/state", map[string]any{"page": 2, "pages": 4}, nil)
	for _, s := range []*sseStream{a, b} {
		var got BandState
		s.next("state", &got)
		if got.Pos != 1 || got.Page != 2 || got.Pages != 4 {
			t.Fatalf("broadcast: %+v", got)
		}
	}
	// A new song starts at the top.
	alice.mustDo(200, "POST", base+"/state", map[string]any{"pos": 2, "song_id": 3}, &st)
	if st.Page != 0 || st.Scroll != 0 {
		t.Fatalf("song change kept page: %+v", st)
	}
	b.next("state", nil)

	// Only the leader drives; values are checked.
	bob.mustDo(403, "POST", base+"/state", map[string]any{"pos": 0}, nil)
	bob.mustDo(403, "POST", base+"/cue", map[string]any{"kind": "countin"}, nil)
	bob.mustDo(403, "PATCH", base, map[string]any{"allow_guests": true}, nil)
	bob.mustDo(403, "DELETE", base, nil, nil)
	alice.mustDo(400, "POST", base+"/state", map[string]any{"scroll": 1.5}, nil)
	alice.mustDo(400, "POST", base+"/state", map[string]any{"transpose": 12}, nil)
	alice.mustDo(400, "POST", base+"/cue", map[string]any{"kind": "fireworks"}, nil)

	// Cue.
	alice.mustDo(200, "POST", base+"/cue", map[string]any{"kind": "countin"}, nil)
	var cued BandState
	b.next("state", &cued)
	if cued.Cue == nil || cued.Cue.Kind != "countin" || cued.Cue.ID != 1 {
		t.Fatalf("cue: %+v", cued)
	}

	// Bob stops following and browses: alice sees where he is.
	bob.mustDo(204, "POST", base+"/me", map[string]any{"following": false, "pos": 0, "song_id": 1}, nil)
	a.waitSession(func(v BandView) bool { m := member(v, "u2"); return m != nil && !m.Following && m.Pos == 0 })

	// Carol can't open the stream or join by code.
	if s := carol.sse(base + "/events"); s.status != 404 {
		t.Fatalf("carol stream: %d", s.status)
	}
	carol.mustDo(403, "GET", "/api/band/code/"+v.Code, nil, nil)
	var res map[string]any
	bob.mustDo(200, "GET", "/api/band/code/"+strings.ToLower(v.Code[:3])+"-"+v.Code[3:], nil, &res)
	if res["as"] != "member" || res["session_id"] != v.ID {
		t.Fatalf("code: %+v", res)
	}

	// Bob leaves: removed from the list.
	bob.mustDo(204, "POST", base+"/leave", nil, nil)
	b.next("ended", nil)
	b.waitClosed()
	a.waitSession(func(v BandView) bool { return member(v, "u2") == nil })

	// Leader ends it: everyone's stream gets "ended" and closes.
	b2 := bob.sse(base + "/events")
	b2.next("session", nil)
	alice.mustDo(204, "DELETE", base, nil, nil)
	var ended struct{ Reason string }
	b2.next("ended", &ended)
	if ended.Reason != "ended" {
		t.Fatalf("ended: %+v", ended)
	}
	b2.waitClosed()
	a.waitClosed()
	alice.mustDo(404, "GET", base, nil, nil)
	bob.mustDo(200, "GET", fmt.Sprintf("/api/band/setlists/%d", setlist), nil, &live)
	if live.Session != nil {
		t.Fatal("session survived end")
	}
	// Unauthenticated users get nothing.
	if s := e.client().sse(base + "/events"); s.status != 401 {
		t.Fatalf("anon stream: %d", s.status)
	}
}

func TestBandHandoff(t *testing.T) {
	e := newBandEnv(t)
	alice, bob, carol, setlist := e.bandSetup()
	var v BandView
	alice.mustDo(201, "POST", "/api/band/sessions", map[string]any{"setlist_id": setlist}, &v)
	base := "/api/band/sessions/" + v.ID
	a := alice.sse(base + "/events")
	a.next("session", nil)

	// Only to a connected, signed-in member.
	alice.mustDo(400, "POST", base+"/leader", map[string]any{"member": "u2"}, nil) // bob not here yet
	alice.mustDo(400, "POST", base+"/leader", map[string]any{"member": "u3"}, nil)
	b := bob.sse(base + "/events")
	b.next("session", nil)
	bob.mustDo(403, "POST", base+"/leader", map[string]any{"member": "u2"}, nil) // can't take it
	carol.mustDo(404, "POST", base+"/leader", map[string]any{"member": "u3"}, nil)

	var after BandView
	alice.mustDo(200, "POST", base+"/leader", map[string]any{"member": "u2"}, &after)
	if after.Leader != "u2" || after.LeaderName != "bob" {
		t.Fatalf("handoff: %+v", after)
	}
	b.waitSession(func(v BandView) bool { return v.Leader == "u2" })
	a.waitSession(func(v BandView) bool { return v.Leader == "u2" })

	alice.mustDo(403, "POST", base+"/state", map[string]any{"pos": 1}, nil)
	bob.mustDo(200, "POST", base+"/state", map[string]any{"pos": 1, "song_id": 2}, nil)
	var st BandState
	a.next("state", &st)
	if st.Pos != 1 {
		t.Fatalf("new leader's move: %+v", st)
	}

	// A leader leaving hands over to whoever's connected.
	bob.mustDo(204, "POST", base+"/leave", nil, nil)
	a.waitSession(func(v BandView) bool { return v.Leader == "u1" && member(v, "u2") == nil })
	// And the last one leaving ends it.
	alice.mustDo(204, "POST", base+"/leave", nil, nil)
	a.waitClosed()
	alice.mustDo(404, "GET", base, nil, nil)
}

func TestBandGuests(t *testing.T) {
	e := newBandEnv(t)
	alice, _, _, setlist := e.bandSetup()
	var v BandView
	alice.mustDo(201, "POST", "/api/band/sessions", map[string]any{"setlist_id": setlist}, &v)
	base := "/api/band/sessions/" + v.ID
	anon := e.client()

	// Guests need a public link, and the leader's say-so.
	alice.mustDo(409, "PATCH", base, map[string]any{"allow_guests": true}, nil)
	var link PublicLink
	alice.mustDo(200, "POST", fmt.Sprintf("/api/setlists/%d/link", setlist), nil, &link)
	gp := "/api/public/" + link.Token + "/band"
	key := "guest-key-0123456789abcdef"

	var info struct{ Session *BandView }
	anon.mustDo(200, "GET", gp, nil, &info)
	if info.Session != nil {
		t.Fatal("guests see a session they weren't let into")
	}
	if s := anon.sse(gp + "/events?key=" + key); s.status != 403 {
		t.Fatalf("guest before allowed: %d", s.status)
	}
	anon.mustDo(401, "GET", "/api/band/code/"+v.Code, nil, nil)
	anon.mustDo(404, "GET", "/api/public/nope/band", nil, nil)

	var after BandView
	alice.mustDo(200, "PATCH", base, map[string]any{"allow_guests": true}, &after)
	if !after.AllowGuests {
		t.Fatal("allow_guests not set")
	}
	anon.mustDo(200, "GET", gp, nil, &info)
	if info.Session == nil || info.Session.LeaderName != "alice" || info.Session.SetlistID != 0 {
		t.Fatalf("guest info: %+v", info.Session)
	}
	var res map[string]any
	anon.mustDo(200, "GET", "/api/band/code/"+v.Code, nil, &res)
	if res["as"] != "guest" || res["token"] != link.Token {
		t.Fatalf("guest code: %+v", res)
	}

	if s := anon.sse(gp + "/events?key=short"); s.status != 400 {
		t.Fatalf("bad key: %d", s.status)
	}
	g := anon.sse(gp + "/events?key=" + key + "&name=Sam")
	var hello struct{ You string }
	g.next("hello", &hello)
	var snap BandView
	g.next("session", &snap)
	m := member(snap, hello.You)
	if m == nil || !m.Guest || m.Name != "Sam (guest)" {
		t.Fatalf("guest member: %+v", snap.Members)
	}
	alice.mustDo(200, "POST", base+"/state", map[string]any{"pos": 2, "song_id": 3}, nil)
	var st BandState
	g.next("state", &st)
	if st.Pos != 2 {
		t.Fatalf("guest state: %+v", st)
	}
	// Guests can report presence, can't drive, can't be leader.
	anon.mustDo(204, "POST", gp+"/me", map[string]any{"key": key, "following": false, "pos": 1}, nil)
	anon.mustDo(401, "POST", base+"/state", map[string]any{"pos": 0}, nil)
	alice.mustDo(400, "POST", base+"/leader", map[string]any{"member": hello.You}, nil)

	// Turning guests off removes them.
	alice.mustDo(200, "PATCH", base, map[string]any{"allow_guests": false}, nil)
	var ended struct{ Reason string }
	g.next("ended", &ended)
	if ended.Reason != "guests_off" {
		t.Fatalf("guest ended: %+v", ended)
	}
	g.waitClosed()
}

func TestBandCodesRateLimited(t *testing.T) {
	e := newBandEnv(t)
	_, bob, _, _ := e.bandSetup()
	for i := 0; i < 20; i++ {
		bob.mustDo(404, "GET", "/api/band/code/ZZZZZZ", nil, nil)
	}
	bob.mustDo(429, "GET", "/api/band/code/ZZZZZZ", nil, nil)
	for _, c := range []string{"abc", "ABCDEFG", "AB0OI1"} {
		if normalizeCode(c) != "" {
			t.Errorf("normalizeCode(%q) accepted", c)
		}
	}
	seen := map[string]bool{}
	for i := 0; i < 2000; i++ {
		c := newBandCode()
		if normalizeCode(c) != c || seen[c] {
			t.Fatalf("code %q", c)
		}
		seen[c] = true
	}
}

func TestBandHeartbeatAndDeadStreams(t *testing.T) {
	old := bandHeartbeat
	bandHeartbeat = 40 * time.Millisecond
	t.Cleanup(func() { bandHeartbeat = old })
	e := newBandEnv(t)
	alice, bob, _, setlist := e.bandSetup()
	var v BandView
	alice.mustDo(201, "POST", "/api/band/sessions", map[string]any{"setlist_id": setlist}, &v)
	base := "/api/band/sessions/" + v.ID
	a := alice.sse(base + "/events")
	a.next("session", nil)
	select {
	case <-a.pings:
	case <-time.After(2 * time.Second):
		t.Fatal("no heartbeat")
	}

	// Bob opens two tabs, then both drop: he shows as offline, not gone.
	b1 := bob.sse(base + "/events")
	b2 := bob.sse(base + "/events")
	b1.next("session", nil)
	b2.next("session", nil)
	a.waitSession(func(v BandView) bool { m := member(v, "u2"); return m != nil && m.Connected })
	b1.cancel()
	time.Sleep(100 * time.Millisecond)
	var cur BandView
	alice.mustDo(200, "GET", base, nil, &cur)
	if m := member(cur, "u2"); m == nil || !m.Connected {
		t.Fatal("one tab closing took bob offline")
	}
	b2.cancel()
	a.waitSession(func(v BandView) bool { m := member(v, "u2"); return m != nil && !m.Connected })

	// A slow reader that never drains gets dropped rather than blocking others.
	e.hub.mu.Lock()
	s := e.hub.sessions[v.ID]
	stuck := &bandSub{ch: make(chan []byte, 1), done: make(chan struct{}), member: s.Members["u1"]}
	s.Members["u1"].conns[stuck] = struct{}{}
	e.hub.mu.Unlock()
	for i := 0; i < 3; i++ {
		alice.mustDo(200, "POST", base+"/state", map[string]any{"page": i}, nil)
	}
	select {
	case <-stuck.done:
	default:
		t.Fatal("stuck subscriber not dropped")
	}
	e.hub.unsubscribe(s, stuck)
	var st BandState
	a.next("state", &st) // the healthy stream still flows
}

func TestBandSweep(t *testing.T) {
	start := time.Now()
	var offset atomic.Int64 // read by server goroutines
	clock = func() time.Time { return start.Add(time.Duration(offset.Load())) }
	t.Cleanup(func() { clock = time.Now })
	advance := func(d time.Duration) { offset.Add(int64(d)) }
	e := newBandEnv(t)
	alice, bob, _, setlist := e.bandSetup()
	var v BandView
	alice.mustDo(201, "POST", "/api/band/sessions", map[string]any{"setlist_id": setlist}, &v)
	base := "/api/band/sessions/" + v.ID
	a := alice.sse(base + "/events")
	a.next("session", nil)
	b := bob.sse(base + "/events")
	b.next("session", nil)

	// The leader's phone dies: after the grace period bob takes over.
	a.cancel()
	b.waitSession(func(v BandView) bool { m := member(v, "u1"); return m != nil && !m.Connected })
	advance(time.Minute)
	e.hub.sweep()
	var cur BandView
	bob.mustDo(200, "GET", base, nil, &cur)
	if cur.Leader != "u1" {
		t.Fatal("handed over too soon")
	}
	advance(bandLeaderGrace)
	e.hub.sweep()
	b.waitSession(func(v BandView) bool { return v.Leader == "u2" })

	// Alice reconnects as a member; offline members eventually drop off.
	a2 := alice.sse(base + "/events")
	a2.next("session", nil)

	// Losing access mid-session removes you.
	var people []Person
	alice.mustDo(200, "GET", "/api/people?q=bob", nil, &people)
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/setlists/%d/shares/%d", setlist, people[0].ID), nil, nil)
	e.hub.sweep()
	var ended struct{ Reason string }
	b.next("ended", &ended)
	if ended.Reason != "access" {
		t.Fatalf("revoked: %+v", ended)
	}
	a2.waitSession(func(v BandView) bool { return v.Leader == "u1" && member(v, "u2") == nil })

	// Everyone gone for long enough: the session ends.
	a2.cancel()
	time.Sleep(50 * time.Millisecond)
	advance(bandEmptyTTL + time.Minute)
	e.hub.sweep()
	alice.mustDo(404, "GET", base, nil, nil)
	var n int
	e.store.db.QueryRow("SELECT COUNT(*) FROM band_sessions").Scan(&n)
	if n != 0 {
		t.Fatalf("ended session still saved: %d", n)
	}
}

// A restarted server picks the session up where the leader left it, and
// devices reconnecting get that state.
func TestBandSurvivesRestart(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "test.db")
	e := newBandEnvAt(t, dbPath)
	alice, bob, _, setlist := e.bandSetup()
	var v BandView
	alice.mustDo(201, "POST", "/api/band/sessions", map[string]any{"setlist_id": setlist}, &v)
	base := "/api/band/sessions/" + v.ID
	b := bob.sse(base + "/events")
	b.next("session", nil)
	alice.mustDo(200, "POST", base+"/state", map[string]any{"pos": 2, "song_id": 3, "page": 1, "pages": 3}, nil)
	b.next("state", nil)

	// Shut down: streams close, state is saved.
	e.hub.Close()
	b.waitClosed()
	e.srv.Close()
	e.store.Close()

	e2 := newBandEnvAt(t, dbPath)
	// Same cookies, new server (on a new port).
	oldURL, _ := url.Parse(e.srv.URL)
	newURL, _ := url.Parse(e2.srv.URL)
	for _, c := range []*client{alice, bob} {
		c.hc.Jar.SetCookies(newURL, c.hc.Jar.Cookies(oldURL))
		c.env = e2.testEnv
	}
	b2 := bob.sse(base + "/events")
	var snap BandView
	b2.next("session", &snap)
	if snap.State.Pos != 2 || snap.State.Page != 1 || snap.Code != v.Code || snap.Leader != "u1" {
		t.Fatalf("resumed: %+v", snap)
	}
	alice.mustDo(200, "POST", base+"/state", map[string]any{"page": 2}, nil)
	var st BandState
	b2.next("state", &st)
	if st.Page != 2 || st.Pos != 2 {
		t.Fatalf("after restart: %+v", st)
	}
}
