package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

const fakeYTKey = "AIzaFAKE-youtube-key-never-leak-0123456789"

// fakeYouTube is an in-process YouTube Data API v3 (search, videos) and
// oEmbed endpoint, shaped like the real answers.
type fakeYouTube struct {
	t        *testing.T
	srv      *httptest.Server
	mu       sync.Mutex
	searches int
	details  int
	oembeds  int
	queries  []string
	videos   map[string]map[string]any // id → videos.list item
	status   int                       // non-zero: search/videos answer this
	quota    bool                      // search answers 403 quotaExceeded
	private  map[string]bool
}

func ytItem(id, title, channel string, dur int, embeddable bool, blocked ...string) map[string]any {
	cd := map[string]any{"duration": fmt.Sprintf("PT%dM%dS", dur/60, dur%60), "dimension": "2d", "definition": "hd"}
	if len(blocked) > 0 {
		cd["regionRestriction"] = map[string]any{"blocked": blocked}
	}
	return map[string]any{
		"kind": "youtube#video", "id": id,
		"snippet": map[string]any{"title": title, "channelTitle": channel, "channelId": "UC" + id, "liveBroadcastContent": "none",
			"thumbnails": map[string]any{"medium": map[string]any{"url": "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg"}}},
		"contentDetails": cd,
		"status":         map[string]any{"embeddable": embeddable, "privacyStatus": "public"},
	}
}

func newFakeYouTube(t *testing.T) *fakeYouTube {
	f := &fakeYouTube{t: t, videos: map[string]map[string]any{}, private: map[string]bool{"privateVid1": true}}
	for _, v := range []map[string]any{
		ytItem("wwTopic0001", "Wonderwall (Remastered)", "Oasis - Topic", 259, true),
		ytItem("wwOfficialV", "Oasis - Wonderwall (Official Video)", "Oasis", 278, true),
		ytItem("wwCover0001", "Wonderwall - Oasis (acoustic cover)", "Joe Strums", 251, true),
		ytItem("wwLesson001", "Wonderwall Guitar Lesson - Oasis - Easy Chords", "Guitar Teacher", 900, true),
		ytItem("wwLive00001", "Oasis - Wonderwall (Live at Knebworth 1996)", "Oasis", 290, true),
		ytItem("wwKaraoke01", "Wonderwall (Karaoke Version)", "Sing King", 258, true),
		ytItem("wwReact0001", "First Time Hearing Oasis - Wonderwall REACTION", "Reacts Daily", 600, true),
		ytItem("wwNoEmbed01", "Oasis - Wonderwall", "Some Uploader", 258, false),
		ytItem("wwBlocked01", "Oasis - Wonderwall (HQ)", "Oasis Fan", 258, true, "US", "DE"),
		ytItem("xyNothing01", "Completely Unrelated Vlog", "Vlogger", 700, true),
	} {
		f.videos[v["id"].(string)] = v
	}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeYouTube) serve(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	w.Header().Set("Content-Type", "application/json")
	if r.URL.Path == "/oembed" {
		f.mu.Lock()
		f.oembeds++
		f.mu.Unlock()
		if q.Get("key") != "" {
			f.t.Error("the API key was sent to oEmbed")
		}
		id, _, ok := parseYouTubeURL(q.Get("url"))
		switch {
		case q.Get("format") != "json" || !ok:
			w.WriteHeader(400)
			io.WriteString(w, "Bad Request")
		case f.private[id]:
			w.WriteHeader(401)
			io.WriteString(w, "Unauthorized")
		case f.videos[id] != nil || strings.HasPrefix(id, "ok"):
			title, channel := "A pasted video", "Someone"
			if v := f.videos[id]; v != nil {
				sn := v["snippet"].(map[string]any)
				title, channel = sn["title"].(string), sn["channelTitle"].(string)
			}
			json.NewEncoder(w).Encode(map[string]any{"title": title, "author_name": channel, "author_url": "https://www.youtube.com/@x",
				"type": "video", "height": 113, "width": 200, "version": "1.0", "provider_name": "YouTube",
				"provider_url": "https://www.youtube.com/", "thumbnail_url": "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg",
				"html": "<iframe></iframe>"})
		default:
			w.WriteHeader(404)
			io.WriteString(w, "Not Found")
		}
		return
	}
	if q.Get("key") != fakeYTKey {
		w.WriteHeader(400)
		io.WriteString(w, `{"error":{"code":400,"message":"API key not valid.","errors":[{"reason":"badRequest"}]}}`)
		return
	}
	f.mu.Lock()
	status, quota := f.status, f.quota
	f.mu.Unlock()
	if status != 0 {
		w.WriteHeader(status)
		// A server error that echoes the request, key and all.
		io.WriteString(w, `{"error":{"code":500,"message":"backend error for `+r.URL.String()+`"}}`)
		return
	}
	switch r.URL.Path {
	case "/youtube/v3/search":
		if quota {
			w.WriteHeader(403)
			io.WriteString(w, `{"error":{"code":403,"message":"quota","errors":[{"reason":"quotaExceeded","domain":"youtube.quota"}]}}`)
			return
		}
		if q.Get("type") != "video" || q.Get("videoCategoryId") != "10" || q.Get("part") != "snippet" {
			f.t.Errorf("search params: %v", q)
		}
		f.mu.Lock()
		f.searches++
		f.queries = append(f.queries, q.Get("q"))
		f.mu.Unlock()
		terms := strings.Fields(strings.ToLower(q.Get("q")))
		var items []any
		for _, id := range sortedKeys(f.videos) {
			v := f.videos[id]
			sn := v["snippet"].(map[string]any)
			hay := strings.ToLower(sn["title"].(string) + " " + sn["channelTitle"].(string))
			hit := false
			for _, t := range terms {
				if strings.Contains(hay, t) {
					hit = true
				}
			}
			if hit && len(items) < 10 {
				items = append(items, map[string]any{"kind": "youtube#searchResult", "id": map[string]any{"kind": "youtube#video", "videoId": id},
					"snippet": map[string]any{"title": strings.ReplaceAll(sn["title"].(string), "'", "&#39;"), "channelTitle": sn["channelTitle"], "channelId": sn["channelId"]}})
			}
		}
		json.NewEncoder(w).Encode(map[string]any{"kind": "youtube#searchListResponse", "items": items, "pageInfo": map[string]any{"totalResults": len(items)}})
	case "/youtube/v3/videos":
		f.mu.Lock()
		f.details++
		f.mu.Unlock()
		var items []any
		for _, id := range strings.Split(q.Get("id"), ",") {
			if v := f.videos[id]; v != nil {
				items = append(items, v)
			}
		}
		json.NewEncoder(w).Encode(map[string]any{"kind": "youtube#videoListResponse", "items": items})
	default:
		w.WriteHeader(404)
	}
}

