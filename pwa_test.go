package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"testing/fstest"
)

// The service worker and manifest must reach the browser as themselves, with
// the right types and no caching, and never be swallowed by the SPA fallback.
func TestSPAServesPWAFiles(t *testing.T) {
	dist := fstest.MapFS{
		"index.html":           {Data: []byte("<!doctype html>app")},
		"sw.js":                {Data: []byte("self.addEventListener('fetch', () => {})")},
		"manifest.webmanifest": {Data: []byte(`{"name":"Tabernacle"}`)},
		"assets/index-abc.js":  {Data: []byte("console.log(1)")},
		"logo-192.png":         {Data: []byte("\x89PNG")},
	}
	h := spaHandler(dist)
	get := func(path string) *http.Response {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		return rec.Result()
	}
	body := func(r *http.Response) string {
		b, _ := io.ReadAll(r.Body)
		return string(b)
	}

	cases := []struct {
		path, ctype, cache, body string
		status                   int
	}{
		{"/sw.js", "text/javascript", "no-cache", "self.addEventListener", 200},
		{"/manifest.webmanifest", "application/manifest+json", "no-cache", `"Tabernacle"`, 200},
		{"/assets/index-abc.js", "javascript", "immutable", "console.log", 200},
		{"/song/12", "text/html", "no-cache", "app", 200},
		{"/", "text/html", "no-cache", "app", 200},
		// Missing files are 404s, not the app shell.
		{"/assets/index-old.js", "", "", "", 404},
		{"/missing.webmanifest", "", "", "", 404},
	}
	for _, c := range cases {
		r := get(c.path)
		b := body(r)
		if r.StatusCode != c.status {
			t.Errorf("%s: status %d, want %d", c.path, r.StatusCode, c.status)
			continue
		}
		if c.status != 200 {
			if strings.Contains(b, "app") {
				t.Errorf("%s: got the app shell for a missing file", c.path)
			}
			continue
		}
		if ct := r.Header.Get("Content-Type"); !strings.Contains(ct, c.ctype) {
			t.Errorf("%s: Content-Type %q, want %q", c.path, ct, c.ctype)
		}
		if cc := r.Header.Get("Cache-Control"); !strings.Contains(cc, c.cache) {
			t.Errorf("%s: Cache-Control %q, want %q", c.path, cc, c.cache)
		}
		if !strings.Contains(b, c.body) {
			t.Errorf("%s: body %q", c.path, b)
		}
	}
}

// API responses carry personal data and stay out of the HTTP cache.
func TestAPINotCached(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	res, err := http.Get(e.srv.URL + "/api/auth/state")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if cc := res.Header.Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control %q", cc)
	}
}

// The service worker must leave every API call alone, and the live band
// stream in particular: a cached or intercepted event stream would freeze
// band mode.
func TestServiceWorkerSkipsAPIAndStreams(t *testing.T) {
	b, err := os.ReadFile("web/pwa/sw.js")
	if err != nil {
		t.Fatal(err)
	}
	sw := string(b)
	for _, want := range []string{
		`if (req.method !== 'GET') return;`,
		`includes('text/event-stream')) return;`,
		`url.pathname.startsWith('/api/')`,
	} {
		if !strings.Contains(sw, want) {
			t.Errorf("sw.js lacks %q", want)
		}
	}
	// The stream check comes before anything that could respond.
	if strings.Index(sw, "text/event-stream") > strings.Index(sw, "event.respondWith") {
		t.Error("event-stream bypass must come before respondWith")
	}
}
