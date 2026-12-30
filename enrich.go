package main

// Artist details from MusicBrainz and Wikipedia, fetched in the background.
//
// UG says little about an artist: a name, a Discogs id, a couple of links and
// a cover picture. This fills in the rest from open data:
//
//  1. MusicBrainz: find the artist through UG's Discogs id (a URL relation),
//     or failing that a strict name search; then read its type, area,
//     life-span, genres and links (Wikipedia, Wikidata).
//  2. Wikipedia: the page summary (an extract for the bio, and a picture).
//  3. A picture, downloaded once and kept in the data directory: Wikipedia's
//     if there is one, otherwise UG's cover (which may well be refused by
//     Cloudflare; that's fine, there's just no picture).
//
// MusicBrainz asks for at most one request per second and a User-Agent that
// says who's calling; both are honoured. Each artist is refreshed at most
// every 30 days (admins can ask sooner). TABERNACLE_ENRICH=false turns all
// of this off, and then the server makes no outside requests for it.

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// appVersion is set at build time with -ldflags "-X main.appVersion=…".
var appVersion = "1.0"

type EnrichConfig struct {
	Enabled        bool
	MusicBrainzURL string // https://musicbrainz.org
	WikipediaURL   string // https://en.wikipedia.org
	WikidataURL    string // https://www.wikidata.org
	UserAgent      string
	MBInterval     time.Duration // between MusicBrainz requests
	Timeout        time.Duration // per request
	Retries        int           // extra attempts after a temporary failure
	RetryBase      time.Duration // first retry delay; doubles each time
	Refresh        time.Duration // how often an artist is looked up again
	MaxImage       int64
	// ImageHosts are the hosts pictures may be downloaded from (a host or
	// any subdomain of it). The configured Wikipedia host is always allowed.
	ImageHosts []string
}

func DefaultEnrichConfig() EnrichConfig {
	return EnrichConfig{
		Enabled:        true,
		MusicBrainzURL: "https://musicbrainz.org",
		WikipediaURL:   "https://en.wikipedia.org",
		WikidataURL:    "https://www.wikidata.org",
		UserAgent:      "Tabernacle/" + appVersion + " (self-hosted chord library)",
		MBInterval:     1100 * time.Millisecond,
		Timeout:        20 * time.Second,
		Retries:        3,
		RetryBase:      2 * time.Second,
		Refresh:        30 * 24 * time.Hour,
		MaxImage:       6 << 20,
		ImageHosts:     []string{"wikimedia.org", "wikipedia.org", "ultimate-guitar.com"},
	}
}

type Enricher struct {
	cfg    EnrichConfig
	store  *Store
	client *http.Client

	kick   chan struct{}
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}

	mbMu   sync.Mutex
	mbLast time.Time
}

func NewEnricher(store *Store, cfg EnrichConfig) *Enricher {
	ctx, cancel := context.WithCancel(context.Background())
	return &Enricher{
		cfg: cfg, store: store,
		client: &http.Client{Timeout: cfg.Timeout},
		kick:   make(chan struct{}, 1),
		ctx:    ctx, cancel: cancel,
	}
}

// Enabled says whether artist details are looked up at all.
func (e *Enricher) Enabled() bool { return e != nil && e.cfg.Enabled }

// Kick asks the background worker to look for artists that need details.
func (e *Enricher) Kick() {
	if !e.Enabled() {
		return
	}
	select {
	case e.kick <- struct{}{}:
	default:
	}
}

// Start runs the background worker until Close.
func (e *Enricher) Start() {
	if !e.Enabled() || e.done != nil {
		return
	}
	e.done = make(chan struct{})
	go func() {
		defer close(e.done)
		tick := time.NewTicker(time.Hour)
		defer tick.Stop()
		e.Kick()
		for {
			select {
			case <-e.ctx.Done():
				return
			case <-e.kick:
			case <-tick.C:
			}
			e.RunDue(e.ctx)
		}
	}()
}

