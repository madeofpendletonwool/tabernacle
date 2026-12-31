package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func picture(w, h int, c color.Color) []byte {
	m := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			m.Set(x, y, c)
		}
	}
	var b bytes.Buffer
	png.Encode(&b, m)
	return b.Bytes()
}

func (c *client) putCover(want int, album int64, raw []byte) Album {
	c.env.t.Helper()
	req, _ := http.NewRequest("PUT", fmt.Sprintf("%s/api/albums/%d/cover", c.env.srv.URL, album), bytes.NewReader(raw))
	req.Header.Set("X-Requested-With", "fetch")
	res, err := c.hc.Do(req)
	if err != nil {
		c.env.t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != want {
		c.env.t.Fatalf("cover: %d, want %d", res.StatusCode, want)
	}
	var a Album
	json.NewDecoder(res.Body).Decode(&a)
	return a
}

const (
	heardJSON  = `{"lufs":-18.2,"peak":-3.1,"low":1.5,"high":-12,"seconds":200,"start":0.1,"end":197,"cut":false,"clips":0}`
	resultJSON = `{"key":"-14|tone","gain":4.2,"low":0,"high":1,"lufs":-14,"peak":-1,"limited":2.1,"share":0.01,"at":"2027-02-20T10:00:00Z"}`
	masterJSON = `{"mix":"mix00001","heard":` + heardJSON + `,"result":` + resultJSON + `}`
)

func TestMigration25To26(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	for i, m := range migrations[:25] {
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
		"PRAGMA user_version = 25",
		`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`,
		`INSERT INTO albums (id, owner_id, title, created_at, updated_at) VALUES (3, 1, 'Before', 'x', 'x')`,
		`INSERT INTO album_tracks (album_id, position, title) VALUES (3, 0, 'Closer')`,
		`INSERT INTO songs (id, title, content, owner_id, draft, created_at, updated_at) VALUES (5, 'Mixed', '', 1, 1, 'x', 'x')`,
		`INSERT INTO song_drafts (song_id, structure, created_at, updated_at) VALUES (5, '{"v":2,"sections":[]}', 'x', 'x')`,
		`INSERT INTO draft_takes (uid, song_id, owner_id, kind, sha256, mime, size, created_at) VALUES ('mix00001', 5, 1, 'mix', 'x', 'audio/mpeg', 1, '2026-02-01T00:00:00Z')`,
		`INSERT INTO album_tracks (album_id, position, song_id) VALUES (3, 1, 5)`,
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
	a, err := s.GetAlbum(1, 3)
	if err != nil || a.Finish != nil || a.Cover != nil || len(a.Tracks) != 2 || a.Tracks[0].Finish != nil || a.Tracks[0].Master != nil {
		t.Fatalf("%+v %v", a, err)
	}
	// A mixdown from before says nothing about what it was made from.
	if f := a.Tracks[1].Song.Facts; f.Mix == "" || f.Mixed != "" {
		t.Fatalf("an old mixdown: %+v", f)
	}
}

func TestAlbumFinish(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	a := alice.newAlbum(map[string]any{"title": "Kitchen Songs"})
	d := alice.newDraft("One")
	a = alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"song_id": d.ID})
	at := fmt.Sprintf("/tracks/%d", a.Tracks[0].ID)
	if a.Finish != nil || a.Tracks[0].Master != nil || a.Tracks[0].Song.Mix != nil {
		t.Fatalf("a new one: %+v", a)
	}

	// A mixdown shows with the song.
	data := fakeFlac(1, 3, 4000)
	meta := takeMeta("mix00001", data)
	meta["kind"] = "mix"
	delete(meta, "rec")
	var u TakeUpload
	alice.mustDo(200, "POST", fmt.Sprintf("/api/drafts/%d/takes", d.ID), meta, &u)
	alice.putChunk(u.ID, 0, data)
	alice.mustDo(200, "POST", fmt.Sprintf("/api/drafts/%d/takes", d.ID), meta, &u)
	a = alice.onAlbum(200, "GET", a.ID, "", nil)
	mix := a.Tracks[0].Song.Mix
	if mix == nil || mix.UID != "mix00001" || mix.Mime != "audio/flac" || mix.Size != 4000 {
		t.Fatalf("the mixdown: %+v", mix)
	}
	if code, _, body := alice.getRaw(mix.URL); code != 200 || len(body) != 4000 {
		t.Fatal(code, len(body))
	}

	// What's set and what mastering made of it, each on its own.
	a = alice.onAlbum(200, "PATCH", a.ID, "", map[string]any{"finish": map[string]any{"loudness": "gentle", "quiet": true, "tone": false, "year": 2027, "pick": a.Tracks[0].ID}})
	a = alice.onAlbum(200, "PATCH", a.ID, at, map[string]any{"finish": map[string]any{"gap": 0, "fade_out": 6.5}})
	a = alice.onAlbum(200, "PATCH", a.ID, at, map[string]any{"master": json.RawMessage(masterJSON)})
	tr := a.Tracks[0]
	if a.Finish.Loudness != "gentle" || a.Finish.Year != 2027 || *tr.Finish.Gap != 0 || tr.Finish.Start != nil || *tr.Finish.FadeOut != 6.5 || tr.Master.Result.LUFS != -14 || tr.Master.Mix != "mix00001" {
		t.Fatalf("finish: %+v %+v %+v", a.Finish, tr.Finish, tr.Master)
	}
	for _, bad := range []string{
		`{"finish":{"loudness":"max","quiet":true,"tone":true}}`, `{"finish":{"loudness":"even","quiet":true,"tone":true,"extra":1}}`, `{"finish":{"loudness":"even","quiet":true,"tone":true,"year":12}}`} {
		alice.onAlbum(400, "PATCH", a.ID, "", json.RawMessage(bad))
	}
	for _, bad := range []string{
		`{"finish":{"gap":31}}`, `{"finish":{"start":-1}}`, `{"finish":{"nudge":9}}`, `{"finish":"x"}`, `{"master":{"mix":"BAD","heard":` + heardJSON + `}}`,
		`{"master":{"mix":"mix00001","heard":{"lufs":-900}}}`, `{"master":{"mix":"mix00001","heard":` + heardJSON + `,"result":{"key":"<b>"}}}`} {
		alice.onAlbum(400, "PATCH", a.ID, at, json.RawMessage(bad))
	}
	// Other changes leave it be; null clears it.
	a = alice.onAlbum(200, "PATCH", a.ID, at, map[string]any{"mood": "calm"})
	if a.Tracks[0].Finish == nil || a.Tracks[0].Master == nil {
		t.Fatal("lost by another change")
	}
	a = alice.onAlbum(200, "PATCH", a.ID, at, map[string]any{"finish": nil, "master": nil})
	if a.Tracks[0].Finish != nil || a.Tracks[0].Master != nil {
		t.Fatal("not cleared")
	}
	bob.onAlbum(404, "PATCH", a.ID, "", map[string]any{"finish": map[string]any{"loudness": "even"}})
	bob.onAlbum(404, "PATCH", a.ID, at, map[string]any{"master": json.RawMessage(masterJSON)})
	// Put back on after being taken off: with what was set.
	alice.onAlbum(200, "DELETE", a.ID, at, nil)
	a = alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"song_id": d.ID, "finish": map[string]any{"gap": 1}, "master": json.RawMessage(masterJSON)})
	if *a.Tracks[0].Finish.Gap != 1 || a.Tracks[0].Master.Mix != "mix00001" {
		t.Fatalf("put back: %+v", a.Tracks[0])
	}
}

