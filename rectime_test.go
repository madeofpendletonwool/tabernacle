package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestDeviceTime(t *testing.T) {
	n := time.Date(2027, 2, 8, 20, 0, 0, 0, time.UTC)
	clock = func() time.Time { return n }
	t.Cleanup(func() { clock = time.Now })
	at := func(d time.Duration) string { return n.Add(d).Format(time.RFC3339) }
	for _, c := range []struct{ name, at, sent, want string }{
		{"weeks ago, offline", at(-20 * 24 * time.Hour), at(0), at(-20 * 24 * time.Hour)},
		{"no word on when it was sent", at(-time.Hour), "", at(-time.Hour)},
		{"another zone, with fractions", "2027-01-30T22:15:00.25-05:00", at(0), "2027-01-31T03:15:00Z"},
		{"a few minutes off is left alone", at(-time.Hour), at(-5 * time.Minute), at(-time.Hour)},
		{"a clock a day slow", at(-25 * time.Hour), at(-24 * time.Hour), at(-time.Hour)},
		{"a clock a year fast", at(365*24*time.Hour - time.Hour), at(365 * 24 * time.Hour), at(-time.Hour)},
		{"a clock that was never set", "1970-01-01T00:10:00Z", "1970-01-01T01:10:00Z", at(-time.Hour)},
		{"the future is now", at(3 * time.Minute), at(0), at(0)},
		{"the future, with nothing to go by", at(40 * 24 * time.Hour), "", at(0)},
		{"before there was an app", "1999-12-31T10:00:00Z", at(0), ""},
		{"nothing", "", at(0), ""},
		{"nonsense", "yesterday", at(0), ""},
	} {
		if got := deviceTime(c.at, c.sent); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// Played in January without a connection, sent in February.
func TestRecordingTimeIsKept(t *testing.T) {
	n := time.Date(2027, 2, 8, 20, 0, 0, 0, time.UTC)
	clock = func() time.Time { return n }
	t.Cleanup(func() { clock = time.Now })
	const played, sent = "2027-01-20T19:30:00Z", "2027-02-08T20:00:00Z"
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	d := alice.newDraft("Offline")
	path := fmt.Sprintf("/api/drafts/%d/takes", d.ID)

	send := func(c *client, uid string, seed byte, extra map[string]any) {
		t.Helper()
		data := fakeFlac(1, seed, 5000)
		m := takeMeta(uid, data)
		m["recorded_at"], m["sent_at"] = played, sent
		for k, v := range extra {
			m[k] = v
		}
		var u TakeUpload
		c.mustDo(200, "POST", path, m, &u)
		if code, out := c.putChunk(u.ID, 0, data); code != 200 {
			t.Fatalf("%s: %d %v", uid, code, out)
		}
	}
	send(alice, "take0001", 1, nil)
	alice.addTake(d.ID, "take0002", fakeFlac(1, 2, 5000)) // an older app: no word on when

	code, clip := alice.uploadClip(map[string]string{"song_id": fmt.Sprint(d.ID), "recorded_at": played, "sent_at": sent}, fakeWebM)
	if code/100 != 2 || clip.RecordedAt != played {
		t.Fatalf("memo: %d %+v", code, clip)
	}
	alice.mustDo(201, "POST", path+"/clip", map[string]any{"clip_id": clip.ID, "uid": "take0003"}, nil)

	bobID := e.userID("bob")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, bobID), map[string]string{"permission": "suggest"}, nil)
	send(bob, "take0004", 4, map[string]any{"part": map[string]any{"note": "low end", "track": json.RawMessage(
		`{"id":"t1","name":"","kind":"bass","vol":1,"pan":0,"regions":[` + regionJSON("r1", "take0004") + `]}`)}})

	times := func(song int64) map[string]string {
		t.Helper()
		out := map[string]string{}
		rows, err := e.store.db.Query("SELECT uid, COALESCE(recorded_at, '') FROM draft_takes WHERE song_id = ?", song)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		for rows.Next() {
			var u, at string
			rows.Scan(&u, &at)
			out[u] = at
		}
		return out
	}
	got := times(d.ID)
	for uid, want := range map[string]string{"take0001": played, "take0002": "", "take0003": played, "take0004": played} {
		if at, ok := got[uid]; !ok || at != want {
			t.Errorf("%s: %q (there: %v), want %q", uid, at, ok, want)
		}
	}
	var full Draft
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &full)
	i := slices.IndexFunc(full.Takes, func(x Take) bool { return x.UID == "take0001" })
	if i < 0 || full.Takes[i].RecordedAt != played || full.Takes[i].CreatedAt != sent {
		t.Fatalf("as the app gets it: %+v", full.Takes)
	}

	// The album's facts: played in January, here since February.
	alice.saveStructure(200, d.ID, trackStructure(regionJSON("r1", "take0001")))
	var nb Notebook
	alice.mustDo(200, "GET", "/api/drafts", nil, &nb)
	f := nb.Drafts[0].Facts
	if !slices.Equal(f.Takes, []string{played}) || f.Last != sent {
		t.Fatalf("facts: takes %v, last %q", f.Takes, f.Last)
	}

	var copied struct {
		ID int64 `json:"id"`
	}
	bob.mustDo(201, "POST", fmt.Sprintf("/api/songs/%d/copy", d.ID), nil, &copied)
	if at := times(copied.ID)["take0001"]; at != played {
		t.Fatalf("a copy says %q", at)
	}
}