func (e *Enricher) Close() {
	if e == nil {
		return
	}
	e.cancel()
	if e.done != nil {
		<-e.done
	}
}

// RunDue enriches every artist that is due, one at a time. Returns how many
// it looked at.
func (e *Enricher) RunDue(ctx context.Context) int {
	n := 0
	seen := map[int64]bool{}
	for ctx.Err() == nil {
		ids, err := e.store.dueForEnrichment(20)
		if err != nil {
			log.Printf("enrich: %v", err)
			return n
		}
		progress := false
		for _, id := range ids {
			if seen[id] || ctx.Err() != nil {
				continue
			}
			seen[id] = true
			progress = true
			n++
			if err := e.EnrichArtist(ctx, id); err != nil && ctx.Err() == nil {
				log.Printf("enrich artist %d: %v", id, err)
			}
		}
		if !progress {
			return n
		}
	}
	return n
}

// errTemporary marks failures worth trying again later (network trouble,
// rate limiting, server errors).
var errTemporary = errors.New("temporary failure")

// EnrichArtist looks one artist up and saves what it finds. A temporary
// failure is retried later with backoff; anything else counts as done.
func (e *Enricher) EnrichArtist(ctx context.Context, id int64) error {
	src, err := e.store.enrichSource(id)
	if err != nil {
		return err
	}
	res, err := e.lookup(ctx, src)
	if err != nil {
		if ctx.Err() != nil {
			return err
		}
		tries := src.Tries + 1
		// 1 h, 2 h, 4 h … at most a week.
		wait := time.Duration(math.Min(float64(time.Hour)*math.Pow(2, float64(tries-1)), float64(7*24*time.Hour)))
		if serr := e.store.enrichFailed(id, tries, clock().Add(wait), err.Error()); serr != nil {
			return serr
		}
		return err
	}
	return e.store.saveEnrichment(id, res, clock().Add(e.cfg.Refresh))
}

type enrichResult struct {
	MBID         string
	Kind         string
	Area         string
	Country      string
	LifeBegin    string
	LifeEnd      string
	Genres       []string
	WikipediaURL string
	Bio          string
	Homepage     string
	ImagePath    string // new picture file, or "" to keep what's there
	ImageSource  string
	ImageFrom    string // the URL it was downloaded from
	Note         string // what didn't work, for admins
}

