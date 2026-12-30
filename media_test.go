package main

import (
	"bytes"
	"context"
	"crypto/md5"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"
)

const fakeNavPassword = "s3cret-navidrome-pw"

// fakeSubsonic is an in-process OpenSubsonic server (shaped like Navidrome
// 0.58's answers) that checks token auth on every request.
type fakeSubsonic struct {
	t        *testing.T
	srv      *httptest.Server
	songs    []map[string]any
	audio    []byte
	lyrics   map[string]any // song id → lyricsList
	mu       sync.Mutex
	queries  []url.Values
	paths    []string
	salts    map[string]bool
	authFail int
	// stream of "slow" blocks after the first chunk until the client goes away.
	slowGone chan struct{}
}

func navSongJSON(id, title, artist, album string, dur int) map[string]any {
	return map[string]any{
		"id": id, "parent": "al-" + id, "isDir": false, "title": title, "album": album, "artist": artist,
		"track": 1, "year": 1971, "genre": "Rock", "coverArt": "mf-" + id, "size": 4_000_000, "contentType": "audio/mpeg",
		"suffix": "mp3", "duration": dur, "bitRate": 320, "path": artist + "/" + album + "/" + title + ".mp3",
		"albumId": "al-" + id, "artistId": "ar-1", "type": "music", "isVideo": false, "bpm": 0, "comment": "",
		"sortName": strings.ToLower(title), "mediaType": "song", "musicBrainzId": "", "genres": []any{},
		"replayGain": map[string]any{}, "channelCount": 2, "samplingRate": 44100, "bitDepth": 0,
		"artists": []any{map[string]any{"id": "ar-1", "name": artist}}, "displayArtist": artist,
		"albumArtists": []any{map[string]any{"id": "ar-1", "name": artist}}, "displayAlbumArtist": artist,
	}
}

func newFakeSubsonic(t *testing.T) *fakeSubsonic {
	f := &fakeSubsonic{t: t, salts: map[string]bool{}, lyrics: map[string]any{}, slowGone: make(chan struct{}, 1)}
	f.audio = make([]byte, 100_000)
	for i := range f.audio {
		f.audio[i] = byte(i % 251)
	}
	f.songs = []map[string]any{
		navSongJSON("tr-stairs", "Stairway to Heaven (Remaster)", "Led Zeppelin", "Led Zeppelin IV (Remaster)", 482),
		navSongJSON("tr-stairs-live", "Stairway to Heaven - Live at MSG 1973", "Led Zeppelin", "The Song Remains the Same", 645),
		navSongJSON("tr-wonder", "Wonderwall", "Oasis", "(What's the Story) Morning Glory?", 258),
		navSongJSON("tr-wonder-demo", "Wonderwall (Demo)", "Oasis", "Morning Glory Deluxe", 250),
		navSongJSON("tr-slow", "Slow Song", "Nobody", "Slow", 200),
	}
	f.lyrics["tr-wonder"] = map[string]any{"structuredLyrics": []any{
		map[string]any{"displayArtist": "Oasis", "displayTitle": "Wonderwall", "lang": "eng", "offset": 0, "synced": false,
			"line": []any{map[string]any{"value": "Sunday is gonna be the one"}}},
		map[string]any{"displayArtist": "Oasis", "displayTitle": "Wonderwall", "lang": "eng", "offset": 0, "synced": true,
			"line": []any{
				map[string]any{"start": 2000, "value": "And all the boats we had to row are sinking"},
				map[string]any{"start": 1000, "value": "Sunday is gonna be the one "},
			}},
	}}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeSubsonic) answer(w http.ResponseWriter, body map[string]any) {
	r := map[string]any{"status": "ok", "version": "1.16.1", "type": "navidrome", "serverVersion": "0.58.0 (fake)", "openSubsonic": true}
	for k, v := range body {
		r[k] = v
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"subsonic-response": r})
}

func (f *fakeSubsonic) fail(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"subsonic-response": map[string]any{"status": "failed", "version": "1.16.1",
		"type": "navidrome", "serverVersion": "0.58.0 (fake)", "openSubsonic": true, "error": map[string]any{"code": code, "message": msg}}})
}