func sortedKeys(m map[string]map[string]any) []string {
	var ks []string
	for k := range m {
		ks = append(ks, k)
	}
	for i := 1; i < len(ks); i++ {
		for j := i; j > 0 && ks[j] < ks[j-1]; j-- {
			ks[j], ks[j-1] = ks[j-1], ks[j]
		}
	}
	return ks
}

func (f *fakeYouTube) config(key bool) YouTubeConfig {
	c := DefaultYouTubeConfig()
	c.APIBase = f.srv.URL + "/youtube/v3"
	c.OEmbedURL = f.srv.URL + "/oembed"
	if key {
		c.APIKey = fakeYTKey
	}
	return c
}

func (f *fakeYouTube) counts() (searches, details, oembeds int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.searches, f.details, f.oembeds
}

// newYTEnv: the app with Navidrome (on or off) and the fake YouTube.
func newYTEnv(t *testing.T, nav, key bool) (*mediaEnv, *fakeYouTube) {
	e := newMediaEnv(t, nav)
	f := newFakeYouTube(t)
	e.media.yt = NewYouTube(e.store, f.config(key))
	return e, f
}

func TestMigration16To17(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:16] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 16")
	for _, q := range []string{
		`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`,
		`INSERT INTO songs (owner_id, title, artist, content, created_at, updated_at) VALUES (1, 'Wonderwall', 'Oasis', '[ch]G[/ch] x', '2026-01-01T00:00:00Z', 'x')`,
		`INSERT INTO song_tracks (song_id, track_id, title, chosen_by, sections, checked_at) VALUES (1, 'tr-1', 'Wonderwall', 'user', '[{"line":0,"label":"Verse","t":3}]', '2026-01-01T00:00:00Z')`,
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
	if v < 17 || v != len(migrations) {
		t.Fatalf("version %d", v)
	}
	tr, err := s.songTrack(1)
	if err != nil || tr.TrackID != "tr-1" || len(tr.Sections) != 1 {
		t.Fatalf("song_tracks kept: %+v %v", tr, err)
	}
	if _, err := s.songVideo(1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("no video yet: %v", err)
	}
	if err := s.saveVideo(SongVideo{SongID: 1, VideoID: "wwTopic0001", ChosenBy: "user", ChosenUser: 1, CheckedAt: now()}); err != nil {
		t.Fatal(err)
	}
	if err := s.saveUserVideo(1, 1, UserVideo{Source: "youtube"}); err != nil {
		t.Fatal(err)
	}
	// Bad values are refused by the schema.
	if _, err := s.db.Exec(`INSERT INTO user_song_videos (user_id, song_id, source, updated_at) VALUES (1, 1, 'spotify', 'x')`); err == nil {
		t.Fatal("bad source accepted")
	}
	// Deleting the song takes its video and the personal choice along.
	if _, err := s.db.Exec("DELETE FROM songs WHERE id = 1"); err != nil {
		t.Fatal(err)
	}
	var n int
	s.db.QueryRow("SELECT (SELECT COUNT(*) FROM song_videos) + (SELECT COUNT(*) FROM user_song_videos)").Scan(&n)
	if n != 0 {
		t.Fatalf("%d rows left", n)
	}
	checkIndex(t, s)
}