func (e *Enricher) lookup(ctx context.Context, src enrichSource) (enrichResult, error) {
	var res enrichResult
	var notes []string

	// 1. Which MusicBrainz artist is this?
	mbid := src.MBID
	var err error
	if mbid == "" && src.DiscogsID != nil {
		if mbid, err = e.mbByDiscogs(ctx, *src.DiscogsID); err != nil {
			return res, err
		}
	}
	if mbid == "" {
		if mbid, err = e.mbSearch(ctx, src.Name, src.Country); err != nil {
			return res, err
		}
	}
	var wikidata string
	if mbid != "" {
		mb, err := e.mbArtist(ctx, mbid)
		if err != nil {
			return res, err
		}
		if mb != nil {
			res.MBID = mb.ID
			res.Kind = mb.Type
			if mb.Area != nil {
				res.Area = mb.Area.Name
			}
			res.Country = mb.Country
			res.LifeBegin = mb.LifeSpan.Begin
			res.LifeEnd = mb.LifeSpan.End
			res.Genres = topNames(mb.Genres, 6)
			if len(res.Genres) == 0 {
				res.Genres = topNames(mb.Tags, 4)
			}
			for _, r := range mb.Relations {
				switch r.Type {
				case "wikipedia":
					if res.WikipediaURL == "" && wikiTitle(r.URL.Resource) != "" {
						res.WikipediaURL = r.URL.Resource
					}
				case "wikidata":
					wikidata = r.URL.Resource
				case "official homepage":
					if res.Homepage == "" {
						res.Homepage = httpURL(r.URL.Resource)
					}
				}
			}
		}
	} else {
		notes = append(notes, "no MusicBrainz match")
	}

	// 2. Wikipedia: UG's link first (it's what UG's editors chose), then MusicBrainz's.
	for _, l := range src.Links {
		if wikiTitle(l) != "" {
			res.WikipediaURL = l
			break
		}
	}
	title := wikiTitle(res.WikipediaURL)
	if title == "" && wikidata != "" {
		if title, err = e.wikidataTitle(ctx, wikidata); err != nil {
			return res, err
		}
	}
	var images []string
	if title != "" {
		sum, err := e.wikiSummary(ctx, title)
		if err != nil {
			return res, err
		}
		if sum != nil && sum.Type != "disambiguation" {
			res.Bio = strings.TrimSpace(sum.Extract)
			if sum.ContentURLs.Desktop.Page != "" {
				res.WikipediaURL = sum.ContentURLs.Desktop.Page
			} else {
				res.WikipediaURL = "https://en.wikipedia.org/wiki/" + url.PathEscape(strings.ReplaceAll(sum.Title, " ", "_"))
			}
			// The thumbnail (~330 px) is plenty for a round avatar, and
			// Wikimedia rate-limits downloads of originals much harder.
			if sum.Thumbnail.Source != "" {
				images = append(images, sum.Thumbnail.Source)
			}
			if o := sum.OriginalImage; o.Source != "" && o.Width <= 1600 && !strings.HasSuffix(strings.ToLower(o.Source), ".svg") {
				images = append(images, o.Source)
			}
		} else {
			res.WikipediaURL = ""
			notes = append(notes, "no Wikipedia page")
		}
	}

	// 3. The picture: Wikipedia's, else UG's cover. One that's already
	// from Wikipedia isn't replaced by UG's.
	for _, u := range images {
		p, err := e.saveImage(ctx, src.ID, u, src.ImagePath)
		if err == nil {
			res.ImagePath, res.ImageSource, res.ImageFrom = p, "wikipedia", u
			break
		}
		notes = append(notes, "Wikipedia image: "+err.Error())
	}
	if res.ImagePath == "" && src.UGImage != "" && (src.ImageSource != "wikipedia" || src.ImagePath == "") {
		if src.ImageSource == "ug" && src.ImagePath != "" && src.ImageFrom == src.UGImage {
			// Already have this one.
		} else if p, err := e.saveImage(ctx, src.ID, src.UGImage, src.ImagePath); err == nil {
			res.ImagePath, res.ImageSource, res.ImageFrom = p, "ug", src.UGImage
		} else {
			notes = append(notes, "UG cover: "+err.Error())
		}
	}
	res.Note = strings.Join(notes, "; ")
	return res, nil
}

func topNames(tags []mbTag, n int) []string {
	sort.SliceStable(tags, func(i, j int) bool { return tags[i].Count > tags[j].Count })
	out := []string{}
	for _, t := range tags {
		if len(out) == n {
			break
		}
		if t.Count > 0 && t.Name != "" {
			out = append(out, t.Name)
		}
	}
	return out
}

// wikiTitle is the article title in an English Wikipedia URL, or "".
func wikiTitle(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || !strings.EqualFold(u.Hostname(), "en.wikipedia.org") && !strings.EqualFold(u.Hostname(), "en.m.wikipedia.org") {
		return ""
	}
	t, ok := strings.CutPrefix(u.Path, "/wiki/")
	if !ok || t == "" || strings.Contains(t, ":") && !strings.Contains(t, "_") {
		return ""
	}
	return t
}

// ---- HTTP ----

type httpStatusError struct{ code int }

func (h httpStatusError) Error() string { return "HTTP " + strconv.Itoa(h.code) }