func (f *fakeSubsonic) serve(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	f.mu.Lock()
	f.queries = append(f.queries, q)
	f.paths = append(f.paths, r.URL.Path)
	f.mu.Unlock()
	sum := md5.Sum([]byte(fakeNavPassword + q.Get("s")))
	if q.Get("u") != "tab" || q.Get("t") != hex.EncodeToString(sum[:]) || q.Get("s") == "" || q.Get("p") != "" ||
		q.Get("v") != "1.16.1" || q.Get("c") != "tabernacle" || q.Get("f") != "json" {
		f.mu.Lock()
		f.authFail++
		f.mu.Unlock()
		f.fail(w, 40, "Wrong username or password")
		return
	}
	name := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/rest/"), ".view")
	switch name {
	case "ping":
		f.answer(w, nil)
	case "search3":
		terms := strings.Fields(strings.ToLower(q.Get("query")))
		var hits []any
		for _, s := range f.songs {
			hay := strings.ToLower(s["title"].(string) + " " + s["artist"].(string) + " " + s["album"].(string))
			ok := true
			for _, t := range terms {
				if !strings.Contains(hay, t) {
					ok = false
				}
			}
			if ok {
				hits = append(hits, s)
			}
		}
		res := map[string]any{}
		if len(hits) > 0 {
			res["song"] = hits
		}
		f.answer(w, map[string]any{"searchResult3": res})
	case "getSong":
		for _, s := range f.songs {
			if s["id"] == q.Get("id") {
				f.answer(w, map[string]any{"song": s})
				return
			}
		}
		f.fail(w, 70, "Song not found")
	case "stream":
		if q.Get("format") != "raw" {
			f.t.Errorf("stream without format=raw: %v", q)
		}
		switch q.Get("id") {
		case "tr-slow":
			w.Header().Set("Content-Type", "audio/mpeg")
			w.WriteHeader(200)
			w.Write(f.audio[:1000])
			w.(http.Flusher).Flush()
			<-r.Context().Done()
			f.slowGone <- struct{}{}
			return
		case "tr-stairs", "tr-wonder", "tr-wonder-demo", "tr-stairs-live":
			w.Header().Set("Content-Type", "audio/mpeg")
			http.ServeContent(w, r, "x.mp3", time.Unix(1700000000, 0), bytes.NewReader(f.audio))
		default:
			f.fail(w, 70, "not found")
		}
	case "getCoverArt":
		w.Header().Set("Content-Type", "image/jpeg")
		w.Write([]byte("\xff\xd8\xff fake jpeg " + q.Get("id") + " " + q.Get("size")))
	case "getLyricsBySongId":
		l, ok := f.lyrics[q.Get("id")]
		if !ok {
			l = map[string]any{"structuredLyrics": []any{}}
		}
		f.answer(w, map[string]any{"lyricsList": l})
	default:
		w.WriteHeader(404)
	}
}

func (f *fakeSubsonic) config() NavidromeConfig {
	c := DefaultNavidromeConfig()
	c.URL, c.User, c.Password = f.srv.URL, "tab", fakeNavPassword
	c.Interval = 0
	return c
}

type mediaEnv struct {
	*testEnv
	fake  *fakeSubsonic
	media *Media
}