func TestAlbumCover(t *testing.T) {
	old := fileGCGrace
	fileGCGrace = 0
	defer func() { fileGCGrace = old }()
	e, b := newBackupEnv(t, nil)
	alice, bob := e.adminAndUser()
	a := alice.newAlbum(map[string]any{"title": "Kitchen Songs"})
	alice.onAlbum(404, "GET", a.ID, "/cover", nil)
	for _, bad := range [][]byte{[]byte("<svg xmlns='http://www.w3.org/2000/svg'/>"), fakeFlac(1, 1, 500), picture(20, 20, color.White)[:60]} {
		alice.putCover(400, a.ID, bad)
	}
	bob.putCover(404, a.ID, picture(20, 20, color.White))

	red := picture(2400, 1200, color.RGBA{200, 30, 30, 255})
	a = alice.putCover(200, a.ID, append(bytes.Clone(red), "secret at the end"...))
	if a.Cover == nil {
		t.Fatal("no cover")
	}
	code, kind, got := alice.getRaw(a.Cover.URL)
	img, err := jpeg.Decode(bytes.NewReader(got))
	if code != 200 || err != nil || kind != "image/jpeg" || img.Bounds().Dx() != 1600 || img.Bounds().Dy() != 800 || bytes.Contains(got, []byte("secret")) {
		t.Fatalf("the cover: %d %v %v", code, err, kind)
	}
	if r, g, _, _ := img.At(800, 400).RGBA(); r>>8 < 190 || g>>8 > 45 {
		t.Fatalf("its colour: %d %d", r>>8, g>>8)
	}
	if code, _, _ := bob.getRaw(a.Cover.URL); code != 404 {
		t.Fatalf("bob sees it: %d", code)
	}
	// It takes up its owner's room, and is backed up.
	use, _ := e.store.clipUsage(1)
	if use.Bytes != a.Cover.Size || a.Cover.Size != int64(len(got)) {
		t.Fatalf("usage %d, cover %d", use.Bytes, a.Cover.Size)
	}
	if _, err := b.Run("manual"); err != nil {
		t.Fatal(err)
	}
	if fileSize(blobPath(filepath.Join(b.cfg.Dir, filesStoreDir), sha256Hex(got))) != int64(len(got)) {
		t.Fatal("it isn't in the backup")
	}

	collect := func() {
		t.Helper()
		if _, err := e.store.collectFiles(); err != nil {
			t.Fatal(err)
		}
		if _, err := e.store.sweepOrphanFiles(); err != nil {
			t.Fatal(err)
		}
	}
	there := func(raw []byte) bool {
		_, err := os.Stat(blobPath(e.store.filesDir(), sha256Hex(raw)))
		return err == nil
	}
	collect()
	if !there(got) {
		t.Fatal("collected while in use")
	}
	// Another one: the first goes. Then the album, and the second with it.
	a = alice.putCover(200, a.ID, picture(300, 300, color.Black))
	_, _, second := alice.getRaw(a.Cover.URL)
	collect()
	if there(got) || !there(second) {
		t.Fatal("the old cover stays, or the new one went")
	}
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/albums/%d", a.ID), nil, nil)
	collect()
	if there(second) {
		t.Fatal("the album's gone, and its cover isn't")
	}

	t.Setenv("TABERNACLE_AUDIO_QUOTA_MB", "0")
	a = alice.newAlbum(map[string]any{"title": "No room"})
	alice.putCover(400, a.ID, picture(300, 300, color.Black))
}