// waitMB keeps MusicBrainz requests at least MBInterval apart.
func (e *Enricher) waitMB(ctx context.Context) error {
	e.mbMu.Lock()
	defer e.mbMu.Unlock()
	if d := time.Until(e.mbLast.Add(e.cfg.MBInterval)); d > 0 {
		t := time.NewTimer(d)
		select {
		case <-ctx.Done():
			t.Stop()
			return ctx.Err()
		case <-t.C:
		}
	}
	e.mbLast = time.Now()
	return nil
}

// get fetches a URL with retries for temporary failures. A 404 comes back
// as (nil, 404, nil); other client errors are permanent.
func (e *Enricher) get(ctx context.Context, u string, mb bool, accept string, limit int64, retries int) ([]byte, int, error) {
	var last error
	for attempt := 0; attempt <= retries; attempt++ {
		if attempt > 0 {
			wait := e.cfg.RetryBase * time.Duration(1<<(attempt-1))
			if ra, ok := last.(retryAfter); ok && ra.d > wait && ra.d <= time.Minute {
				wait = ra.d
			}
			t := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				t.Stop()
				return nil, 0, ctx.Err()
			case <-t.C:
			}
		}
		if mb {
			if err := e.waitMB(ctx); err != nil {
				return nil, 0, err
			}
		}
		req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
		if err != nil {
			return nil, 0, err
		}
		req.Header.Set("User-Agent", e.cfg.UserAgent)
		req.Header.Set("Accept", accept)
		res, err := e.client.Do(req)
		if err != nil {
			if ctx.Err() != nil {
				return nil, 0, ctx.Err()
			}
			last = fmt.Errorf("%w: %v", errTemporary, cleanNetErr(err))
			continue
		}
		body, rerr := io.ReadAll(io.LimitReader(res.Body, limit+1))
		res.Body.Close()
		switch {
		case res.StatusCode == http.StatusOK:
			if rerr != nil {
				last = fmt.Errorf("%w: %v", errTemporary, rerr)
				continue
			}
			if int64(len(body)) > limit {
				return nil, res.StatusCode, errors.New("response too large")
			}
			return body, res.StatusCode, nil
		case res.StatusCode == http.StatusNotFound:
			return nil, res.StatusCode, nil
		case res.StatusCode == http.StatusTooManyRequests || res.StatusCode >= 500:
			ra := retryAfter{err: fmt.Errorf("%w: %v from %s", errTemporary, httpStatusError{res.StatusCode}, hostOf(u))}
			if s, err := strconv.Atoi(res.Header.Get("Retry-After")); err == nil && s > 0 {
				ra.d = time.Duration(s) * time.Second
			}
			last = ra
		default:
			return nil, res.StatusCode, httpStatusError{res.StatusCode}
		}
	}
	return nil, 0, last
}

type retryAfter struct {
	err error
	d   time.Duration
}

func (r retryAfter) Error() string { return r.err.Error() }
func (r retryAfter) Unwrap() error { return r.err }

func cleanNetErr(err error) string {
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return "timed out"
	}
	return err.Error()
}

func hostOf(u string) string {
	p, err := url.Parse(u)
	if err != nil {
		return "?"
	}
	return p.Host
}

func (e *Enricher) getJSON(ctx context.Context, u string, mb bool, out any) (bool, error) {
	body, status, err := e.get(ctx, u, mb, "application/json", 4<<20, e.cfg.Retries)
	if err != nil {
		return false, err
	}
	if status == http.StatusNotFound {
		return false, nil
	}
	if err := json.Unmarshal(body, out); err != nil {
		return false, fmt.Errorf("unreadable answer from %s: %v", hostOf(u), err)
	}
	return true, nil
}

// ---- MusicBrainz ----

type mbTag struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

