package main

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"
)

func ip(v int) *int       { return &v }
func sp(v string) *string { return &v }

func TestMigration14To15(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:14] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 14")
	for _, q := range []string{
		`INSERT INTO users (id, username, created_at, is_admin) VALUES (1, 'old', '2026-01-01T00:00:00Z', 1)`,
		`INSERT INTO songs (id, owner_id, title, content, created_at, updated_at) VALUES (1, 1, 'One', '[ch]G[/ch]', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
		`INSERT INTO setlists (id, owner_id, name, created_at, updated_at) VALUES (1, 1, 'Gig', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
		`INSERT INTO setlist_songs (setlist_id, song_id, position) VALUES (1, 1, 0), (1, 1, 1)`,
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
	if v < 15 || v != len(migrations) {
		t.Fatalf("version %d", v)
	}
	l, err := s.GetSetlist(1, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(l.Entries) != 2 || l.TargetSec != nil {
		t.Fatalf("after migration: %+v", l)
	}
	for _, e := range l.Entries {
		if e.Transpose != nil || e.Capo != nil || e.Notes != "" || e.SetBreak != nil || e.SongID != 1 {
			t.Fatalf("old entry should be plain: %+v", e)
		}
	}
	// The checks hold.
	if _, err := s.db.Exec("UPDATE setlist_songs SET transpose = 12"); err == nil {
		t.Fatal("transpose 12 accepted")
	}
	if _, err := s.db.Exec("UPDATE setlist_songs SET capo = -1"); err == nil {
		t.Fatal("capo -1 accepted")
	}
}

func TestSetlistEntriesAPI(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	var a, b struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/songs", map[string]any{"title": "A", "content": "[Verse]\n[ch]G[/ch] [ch]C[/ch]\nla la\n[ch]D[/ch]\nla\n[ch]G[/ch]"}, &a)
	alice.mustDo(201, "POST", "/api/songs", map[string]any{"title": "B", "content": "[ch]Am[/ch]\nhi"}, &b)
	l := alice.newSetlist("Gig")
	lp := fmt.Sprintf("/api/setlists/%d", l)

	var got Setlist
	alice.mustDo(200, "PATCH", lp, map[string]any{
		"target_sec": 2700,
		"entries": []map[string]any{
			{"song_id": a.ID, "transpose": 2, "capo": 2, "notes": "  count in slow  "},
			{"song_id": b.ID},
			{"song_id": a.ID, "set_break": "Encore"},
		},
	}, &got)
	if len(got.Songs) != 3 || len(got.Entries) != 3 || got.TargetSec == nil || *got.TargetSec != 2700 {
		t.Fatalf("patched: %+v", got)
	}
	e0 := got.Entries[0]
	if e0.SongID != a.ID || *e0.Transpose != 2 || *e0.Capo != 2 || e0.Notes != "count in slow" || e0.SetBreak != nil {
		t.Fatalf("entry 0: %+v", e0)
	}
	if got.Entries[1].Transpose != nil || got.Entries[1].Capo != nil {
		t.Fatalf("entry 1 should follow each person: %+v", got.Entries[1])
	}
	if got.Entries[2].SetBreak == nil || *got.Entries[2].SetBreak != "Encore" {
		t.Fatalf("set break: %+v", got.Entries[2])
	}
	// What the builder needs about the text.
	if fmt.Sprint(e0.Chords) != "[G C D]" || fmt.Sprint(e0.ChordCounts) != "[2 1 1]" || e0.LastChord != "G" || e0.Lines != 3 {
		t.Fatalf("analysis: %v %v %q %d", e0.Chords, e0.ChordCounts, e0.LastChord, e0.Lines)
	}

	// Reordering by song_ids alone keeps each entry's settings, the same
	// song twice included (k-th with k-th).
	alice.mustDo(200, "PATCH", lp, map[string]any{"song_ids": []int64{b.ID, a.ID, a.ID}}, &got)
	if got.Entries[0].SongID != b.ID || got.Entries[1].Transpose == nil || *got.Entries[1].Transpose != 2 ||
		got.Entries[2].SetBreak == nil || *got.Entries[2].SetBreak != "Encore" {
		t.Fatalf("after reorder: %+v", got.Entries)
	}
	// Removing a song and adding one: the new one starts plain.
	c := alice.newSong("C")
	alice.mustDo(200, "PATCH", lp, map[string]any{"song_ids": []int64{a.ID, c}}, &got)
	if len(got.Entries) != 2 || *got.Entries[0].Capo != 2 || got.Entries[1].Capo != nil {
		t.Fatalf("after add/remove: %+v", got.Entries)
	}
	// Bad values.
	for _, bad := range []map[string]any{
		{"song_id": a.ID, "transpose": 12},
		{"song_id": a.ID, "capo": 13},
		{"song_id": a.ID, "capo": -1},
		{"song_id": a.ID, "set_break": "this label is far too long for a set break heading"},
	} {
		alice.mustDo(400, "PATCH", lp, map[string]any{"entries": []any{bad}}, nil)
	}
	// Target: 0 or null clears it.
	alice.mustDo(200, "PATCH", lp, map[string]any{"target_sec": 0}, &got)
	if got.TargetSec != nil {
		t.Fatalf("target not cleared: %v", *got.TargetSec)
	}
	// The list of setlists doesn't carry entries.
	var lists []Setlist
	alice.mustDo(200, "GET", "/api/setlists", nil, &lists)
	if len(lists) != 1 || lists[0].Entries != nil {
		t.Fatalf("list: %+v", lists)
	}
}

func TestSetlistEntryPermissions(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, carolID := e.threeUsers()
	s1 := alice.newSong("One")
	l := alice.newSetlist("Gig", s1)
	lp := fmt.Sprintf("/api/setlists/%d", l)
	entry := map[string]any{"entries": []map[string]any{{"song_id": s1, "transpose": 3}}}

	// A viewer sees the set key but can't change it.
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", lp, carolID), map[string]any{"permission": "view"}, nil)
	alice.mustDo(200, "PATCH", lp, map[string]any{"entries": []map[string]any{{"song_id": s1, "transpose": 1}}}, nil)
	var got Setlist
	carol.mustDo(200, "GET", lp, nil, &got)
	if got.Access != "view" || len(got.Entries) != 1 || *got.Entries[0].Transpose != 1 {
		t.Fatalf("viewer: %+v", got)
	}
	carol.mustDo(403, "PATCH", lp, entry, nil)
	carol.mustDo(403, "PATCH", lp, map[string]any{"target_sec": 60}, nil)
	bob.mustDo(404, "PATCH", lp, entry, nil)

	// A band editor can.
	g := alice.newGroup("Hounds")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/groups/%d/members/%d", g, bobID), nil, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/groups/%d", lp, g), map[string]any{"permission": "edit"}, nil)
	bob.mustDo(200, "PATCH", lp, map[string]any{"entries": []map[string]any{{"song_id": s1, "transpose": 3, "capo": 4, "set_break": ""}}}, &got)
	if *got.Entries[0].Transpose != 3 || *got.Entries[0].Capo != 4 || got.Entries[0].SetBreak == nil {
		t.Fatalf("band editor: %+v", got.Entries)
	}
	// The setting is the set's: everyone sees it.
	alice.mustDo(200, "GET", lp, nil, &got)
	if *got.Entries[0].Capo != 4 {
		t.Fatalf("owner sees %+v", got.Entries)
	}
	// The band edit share goes view-only: no more edits.
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/groups/%d", lp, g), map[string]any{"permission": "view"}, nil)
	bob.mustDo(403, "PATCH", lp, entry, nil)
}