func TestParseYouTubeURL(t *testing.T) {
	const id = "dQw4w9WgXcQ"
	good := []struct {
		in    string
		start float64
	}{
		{id, 0},
		{"  " + id + "\n", 0},
		{"https://www.youtube.com/watch?v=" + id, 0},
		{"http://youtube.com/watch?v=" + id + "&list=PL123&index=2", 0},
		{"youtube.com/watch?v=" + id, 0},
		{"www.youtube.com/watch?feature=share&v=" + id, 0},
		{"https://m.youtube.com/watch?v=" + id + "&t=42", 42},
		{"https://music.youtube.com/watch?v=" + id + "&si=abc", 0},
		{"https://youtu.be/" + id, 0},
		{"https://youtu.be/" + id + "?t=1m30s", 90},
		{"https://youtu.be/" + id + "?si=xyz&t=90s", 90},
		{"youtu.be/" + id + "?t=1h2m3s", 3723},
		{"https://www.youtube.com/shorts/" + id, 0},
		{"https://youtube.com/shorts/" + id + "?feature=share", 0},
		{"https://www.youtube.com/embed/" + id + "?start=15", 15},
		{"https://www.youtube-nocookie.com/embed/" + id, 0},
		{"https://www.youtube.com/live/" + id + "?si=a", 0},
		{"https://www.youtube.com/v/" + id, 0},
		{"https://www.youtube.com/watch?v=" + id + "#t=2m", 120},
		{"HTTPS://WWW.YOUTUBE.COM/watch?v=" + id, 0},
		{"https://www.youtube.com:443/watch?v=" + id, 0},
		{"https://www.youtube.com/watch?v=" + id + "&t=junk", 0},
		{"https://www.youtube.com/watch?v=" + id + "&t=99999999", 0},
	}
	for _, c := range good {
		got, start, ok := parseYouTubeURL(c.in)
		if !ok || got != id || start != c.start {
			t.Errorf("%q: got %q %v %v, want %q %v", c.in, got, start, ok, id, c.start)
		}
	}
	bad := []string{
		"", "   ", "hello", "dQw4w9WgXc", "dQw4w9WgXcQQ", "dQw4w9WgXc!", "dQw4w9WgXc/",
		"https://www.youtube.com/", "https://www.youtube.com/watch", "https://www.youtube.com/watch?v=", "https://www.youtube.com/watch?v=short",
		"https://www.youtube.com/watch?v=dQw4w9WgXcQ_toolong", "https://www.youtube.com/channel/UC123", "https://www.youtube.com/@someone",
		"https://www.youtube.com/playlist?list=PL123", "https://youtu.be/", "https://youtu.be/short",
		"https://www.youtube.com.evil.com/watch?v=" + id, "https://evilyoutube.com/watch?v=" + id, "https://youtube.com@evil.com/watch?v=" + id,
		"https://user:pw@youtube.com/watch?v=" + id, "javascript:alert(1)//youtube.com/watch?v=" + id, "ftp://youtube.com/watch?v=" + id,
		"https://www.youtube.com:8080/watch?v=" + id, "https://vimeo.com/123456", "https://example.com/?v=" + id,
		"https://www.youtube.com/shorts/", "https://www.youtube.com/embed/../../" + id, "<script>" + id,
		strings.Repeat("a", 3000),
	}
	for _, in := range bad {
		if got, _, ok := parseYouTubeURL(in); ok {
			t.Errorf("%q: accepted as %q", in, got)
		}
	}
	for in, want := range map[string]int{"PT4M13S": 253, "PT1H2M3S": 3723, "PT45S": 45, "PT3M": 180, "P1DT1S": 86401, "P0D": 0, "junk": 0, "": 0} {
		if got := parseISODuration(in); got != want {
			t.Errorf("duration %q = %d, want %d", in, got, want)
		}
	}
}

func ytv(id, title, channel string, dur int) ytVideo {
	return ytVideo{ID: id, Title: title, Channel: channel, Duration: dur, Embeddable: true}
}