type mbRelation struct {
	Type   string `json:"type"`
	URL    struct {
		Resource string `json:"resource"`
	} `json:"url"`
	Artist *struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"artist"`
}

type mbArtist struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	SortName string `json:"sort-name"`
	Type     string `json:"type"`
	Country  string `json:"country"`
	Score    int    `json:"score"`
	Area     *struct {
		Name string `json:"name"`
	} `json:"area"`
	LifeSpan struct {
		Begin string `json:"begin"`
		End   string `json:"end"`
	} `json:"life-span"`
	Aliases []struct {
		Name string `json:"name"`
	} `json:"aliases"`
	Genres    []mbTag      `json:"genres"`
	Tags      []mbTag      `json:"tags"`
	Relations []mbRelation `json:"relations"`
}

func (e *Enricher) mbURL(p string, q url.Values) string {
	return strings.TrimRight(e.cfg.MusicBrainzURL, "/") + p + "?" + q.Encode()
}

// mbByDiscogs finds the MusicBrainz artist linked to a Discogs artist.
func (e *Enricher) mbByDiscogs(ctx context.Context, discogs int64) (string, error) {
	var res struct {
		Relations []mbRelation `json:"relations"`
	}
	q := url.Values{"resource": {"https://www.discogs.com/artist/" + strconv.FormatInt(discogs, 10)}, "inc": {"artist-rels"}, "fmt": {"json"}}
	found, err := e.getJSON(ctx, e.mbURL("/ws/2/url", q), true, &res)
	if err != nil || !found {
		return "", err
	}
	for _, r := range res.Relations {
		if r.Artist != nil && r.Artist.ID != "" {
			return r.Artist.ID, nil
		}
	}
	return "", nil
}

// mbSearchMinScore: a name search only counts when MusicBrainz is this sure
// and the name matches exactly (ignoring case and punctuation).
const mbSearchMinScore = 95

func (e *Enricher) mbSearch(ctx context.Context, name, country string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", nil
	}
	quoted := `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(name) + `"`
	var res struct {
		Artists []mbArtist `json:"artists"`
	}
	q := url.Values{"query": {"artist:" + quoted}, "limit": {"5"}, "fmt": {"json"}}
	if _, err := e.getJSON(ctx, e.mbURL("/ws/2/artist", q), true, &res); err != nil {
		return "", err
	}
	want := normTitle(name)
	for _, a := range res.Artists {
		if a.Score < mbSearchMinScore {
			continue
		}
		same := normTitle(a.Name) == want
		for _, al := range a.Aliases {
			same = same || normTitle(al.Name) == want
		}
		if !same {
			continue
		}
		if country != "" && a.Country != "" && !strings.EqualFold(country, a.Country) {
			continue
		}
		return a.ID, nil
	}
	return "", nil
}

func (e *Enricher) mbArtist(ctx context.Context, mbid string) (*mbArtist, error) {
	var a mbArtist
	q := url.Values{"inc": {"url-rels genres tags"}, "fmt": {"json"}}
	found, err := e.getJSON(ctx, e.mbURL("/ws/2/artist/"+url.PathEscape(mbid), q), true, &a)
	if err != nil || !found {
		return nil, err
	}
	return &a, nil
}

// ---- Wikidata and Wikipedia ----

// wikidataTitle is the English Wikipedia title for a Wikidata item URL.
func (e *Enricher) wikidataTitle(ctx context.Context, item string) (string, error) {
	qid := path.Base(item)
	if !strings.HasPrefix(qid, "Q") {
		return "", nil
	}
	var res struct {
		Entities map[string]struct {
			Sitelinks map[string]struct {
				Title string `json:"title"`
			} `json:"sitelinks"`
		} `json:"entities"`
	}
	u := strings.TrimRight(e.cfg.WikidataURL, "/") + "/wiki/Special:EntityData/" + url.PathEscape(qid) + ".json"
	if _, err := e.getJSON(ctx, u, false, &res); err != nil {
		return "", err
	}
	for _, ent := range res.Entities {
		if t := ent.Sitelinks["enwiki"].Title; t != "" {
			return strings.ReplaceAll(t, " ", "_"), nil
		}
	}
	return "", nil
}

