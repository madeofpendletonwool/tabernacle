package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func (c *client) work() Work {
	c.env.t.Helper()
	var w Work
	c.mustDo(200, "GET", "/api/work", nil, &w)
	return w
}

func session(at time.Time, minutes int, steps ...map[string]any) map[string]any {
	f := func(t time.Time) string { return t.UTC().Format(time.RFC3339) }
	return map[string]any{"started_at": f(at), "ended_at": f(at.Add(time.Duration(minutes) * time.Minute)), "minutes": minutes, "quiet": true, "steps": steps, "sent_at": f(clock())}
}

func TestWorkSessions(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	one, two := alice.newDraft("One"), alice.newDraft("Two")
	at := clock().Add(-time.Hour)
	put := func(want int, uid string, body map[string]any) {
		t.Helper()
		alice.mustDo(want, "PUT", "/api/work/sessions/"+uid, body, nil)
	}
	words := map[string]any{"song_id": one.ID, "kind": "words", "seconds": 600, "units": 1}
	put(204, "aaaaaaaa1", session(at, 25, words, map[string]any{"kind": "noodle", "seconds": 300}))
	// Sent again (no answer the first time), with more in it: still one.
	put(204, "aaaaaaaa1", session(at, 25, words, map[string]any{"song_id": two.ID, "kind": "take", "seconds": 99999999, "units": -4}))
	// A song that isn't there is left out, the rest kept.
	put(204, "aaaaaaaa2", session(at.Add(30*time.Minute), 10, map[string]any{"song_id": 9999, "kind": "chords", "seconds": 60}))
	for uid, bad := range map[string]map[string]any{
		"short":     session(at, 25),
		"aaaaaaaa3": session(at, 0),
		"aaaaaaaa4": session(at, 25, map[string]any{"kind": "Do anything"}),
		"aaaaaaaa5": {"minutes": 25},
	} {
		put(400, uid, bad)
	}
	w := alice.work()
	if len(w.Sessions) != 2 || w.Sessions[0].UID != "aaaaaaaa2" || w.Sessions[0].Steps[0].SongID != nil || !w.Sessions[1].Quiet {
		t.Fatalf("%+v", w)
	}
	if s := w.Sessions[1].Steps; len(s) != 2 || *s[0].SongID != one.ID || s[0].Units != 1 || s[1].Seconds != 24*3600 || s[1].Units != 0 {
		t.Fatalf("%+v", s)
	}
	// Somebody else's are nobody's business, and the same id is another session.
	if w := bob.work(); len(w.Sessions)+len(w.Notes) != 0 {
		t.Fatalf("bob sees %+v", w)
	}
	bob.mustDo(204, "PUT", "/api/work/sessions/aaaaaaaa1", session(at, 5), nil)
	if len(alice.work().Sessions[1].Steps) != 2 {
		t.Fatal("bob wrote over alice's")
	}
	if s := e.client().do("GET", "/api/work", nil, nil); s != 401 {
		t.Fatal(s)
	}
	// A deleted song leaves the time spent on it.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", one.ID), nil, nil)
	if s := alice.work().Sessions[1].Steps[0]; s.SongID != nil || s.Seconds != 600 {
		t.Fatalf("%+v", s)
	}
	// Only so many are kept.
	for i := range 3 {
		tick(time.Minute)
		if err := e.store.PutWork(e.userID("bob"), WorkSession{UID: fmt.Sprintf("bbbbbbbb%d", i), StartedAt: now(), EndedAt: now(), Minutes: 5}); err != nil {
			t.Fatal(err)
		}
	}
	if w, err := e.store.Work(e.userID("bob"), 2); err != nil || len(w.Sessions) != 2 || w.Sessions[0].UID != "bbbbbbbb2" {
		t.Fatal(w, err)
	}
}