func TestVideoRanking(t *testing.T) {
	cases := []struct {
		name          string
		title, artist string
		dur           int
		vids          []ytVideo
		want          string // the top result
		auto          bool   // confident enough to use unasked
	}{
		{"topic beats official video and covers", "Wonderwall", "Oasis", 258, []ytVideo{
			ytv("cover000001", "Wonderwall - Oasis (Cover)", "Joe Strums", 255),
			ytv("official001", "Oasis - Wonderwall (Official Video)", "Oasis", 278),
			ytv("topic000001", "Wonderwall (Remastered)", "Oasis - Topic", 259),
		}, "topic000001", true},
		{"official video when there's no topic upload", "Wonderwall", "Oasis", 0, []ytVideo{
			ytv("lesson00001", "Wonderwall Guitar Lesson - Oasis", "Guitar Teacher", 900),
			ytv("live0000001", "Oasis - Wonderwall (Live at Knebworth)", "Oasis", 290),
			ytv("official001", "Oasis - Wonderwall (Official Video)", "OasisVEVO", 278),
		}, "official001", true},
		{"live wanted", "Hotel California (Live)", "Eagles", 0, []ytVideo{
			ytv("studio00001", "Eagles - Hotel California (Official Audio)", "Eagles", 391),
			ytv("live0000001", "Eagles - Hotel California (Live 1977)", "Eagles", 430),
		}, "live0000001", true},
		{"cover wanted", "Hurt (Cover)", "Johnny Cash", 0, []ytVideo{
			ytv("cover000001", "Johnny Cash - Hurt (Cover)", "Johnny Cash", 218),
			ytv("karaoke0001", "Hurt (Karaoke)", "Sing King", 218),
		}, "cover000001", true},
		{"length breaks a tie", "Creep", "Radiohead", 238, []ytVideo{
			ytv("radioedit01", "Radiohead - Creep", "Radiohead", 216),
			ytv("album000001", "Radiohead - Creep", "Radiohead", 239),
		}, "album000001", true},
		{"reaction and karaoke only: nothing confident", "Africa", "Toto", 295, []ytVideo{
			ytv("react000001", "Toto - Africa REACTION", "Reacts Daily", 700),
			ytv("karaoke0001", "Africa (Karaoke Version) - Toto", "Sing King", 296),
		}, "karaoke0001", false},
		{"wrong song: nothing confident", "Yesterday", "The Beatles", 0, []ytVideo{
			ytv("other000001", "The Beatles - Let It Be (Official Video)", "The Beatles", 243),
		}, "other000001", false},
	}
	for _, c := range cases {
		ranked := rankVideos(c.title, c.artist, c.dur, c.vids, "US")
		if len(ranked) == 0 || ranked[0].ID != c.want {
			t.Errorf("%s: ranked %+v", c.name, ranked)
			continue
		}
		if got := pickVideo(ranked) != nil; got != c.auto {
			t.Errorf("%s: auto = %v (top %+v)", c.name, got, ranked[0])
		}
	}
	// Reasons say why.
	r := rankVideos("Wonderwall", "Oasis", 258, []ytVideo{ytv("topic000001", "Wonderwall (Remastered)", "Oasis - Topic", 259)}, "")
	if r[0].Reason() != "Official audio · Length matches" {
		t.Errorf("reason: %q", r[0].Reason())
	}
	r = rankVideos("Wonderwall", "Oasis", 0, []ytVideo{ytv("cover000001", "Wonderwall (acoustic cover)", "Joe", 0)}, "")
	if len(r[0].Reasons) == 0 || r[0].Reasons[0] != "Cover" {
		t.Errorf("cover reason: %+v", r[0])
	}
	// Videos that can't play here are left out.
	blocked := ytv("blocked0001", "Oasis - Wonderwall", "Oasis", 258)
	blocked.Blocked = []string{"us"}
	only := ytv("onlyjp00001", "Oasis - Wonderwall", "Oasis", 258)
	only.Allowed = []string{"JP"}
	noEmbed := ytv("noembed0001", "Oasis - Wonderwall", "Oasis", 258)
	noEmbed.Embeddable = false
	live := ytv("stream00001", "Oasis - Wonderwall", "Oasis", 0)
	live.Live = true
	if r := rankVideos("Wonderwall", "Oasis", 258, []ytVideo{blocked, only, noEmbed, live}, "US"); len(r) != 0 {
		t.Errorf("unplayable kept: %+v", r)
	}
	if r := rankVideos("Wonderwall", "Oasis", 258, []ytVideo{blocked, only}, ""); len(r) != 2 {
		t.Errorf("no region: %+v", r)
	}
}