func newMediaEnv(t *testing.T, on bool) *mediaEnv {
	t.Helper()
	store, err := OpenStore(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	fake := newFakeSubsonic(t)
	var nav *Navidrome
	if on {
		nav = NewNavidrome(fake.config())
	}
	media := NewMedia(store, nav)
	dist := fstest.MapFS{"index.html": {Data: []byte("<!doctype html>app")}}
	h, band := newAppMedia(store, AuthConfig{}, dist, nil, nil, nil, media)
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	t.Cleanup(band.Close)
	t.Cleanup(media.Close)
	return &mediaEnv{testEnv: &testEnv{t: t, srv: srv, store: store}, fake: fake, media: media}
}

func (c *client) newMediaSong(title, artist string, dur int) int64 {
	c.env.t.Helper()
	var s Song
	body := map[string]any{"title": title, "artist": artist, "content": "[Verse]\n[ch]G[/ch] la la\n"}
	if dur > 0 {
		body["duration_sec"] = dur
	}
	c.mustDo(201, "POST", "/api/songs/new", body, &s)
	if s.ID == 0 {
		c.env.t.Fatal("no song id")
	}
	return s.ID
}

func (c *client) rawGet(path string, hdr map[string]string) (*http.Response, []byte) {
	c.env.t.Helper()
	req, _ := http.NewRequest("GET", c.env.srv.URL+path, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	res, err := c.hc.Do(req)
	if err != nil {
		c.env.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res, b
}

func TestNavidromeTokenAuth(t *testing.T) {
	f := newFakeSubsonic(t)
	n := NewNavidrome(f.config())
	for i := 0; i < 3; i++ {
		if v, err := n.Ping(context.Background()); err != nil || !strings.Contains(v, "0.58.0") {
			t.Fatalf("ping: %q %v", v, err)
		}
	}
	f.mu.Lock()
	queries, fails := f.queries, f.authFail
	f.mu.Unlock()
	salts := map[string]bool{}
	for _, q := range queries {
		if q.Get("p") != "" || strings.Contains(q.Encode(), fakeNavPassword) {
			t.Fatal("password sent in the clear")
		}
		salts[q.Get("s")] = true
	}
	if len(salts) != 3 {
		t.Fatalf("want a fresh salt per request, got %d distinct of %d", len(salts), len(queries))
	}
	if fails != 0 {
		t.Fatalf("%d auth failures", fails)
	}

	// Wrong password: a Subsonic error 40, not a crash.
	bad := f.config()
	bad.Password = "nope"
	if _, err := NewNavidrome(bad).Ping(context.Background()); err == nil || !strings.Contains(err.Error(), "40") {
		t.Fatalf("bad password: %v", err)
	}
	// A server that's down: an error that doesn't carry the token URL.
	down := f.config()
	down.URL = "http://127.0.0.1:1"
	_, err := NewNavidrome(down).Ping(context.Background())
	if err == nil || strings.Contains(err.Error(), "t=") || strings.Contains(err.Error(), "127.0.0.1:1/rest") {
		t.Fatalf("down: %v", err)
	}
	if NewNavidrome(NavidromeConfig{URL: "x", User: "u"}) != nil {
		t.Fatal("no password should mean off")
	}
}

func cand(id, title, artist, album string, dur int) navSong {
	return navSong{ID: id, Title: title, Artist: artist, Album: album, Duration: dur, CoverArt: "c" + id}
}

func TestTrackScoring(t *testing.T) {
	cases := []struct {
		name          string
		title, artist string
		dur           int
		results       []navSong
		want          string // "" = no confident match
	}{
		{"remaster is the song", "Stairway to Heaven", "Led Zeppelin", 0, []navSong{
			cand("live", "Stairway to Heaven - Live at MSG", "Led Zeppelin", "The Song Remains the Same", 645),
			cand("rem", "Stairway to Heaven (Remaster)", "Led Zeppelin", "Led Zeppelin IV (Remaster)", 482),
		}, "rem"},
		{"dash remaster", "Here Comes the Sun", "The Beatles", 185, []navSong{
			cand("a", "Here Comes The Sun - Remastered 2009", "Beatles", "Abbey Road", 186),
		}, "a"},
		{"live loses to studio", "Wonderwall", "Oasis", 0, []navSong{
			cand("l", "Wonderwall (Live)", "Oasis", "Familiar to Millions", 270),
			cand("s", "Wonderwall", "Oasis", "Morning Glory", 258),
		}, "s"},
		{"live album loses", "Hotel California", "Eagles", 0, []navSong{
			cand("l", "Hotel California", "Eagles", "Hell Freezes Over (Live)", 430),
			cand("s", "Hotel California", "Eagles", "Hotel California", 391),
		}, "s"},
		{"live wanted", "Hotel California (Live)", "Eagles", 0, []navSong{
			cand("s", "Hotel California", "Eagles", "Hotel California", 391),
			cand("l", "Hotel California (Live)", "Eagles", "Hell Freezes Over", 430),
		}, "l"},
		{"feat. and &", "Under Pressure", "Queen & David Bowie", 0, []navSong{
			cand("q", "Under Pressure (feat. David Bowie)", "Queen", "Hot Space", 248),
		}, "q"},
		{"the and accents", "Beyoncé Song", "The Band", 0, []navSong{
			cand("b", "Beyonce Song", "Band", "X", 200),
		}, "b"},
		{"duration breaks the tie", "Creep", "Radiohead", 238, []navSong{
			cand("radio", "Creep", "Radiohead", "Pablo Honey", 216),
			cand("album", "Creep", "Radiohead", "Pablo Honey", 239),
		}, "album"},
		{"karaoke loses", "Africa", "Toto", 0, []navSong{
			cand("k", "Africa (Karaoke Version)", "Toto", "Karaoke Hits", 295),
		}, ""},
		{"wrong artist", "Yesterday", "The Beatles", 0, []navSong{
			cand("y", "Yesterday", "Boyz II Men", "Cooleyhighharmony", 190),
		}, ""},
		{"nothing like it", "Black", "Pearl Jam", 0, []navSong{
			cand("z", "Blackbird", "The Beatles", "White Album", 138),
		}, ""},
		{"no results", "Anything", "Anyone", 0, nil, ""},
		{"far too long", "Hey Jude", "The Beatles", 431, []navSong{
			cand("m", "Hey Jude", "The Beatles", "Medley", 1100),
		}, ""},
	}
	for _, c := range cases {
		ranked := rankTracks(c.title, c.artist, c.dur, c.results)
		got := ""
		if b := pickTrack(ranked); b != nil {
			got = b.ID
		}
		if got != c.want {
			t.Errorf("%s: got %q, want %q (ranked %+v)", c.name, got, c.want, ranked)
		}
	}
	if q := searchQueries("Stairway to Heaven (Remaster)", "Led Zeppelin feat. X"); len(q) != 2 || q[0] != "Led Zeppelin Stairway to Heaven" || q[1] != "Stairway to Heaven" {
		t.Fatalf("queries: %q", q)
	}
}

func TestLyricsParsing(t *testing.T) {
	start := func(v int) *int { return &v }
	type ln = struct {
		Start *int   `json:"start"`
		Value string `json:"value"`
	}
	l := parseLyrics([]structuredLyrics{
		{Lang: "xxx", Synced: true, Line: []ln{{start(0), "unknown language"}}},
		{Lang: "eng", Synced: true, Offset: 500, Line: []ln{{start(3000), " b "}, {start(1000), "a"}, {nil, "untimed"}, {start(200), "early"}}},
	})
	if !l.Synced || l.Lang != "eng" || len(l.Lines) != 3 || l.Lines[0] != (LyricLine{0, "early"}) || l.Lines[1] != (LyricLine{500, "a"}) || l.Lines[2] != (LyricLine{2500, "b"}) {
		t.Fatalf("%+v", l)
	}
	if l := parseLyrics([]structuredLyrics{{Synced: false, Line: []ln{{nil, "plain"}}}}); l.Synced || len(l.Lines) != 0 || l.Lines == nil {
		t.Fatalf("unsynced: %+v", l)
	}
	if l := parseLyrics(nil); l.Synced || l.Lines == nil {
		t.Fatalf("none: %+v", l)
	}
}

func TestMigration10To11(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:10] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 10")
	db.Exec(`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`)
	if _, err := db.Exec(`INSERT INTO songs (id, owner_id, title, artist, content, created_at, updated_at) VALUES (1, 1, 'T', 'A', '', 'x', 'x')`); err != nil {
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
	if v < 11 || v != len(migrations) {
		t.Fatalf("version %d", v)
	}
	if err := store.saveTrack(SongTrack{SongID: 1, TrackID: "x", ChosenBy: "auto", CheckedAt: now()}); err != nil {
		t.Fatal(err)
	}
	tr, err := store.songTrack(1)
	if err != nil || tr.TrackID != "x" || tr.Sections == nil {
		t.Fatalf("%+v %v", tr, err)
	}
	// Rows go with their song.
	if _, err := store.db.Exec("DELETE FROM songs WHERE id = 1"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.songTrack(1); err != ErrNotFound {
		t.Fatalf("after delete: %v", err)
	}
}

func TestMediaOff(t *testing.T) {
	e := newMediaEnv(t, false)
	alice, _ := e.adminAndUser()
	id := alice.newMediaSong("Wonderwall", "Oasis", 258)
	var st map[string]bool
	alice.mustDo(200, "GET", "/api/media/status", nil, &st)
	if st["enabled"] {
		t.Fatal("should be off")
	}
	for _, p := range []string{fmt.Sprintf("/api/songs/%d/track", id), fmt.Sprintf("/api/songs/%d/track/candidates", id),
		"/api/media/stream/tr-wonder", "/api/media/cover/mf-tr-wonder", "/api/media/lyrics/tr-wonder"} {
		alice.mustDo(404, "GET", p, nil, nil)
	}
	alice.mustDo(404, "PUT", fmt.Sprintf("/api/songs/%d/track", id), map[string]string{"track_id": "tr-wonder"}, nil)
	if len(e.fake.queries) != 0 {
		t.Fatal("contacted the server while off")
	}
}

func TestMediaMatchAndAccess(t *testing.T) {
	var logs bytes.Buffer
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	e := newMediaEnv(t, true)
	alice, bob := e.adminAndUser()
	carol, carolID := e.addUser(alice, "carol")
	_ = carol
	bobUID := bobID(t, alice)

	wonder := alice.newMediaSong("Wonderwall", "Oasis", 258)
	stairs := alice.newMediaSong("Stairway To Heaven", "Led Zeppelin", 0)
	nothing := alice.newMediaSong("Unknown Tune", "Nobody Famous", 0)

	var tr trackResponse
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/track", wonder), nil, &tr)
	if tr.Status != "matched" || tr.Track.ID != "tr-wonder" || tr.ChosenBy != "auto" || !tr.CanEdit || !tr.HasCandidates {
		t.Fatalf("wonderwall: %+v", tr)
	}
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/track", stairs), nil, &tr)
	if tr.Status != "matched" || tr.Track.ID != "tr-stairs" {
		t.Fatalf("stairway: %+v %+v", tr, tr.Track)
	}
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/track", nothing), nil, &tr)
	if tr.Status != "none" || tr.Track != nil {
		t.Fatalf("nothing: %+v", tr)
	}
	// Cached: a second open doesn't search again.
	n := len(e.fake.queries)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/track", wonder), nil, &tr)
	if len(e.fake.queries) != n {
		t.Fatal("searched again")
	}

	// No session: 401 everywhere.
	anon := e.client()
	anon.mustDo(401, "GET", fmt.Sprintf("/api/songs/%d/track", wonder), nil, nil)
	anon.mustDo(401, "GET", "/api/media/stream/tr-wonder", nil, nil)
	anon.mustDo(401, "GET", "/api/media/cover/mf-tr-wonder", nil, nil)
	anon.mustDo(401, "GET", "/api/media/lyrics/tr-wonder", nil, nil)
	// A public link shows the song but plays nothing.
	var link PublicLink
	alice.mustDo(200, "POST", fmt.Sprintf("/api/songs/%d/link", wonder), nil, &link)
	anon.mustDo(200, "GET", "/api/public/"+link.Token, nil, nil)
	anon.mustDo(401, "GET", "/api/media/stream/tr-wonder", nil, nil)

	// Bob can't see the song: 404 for the song routes and the proxy.
	bob.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d/track", wonder), nil, nil)
	bob.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d/track/candidates", wonder), nil, nil)
	bob.mustDo(404, "GET", "/api/media/stream/tr-wonder", nil, nil)
	bob.mustDo(404, "GET", "/api/media/cover/mf-tr-wonder", nil, nil)
	bob.mustDo(404, "GET", "/api/media/lyrics/tr-wonder", nil, nil)
	// Not a way to browse Navidrome: an unmatched id is a 404 even for the owner.
	alice.mustDo(404, "GET", "/api/media/stream/tr-wonder-demo", nil, nil)
	alice.mustDo(404, "GET", "/api/media/stream/..%2Fetc", nil, nil)

	// Shared view-only with bob: he can play and search, not change it.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", wonder, bobUID), map[string]string{"permission": "view"}, nil)
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/track", wonder), nil, &tr)
	if tr.CanEdit || tr.Track == nil {
		t.Fatalf("bob: %+v", tr)
	}
	if res, _ := bob.rawGet("/api/media/stream/tr-wonder", nil); res.StatusCode != 200 {
		t.Fatalf("bob stream: %d", res.StatusCode)
	}
	bob.mustDo(403, "PUT", fmt.Sprintf("/api/songs/%d/track", wonder), map[string]string{"track_id": "tr-wonder-demo"}, nil)
	bob.mustDo(403, "DELETE", fmt.Sprintf("/api/songs/%d/track", wonder), nil, nil)
	bob.mustDo(403, "PUT", fmt.Sprintf("/api/songs/%d/track/sections", wonder), map[string]any{"sections": []any{}}, nil)

	// Candidates: the demo shows up, and may be previewed by whoever searched.
	var cands struct {
		Candidates []trackCandidate `json:"candidates"`
	}
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/track/candidates", wonder), nil, &cands)
	if len(cands.Candidates) < 2 || cands.Candidates[0].ID != "tr-wonder" {
		t.Fatalf("candidates: %+v", cands)
	}
	if res, _ := bob.rawGet("/api/media/stream/tr-wonder-demo", nil); res.StatusCode != 200 {
		t.Fatalf("preview: %d", res.StatusCode)
	}
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/track/candidates?q=stairway", wonder), nil, &cands)
	if len(cands.Candidates) != 2 {
		t.Fatalf("manual search: %+v", cands)
	}
	// …but not by someone else.
	carol.mustDo(404, "GET", "/api/media/stream/tr-wonder-demo", nil, nil)

	// The owner picks another recording; sections go with the recording.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/track/sections", wonder),
		map[string]any{"sections": []map[string]any{{"line": 5, "label": "Chorus", "t": 60.123}, {"line": 0, "label": "Verse", "t": 12}}}, &tr)
	if len(tr.Sections) != 2 || tr.Sections[0].Label != "Verse" || tr.Sections[1].T != 60.12 {
		t.Fatalf("sections: %+v", tr.Sections)
	}
	alice.mustDo(400, "PUT", fmt.Sprintf("/api/songs/%d/track/sections", wonder), map[string]any{"sections": []map[string]any{{"line": 1, "t": -3}}}, nil)
	alice.mustDo(400, "PUT", fmt.Sprintf("/api/songs/%d/track", wonder), map[string]string{"track_id": "nope-not-there"}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/track", wonder), map[string]string{"track_id": "tr-wonder-demo"}, &tr)
	if tr.ChosenBy != "user" || tr.Track.ID != "tr-wonder-demo" || len(tr.Sections) != 0 {
		t.Fatalf("chosen: %+v", tr)
	}
	// A user's choice survives re-checks and renames.
	e.media.RunDue(context.Background())
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", wonder), map[string]any{"title": "Wonderwall"}, nil)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/track", wonder), nil, &tr)
	if tr.Track.ID != "tr-wonder-demo" {
		t.Fatalf("lost the choice: %+v", tr)
	}
	// "No recording".
	alice.mustDo(200, "DELETE", fmt.Sprintf("/api/songs/%d/track", wonder), nil, &tr)
	if tr.Status != "none" || tr.ChosenBy != "user" {
		t.Fatalf("none: %+v", tr)
	}
	carol.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d/track", wonder), nil, nil)
	// Back to automatic.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/track", wonder), map[string]any{"auto": true}, &tr)
	if tr.Track == nil || tr.Track.ID != "tr-wonder" || tr.ChosenBy != "auto" {
		t.Fatalf("auto: %+v", tr)
	}

	// A copy of the song keeps its recording.
	var cp struct {
		ID int64 `json:"id"`
	}
	bob.mustDo(201, "POST", fmt.Sprintf("/api/songs/%d/copy", wonder), nil, &cp)
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/track", cp.ID), nil, &tr)
	if tr.Track == nil || tr.Track.ID != "tr-wonder" || !tr.CanEdit {
		t.Fatalf("copy: %+v", tr)
	}

	// Lyrics: the synced set, ordered.
	var lyr Lyrics
	alice.mustDo(200, "GET", "/api/media/lyrics/tr-wonder", nil, &lyr)
	if !lyr.Synced || len(lyr.Lines) != 2 || lyr.Lines[0].T != 1000 || lyr.Lines[0].Text != "Sunday is gonna be the one" {
		t.Fatalf("lyrics: %+v", lyr)
	}
	alice.mustDo(200, "GET", "/api/media/lyrics/tr-stairs", nil, &lyr)
	if lyr.Synced || len(lyr.Lines) != 0 {
		t.Fatalf("no lyrics: %+v", lyr)
	}
	// Cover art, cached by the browser.
	res, body := alice.rawGet("/api/media/cover/mf-tr-wonder?size=5000", nil)
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "image/jpeg" || !strings.Contains(res.Header.Get("Cache-Control"), "max-age") ||
		!strings.HasSuffix(string(body), " 1200") {
		t.Fatalf("cover: %d %v %q", res.StatusCode, res.Header, body)
	}

	_ = carolID
	// The password (and tokens) never show up in a response or a log line.
	if strings.Contains(logs.String(), fakeNavPassword) || strings.Contains(logs.String(), "&t=") || strings.Contains(logs.String(), "?t=") {
		t.Fatalf("log leaks: %s", logs.String())
	}
}

func TestMediaRangeProxy(t *testing.T) {
	e := newMediaEnv(t, true)
	alice, _ := e.adminAndUser()
	wonder := alice.newMediaSong("Wonderwall", "Oasis", 258)
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/track", wonder), nil, nil)

	res, body := alice.rawGet("/api/media/stream/tr-wonder", nil)
	if res.StatusCode != 200 || len(body) != len(e.fake.audio) || res.Header.Get("Accept-Ranges") != "bytes" ||
		res.Header.Get("Content-Type") != "audio/mpeg" || res.Header.Get("Content-Length") != "100000" {
		t.Fatalf("full: %d %v (%d bytes)", res.StatusCode, res.Header, len(body))
	}
	res, body = alice.rawGet("/api/media/stream/tr-wonder", map[string]string{"Range": "bytes=1000-1999"})
	if res.StatusCode != 206 || res.Header.Get("Content-Range") != "bytes 1000-1999/100000" || !bytes.Equal(body, e.fake.audio[1000:2000]) {
		t.Fatalf("range: %d %v", res.StatusCode, res.Header)
	}
	res, _ = alice.rawGet("/api/media/stream/tr-wonder", map[string]string{"Range": "bytes=500000-"})
	if res.StatusCode != 416 {
		t.Fatalf("bad range: %d", res.StatusCode)
	}
	// If-Range with a stale validator: the whole file.
	res, body = alice.rawGet("/api/media/stream/tr-wonder", map[string]string{"Range": "bytes=0-9", "If-Range": `"old-etag"`})
	if res.StatusCode != 200 || len(body) != 100000 {
		t.Fatalf("if-range: %d %d", res.StatusCode, len(body))
	}

	// The browser going away ends the upstream request too.
	if err := e.store.saveTrack(SongTrack{SongID: wonder, TrackID: "tr-slow", ChosenBy: "user", CheckedAt: now()}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, "GET", e.srv.URL+"/api/media/stream/tr-slow", nil)
	resp, err := alice.hc.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 1000)
	if _, err := io.ReadFull(resp.Body, buf); err != nil {
		t.Fatal(err)
	}
	cancel()
	resp.Body.Close()
	select {
	case <-e.fake.slowGone:
	case <-time.After(5 * time.Second):
		t.Fatal("upstream stream not cancelled")
	}
	// An upstream error document is never passed off as audio.
	e.store.saveTrack(SongTrack{SongID: wonder, TrackID: "tr-gone", ChosenBy: "user", CheckedAt: now()})
	alice.mustDo(404, "GET", "/api/media/stream/tr-gone", nil, nil)
}

func TestMediaBackfillAndDown(t *testing.T) {
	e := newMediaEnv(t, true)
	alice, _ := e.adminAndUser()
	a := alice.newMediaSong("Wonderwall", "Oasis", 0)
	b := alice.newMediaSong("Untitled", "", 0)
	if n := e.media.RunDue(context.Background()); n != 1 {
		t.Fatalf("backfill searched %d", n)
	}
	if tr, err := e.store.songTrack(a); err != nil || tr.TrackID != "tr-wonder" {
		t.Fatalf("%+v %v", tr, err)
	}
	if _, err := e.store.songTrack(b); err != ErrNotFound {
		t.Fatal("untitled songs aren't searched")
	}
	if n := e.media.RunDue(context.Background()); n != 0 {
		t.Fatalf("nothing due, searched %d", n)
	}
	// A "no match" is searched again after 30 days.
	c := alice.newMediaSong("Unknown", "Nobody", 0)
	e.media.RunDue(context.Background())
	old := clock
	clock = func() time.Time { return old().Add(31 * 24 * time.Hour) }
	n := e.media.RunDue(context.Background())
	clock = old
	if n != 1 {
		t.Fatalf("recheck: %d", n)
	}
	_ = c

	// Server down: the song page still gets an answer, quickly.
	e.fake.srv.Close()
	d := alice.newMediaSong("Another", "Band", 0)
	var tr trackResponse
	start := time.Now()
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/track", d), nil, &tr)
	if tr.Status != "unavailable" || time.Since(start) > 10*time.Second {
		t.Fatalf("down: %+v", tr)
	}
	// An earlier match is still served.
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/track", a), nil, &tr)
	if tr.Track == nil {
		t.Fatalf("old match: %+v", tr)
	}
	alice.mustDo(502, "GET", fmt.Sprintf("/api/songs/%d/track/candidates", a), nil, nil)
}