type wikiImage struct {
	Source string `json:"source"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

type wikiSummary struct {
	Type          string    `json:"type"`
	Title         string    `json:"title"`
	Extract       string    `json:"extract"`
	Thumbnail     wikiImage `json:"thumbnail"`
	OriginalImage wikiImage `json:"originalimage"`
	ContentURLs   struct {
		Desktop struct {
			Page string `json:"page"`
		} `json:"desktop"`
	} `json:"content_urls"`
}

func (e *Enricher) wikiSummary(ctx context.Context, title string) (*wikiSummary, error) {
	if t, err := url.PathUnescape(title); err == nil {
		title = t
	}
	var s wikiSummary
	u := strings.TrimRight(e.cfg.WikipediaURL, "/") + "/api/rest_v1/page/summary/" + url.PathEscape(strings.ReplaceAll(title, " ", "_"))
	found, err := e.getJSON(ctx, u, false, &s)
	if err != nil || !found {
		return nil, err
	}
	return &s, nil
}

// ---- Pictures ----

var imageTypes = map[string]string{".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif"}

func (e *Enricher) imageHostAllowed(host string) bool {
	host = strings.ToLower(host)
	wiki, _ := url.Parse(e.cfg.WikipediaURL)
	allowed := append([]string{wiki.Hostname()}, e.cfg.ImageHosts...)
	for _, h := range allowed {
		h = strings.ToLower(h)
		if h != "" && (host == h || strings.HasSuffix(host, "."+h)) {
			return true
		}
	}
	return false
}

// saveImage downloads a picture into the data directory and returns its
// file name. Only real images from allowed hosts are kept; anything else
// (a Cloudflare challenge page, say) is an error.
func (e *Enricher) saveImage(ctx context.Context, artistID int64, raw, old string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return "", errors.New("bad image URL")
	}
	if !e.imageHostAllowed(u.Hostname()) {
		return "", fmt.Errorf("images from %s aren't fetched", u.Hostname())
	}
	// Pictures get one retry at most: there's always the next refresh.
	body, status, err := e.get(ctx, u.String(), false, "image/*", e.cfg.MaxImage, min(e.cfg.Retries, 1))
	if err != nil {
		return "", err
	}
	if status == http.StatusNotFound {
		return "", httpStatusError{status}
	}
	var ext string
	switch http.DetectContentType(body) {
	case "image/jpeg":
		ext = ".jpg"
	case "image/png":
		ext = ".png"
	case "image/webp":
		ext = ".webp"
	case "image/gif":
		ext = ".gif"
	default:
		return "", errors.New("not an image (blocked?)")
	}
	sum := sha256.Sum256(body)
	name := fmt.Sprintf("%d-%s%s", artistID, hex.EncodeToString(sum[:])[:16], ext)
	dir := e.store.imageDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(dir, ".dl-*")
	if err != nil {
		return "", err
	}
	_, werr := tmp.Write(body)
	cerr := tmp.Close()
	if werr != nil || cerr != nil {
		os.Remove(tmp.Name())
		return "", errors.Join(werr, cerr)
	}
	if err := os.Rename(tmp.Name(), filepath.Join(dir, name)); err != nil {
		os.Remove(tmp.Name())
		return "", err
	}
	if old != "" && old != name && filepath.Base(old) == old {
		os.Remove(filepath.Join(dir, old))
	}
	return name, nil
}

// ---- Store ----

type enrichSource struct {
	ID          int64
	Name        string
	DiscogsID   *int64
	Links       []string
	MBID        string
	UGImage     string
	ImageFrom   string // the URL the current picture came from
	Country     string
	ImagePath   string
	ImageSource string
	Tries       int
}

func (s *Store) enrichSource(id int64) (enrichSource, error) {
	var src enrichSource
	var links string
	err := s.db.QueryRow(`SELECT id, name, discogs_id, links, musicbrainz_id, ug_image_url, country, image_path,
		image_source, image_from, enrich_tries FROM artists WHERE id = ?`, id).Scan(&src.ID, &src.Name, &src.DiscogsID, &links,
		&src.MBID, &src.UGImage, &src.Country, &src.ImagePath, &src.ImageSource, &src.ImageFrom, &src.Tries)
	if errors.Is(err, sql.ErrNoRows) {
		return src, ErrNotFound
	}
	json.Unmarshal([]byte(links), &src.Links)
	return src, err
}

// dueForEnrichment lists artists worth looking up now: ones that came from
// UG (or have UG-imported songs), that someone has songs by, and that
// haven't been looked up recently. Hand-written songs' artists are left
// alone: a name alone isn't enough to be sure who's meant.
func (s *Store) dueForEnrichment(limit int) ([]int64, error) {
	rows, err := s.db.Query(`SELECT a.id FROM artists a
		WHERE (a.enrich_next_at IS NULL OR a.enrich_next_at <= ?)
		AND EXISTS (SELECT 1 FROM songs s WHERE s.artist_id = a.id)
		AND (a.ug_artist_id IS NOT NULL OR EXISTS (SELECT 1 FROM songs s WHERE s.artist_id = a.id AND s.ug_id IS NOT NULL))
		ORDER BY a.enrich_next_at IS NOT NULL, a.enrich_next_at, a.id LIMIT ?`, now(), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (s *Store) saveEnrichment(id int64, r enrichResult, next time.Time) error {
	ts := now()
	var st setter
	st.add("musicbrainz_id", r.MBID)
	st.add("kind", r.Kind)
	st.add("area", r.Area)
	st.add("life_begin", r.LifeBegin)
	st.add("life_end", r.LifeEnd)
	g, _ := json.Marshal(append([]string{}, r.Genres...))
	st.add("genres", string(g))
	st.add("wikipedia_url", r.WikipediaURL)
	st.add("bio", r.Bio)
	st.add("enriched_at", ts)
	st.add("enrich_next_at", next.UTC().Format(time.RFC3339))
	st.add("enrich_tries", 0)
	st.add("enrich_error", r.Note)
	st.add("updated_at", ts)
	if r.ImagePath != "" {
		st.add("image_path", r.ImagePath)
		st.add("image_source", r.ImageSource)
		st.add("image_from", r.ImageFrom)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec("UPDATE artists SET "+strings.Join(st.sets, ", ")+" WHERE id = ?", append(st.args, id)...); err != nil {
		return err
	}
	// UG's country code wins; MusicBrainz fills it in when UG had none.
	if r.Country != "" {
		if _, err := tx.Exec("UPDATE artists SET country = ? WHERE id = ? AND country = ''", r.Country, id); err != nil {
			return err
		}
	}
	// An official homepage from MusicBrainz, when UG listed no links.
	if r.Homepage != "" {
		b, _ := json.Marshal([]string{r.Homepage})
		if _, err := tx.Exec("UPDATE artists SET links = ? WHERE id = ? AND links IN ('', '[]')", string(b), id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) enrichFailed(id int64, tries int, next time.Time, msg string) error {
	_, err := s.db.Exec("UPDATE artists SET enrich_tries = ?, enrich_next_at = ?, enrich_error = ? WHERE id = ?",
		tries, next.UTC().Format(time.RFC3339), clip(msg, 500), id)
	return err
}

// scheduleEnrichNow puts an artist at the front of the queue (an admin asked).
func (s *Store) scheduleEnrichNow(id int64) error {
	_, err := s.db.Exec("UPDATE artists SET enrich_next_at = ?, enrich_tries = 0 WHERE id = ?",
		clock().Add(-time.Second).UTC().Format(time.RFC3339), id)
	return err
}