func TestYouTubeSearchCacheBudgetAndRateLimit(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	f := newFakeYouTube(t)
	cfg := f.config(true)
	cfg.DailySearches = 3
	cfg.UserSearchesPerHour = 2
	y := NewYouTube(store, cfg)
	ctx := context.Background()
	cur := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	clock = func() time.Time { return cur }
	t.Cleanup(func() { clock = time.Now })

	vids, err := y.Search(ctx, 1, "Oasis  Wonderwall")
	if err != nil || len(vids) == 0 {
		t.Fatalf("search: %v %v", vids, err)
	}
	for _, v := range vids {
		if v.ID == "wwTopic0001" && (v.Duration != 259 || v.Channel != "Oasis - Topic") {
			t.Fatalf("details not merged: %+v", v)
		}
		if v.ID == "wwNoEmbed01" && v.Embeddable {
			t.Fatal("embeddable from videos.list ignored")
		}
	}
	// The same query again (any spacing or case): the cache, no quota.
	if _, err := y.Search(ctx, 2, "oasis wonderwall"); err != nil {
		t.Fatal(err)
	}
	if s, d, _ := f.counts(); s != 1 || d != 1 {
		t.Fatalf("searches %d details %d, want 1 and 1", s, d)
	}
	if n, units := store.ytUsage(ytDay(cur)); n != 1 || units != 101 {
		t.Fatalf("usage: %d searches %d units", n, units)
	}
	// Per person: 2 an hour.
	if _, err := y.Search(ctx, 1, "creep"); err != nil {
		t.Fatal(err)
	}
	if _, err := y.Search(ctx, 1, "africa"); !errors.Is(err, errYTRateLimited) {
		t.Fatalf("rate limit: %v", err)
	}
	// Cached answers are still free for them.
	if _, err := y.Search(ctx, 1, "oasis wonderwall"); err != nil {
		t.Fatal(err)
	}
	// Someone else: the server's budget (3 a day) runs out after one more.
	if _, err := y.Search(ctx, 3, "yesterday"); err != nil {
		t.Fatal(err)
	}
	if _, err := y.Search(ctx, 3, "hurt"); !errors.Is(err, errYTBudget) {
		t.Fatalf("budget: %v", err)
	}
	if s, _, _ := f.counts(); s != 3 {
		t.Fatalf("searches %d", s)
	}
	// A new Pacific day: the budget is back; an hour later, so is the person's limit.
	cur = cur.Add(24 * time.Hour)
	if _, err := y.Search(ctx, 1, "africa"); err != nil {
		t.Fatalf("next day: %v", err)
	}
	// After 30 days the cached search is done again.
	cur = cur.Add(31 * 24 * time.Hour)
	if _, err := y.Search(ctx, 4, "oasis wonderwall"); err != nil {
		t.Fatal(err)
	}
	if s, _, _ := f.counts(); s != 5 {
		t.Fatalf("searches %d, want 5", s)
	}
	// YouTube saying the quota is gone stops searches for the day.
	f.mu.Lock()
	f.quota = true
	f.mu.Unlock()
	if _, err := y.Search(ctx, 5, "something new"); !errors.Is(err, errYTBudget) {
		t.Fatalf("quotaExceeded: %v", err)
	}
	f.mu.Lock()
	f.quota = false
	f.mu.Unlock()
	if _, err := y.Search(ctx, 5, "something else"); !errors.Is(err, errYTBudget) {
		t.Fatalf("after quotaExceeded: %v", err)
	}
	if _, units := store.ytUsage(ytDay(cur)); units < ytDailyUnits {
		t.Fatalf("units %d", units)
	}
	// Without a key there's no searching at all.
	if _, err := NewYouTube(store, f.config(false)).Search(ctx, 1, "x"); !errors.Is(err, errYTNoKey) {
		t.Fatalf("no key: %v", err)
	}
	// The Pacific day.
	if d := ytDay(time.Date(2026, 12, 19, 7, 59, 0, 0, time.UTC)); d != "2026-12-18" {
		t.Fatalf("pacific day %s", d)
	}
}

type videoState struct {
	Search        bool          `json:"search"`
	Status        string        `json:"status"`
	Video         *videoInfo    `json:"video"`
	SongVideo     *videoInfo    `json:"song_video"`
	ChosenBy      string        `json:"chosen_by"`
	Reason        string        `json:"reason"`
	Personal      bool          `json:"personal"`
	Sections      []SectionMark `json:"sections"`
	SourcePref    string        `json:"source_pref"`
	DefaultSource string        `json:"default_source"`
	CanEdit       bool          `json:"can_edit"`
	SearchURL     string        `json:"search_url"`
}

