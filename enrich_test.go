package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"
)

// A tiny JPEG header is enough for content sniffing.
var fakeJPEG = append([]byte{0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, 'J', 'F', 'I', 'F', 0}, make([]byte, 64)...)

const benMBID = "51b7f46f-6c0f-46f2-9496-08c9ec2624d4"

// fakeWeb stands in for MusicBrainz, Wikipedia/Wikidata and UG's image host.
type fakeWeb struct {
	t        *testing.T
	mb, wiki *httptest.Server
	ug       *httptest.Server

	mu        sync.Mutex
	mbTimes   []time.Time
	agents    []string
	paths     []string
	mb503     int  // fail this many MusicBrainz requests with 503 first
	noDiscogs bool // the Discogs URL isn't in MusicBrainz
	searchHit []map[string]any
	noWikiImg bool
	ugStatus  int
}

func newFakeWeb(t *testing.T) *fakeWeb {
	f := &fakeWeb{t: t, ugStatus: 200}
	f.searchHit = []map[string]any{
		{"id": "wrong-score", "name": "Ben Folds", "score": 90},
		{"id": "wrong-name", "name": "Ben Folds Five", "score": 100},
		{"id": "wrong-country", "name": "Ben Folds", "score": 100, "country": "GB"},
		{"id": benMBID, "name": "Ben Folds", "score": 100, "country": "US"},
	}
	note := func(r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.agents = append(f.agents, r.Header.Get("User-Agent"))
		f.paths = append(f.paths, r.Host+r.URL.Path)
	}
	f.mb = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		note(r)
		f.mu.Lock()
		f.mbTimes = append(f.mbTimes, time.Now())
		fail := f.mb503 > 0
		if fail {
			f.mb503--
		}
		f.mu.Unlock()
		if fail {
			w.WriteHeader(503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/ws/2/url":
			if f.noDiscogs || r.URL.Query().Get("resource") != "https://www.discogs.com/artist/264737" {
				w.WriteHeader(404)
				fmt.Fprint(w, `{"error":"Not Found"}`)
				return
			}
			fmt.Fprintf(w, `{"relations":[{"type":"discogs","target-type":"artist","artist":{"id":%q,"name":"Ben Folds"}}]}`, benMBID)
		case r.URL.Path == "/ws/2/artist":
			if !strings.HasPrefix(r.URL.Query().Get("query"), `artist:"`) {
				t.Errorf("search query: %q", r.URL.Query().Get("query"))
			}
			json.NewEncoder(w).Encode(map[string]any{"artists": f.searchHit})
		case r.URL.Path == "/ws/2/artist/"+benMBID:
			if inc := r.URL.Query().Get("inc"); inc != "url-rels genres tags" {
				t.Errorf("inc = %q", inc)
			}
			fmt.Fprint(w, `{"id":"`+benMBID+`","name":"Ben Folds","type":"Person","country":"US",
				"area":{"name":"United States"},"life-span":{"begin":"1966-09-12","end":null,"ended":false},
				"genres":[{"name":"pop","count":1},{"name":"piano rock","count":3},{"name":"alternative rock","count":2}],
				"tags":[{"name":"seen live","count":5}],
				"relations":[{"type":"wikidata","url":{"resource":"https://www.wikidata.org/wiki/Q435681"}},
					{"type":"official homepage","url":{"resource":"http://www.benfolds.com/"}}]}`)
		default:
			w.WriteHeader(404)
		}
	}))
	f.wiki = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		note(r)
		switch {
		case r.URL.Path == "/api/rest_v1/page/summary/Ben_Folds":
			sum := map[string]any{
				"type": "standard", "title": "Ben Folds", "extract": "Benjamin Scott Folds is an American singer-songwriter.",
				"content_urls": map[string]any{"desktop": map[string]any{"page": "https://en.wikipedia.org/wiki/Ben_Folds"}},
			}
			if !f.noWikiImg {
				sum["thumbnail"] = map[string]any{"source": f.wikiURL("/thumb/ben.jpg"), "width": 330, "height": 325}
				sum["originalimage"] = map[string]any{"source": f.wikiURL("/orig/ben.jpg"), "width": 1028, "height": 1012}
			}
			json.NewEncoder(w).Encode(sum)
		case r.URL.Path == "/wiki/Special:EntityData/Q435681.json":
			fmt.Fprint(w, `{"entities":{"Q435681":{"sitelinks":{"enwiki":{"title":"Ben Folds"}}}}}`)
		case r.URL.Path == "/thumb/ben.jpg":
			w.Write(fakeJPEG)
		default:
			w.WriteHeader(404)
		}
	}))
	f.ug = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		note(r)
		if f.ugStatus != 200 {
			// What Cloudflare sends a server it doesn't like.
			w.Header().Set("Content-Type", "text/html")
			w.WriteHeader(f.ugStatus)
			fmt.Fprint(w, "<!doctype html><title>Just a moment...</title>")
			return
		}
		w.Write([]byte("\x89PNG\r\n\x1a\n" + strings.Repeat("0", 64)))
	}))
	t.Cleanup(f.mb.Close)
	t.Cleanup(f.wiki.Close)
	t.Cleanup(f.ug.Close)
	return f
}