func TestSelfNotes(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	d := alice.newDraft("One")
	path := fmt.Sprintf("/api/work/notes/%d", d.ID)
	note := func(c *client, want int, text string, at time.Time) {
		t.Helper()
		c.mustDo(want, "PUT", path, map[string]any{"text": text, "at": at.UTC().Format(time.RFC3339), "sent_at": now()}, nil)
	}
	t0 := clock()
	tick(time.Hour)
	note(alice, 204, "  try the bridge \n in 6/8 ", t0.Add(time.Minute))
	// An older one that was waiting on another device doesn't win.
	note(alice, 204, "older", t0)
	if n := alice.work().Notes; len(n) != 1 || n[0].Text != "try the bridge in 6/8" || n[0].SongID != d.ID {
		t.Fatalf("%+v", n)
	}
	note(alice, 400, strings.Repeat("x", 301), clock())
	note(bob, 404, "not mine to see", clock())

	// On a shared song each has their own, and nobody sees the other's.
	share := fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, e.userID("bob"))
	alice.mustDo(200, "PUT", share, map[string]any{"permission": "edit"}, nil)
	note(bob, 204, "bob's own", clock())
	if a, b := alice.work().Notes, bob.work().Notes; a[0].Text != "try the bridge in 6/8" || len(b) != 1 || b[0].Text != "bob's own" {
		t.Fatalf("%+v %+v", a, b)
	}
	var raw any
	bob.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &raw)
	if strings.Contains(fmt.Sprint(raw), "try the bridge") {
		t.Fatal("alice's note is in the draft")
	}
	// Taken back: bob's note about it doesn't show it's there.
	alice.mustDo(204, "DELETE", share, nil, nil)
	if n := bob.work().Notes; len(n) != 0 {
		t.Fatalf("%+v", n)
	}

	// Dealt with: gone, also for one sent late.
	note(alice, 204, "", clock())
	note(alice, 204, "late", t0.Add(2*time.Minute))
	if n := alice.work().Notes; len(n) != 0 {
		t.Fatalf("%+v", n)
	}
}

func TestWorkExportRoundTrip(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	d := alice.newDraft("One")
	at := clock()
	tick(time.Hour)
	alice.mustDo(204, "PUT", "/api/work/sessions/aaaaaaaa1", session(at, 25, map[string]any{"song_id": d.ID, "kind": "take", "seconds": 700, "units": 2}), nil)
	alice.mustDo(204, "PUT", fmt.Sprintf("/api/work/notes/%d", d.ID), map[string]any{"text": "capo 2", "at": now()}, nil)
	zipped := alice.exportLibrary()
	for range 2 {
		if res := bob.importLibrary(zipped); len(res.Skipped) != 0 {
			t.Fatalf("%+v", res)
		}
	}
	a, b := alice.work(), bob.work()
	if len(b.Sessions) != 1 || len(b.Notes) != 1 || b.Notes[0].Text != "capo 2" || b.Sessions[0].Steps[0].Units != 2 || b.Sessions[0].StartedAt != a.Sessions[0].StartedAt {
		t.Fatalf("%+v", b)
	}
	if id := b.Sessions[0].Steps[0].SongID; id == nil || *id == d.ID || *id != b.Notes[0].SongID {
		t.Fatalf("the step's song: %+v", b)
	}
}

func TestWorkBackupRestore(t *testing.T) {
	e, _ := newBackupEnv(t, nil)
	alice, _ := e.adminAndUser()
	d := alice.newDraft("One")
	note := func(text string) {
		alice.mustDo(204, "PUT", fmt.Sprintf("/api/work/notes/%d", d.ID), map[string]any{"text": text}, nil)
	}
	note("before")
	var snap BackupInfo
	alice.mustDo(201, "POST", "/api/backups", nil, &snap)
	note("")
	alice.mustDo(200, "POST", "/api/backups/"+snap.Name+"/restore", map[string]string{"confirm": snap.Name}, nil)
	if n := alice.work().Notes; len(n) != 1 || n[0].Text != "before" {
		t.Fatalf("%+v", n)
	}
}