func TestVideoFindOnDemand(t *testing.T) {
	e, f := newYTEnv(t, false, true)
	alice, _ := e.adminAndUser()
	id := alice.newMediaSong("Wonderwall", "Oasis", 258)
	p := fmt.Sprintf("/api/songs/%d/video", id)

	// Opening the song page searches nothing.
	var st videoState
	alice.mustDo(200, "GET", p, nil, &st)
	if st.Status != "unsearched" || st.Video != nil || !st.Search || !strings.Contains(st.SearchURL, "search_query=Oasis+Wonderwall") {
		t.Fatalf("state: %+v", st)
	}
	if s, _, _ := f.counts(); s != 0 {
		t.Fatal("searched before the player was opened")
	}
	// Opening the player does.
	alice.mustDo(200, "POST", p+"/find", nil, &st)
	if st.Status != "matched" || st.Video == nil || st.Video.ID != "wwTopic0001" || st.ChosenBy != "auto" || st.DefaultSource != "youtube" ||
		!strings.Contains(st.Reason, "Official audio") {
		t.Fatalf("found: %+v", st)
	}
	alice.mustDo(200, "POST", p+"/find", nil, &st)
	if s, _, _ := f.counts(); s != 1 {
		t.Fatalf("searched %d times", s)
	}
	// Candidates come from the cache.
	var cands struct {
		Search     bool             `json:"search"`
		Candidates []videoCandidate `json:"candidates"`
	}
	alice.mustDo(200, "GET", p+"/candidates", nil, &cands)
	if !cands.Search || len(cands.Candidates) < 4 || cands.Candidates[0].ID != "wwTopic0001" {
		t.Fatalf("candidates: %+v", cands)
	}
	for _, c := range cands.Candidates {
		if c.ID == "wwNoEmbed01" || c.ID == "wwBlocked01" {
			t.Fatalf("unplayable candidate %s", c.ID)
		}
	}
	if s, _, _ := f.counts(); s != 1 {
		t.Fatalf("candidates searched again")
	}
	// A copy of the song brings the video along.
	var copied struct {
		ID      int64 `json:"id"`
		Existed bool  `json:"existed"`
	}
	alice.mustDo(200, "POST", fmt.Sprintf("/api/songs/%d/copy", id), nil, &copied)
	if copied.ID != 0 && copied.ID != id {
		var cs videoState
		alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d/video", copied.ID), nil, &cs)
		if cs.Video == nil || cs.Video.ID != "wwTopic0001" {
			t.Fatalf("copy: %+v", cs)
		}
	}
	// Renaming drops the automatic match.
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", id), map[string]any{"title": "Champagne Supernova"}, nil)
	alice.mustDo(200, "GET", p, nil, &st)
	if st.Video != nil || st.Status != "unsearched" {
		t.Fatalf("after rename: %+v", st)
	}

	// Without a key: nothing is searched; paste a link instead.
	e2, f2 := newYTEnv(t, false, false)
	a2, _ := e2.adminAndUser()
	id2 := a2.newMediaSong("Wonderwall", "Oasis", 258)
	p2 := fmt.Sprintf("/api/songs/%d/video", id2)
	a2.mustDo(200, "POST", p2+"/find", nil, &st)
	if st.Search || st.Status != "unsearched" || st.Video != nil {
		t.Fatalf("no key: %+v", st)
	}
	a2.mustDo(200, "GET", p2+"/candidates", nil, &cands)
	if cands.Search || len(cands.Candidates) != 0 {
		t.Fatalf("no key candidates: %+v", cands)
	}
	if s, d, _ := f2.counts(); s+d != 0 {
		t.Fatal("API called without a key")
	}
	var chk struct {
		Video videoInfo `json:"video"`
	}
	a2.mustDo(200, "POST", "/api/youtube/check", map[string]any{"url": "https://youtu.be/wwOfficialV?t=12"}, &chk)
	if chk.Video.ID != "wwOfficialV" || chk.Video.Title != "Oasis - Wonderwall (Official Video)" || chk.Video.Channel != "Oasis" || chk.Video.Start != 12 {
		t.Fatalf("check: %+v", chk)
	}
	a2.mustDo(400, "POST", "/api/youtube/check", map[string]any{"url": "https://vimeo.com/1"}, nil)
	a2.mustDo(400, "POST", "/api/youtube/check", map[string]any{"url": "https://youtu.be/nope0000000"}, nil)
	a2.mustDo(400, "POST", "/api/youtube/check", map[string]any{"url": "https://youtu.be/privateVid1"}, nil)
	a2.mustDo(200, "PUT", p2, map[string]any{"url": "https://www.youtube.com/watch?v=okPasted001&t=1m5s"}, &st)
	if st.Video == nil || st.Video.ID != "okPasted001" || st.Video.Start != 65 || st.ChosenBy != "user" || st.DefaultSource != "youtube" {
		t.Fatalf("pasted: %+v", st)
	}
	if s, d, _ := f2.counts(); s+d != 0 {
		t.Fatal("API called without a key")
	}
}