func TestSetlistHiddenEntriesKeepSettings(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, _, bobID, _ := e.threeUsers()
	s1 := alice.newSong("One")
	l := alice.newSetlist("Gig", s1)
	lp := fmt.Sprintf("/api/setlists/%d", l)
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", lp, bobID), map[string]any{"permission": "edit"}, nil)
	bs := bob.newSong("Bob's")
	bob.mustDo(200, "PATCH", lp, map[string]any{"entries": []map[string]any{{"song_id": s1}, {"song_id": bs, "capo": 5}}}, nil)
	// Bob loses edit: his song is hidden, alice reorders, bob gets edit back.
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", lp, bobID), map[string]any{"permission": "view"}, nil)
	var got Setlist
	alice.mustDo(200, "PATCH", lp, map[string]any{"entries": []map[string]any{{"song_id": s1, "transpose": -2}}}, &got)
	if len(got.Entries) != 1 {
		t.Fatalf("hidden shown: %+v", got.Entries)
	}
	alice.mustDo(200, "PUT", fmt.Sprintf("%s/shares/%d", lp, bobID), map[string]any{"permission": "edit"}, nil)
	alice.mustDo(200, "GET", lp, nil, &got)
	if len(got.Entries) != 2 || got.Entries[1].Capo == nil || *got.Entries[1].Capo != 5 || *got.Entries[0].Transpose != -2 {
		t.Fatalf("hidden entry lost its settings: %+v", got.Entries)
	}
}

