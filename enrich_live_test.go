//go:build live

package main

// One real lookup against MusicBrainz and Wikipedia, to check that their
// answers still have the shapes enrich.go expects. Not part of the normal
// test run (it needs the network and is rate limited):
//
//	go test -tags live -run TestLiveEnrich -v
//
// Set TABERNACLE_LIVE_DUMP=<dir> to save the raw answers there.

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type recorder struct {
	dir string
	n   int
	t   *testing.T
}

func (r *recorder) RoundTrip(req *http.Request) (*http.Response, error) {
	start := time.Now()
	res, err := http.DefaultTransport.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	res.Body = io.NopCloser(bytes.NewReader(body))
	r.n++
	r.t.Logf("%s %s -> %d (%d bytes, %s)", start.Format("15:04:05.000"), req.URL, res.StatusCode, len(body), time.Since(start).Round(time.Millisecond))
	if r.dir != "" {
		name := strings.NewReplacer("/", "_", "?", "_", "&", "_", "=", "_", ":", "_").Replace(req.URL.Host + req.URL.Path + "_" + url.QueryEscape(req.URL.RawQuery))
		if len(name) > 180 {
			name = name[:180]
		}
		os.WriteFile(filepath.Join(r.dir, name), body, 0o644)
	}
	return res, nil
}

func TestLiveEnrich(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "live.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	id, err := store.UpsertUGArtist(UGArtist{
		UGArtistID: 33314, Name: "Ben Folds", URL: "https://www.ultimate-guitar.com/artist/ben_folds_33314",
		Links: []string{"http://www.benfolds.com/", "http://en.wikipedia.org/wiki/Ben_Folds"}, DiscogsID: ptr(int64(264737)),
	})
	if err != nil {
		t.Fatal(err)
	}
	cfg := DefaultEnrichConfig()
	e := NewEnricher(store, cfg)
	rec := &recorder{dir: os.Getenv("TABERNACLE_LIVE_DUMP"), t: t}
	e.client.Transport = rec
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if err := e.EnrichArtist(ctx, id); err != nil {
		t.Fatal(err)
	}
	a, err := store.getArtist(id)
	if err != nil {
		t.Fatal(err)
	}
	var note string
	store.db.QueryRow("SELECT enrich_error FROM artists WHERE id = ?", id).Scan(&note)
	t.Logf("mbid=%s kind=%s area=%s life=%s–%s genres=%v wiki=%s image=%s (%s) note=%q", a.MusicBrainzID, a.Kind, a.Area,
		a.LifeBegin, a.LifeEnd, a.Genres, a.WikipediaURL, a.imagePath, a.ImageSource, note)
	t.Logf("bio: %.200s…", a.Bio)
	if a.MusicBrainzID == "" || a.Bio == "" || a.imagePath == "" || len(a.Genres) == 0 {
		t.Fatal("live lookup came back incomplete")
	}
	if dst := os.Getenv("TABERNACLE_LIVE_DUMP"); dst != "" {
		b, _ := os.ReadFile(filepath.Join(store.imageDir(), a.imagePath))
		os.WriteFile(filepath.Join(dst, "image"+filepath.Ext(a.imagePath)), b, 0o644)
	}
	t.Logf("%d requests", rec.n)
}

func ptr[T any](v T) *T { return &v }