// "This song doesn't need it", there and back.
func TestTrackNotNeeded(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	d := alice.newDraft("Two guitars")
	st := trackStructure()
	no := strings.Replace(st, `"regions":[]`, `"unused":true,"regions":[]`, 1)
	unused := func() (bool, string) {
		t.Helper()
		var full Draft
		alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &full)
		var nb Notebook
		alice.mustDo(200, "GET", "/api/drafts", nil, &nb)
		if full.Structure.Tracks[0].Unused != nb.Drafts[0].Facts.Tracks[0].Unused {
			t.Fatal("the song and its facts disagree")
		}
		raw, _ := json.Marshal(full.Structure.Tracks[0])
		return full.Structure.Tracks[0].Unused, string(raw)
	}
	alice.saveStructure(200, d.ID, no)
	if u, _ := unused(); !u {
		t.Fatal("not kept")
	}
	alice.saveStructure(200, d.ID, st)
	if u, raw := unused(); u || strings.Contains(raw, "unused") {
		t.Fatalf("not taken back: %s", raw)
	}
	alice.saveStructure(400, d.ID, strings.Replace(st, `"regions":[]`, `"unused":"yes","regions":[]`, 1))
	// With something to hear on it, it's needed, whatever it says.
	alice.addTake(d.ID, "take0001", fakeFlac(1, 1, 5000))
	alice.saveStructure(200, d.ID, strings.Replace(trackStructure(regionJSON("r1", "take0001")), `"regions"`, `"unused":true,"regions"`, 1))
	var nb Notebook
	alice.mustDo(200, "GET", "/api/drafts", nil, &nb)
	if nb.Drafts[0].Facts.Tracks[0].Unused {
		t.Fatal("a track with a take counts as not needed")
	}
}

// Migration 24: what's there has no recording time, and says so.
func TestMigration23To24(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	for i, m := range migrations[:23] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
		if f := migrationsGo[i]; f != nil {
			tx, _ := db.Begin()
			if err := f(tx); err != nil {
				t.Fatal(err)
			}
			tx.Commit()
		}
	}
	for _, q := range []string{
		"PRAGMA user_version = 23",
		`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`,
		`INSERT INTO songs (id, owner_id, title, artist, content, draft, created_at, updated_at) VALUES (1, 1, 'Idea', '', '', 1, 'x', 'x')`,
		`INSERT INTO song_drafts (song_id, structure, created_at, updated_at) VALUES (1, '` + trackStructure(regionJSON("r1", "take0001")) + `', 'x', 'x')`,
		`INSERT INTO draft_takes (uid, song_id, owner_id, by_id, kind, name, sha256, mime, size, created_at) VALUES ('take0001', 1, 1, 1, 'take', 'Vox', '` + strings.Repeat("a", 64) + `', 'audio/flac', 9, '2027-01-03T10:00:00Z')`,
		`INSERT INTO draft_clips (owner_id, song_id, name, sha256, mime, size, created_at) VALUES (1, 1, 'Memo', '` + strings.Repeat("b", 64) + `', 'audio/webm', 9, '2027-01-03T10:00:00Z')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(q, err)
		}
	}
	db.Close()
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	d, err := s.GetDraft(1, 1)
	if err != nil || len(d.Takes) != 1 || d.Takes[0].RecordedAt != "" || d.Takes[0].CreatedAt != "2027-01-03T10:00:00Z" || len(d.Clips) != 1 || d.Clips[0].RecordedAt != "" {
		t.Fatalf("%v %+v", err, d)
	}
	nb, err := s.Notebook(1)
	if err != nil || !slices.Equal(nb.Drafts[0].Facts.Takes, []string{"2027-01-03T10:00:00Z"}) {
		t.Fatalf("an old take's date is when it came: %v %+v", err, nb)
	}
}
