package main

import (
	"bytes"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeFlac: a STREAMINFO header (48 kHz, 24-bit mono) and some bytes.
func fakeFlac(seconds int, seed byte, size int) []byte {
	b := make([]byte, 42, max(42, size))
	copy(b, "fLaC")
	b[4], b[7] = 0x80, 34
	binary.BigEndian.PutUint64(b[18:], uint64(48000)<<44|uint64(0)<<41|uint64(23)<<36|uint64(48000*seconds))
	for i := 42; i < size; i++ {
		b = append(b, byte(i*7)^seed^byte(i>>8))
	}
	return b
}

func takeMeta(uid string, data []byte) map[string]any {
	return map[string]any{"uid": uid, "name": "Vox 1", "size": len(data), "sha256": sha256Hex(data), "peaks": []byte{1, 2, 3},
		"rec": map[string]any{"track": "t1", "item": "a", "bar": 1, "at": 0.25, "dur": 2, "latency_ms": 31.5, "latency": "measured", "tempo": [][2]float64{{0, 120}}}}
}

func (c *client) putChunk(id, offset int64, data []byte) (int, map[string]any) {
	c.env.t.Helper()
	req, _ := http.NewRequest("PUT", fmt.Sprintf("%s/api/takes/uploads/%d?offset=%d", c.env.srv.URL, id, offset), bytes.NewReader(data))
	req.Header.Set("X-Requested-With", "fetch")
	res, err := c.hc.Do(req)
	if err != nil {
		c.env.t.Fatal(err)
	}
	defer res.Body.Close()
	out := map[string]any{}
	json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

func (c *client) addTake(draft int64, uid string, data []byte) Take {
	c.env.t.Helper()
	var u TakeUpload
	c.mustDo(200, "POST", fmt.Sprintf("/api/drafts/%d/takes", draft), takeMeta(uid, data), &u)
	if u.Take != nil {
		return *u.Take
	}
	for at := int(u.Offset); at < len(data); at += 1 << 20 {
		code, out := c.putChunk(u.ID, int64(at), data[at:min(len(data), at+1<<20)])
		if code != 200 {
			c.env.t.Fatalf("chunk at %d: %d %v", at, code, out)
		}
	}
	c.mustDo(200, "POST", fmt.Sprintf("/api/drafts/%d/takes", draft), takeMeta(uid, data), &u)
	if u.Take == nil {
		c.env.t.Fatal("no take after the last chunk")
	}
	return *u.Take
}

func trackStructure(regions ...string) string {
	return `{"v":2,"sections":[{"id":"a","name":"","kind":"verse","repeat":1,"chords":[["G"],["C"],["D"],["G"]],"lyrics":[]}],
		"tracks":[{"id":"t1","name":" Lead   vox ","kind":"vocal","vol":0.9,"pan":0,"fx":{"reverb":{"on":true,"kind":"hall","mix":0.2}},"regions":[` + strings.Join(regions, ",") + `]}],
		"mix":{"vol":1,"limiter":true}}`
}

func regionJSON(id, take string) string {
	return `{"id":"` + id + `","item":"a","bar":1,"tick":0,"dur":2,"takes":[{"take":"` + take + `","at":0.25}],"pick":0}`
}

func (c *client) saveStructure(want int, draft int64, st string) {
	c.env.t.Helper()
	var cur Draft
	c.do("GET", fmt.Sprintf("/api/drafts/%d", draft), nil, &cur)
	c.mustDo(want, "PUT", fmt.Sprintf("/api/drafts/%d", draft), map[string]any{"base_rev": cur.Rev, "structure": json.RawMessage(st)}, nil)
}

func TestMigration20To21(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	for i, m := range migrations[:20] {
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
		"PRAGMA user_version = 20",
		`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`,
		`INSERT INTO songs (id, owner_id, title, artist, content, draft, created_at, updated_at) VALUES (5, 1, 'Idea', '', '', 1, 'x', 'x')`,
		`INSERT INTO song_drafts (song_id, structure, created_at, updated_at) VALUES (5, '{"v":2,"sections":[]}', 'x', 'x')`,
		`INSERT INTO draft_clips (owner_id, song_id, sha256, mime, size, created_at) VALUES (1, 5, '` + strings.Repeat("a", 64) + `', 'audio/webm', 9, 'x')`,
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
	var v, clips int
	s.db.QueryRow("PRAGMA user_version").Scan(&v)
	s.db.QueryRow("SELECT COUNT(*) FROM draft_clips").Scan(&clips)
	if v < 21 || v != len(migrations) || clips != 1 {
		t.Fatalf("version %d, %d clips", v, clips)
	}
	d, err := s.GetDraft(1, 5)
	if err != nil || d.Takes == nil || len(d.Takes) != 0 || d.Mix != nil {
		t.Fatalf("an old draft: %+v %v", d, err)
	}
	// Deleting a song queues its takes' files.
	if _, err := s.db.Exec(`INSERT INTO draft_takes (uid, song_id, owner_id, sha256, mime, size, created_at) VALUES ('abcdefgh', 5, 1, 'bb', 'audio/flac', 3, 'x')`); err != nil {
		t.Fatal(err)
	}
	s.db.Exec("DELETE FROM songs WHERE id = 5")
	var gc int
	s.db.QueryRow("SELECT COUNT(*) FROM file_gc WHERE sha256 = 'bb'").Scan(&gc)
	if gc != 1 {
		t.Fatal("the take's file isn't queued for collection")
	}
}

func TestTrackValidation(t *testing.T) {
	st, err := parseDraftStructure([]byte(trackStructure(regionJSON("r1", "take0001"))))
	if err != nil {
		t.Fatal(err)
	}
	if st.Tracks[0].Name != "Lead vox" || len(st.Tracks[0].Regions) != 1 || !st.takeRefs()["take0001"] {
		t.Fatalf("tidied: %+v", st.Tracks)
	}
	// The song's text doesn't change with its tracks.
	plain := st
	plain.Tracks = nil
	if draftContent(&st) != draftContent(&plain) {
		t.Fatal("tracks changed the song's text")
	}
	// A region whose section isn't played any more is kept.
	if _, err := parseDraftStructure([]byte(strings.Replace(trackStructure(regionJSON("r1", "take0001")), `"item":"a"`, `"item":"gone"`, 1))); err != nil {
		t.Fatalf("parked region: %v", err)
	}
	many := func(n int, f func(i int) string) string {
		var p []string
		for i := range n {
			p = append(p, f(i))
		}
		return strings.Join(p, ",")
	}
	track := func(i int, regions string) string {
		return fmt.Sprintf(`{"id":"t%d","name":"","kind":"bass","vol":1,"pan":0,"regions":[%s]}`, i, regions)
	}
	tracks := func(s string) string { return `{"v":2,"sections":[],"tracks":[` + s + `]}` }
	if _, err := parseDraftStructure([]byte(tracks(many(8, func(i int) string { return track(i, "") })))); err != nil {
		t.Fatalf("8 tracks: %v", err)
	}
	r := regionJSON("r1", "take0001")
	bad := map[string]string{
		"nine tracks":          tracks(many(9, func(i int) string { return track(i, "") })),
		"track id twice":       tracks(track(1, "") + "," + track(1, "")),
		"region id twice":      tracks(track(1, r) + "," + track(2, r)),
		"too many regions":     tracks(track(1, many(maxTrackRegions+1, func(i int) string { return regionJSON(fmt.Sprintf("r%d", i), "take0001") }))),
		"too many takes":       tracks(track(1, strings.Replace(r, `{"take":"take0001","at":0.25}`, many(maxRegionTakes+1, func(int) string { return `{"take":"take0001","at":0}` }), 1))),
		"pick past the end":    tracks(track(1, strings.Replace(r, `"pick":0`, `"pick":1`, 1))),
		"no takes":             tracks(track(1, strings.Replace(r, `{"take":"take0001","at":0.25}`, ``, 1))),
		"take id":              tracks(track(1, strings.Replace(r, `take0001`, `../../etc`, 1))),
		"length":               tracks(track(1, strings.Replace(r, `"dur":2`, `"dur":0`, 1))),
		"negative bar":         tracks(track(1, strings.Replace(r, `"bar":1`, `"bar":-1`, 1))),
		"unknown region field": tracks(track(1, strings.Replace(r, `"bar":1`, `"bar":1,"speed":2`, 1))),
		"kind":                 tracks(strings.Replace(track(1, ""), "bass", "kazoo", 1)),
		"volume":               tracks(strings.Replace(track(1, ""), `"vol":1`, `"vol":3`, 1)),
		"pan":                  tracks(strings.Replace(track(1, ""), `"pan":0`, `"pan":-2`, 1)),
		"amp":                  tracks(strings.Replace(track(1, ""), `"pan":0`, `"pan":0,"fx":{"amp":{"on":true,"model":"plexi"}}`, 1)),
		"comp":                 tracks(strings.Replace(track(1, ""), `"pan":0`, `"pan":0,"fx":{"comp":{"on":true,"thresh":5,"ratio":2,"makeup":0}}`, 1)),
		"colour":               tracks(strings.Replace(track(1, ""), `"pan":0`, `"pan":0,"color":"red;x"`, 1)),
		"master":               `{"v":2,"sections":[],"mix":{"vol":9,"limiter":true}}`,
	}
	for name, s := range bad {
		if _, err := parseDraftStructure([]byte(s)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestTakeUploadResumes(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	d := alice.newDraft("Recorded")
	data := fakeFlac(4, 1, 2_500_000)
	path := fmt.Sprintf("/api/drafts/%d/takes", d.ID)
	var u TakeUpload
	alice.mustDo(200, "POST", path, takeMeta("take0001", data), &u)
	if u.Offset != 0 || u.ID == 0 || u.Take != nil {
		t.Fatalf("begin: %+v", u)
	}
	if code, _ := alice.putChunk(u.ID, 0, data[:1_000_000]); code != 200 {
		t.Fatal(code)
	}
	// The room it needs is kept, all of it.
	var use ClipUsage
	alice.mustDo(200, "GET", "/api/clips/usage", nil, &use)
	if use.Bytes != int64(len(data)) {
		t.Fatalf("usage while uploading: %d", use.Bytes)
	}
	// The same chunk again (its answer was lost): told where to go on.
	code, out := alice.putChunk(u.ID, 0, data[:1_000_000])
	if code != 409 || out["offset"] != float64(1_000_000) {
		t.Fatalf("repeated chunk: %d %v", code, out)
	}
	// Nobody else's to continue.
	if code, _ := bob.putChunk(u.ID, 1_000_000, data[1_000_000:]); code != 404 {
		t.Fatalf("bob continues it: %d", code)
	}
	// After a restart it goes on where it was.
	alice.mustDo(200, "POST", path, takeMeta("take0001", data), &u)
	if u.Offset != 1_000_000 {
		t.Fatalf("resume at %d", u.Offset)
	}
	if code, _ := alice.putChunk(u.ID, 1_000_000, append(bytes.Clone(data[1_000_000:]), 1)); code != 400 {
		t.Fatalf("more than it said: %d", code)
	}
	code, out = alice.putChunk(u.ID, 1_000_000, data[1_000_000:])
	if code != 200 || out["take"] == nil {
		t.Fatalf("last chunk: %d %v", code, out)
	}
	alice.mustDo(200, "POST", path, takeMeta("take0001", data), &u) // and once more: the take
	tk := u.Take
	if tk == nil || tk.DurationMs != 4000 || tk.SampleRate != 48000 || tk.Bits != 24 || tk.Channels != 1 || tk.Mime != "audio/flac" ||
		tk.By == nil || tk.Rec.LatencyMs != 31.5 || !tk.HasPeaks {
		t.Fatalf("take: %+v", tk)
	}
	if code, ct, got := alice.getRaw(tk.URL); code != 200 || ct != "audio/flac" || !bytes.Equal(got, data) {
		t.Fatalf("audio: %d %s %d bytes", code, ct, len(got))
	}
	if _, _, got := alice.getRaw(fmt.Sprintf("/api/takes/%d/peaks", tk.ID)); !bytes.Equal(got, []byte{1, 2, 3}) {
		t.Fatalf("peaks: %v", got)
	}
	if ents, _ := os.ReadDir(e.store.uploadsDir()); len(ents) != 0 {
		t.Fatalf("%d part files left", len(ents))
	}

	// Damaged on the way: not a take; it starts over.
	data2 := fakeFlac(2, 2, 5000)
	alice.mustDo(200, "POST", path, takeMeta("take0002", data2), &u)
	broken := bytes.Clone(data2)
	broken[3000] ^= 1
	if code, out := alice.putChunk(u.ID, 0, broken); code != 409 || out["offset"] != 0.0 {
		t.Fatalf("damaged: %d %v", code, out)
	}
	if code, out := alice.putChunk(u.ID, 0, data2); code != 200 || out["take"] == nil {
		t.Fatalf("again: %d %v", code, out)
	}
	// Not audio: refused, and forgotten.
	junk := []byte("<html>hello</html>")
	alice.mustDo(200, "POST", path, takeMeta("take0003", junk), &u)
	if code, _ := alice.putChunk(u.ID, 0, junk); code != 400 {
		t.Fatalf("junk: %d", code)
	}
	alice.mustDo(400, "POST", path, map[string]any{"uid": "../x", "size": 3, "sha256": sha256Hex(junk)}, nil)
	alice.mustDo(400, "POST", path, map[string]any{"uid": "take0009", "size": 3, "sha256": "zz"}, nil)
	alice.mustDo(400, "POST", path, map[string]any{"uid": "take0001", "size": 3, "sha256": sha256Hex(junk)}, nil) // a taken id, other audio

	// An upload nobody finishes goes after a while.
	alice.mustDo(200, "POST", path, takeMeta("take0004", data), &u)
	alice.putChunk(u.ID, 0, data[:1000])
	old := clock
	defer func() { clock = old }()
	clock = func() time.Time { return old().Add(takeUploadKeep + time.Hour) }
	if err := e.store.purgeTakes(); err != nil {
		t.Fatal(err)
	}
	if ents, _ := os.ReadDir(e.store.uploadsDir()); len(ents) != 0 {
		t.Fatal("a stale part file stayed")
	}
}

func TestTakeQuotaAndCaps(t *testing.T) {
	t.Setenv("TABERNACLE_AUDIO_QUOTA_MB", "2")
	t.Setenv("TABERNACLE_TAKE_MAX_MB", "1")
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	d := alice.newDraft("Quota")
	path := fmt.Sprintf("/api/drafts/%d/takes", d.ID)
	alice.mustDo(413, "POST", path, takeMeta("take0000", fakeFlac(1, 1, 1<<20+1)), nil)
	a, b, c := fakeFlac(1, 1, 900_000), fakeFlac(1, 2, 900_000), fakeFlac(1, 3, 900_000)
	alice.addTake(d.ID, "take0001", a)
	var u TakeUpload
	alice.mustDo(200, "POST", path, takeMeta("take0002", b), &u) // only begun, but its room is kept
	alice.mustDo(413, "POST", path, takeMeta("take0003", c), nil)
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/takes/uploads/%d", u.ID), nil, nil)
	alice.addTake(d.ID, "take0003", c)
	// The same audio again takes no more room.
	var before, after ClipUsage
	alice.mustDo(200, "GET", "/api/clips/usage", nil, &before)
	alice.saveStructure(200, d.ID, trackStructure(regionJSON("r1", "take0001")))
	aliceID := e.userID("alice")
	tx, err := e.store.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	other, err := tx.Exec(`INSERT INTO songs (owner_id, title, artist, content, draft, created_at, updated_at) VALUES (?, 'Copy', '', '', 1, 'x', 'x')`, aliceID)
	if err != nil {
		t.Fatal(err)
	}
	id, _ := other.LastInsertId()
	if err := copyTakes(tx, aliceID, d.ID, id); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	alice.mustDo(200, "GET", "/api/clips/usage", nil, &after)
	if before.Bytes != 1_800_000 || after.Bytes != before.Bytes {
		t.Fatalf("usage %d, then %d", before.Bytes, after.Bytes)
	}
}

func TestTakePermissions(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, carolID := e.threeUsers()
	d := alice.newDraft("Shared")
	tk := alice.addTake(d.ID, "take0001", fakeFlac(1, 1, 5000))
	begin := fmt.Sprintf("/api/drafts/%d/takes", d.ID)
	one := fmt.Sprintf("/api/takes/%d", tk.ID)

	// A stranger: nothing is there.
	bob.mustDo(404, "POST", begin, takeMeta("take0002", fakeFlac(1, 2, 5000)), nil)
	bob.mustDo(404, "PATCH", one, map[string]string{"name": "x"}, nil)
	bob.mustDo(404, "DELETE", one, nil, nil)
	if code, _, _ := bob.getRaw(tk.URL); code != 404 {
		t.Fatalf("a stranger hears it: %d", code)
	}
	if code, _, _ := bob.getRaw(one + "/peaks"); code != 404 {
		t.Fatalf("a stranger sees its peaks: %d", code)
	}
	// A viewer hears it, no more. An editor records, but can't delete alice's audio.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, bobID), map[string]string{"permission": "view"}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, carolID), map[string]string{"permission": "edit"}, nil)
	if code, _, _ := bob.getRaw(tk.URL); code != 200 {
		t.Fatalf("a viewer can't hear it: %d", code)
	}
	bob.mustDo(403, "POST", begin, takeMeta("take0002", fakeFlac(1, 2, 5000)), nil)
	bob.mustDo(403, "DELETE", one, nil, nil)
	bob.saveStructure(403, d.ID, trackStructure(regionJSON("r1", "take0001")))
	ct := carol.addTake(d.ID, "take0003", fakeFlac(1, 3, 5000))
	if ct.By == nil || ct.By.ID != carolID {
		t.Fatalf("recorded by %+v", ct.By)
	}
	carol.saveStructure(200, d.ID, trackStructure(regionJSON("r1", "take0001"), regionJSON("r2", "take0003")))
	carol.mustDo(403, "DELETE", one, nil, nil)
	carol.mustDo(204, "DELETE", fmt.Sprintf("/api/takes/%d", ct.ID), nil, nil) // her own
	// In the trash: she and alice can get it back, bob doesn't see it.
	count := func(c *client) int {
		var got Draft
		c.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &got)
		return len(got.Takes)
	}
	if count(bob) != 1 || count(carol) != 2 || count(alice) != 2 {
		t.Fatalf("takes listed: bob %d, carol %d, alice %d", count(bob), count(carol), count(alice))
	}
	alice.mustDo(200, "POST", fmt.Sprintf("/api/takes/%d/restore", ct.ID), nil, nil)

	// A mixdown: anyone who sees the song can play it; a new one replaces it.
	mix := takeMeta("mix00001", fakeFlac(3, 9, 6000))
	mix["kind"] = "mix"
	var u TakeUpload
	alice.mustDo(200, "POST", begin, mix, &u)
	if code, _ := alice.putChunk(u.ID, 0, fakeFlac(3, 9, 6000)); code != 200 {
		t.Fatal(code)
	}
	var song Song
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", d.ID), nil, &song)
	if song.Mix == nil || song.Mix.DurationMs != 3000 {
		t.Fatalf("bob's song has no mix: %+v", song.Mix)
	}
	if code, _, _ := bob.getRaw(song.Mix.URL); code != 200 {
		t.Fatalf("bob can't play the mix: %d", code)
	}

	// Carol leaves for good: her part stays in the song.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/users/%d", carolID), nil, nil)
	if code, _, _ := alice.getRaw(ct.URL); code != 200 {
		t.Fatalf("a former member's take is gone: %d", code)
	}

	// Bob's copy plays the same audio, and still says who played it.
	id, _, err := e.store.CopySong(bobID, d.ID)
	if err != nil {
		t.Fatal(err)
	}
	var mine Draft
	bob.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", id), nil, &mine)
	if len(mine.Takes) != 2 || mine.Takes[0].By == nil || mine.Takes[0].By.Username != "alice" || mine.Mix != nil {
		t.Fatalf("copied takes: %+v", mine.Takes)
	}
	if code, _, _ := bob.getRaw(mine.Takes[0].URL); code != 200 {
		t.Fatal(code)
	}
}

func TestTakeTrashAndCollector(t *testing.T) {
	old := fileGCGrace
	fileGCGrace = 0
	defer func() { fileGCGrace = old }()
	oldClock := clock
	defer func() { clock = oldClock }()
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	d := alice.newDraft("Trash")
	data := fakeFlac(1, 1, 5000)
	tk := alice.addTake(d.ID, "take0001", data)
	one := fmt.Sprintf("/api/takes/%d", tk.ID)
	blob := blobPath(e.store.filesDir(), sha256Hex(data))
	collect := func() {
		t.Helper()
		if err := e.store.purgeTakes(); err != nil {
			t.Fatal(err)
		}
		if _, err := e.store.collectFiles(); err != nil {
			t.Fatal(err)
		}
		if _, err := e.store.sweepOrphanFiles(); err != nil {
			t.Fatal(err)
		}
	}
	exists := func() bool { _, err := os.Stat(blob); return err == nil }

	// Taken off the timeline: the audio stays (edits never remove audio).
	alice.saveStructure(200, d.ID, trackStructure(regionJSON("r1", "take0001")))
	alice.mustDo(400, "DELETE", one+"?forever=1", nil, nil) // in use
	alice.saveStructure(200, d.ID, trackStructure())
	collect()
	if !exists() {
		t.Fatal("audio removed by an edit")
	}
	// Deleted, then undone: a save that plays it again takes it out of the trash.
	alice.mustDo(204, "DELETE", one, nil, nil)
	collect()
	if !exists() {
		t.Fatal("audio removed while in the trash")
	}
	alice.saveStructure(200, d.ID, trackStructure(regionJSON("r1", "take0001")))
	clock = func() time.Time { return oldClock().Add(takeTrashKeep + time.Hour) }
	collect()
	if !exists() {
		t.Fatal("audio removed though the draft plays it")
	}
	// Trashed while the saved draft still plays it (someone else's save): kept.
	alice.mustDo(204, "DELETE", one, nil, nil)
	clock = func() time.Time { return oldClock().Add(3 * takeTrashKeep) }
	collect()
	if !exists() {
		t.Fatal("purged a take in use")
	}
	// Off the timeline and in the trash long enough: gone.
	alice.saveStructure(200, d.ID, trackStructure())
	alice.mustDo(204, "DELETE", one, nil, nil)
	clock = func() time.Time { return oldClock().Add(5 * takeTrashKeep) }
	collect()
	if exists() {
		t.Fatal("the trash never empties")
	}

	// A memo put on a track shares its file: deleting one keeps it for the other.
	code, clip := alice.uploadClip(map[string]string{"song_id": fmt.Sprint(d.ID)}, fakeWebM)
	if code != 201 {
		t.Fatal(code)
	}
	var ft Take
	alice.mustDo(201, "POST", fmt.Sprintf("/api/drafts/%d/takes/clip", d.ID), map[string]any{"clip_id": clip.ID, "uid": "fromclip1"}, &ft)
	blob = blobPath(e.store.filesDir(), sha256Hex(fakeWebM))
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/clips/%d", clip.ID), nil, nil)
	collect()
	if !exists() {
		t.Fatal("the take lost its audio with the memo")
	}
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/takes/%d?forever=1", ft.ID), nil, nil)
	collect()
	if exists() {
		t.Fatal("nothing uses it, and it's still there")
	}
}

func TestBackupIncludesTakes(t *testing.T) {
	e, b := newBackupEnv(t, nil)
	alice, _ := e.adminAndUser()
	d := alice.newDraft("Backed up")
	data := fakeFlac(1, 5, 9000)
	tk := alice.addTake(d.ID, "take0001", data)
	info, err := b.Run("manual")
	if err != nil {
		t.Fatal(err)
	}
	stored := blobPath(filepath.Join(b.cfg.Dir, filesStoreDir), sha256Hex(data))
	f, err := os.Open(stored)
	if err != nil {
		t.Fatalf("the take isn't in the backup: %v", err)
	}
	got, _ := io.ReadAll(f)
	f.Close()
	if !bytes.Equal(got, data) {
		t.Fatal("the backed up take differs")
	}
	// Lost on disk, then restored: back with the database.
	os.Remove(blobPath(e.store.filesDir(), sha256Hex(data)))
	if _, err := b.Restore(info.Name, "", "alice"); err != nil {
		t.Fatal(err)
	}
	if fh, err := os.ReadFile(blobPath(e.store.filesDir(), sha256Hex(data))); err != nil || !bytes.Equal(fh, data) {
		t.Fatalf("after the restore: %v", err)
	}
	_ = tk
}