func TestAlbumFinishTravels(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	a := alice.newAlbum(map[string]any{"title": "Kitchen Songs"})
	song := alice.newSong("Cover")
	alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"title": "Opener"})
	a = alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"song_id": song, "finish": map[string]any{"gap": 3}})
	alice.onAlbum(200, "PATCH", a.ID, "", map[string]any{"finish": map[string]any{"loudness": "loud", "quiet": false, "tone": true, "year": 2027, "pick": a.Tracks[1].ID}})
	a = alice.putCover(200, a.ID, picture(300, 300, color.Black))
	zipped := alice.exportLibrary()
	m, files, originals, err := readLibraryZipAt(bytes.NewReader(zipped), int64(len(zipped)))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.store.ImportLibraryFiles(2, m, files, originals); err != nil {
		t.Fatal(err)
	}
	var list []Album
	bob.mustDo(200, "GET", "/api/albums", nil, &list)
	if len(list) != 1 {
		t.Fatal(len(list))
	}
	b := list[0]
	if b.Cover == nil || b.Finish == nil || b.Finish.Loudness != "loud" || b.Finish.Pick != b.Tracks[1].ID || *b.Tracks[1].Finish.Gap != 3 {
		t.Fatalf("on the other side: %+v %+v %+v", b.Cover, b.Finish, b.Tracks)
	}
	if code, _, _ := bob.getRaw(b.Cover.URL); code != 200 {
		t.Fatal(code)
	}
}

func TestRoughMarks(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	d := alice.newDraft("One")
	with := func(rough string) string {
		s := trackStructure(regionJSON("r1", "take0001"))
		return s[:len(s)-1] + `,"rough":` + rough + `}`
	}
	alice.saveStructure(200, d.ID, with(`{"tracks":{"t1":{"vol":0.8,"fx":"abc12"},"gone":{"pan":0.3}},"jam":{"drums":0.7},"mix":{"vol":1.1,"limiter":true}}`))
	var got Draft
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &got)
	r := got.Structure.Rough
	if r == nil || *r.Tracks["t1"].Vol != 0.8 || r.Tracks["t1"].Pan != nil || r.Tracks["t1"].FX != "abc12" || len(r.Tracks) != 1 || r.Jam["drums"] != 0.7 || r.Mix.Vol != 1.1 {
		t.Fatalf("kept as %+v", r)
	}
	for _, bad := range []string{`{"tracks":{"t1":{"vol":2}}}`, `{"tracks":{"t1":{"fx":"<b>"}}}`, `{"jam":{"kazoo":1}}`, `{"jam":{"drums":1.2}}`, `{"mix":{"vol":9,"limiter":true}}`, `{"what":1}`} {
		alice.saveStructure(400, d.ID, with(bad))
	}
}