func TestVideoPrecedence(t *testing.T) {
	// The rule on its own.
	nav := func(id, by, at string) *SongTrack { return &SongTrack{TrackID: id, ChosenBy: by, CheckedAt: at} }
	vid := func(id, by, at string) *SongVideo { return &SongVideo{VideoID: id, ChosenBy: by, CheckedAt: at} }
	const t1, t2 = "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"
	for _, c := range []struct {
		name string
		n    *SongTrack
		v    *SongVideo
		want string
	}{
		{"nothing", nil, nil, ""},
		{"navidrome off, no video", nil, vid("", "auto", t1), ""},
		{"navidrome match", nav("tr", "auto", t1), nil, "navidrome"},
		{"navidrome beats an automatic video", nav("tr", "auto", t1), vid("yt", "auto", t2), "navidrome"},
		{"a hand-picked video beats an automatic recording", nav("tr", "auto", t2), vid("yt", "user", t1), "youtube"},
		{"the later of two hand-picked: recording", nav("tr", "user", t2), vid("yt", "user", t1), "navidrome"},
		{"the later of two hand-picked: video", nav("tr", "user", t1), vid("yt", "user", t2), "youtube"},
		{"no recording found: the automatic video", nav("", "auto", t1), vid("yt", "auto", t1), "youtube"},
		{"editor said no video", nav("tr", "auto", t1), vid("", "user", t2), "navidrome"},
		{"only a video", nil, vid("yt", "auto", t1), "youtube"},
	} {
		if got := defaultSource(c.n, c.v); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}

	// Through the API, with Navidrome on.
	e, f := newYTEnv(t, true, true)
	alice, _ := e.adminAndUser()
	cur := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	clock = func() time.Time { return cur }
	t.Cleanup(func() { clock = time.Now })
	id := alice.newMediaSong("Wonderwall", "Oasis", 258)
	p := fmt.Sprintf("/api/songs/%d", id)
	var tr trackResponse
	alice.mustDo(200, "GET", p+"/track", nil, &tr)
	if tr.Track == nil || tr.Track.ID != "tr-wonder" || tr.ChosenBy != "auto" {
		t.Fatalf("navidrome: %+v", tr)
	}
	var st videoState
	alice.mustDo(200, "GET", p+"/video", nil, &st)
	if st.DefaultSource != "navidrome" {
		t.Fatalf("default: %+v", st)
	}
	// Asking YouTube anyway (the source switcher): an automatic video doesn't take over.
	alice.mustDo(200, "POST", p+"/video/find", nil, &st)
	if st.Video == nil || st.DefaultSource != "navidrome" {
		t.Fatalf("auto video: %+v", st)
	}
	// An editor's pick does.
	cur = cur.Add(time.Minute)
	alice.mustDo(200, "PUT", p+"/video", map[string]any{"video_id": "wwOfficialV"}, &st)
	if st.Video.ID != "wwOfficialV" || st.ChosenBy != "user" || st.DefaultSource != "youtube" {
		t.Fatalf("manual video: %+v", st)
	}
	// Then picking the recording by hand, later, wins back.
	cur = cur.Add(time.Minute)
	alice.mustDo(200, "PUT", p+"/track", map[string]any{"track_id": "tr-wonder"}, nil)
	alice.mustDo(200, "GET", p+"/video", nil, &st)
	if st.DefaultSource != "navidrome" {
		t.Fatalf("manual recording later: %+v", st)
	}
	// Back to automatic: the hand-picked recording stays the default.
	alice.mustDo(200, "PUT", p+"/video", map[string]any{"auto": true}, &st)
	if st.ChosenBy != "" || st.Video != nil || st.DefaultSource != "navidrome" {
		t.Fatalf("auto again: %+v", st)
	}
	// A personal source preference is stored, not applied to the default.
	alice.mustDo(200, "PUT", p+"/video/source", map[string]any{"source": "youtube"}, &st)
	if st.SourcePref != "youtube" || st.DefaultSource != "navidrome" {
		t.Fatalf("pref: %+v", st)
	}
	alice.mustDo(400, "PUT", p+"/video/source", map[string]any{"source": "spotify"}, nil)
	_ = f
}

func TestVideoPermissions(t *testing.T) {
	e, _ := newYTEnv(t, false, false)
	alice, bob, carol, bobID, carolID := e.threeUsers()
	id := alice.newMediaSong("Wonderwall", "Oasis", 258)
	p := fmt.Sprintf("/api/songs/%d/video", id)
	// Strangers see nothing.
	bob.mustDo(404, "GET", p, nil, nil)
	bob.mustDo(404, "PUT", p, map[string]any{"video_id": "okPasted001", "for": "me"}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", id, bobID), map[string]any{}, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", id, carolID), map[string]any{"permission": "edit"}, nil)

	alice.mustDo(200, "PUT", p, map[string]any{"video_id": "wwTopic0001"}, nil)
	alice.mustDo(200, "PUT", p+"/sections", map[string]any{"sections": []SectionMark{{Line: 0, Label: "Verse", T: 12.5}}}, nil)
	var st videoState
	bob.mustDo(200, "GET", p, nil, &st)
	if st.Video == nil || st.Video.ID != "wwTopic0001" || st.CanEdit || st.Personal || len(st.Sections) != 1 {
		t.Fatalf("viewer sees the song's video: %+v", st)
	}
	// A viewer can't change the song's video, say there's none, or map it.
	bob.mustDo(403, "PUT", p, map[string]any{"video_id": "okPasted001"}, nil)
	bob.mustDo(403, "PUT", p, map[string]any{"video_id": "okPasted001", "for": "song"}, nil)
	bob.mustDo(403, "PUT", p, map[string]any{"none": true}, nil)
	bob.mustDo(403, "PUT", p, map[string]any{"auto": true}, nil)
	bob.mustDo(403, "PUT", p+"/sections", map[string]any{"sections": []SectionMark{}}, nil)
	bob.mustDo(400, "PUT", p, map[string]any{"video_id": "okPasted001", "for": "everyone"}, nil)
	// …but can pick one for himself.
	bob.mustDo(200, "PUT", p, map[string]any{"url": "https://youtu.be/okPasted001?t=30", "for": "me"}, &st)
	if st.Video == nil || st.Video.ID != "okPasted001" || st.Video.Start != 30 || !st.Personal || st.SongVideo.ID != "wwTopic0001" ||
		len(st.Sections) != 0 || st.SourcePref != "youtube" {
		t.Fatalf("personal: %+v", st)
	}
	// Nobody else sees it.
	alice.mustDo(200, "GET", p, nil, &st)
	if st.Video.ID != "wwTopic0001" || st.Personal {
		t.Fatalf("owner: %+v", st)
	}
	carol.mustDo(200, "GET", p, nil, &st)
	if st.Video.ID != "wwTopic0001" || !st.CanEdit {
		t.Fatalf("editor: %+v", st)
	}
	// An editor can change the song's video; bob still has his own.
	carol.mustDo(200, "PUT", p, map[string]any{"url": "https://www.youtube.com/watch?v=wwOfficialV", "for": "song"}, &st)
	if st.Video.ID != "wwOfficialV" || len(st.Sections) != 0 {
		t.Fatalf("editor's pick (new video, no marks): %+v", st)
	}
	bob.mustDo(200, "GET", p, nil, &st)
	if st.Video.ID != "okPasted001" || st.SongVideo.ID != "wwOfficialV" {
		t.Fatalf("bob keeps his: %+v", st)
	}
	bob.mustDo(200, "DELETE", p+"/me", nil, &st)
	if st.Video.ID != "wwOfficialV" || st.Personal || st.SourcePref != "youtube" {
		t.Fatalf("bob back to the song's: %+v", st)
	}
	// An editor says there's no video.
	carol.mustDo(200, "PUT", p, map[string]any{"none": true}, &st)
	if st.Video != nil || st.Status != "none" || st.ChosenBy != "user" {
		t.Fatalf("none: %+v", st)
	}
	// Junk is refused.
	alice.mustDo(400, "PUT", p, map[string]any{"url": "https://example.com/watch?v=okPasted001"}, nil)
	alice.mustDo(400, "PUT", p, map[string]any{"video_id": "../../etc/pa"}, nil)
	alice.mustDo(400, "PUT", p, map[string]any{"video_id": "okPasted001", "start": -3}, nil)
	alice.mustDo(400, "PUT", p, map[string]any{"video_id": "privateVid1"}, nil)
	// Public share links have no player.
	anon := e.client()
	anon.mustDo(401, "GET", p, nil, nil)
}

