package main

import (
	"fmt"
	"sort"
	"testing"
)

func (c *client) importUG(title, artist, typ string, ugSong int64, ugID int64) int64 {
	c.env.t.Helper()
	var r struct{ ID int64 }
	c.mustDo(201, "POST", "/api/songs", map[string]any{
		"title": title, "artist": artist, "type": typ, "content": "[ch]G[/ch]",
		"ug_song_id": ugSong, "ug_id": ugID,
		"source_url": fmt.Sprintf("https://tabs.ultimate-guitar.com/tab/x/y-%d", ugID),
	}, &r)
	return r.ID
}

func versionIDs(c *client, id int64) []int64 {
	c.env.t.Helper()
	var list []Song
	c.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/versions", id), nil, &list)
	ids := []int64{}
	for _, s := range list {
		ids = append(ids, s.ID)
	}
	sort.Slice(ids, func(a, b int) bool { return ids[a] < ids[b] })
	return ids
}

func sameIDs(a, b []int64) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestSongVersionsGroupingAndAccess(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, _ := e.threeUsers()

	// Alice: chords, tab and bass of one UG song, plus a hand-written
	// ukulele version (no UG id) with the same title and artist, and an
	// unrelated song by the same artist.
	chords := alice.importUG("Come Together", "The Beatles", "Chords", 500, 1)
	tab := alice.importUG("Come Together", "The Beatles", "Tabs", 500, 2)
	bass := alice.importUG("Come Together (ver 2)", "The Beatles", "Bass Tabs", 500, 3)
	var uke struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "Come together", "artist": "the beatles", "type": "Ukulele", "content": "[ch]C[/ch]"}, &uke)
	other := alice.importUG("Something", "The Beatles", "Chords", 501, 4)

	want := []int64{chords, tab, bass, uke.ID}
	if got := versionIDs(alice, chords); !sameIDs(got, want) {
		t.Fatalf("versions of chords: got %v, want %v", got, want)
	}
	if got := versionIDs(alice, uke.ID); !sameIDs(got, want) {
		t.Fatalf("versions of uke: got %v, want %v", got, want)
	}
	if got := versionIDs(alice, other); !sameIDs(got, []int64{other}) {
		t.Fatalf("unrelated song: got %v", got)
	}

	// Bob owns a drum version of the same UG song: private, so it never
	// shows up for Alice, and Alice's versions never show up for Bob.
	drums := bob.importUG("Come Together", "The Beatles", "Drum Tabs", 500, 9)
	if got := versionIDs(alice, chords); !sameIDs(got, want) {
		t.Fatalf("bob's private drums leaked to alice: %v", got)
	}
	if got := versionIDs(bob, drums); !sameIDs(got, []int64{drums}) {
		t.Fatalf("alice's private versions leaked to bob: %v", got)
	}
	// Nobody can probe a song they can't see.
	bob.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d/versions", chords), nil, nil)
	carol.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d/versions", drums), nil, nil)

	// Sharing one song with Bob shows him only that one among Alice's.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", tab, bobID), map[string]any{"permission": "view"}, nil)
	if got := versionIDs(bob, drums); !sameIDs(got, []int64{tab, drums}) {
		t.Fatalf("bob after a share: %v", got)
	}
	if got := versionIDs(bob, tab); !sameIDs(got, []int64{tab, drums}) {
		t.Fatalf("bob from the shared song: %v", got)
	}

	// A band: Bob shares his library with it, Alice is a member, so she
	// now sees his drums; Carol (not in the band) still sees nothing.
	g := alice.newGroup("Hounds")
	gp := fmt.Sprintf("/api/groups/%d", g)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)
	bob.mustDo(200, "PATCH", gp+"/me", map[string]any{"share_library": true}, nil)
	if got := versionIDs(alice, chords); !sameIDs(got, append(append([]int64{}, want...), drums)) {
		t.Fatalf("alice through the band: %v", got)
	}
	carol.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d/versions", drums), nil, nil)

	// Bob leaves the band: gone again.
	bob.mustDo(204, "DELETE", fmt.Sprintf("%s/members/%d", gp, bobID), nil, nil)
	if got := versionIDs(alice, chords); !sameIDs(got, want) {
		t.Fatalf("after bob left: %v", got)
	}
}

func TestBassInstrumentPref(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	id := alice.newSong("Low end")
	var s Song
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", id), map[string]any{"instrument": "bass"}, &s)
	if s.Instrument == nil || *s.Instrument != "bass" {
		t.Fatalf("instrument: %+v", s.Instrument)
	}
	alice.mustDo(400, "PATCH", fmt.Sprintf("/api/songs/%d", id), map[string]any{"instrument": "kazoo"}, nil)
}
