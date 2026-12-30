package main

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"
)

func TestMigration9To10(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:9] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 9")
	db.Exec(`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`)
	if _, err := db.Exec(`INSERT INTO songs (id, owner_id, title, content, created_at, updated_at) VALUES (1, 1, 'Old', '[ch]C[/ch]', 'x', 'x')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO user_song_prefs (user_id, song_id, transpose) VALUES (1, 1, 3)`); err != nil {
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
	if v < 10 || v != len(migrations) {
		t.Fatalf("version %d", v)
	}
	s, err := store.GetSong(1, 1)
	if err != nil {
		t.Fatal(err)
	}
	if s.Transpose != 3 || s.Simplify != "" || s.ViewMode != "" {
		t.Fatalf("migrated prefs: %+v", s)
	}
	off, chart := "easiest", "chart"
	if err := store.PatchSong(1, 1, SongPatch{Simplify: &off, ViewMode: &chart}); err != nil {
		t.Fatal(err)
	}
	if s, _ = store.GetSong(1, 1); s.Simplify != "easiest" || s.ViewMode != "chart" || s.Transpose != 3 {
		t.Fatalf("patched: %+v", s)
	}
}

func TestViewPrefsAPI(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	var s Song
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "Jazz", "content": "[ch]Cmaj7[/ch] [ch]Dm9[/ch]"}, &s)
	if s.Simplify != "" || s.ViewMode != "" {
		t.Fatalf("new song prefs: %+v", s)
	}
	path := fmt.Sprintf("/api/songs/%d", s.ID)
	alice.mustDo(400, "PATCH", path, map[string]any{"simplify": "hard"}, nil)
	alice.mustDo(400, "PATCH", path, map[string]any{"view_mode": "tabs"}, nil)
	alice.mustDo(200, "PATCH", path, map[string]any{"simplify": "easy", "view_mode": "chords"}, &s)
	if s.Simplify != "easy" || s.ViewMode != "chords" {
		t.Fatalf("patched: %+v", s)
	}
	// Other fields don't disturb them.
	alice.mustDo(200, "PATCH", path, map[string]any{"transpose": 2}, &s)
	alice.mustDo(200, "GET", path, nil, &s)
	if s.Simplify != "easy" || s.ViewMode != "chords" || s.Transpose != 2 {
		t.Fatalf("round trip: %+v", s)
	}

	// Personal: a friend with view access keeps their own.
	var bobID int64
	e.store.db.QueryRow("SELECT id FROM users WHERE username = 'bob'").Scan(&bobID)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", s.ID, bobID), map[string]any{"permission": "view"}, nil)
	bob.mustDo(200, "GET", path, nil, &s)
	if s.Simplify != "" || s.ViewMode != "" {
		t.Fatalf("alice's prefs leaked to bob: %+v", s)
	}
	bob.mustDo(200, "PATCH", path, map[string]any{"simplify": "easiest", "view_mode": "chart"}, &s)
	if s.Simplify != "easiest" || s.ViewMode != "chart" {
		t.Fatalf("bob: %+v", s)
	}
	alice.mustDo(200, "GET", path, nil, &s)
	if s.Simplify != "easy" || s.ViewMode != "chords" {
		t.Fatalf("bob's prefs leaked to alice: %+v", s)
	}
	// Back to "my default".
	alice.mustDo(200, "PATCH", path, map[string]any{"simplify": "", "view_mode": ""}, &s)
	if s.Simplify != "" || s.ViewMode != "" {
		t.Fatalf("reset: %+v", s)
	}

	// A copy keeps the copier's settings.
	var c struct {
		ID int64 `json:"id"`
	}
	bob.mustDo(201, "POST", path+"/copy", nil, &c)
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", c.ID), nil, &s)
	if c.ID == 0 || s.Simplify != "easiest" || s.ViewMode != "chart" {
		t.Fatalf("copy %d: %+v", c.ID, s)
	}
}

func TestViewPrefsTidy(t *testing.T) {
	p := libPrefs{Simplify: "easy", ViewMode: "chart"}
	if out := p.tidy(); out.Simplify != "easy" || out.ViewMode != "chart" {
		t.Fatalf("kept: %+v", out)
	}
	p = libPrefs{Simplify: "wild", ViewMode: "x"}
	if out := p.tidy(); out.Simplify != "" || out.ViewMode != "" {
		t.Fatalf("dropped: %+v", out)
	}
}