func TestSetlistEntriesPublicAndRoundTrip(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	s1 := alice.newSong("One")
	s2 := alice.newSong("Two")
	l := alice.newSetlist("Gig")
	lp := fmt.Sprintf("/api/setlists/%d", l)
	alice.mustDo(200, "PATCH", lp, map[string]any{"target_sec": 1800, "entries": []map[string]any{
		{"song_id": s1, "transpose": -3, "capo": 1, "notes": "segue"},
		{"song_id": s2, "set_break": "Encore"},
	}}, nil)

	// A public link carries the set's keys.
	var link struct{ Token string }
	alice.mustDo(200, "POST", lp+"/link", nil, &link)
	var pub PublicItem
	e.client().mustDo(200, "GET", "/api/public/"+link.Token, nil, &pub)
	if pub.Setlist == nil || len(pub.Setlist.Entries) != 2 || *pub.Setlist.Entries[0].Transpose != -3 || *pub.Setlist.Entries[1].SetBreak != "Encore" {
		t.Fatalf("public: %+v", pub.Setlist)
	}

	// Export and import into another server.
	export := alice.exportLibrary()
	e2 := newEnv(t, AuthConfig{})
	dana := e2.client()
	dana.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "dana", "password": "dana-password"}, nil)
	if r := dana.importLibrary(export); r.SetlistsCreated != 1 {
		t.Fatalf("import: %+v", r)
	}
	var lists []Setlist
	dana.mustDo(200, "GET", "/api/setlists", nil, &lists)
	var got Setlist
	dana.mustDo(200, "GET", fmt.Sprintf("/api/setlists/%d", lists[0].ID), nil, &got)
	if len(got.Entries) != 2 || got.TargetSec == nil || *got.TargetSec != 1800 {
		t.Fatalf("imported: %+v", got)
	}
	x, y := got.Entries[0], got.Entries[1]
	if *x.Transpose != -3 || *x.Capo != 1 || x.Notes != "segue" || x.SetBreak != nil || y.Transpose != nil || y.SetBreak == nil || *y.SetBreak != "Encore" {
		t.Fatalf("imported entries: %+v %+v", x, y)
	}
}

func TestChordSummaryAndLines(t *testing.T) {
	names, counts, last := chordSummary("[ch]Em[/ch] [ch]G[/ch]\nfoo\n[ch]Em[/ch]\n[ch]D[/ch]", "ug")
	if fmt.Sprint(names, counts) != "[Em G D] [2 1 1]" || last != "D" {
		t.Fatalf("%v %v %q", names, counts, last)
	}
	// Plain text chord lines count too.
	if n := musicalLines("[Intro]\nG  D\n\n[Verse]\nG       C\nHello there\nJust words\ne|---0---|\nB|---1---|\nG|---0---|\nD|---2---|", "text"); n != 4 {
		t.Fatalf("lines = %d", n)
	}
	// Many chords: the most played are kept, in order.
	content := ""
	for i := 0; i < 60; i++ {
		content += fmt.Sprintf("[ch]C%d[/ch]\n", i%13+1)
	}
	for i := 0; i < 60; i++ {
		content += fmt.Sprintf("[ch]G/%c[/ch] [ch]Am%d[/ch]\n", "ABCDEFG"[i%7], i)
	}
	names, counts, _ = chordSummary(content, "ug")
	if len(names) != maxEntryChords || counts[0] < 2 {
		t.Fatalf("trimmed: %d %v", len(names), counts)
	}
}