func TestYouTubeKeyNeverLeaks(t *testing.T) {
	var logs bytes.Buffer
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	e, f := newYTEnv(t, false, true)
	alice, bob := e.adminAndUser()
	id := alice.newMediaSong("Wonderwall", "Oasis", 258)
	p := fmt.Sprintf("/api/songs/%d/video", id)

	var bodies []string
	get := func(c *client, method, path string, body any) int {
		res, b := c.rawReq(method, path, body)
		bodies = append(bodies, string(b))
		return res.StatusCode
	}
	get(alice, "GET", "/api/media/status", nil)
	get(alice, "POST", p+"/find", nil)
	get(alice, "GET", p+"/candidates?q=oasis", nil)
	get(alice, "GET", p, nil)
	get(alice, "GET", "/api/admin/stats", nil)
	get(bob, "GET", "/api/media/status", nil)
	// Errors upstream: a server error that echoes the key, then a dead server.
	f.mu.Lock()
	f.status = 500
	f.mu.Unlock()
	if c := get(alice, "GET", p+"/candidates?q=fresh+query", nil); c != http.StatusFailedDependency {
		t.Fatalf("upstream error: %d", c)
	}
	e.media.yt.cfg.APIBase = "http://127.0.0.1:1/youtube/v3"
	if c := get(alice, "GET", p+"/candidates?q=another+query", nil); c != http.StatusFailedDependency {
		t.Fatalf("dead upstream: %d", c)
	}
	_, err := e.media.yt.Search(context.Background(), 99, "yet another")
	if err == nil || strings.Contains(err.Error(), fakeYTKey) {
		t.Fatalf("error: %v", err)
	}
	for _, b := range bodies {
		if strings.Contains(b, fakeYTKey) || strings.Contains(b, "AIza") {
			t.Fatalf("key in a response: %s", b)
		}
	}
	if strings.Contains(logs.String(), fakeYTKey) {
		t.Fatalf("key in the log:\n%s", logs.String())
	}
	if !strings.Contains(logs.String(), "youtube:") {
		t.Fatalf("expected a logged error, got:\n%s", logs.String())
	}
	var st struct {
		Integrations struct {
			YouTube struct {
				KeySet   bool `json:"key_set"`
				Searches int  `json:"searches_today"`
				Units    int  `json:"units_today"`
				Budget   int  `json:"budget"`
			} `json:"youtube"`
		} `json:"integrations"`
	}
	alice.mustDo(200, "GET", "/api/admin/stats", nil, &st)
	if y := st.Integrations.YouTube; !y.KeySet || y.Searches < 2 || y.Units < 200 || y.Budget != 90 {
		t.Fatalf("admin stats: %+v", y)
	}
}

func (c *client) rawReq(method, path string, body any) (*http.Response, []byte) {
	c.env.t.Helper()
	var buf bytes.Buffer
	if body != nil {
		json.NewEncoder(&buf).Encode(body)
	}
	req, _ := http.NewRequest(method, c.env.srv.URL+path, &buf)
	req.Header.Set("X-Requested-With", "fetch")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.hc.Do(req)
	if err != nil {
		c.env.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res, b
}