func (f *fakeWeb) wikiURL(p string) string { return f.wiki.URL + p }

func (f *fakeWeb) config() EnrichConfig {
	c := DefaultEnrichConfig()
	c.MusicBrainzURL = f.mb.URL
	c.WikipediaURL = f.wiki.URL
	c.WikidataURL = f.wiki.URL
	c.MBInterval = 60 * time.Millisecond
	c.RetryBase = 5 * time.Millisecond
	c.Timeout = 2 * time.Second
	// The fake UG serves images from 127.0.0.1, like the fake Wikipedia.
	c.ImageHosts = []string{"wikimedia.org", "127.0.0.1"}
	return c
}

func newEnrichStore(t *testing.T) *Store {
	s, err := OpenStore(filepath.Join(t.TempDir(), "e.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

// addUGArtist adds an artist with one song by it (artists without songs
// aren't looked up).
func addUGArtist(t *testing.T, s *Store, a UGArtist) int64 {
	id, err := s.UpsertUGArtist(a)
	if err != nil {
		t.Fatal(err)
	}
	ugid := a.UGArtistID*10 + 1
	if _, _, err := s.UpsertSong(1, Song{Title: "Brick", Artist: a.Name, ArtistID: &id, UGID: &ugid, Content: "x", Format: "ug"}); err != nil {
		t.Fatal(err)
	}
	return id
}

func seedUser(t *testing.T, s *Store) {
	if _, err := s.CreateUser(NewUser{Username: "alice", DisplayName: "Alice", PasswordHash: hashPassword("alice-password")}); err != nil {
		t.Fatal(err)
	}
}

func ben(f *fakeWeb) UGArtist {
	return UGArtist{UGArtistID: 33314, Name: "Ben Folds", URL: ugArtistURL, Image: f.ug.URL + "/cover.jpg@300",
		Links: []string{"http://www.benfolds.com/", "http://en.wikipedia.org/wiki/Ben_Folds"}, DiscogsID: ptrInt(264737)}
}

func ptrInt(v int64) *int64 { return &v }

func TestEnrichViaDiscogs(t *testing.T) {
	f := newFakeWeb(t)
	s := newEnrichStore(t)
	seedUser(t, s)
	id := addUGArtist(t, s, ben(f))
	e := NewEnricher(s, f.config())
	if n := e.RunDue(context.Background()); n != 1 {
		t.Fatalf("enriched %d", n)
	}
	a, err := s.getArtist(id)
	if err != nil {
		t.Fatal(err)
	}
	if a.MusicBrainzID != benMBID || a.Kind != "Person" || a.Area != "United States" || a.LifeBegin != "1966-09-12" ||
		strings.Join(a.Genres, ",") != "piano rock,alternative rock,pop" || a.WikipediaURL != "https://en.wikipedia.org/wiki/Ben_Folds" ||
		!strings.HasPrefix(a.Bio, "Benjamin Scott Folds") || a.ImageSource != "wikipedia" || a.EnrichedAt == nil {
		t.Fatalf("artist: %+v", a)
	}
	b, err := os.ReadFile(filepath.Join(s.imageDir(), a.imagePath))
	if err != nil || string(b) != string(fakeJPEG) || filepath.Ext(a.imagePath) != ".jpg" {
		t.Fatalf("image %q: %v", a.imagePath, err)
	}
	// Discogs relation, then the artist: no name search. UG's Wikipedia
	// link is used, so no Wikidata lookup either.
	for _, p := range f.paths {
		if strings.HasSuffix(p, "/ws/2/artist") || strings.Contains(p, "EntityData") || strings.Contains(p, "/orig/") {
			t.Errorf("unexpected request %s", p)
		}
	}
	for _, ua := range f.agents {
		if !strings.HasPrefix(ua, "Tabernacle/") || !strings.Contains(ua, "self-hosted chord library") || strings.Contains(ua, "@") {
			t.Errorf("User-Agent %q", ua)
		}
	}
	// It's done for 30 days.
	if ids, _ := s.dueForEnrichment(10); len(ids) != 0 {
		t.Fatalf("still due: %v", ids)
	}
	t.Cleanup(func() { clock = time.Now })
	clock = func() time.Time { return time.Now().Add(31 * 24 * time.Hour) }
	if ids, _ := s.dueForEnrichment(10); len(ids) != 1 {
		t.Fatalf("not due after 31 days: %v", ids)
	}
}

func TestEnrichMusicBrainzRateLimit(t *testing.T) {
	f := newFakeWeb(t)
	f.noDiscogs = true
	s := newEnrichStore(t)
	seedUser(t, s)
	a := ben(f)
	addUGArtist(t, s, a)
	a2 := a
	a2.UGArtistID, a2.Name = 2, "Ben Folds Again"
	addUGArtist(t, s, a2)
	cfg := f.config()
	e := NewEnricher(s, cfg)
	e.RunDue(context.Background())
	if len(f.mbTimes) < 4 {
		t.Fatalf("only %d MusicBrainz requests", len(f.mbTimes))
	}
	for i := 1; i < len(f.mbTimes); i++ {
		if gap := f.mbTimes[i].Sub(f.mbTimes[i-1]); gap < cfg.MBInterval-5*time.Millisecond {
			t.Fatalf("MusicBrainz requests %d and %d only %s apart", i-1, i, gap)
		}
	}
	if DefaultEnrichConfig().MBInterval < time.Second {
		t.Fatal("the real MusicBrainz limit is one request per second")
	}
}

// Without a Discogs link, a name search counts only when MusicBrainz is
// sure, the name matches exactly and the country (if known) agrees. The
// Wikipedia page then comes from MusicBrainz's Wikidata link.
func TestEnrichNameSearch(t *testing.T) {
	f := newFakeWeb(t)
	f.noDiscogs = true
	s := newEnrichStore(t)
	seedUser(t, s)
	a := ben(f)
	a.DiscogsID, a.Links = nil, nil
	c := "US"
	a.Country = &c
	id := addUGArtist(t, s, a)
	e := NewEnricher(s, f.config())
	if err := e.EnrichArtist(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	got, _ := s.getArtist(id)
	if got.MusicBrainzID != benMBID || got.Bio == "" {
		t.Fatalf("artist: %+v", got)
	}
	// MusicBrainz's homepage fills the empty links.
	if len(got.Links) != 1 || got.Links[0] != "http://www.benfolds.com/" {
		t.Fatalf("links: %v", got.Links)
	}

	// Nothing good enough: no match, and that's not an error.
	f.searchHit = []map[string]any{{"id": "x", "name": "Ben Folds", "score": 80}, {"id": "y", "name": "Ben Fold", "score": 100}}
	b := UGArtist{UGArtistID: 9, Name: "Ben Folds"}
	id2 := addUGArtist(t, s, b)
	if err := e.EnrichArtist(context.Background(), id2); err != nil {
		t.Fatal(err)
	}
	got, _ = s.getArtist(id2)
	var note string
	s.db.QueryRow("SELECT enrich_error FROM artists WHERE id = ?", id2).Scan(&note)
	if got.MusicBrainzID != "" || got.EnrichedAt == nil || !strings.Contains(note, "no MusicBrainz match") {
		t.Fatalf("weak match accepted: %+v (%s)", got, note)
	}
}

func TestEnrichRetriesAndBacksOff(t *testing.T) {
	f := newFakeWeb(t)
	s := newEnrichStore(t)
	seedUser(t, s)
	id := addUGArtist(t, s, ben(f))
	cfg := f.config()
	e := NewEnricher(s, cfg)

	// A couple of 503s (MusicBrainz is busy) are retried.
	f.mb503 = 2
	if err := e.EnrichArtist(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	if a, _ := s.getArtist(id); a.MusicBrainzID != benMBID {
		t.Fatal("not enriched after retries")
	}

	// Down for good: given up for now, tried again in an hour.
	s.db.Exec("UPDATE artists SET musicbrainz_id = '' WHERE id = ?", id)
	s.scheduleEnrichNow(id)
	f.mb503 = 1000
	before := len(f.mbTimes)
	if err := e.EnrichArtist(context.Background(), id); err == nil {
		t.Fatal("expected an error")
	}
	if n := len(f.mbTimes) - before; n != cfg.Retries+1 {
		t.Fatalf("%d attempts, want %d", n, cfg.Retries+1)
	}
	var tries int
	var next string
	s.db.QueryRow("SELECT enrich_tries, enrich_next_at FROM artists WHERE id = ?", id).Scan(&tries, &next)
	at, _ := time.Parse(time.RFC3339, next)
	if tries != 1 || time.Until(at) < 50*time.Minute || time.Until(at) > 70*time.Minute {
		t.Fatalf("tries %d, next %s", tries, next)
	}
	if ids, _ := s.dueForEnrichment(10); len(ids) != 0 {
		t.Fatal("retried too soon")
	}
}

func TestEnrichFallsBackToUGCover(t *testing.T) {
	f := newFakeWeb(t)
	f.noWikiImg = true
	s := newEnrichStore(t)
	seedUser(t, s)
	id := addUGArtist(t, s, ben(f))
	e := NewEnricher(s, f.config())
	if err := e.EnrichArtist(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	a, _ := s.getArtist(id)
	if a.ImageSource != "ug" || filepath.Ext(a.imagePath) != ".png" || a.Bio == "" {
		t.Fatalf("artist: %+v", a)
	}
	// Refreshing doesn't download the same cover again.
	n := len(f.paths)
	s.scheduleEnrichNow(id)
	e.EnrichArtist(context.Background(), id)
	for _, p := range f.paths[n:] {
		if strings.Contains(p, "cover") {
			t.Fatal("cover downloaded twice")
		}
	}
}

// Cloudflare turning the server away is expected: no picture, no failure.
func TestEnrichUGCoverRefused(t *testing.T) {
	f := newFakeWeb(t)
	f.noWikiImg = true
	f.ugStatus = 403
	s := newEnrichStore(t)
	seedUser(t, s)
	id := addUGArtist(t, s, ben(f))
	e := NewEnricher(s, f.config())
	if err := e.EnrichArtist(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	a, _ := s.getArtist(id)
	var note string
	s.db.QueryRow("SELECT enrich_error FROM artists WHERE id = ?", id).Scan(&note)
	if a.imagePath != "" || a.Bio == "" || !strings.Contains(note, "UG cover: HTTP 403") {
		t.Fatalf("artist %+v, note %q", a, note)
	}
	// A 200 that isn't a picture (a challenge page) is refused too.
	f.ugStatus = 200
	b, err := e.saveImage(context.Background(), id, f.wikiURL("/api/rest_v1/page/summary/Ben_Folds"), "")
	if err == nil || b != "" {
		t.Fatal("saved a non-image")
	}
}

func TestEnrichImageHosts(t *testing.T) {
	f := newFakeWeb(t)
	s := newEnrichStore(t)
	cfg := f.config()
	cfg.ImageHosts = []string{"wikimedia.org", "ultimate-guitar.com"}
	e := NewEnricher(s, cfg)
	for host, ok := range map[string]bool{
		"thumb.wikimedia.org": true, "upload.wikimedia.org": true, "www.ultimate-guitar.com": true,
		"127.0.0.1": true, // the configured Wikipedia
		"evil.com": false, "wikimedia.org.evil.com": false, "notultimate-guitar.com": false, "10.0.0.1": false,
	} {
		if e.imageHostAllowed(host) != ok {
			t.Errorf("%s: allowed = %v", host, !ok)
		}
	}
	if _, err := e.saveImage(context.Background(), 1, "http://10.0.0.1/x.jpg", ""); err == nil {
		t.Fatal("downloaded from a host that isn't allowed")
	}
}

func TestEnrichOnlyLooksUpUGArtists(t *testing.T) {
	s := newEnrichStore(t)
	seedUser(t, s)
	// A hand-written song's artist: never looked up.
	if _, err := s.CreateSong(1, Song{Title: "Mine", Artist: "My Band", Content: "x", Format: "ug"}); err != nil {
		t.Fatal(err)
	}
	// A UG artist nobody has songs by: not looked up either.
	if _, err := s.UpsertUGArtist(UGArtist{UGArtistID: 5, Name: "Nobody's"}); err != nil {
		t.Fatal(err)
	}
	if ids, _ := s.dueForEnrichment(10); len(ids) != 0 {
		t.Fatalf("due: %v", ids)
	}
	// A single UG import (by name) is.
	ug := int64(77)
	s.UpsertSong(1, Song{Title: "Theirs", Artist: "Their Band", UGID: &ug, Content: "x", Format: "ug"})
	if ids, _ := s.dueForEnrichment(10); len(ids) != 1 {
		t.Fatalf("due: %v", ids)
	}
}

func TestEnrichDisabled(t *testing.T) {
	s := newEnrichStore(t)
	cfg := DefaultEnrichConfig()
	cfg.Enabled = false
	cfg.MusicBrainzURL = "http://127.0.0.1:1" // would fail loudly if used
	e := NewEnricher(s, cfg)
	e.Start()
	e.Kick()
	e.Close()
	if e.Enabled() || e.done != nil {
		t.Fatal("disabled enricher started")
	}
	var nilE *Enricher
	nilE.Kick()
	nilE.Close()
}

// The whole path: a batch import kicks the worker, the artist page then has
// the bio and a picture served from our own endpoint.
func TestEnrichThroughTheAPI(t *testing.T) {
	f := newFakeWeb(t)
	store, err := OpenStore(filepath.Join(t.TempDir(), "api.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	enr := NewEnricher(store, f.config())
	h, band := newApp(store, AuthConfig{}, fstest.MapFS{"index.html": {Data: []byte("app")}}, enr, nil)
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	t.Cleanup(band.Close)
	env := &testEnv{t: t, srv: srv, store: store}
	alice, bob := env.adminAndUser()
	art := benFolds()
	art["image"] = f.ug.URL + "/cover.jpg"
	var r batchResp
	alice.mustDo(200, "POST", "/api/import/batch", map[string]any{"artist": art, "items": []any{tab(1, 100, "Brick", "Chords", 1)}}, &r)

	enr.Start()
	t.Cleanup(enr.Close)
	var d ArtistDetail
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		alice.mustDo(200, "GET", fmt.Sprintf("/api/artists/%d", *r.ArtistID), nil, &d)
		if d.ImageURL != "" {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if d.Bio == "" || d.ImageURL == "" || d.ImageSource != "wikipedia" || d.MusicBrainzID != benMBID {
		t.Fatalf("not enriched: %+v", d.Artist)
	}
	res, err := alice.hc.Get(srv.URL + d.ImageURL)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "image/jpeg" {
		t.Fatalf("image: %d %s", res.StatusCode, res.Header.Get("Content-Type"))
	}
	// Admins can ask for a refresh; others can't.
	bob.mustDo(403, "POST", fmt.Sprintf("/api/artists/%d/refresh", *r.ArtistID), nil, nil)
	alice.mustDo(202, "POST", fmt.Sprintf("/api/artists/%d/refresh", *r.ArtistID), nil, nil)
}
