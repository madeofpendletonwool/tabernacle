package main

// Navidrome (OpenSubsonic) client: find each song's recording in the
// owner's music server and play it on the song page.
//
// Auth is Subsonic token auth: every request carries u (user), s (a fresh
// random salt) and t = md5(password + salt), plus v, c and f=json. The
// password never leaves this process: it isn't logged, returned, or sent
// to the browser. Upstream URLs carry t and s, so they are never logged
// either (errors are stripped of the URL, see upstreamErr).
//
// Endpoints used (Subsonic API 1.16.1 / OpenSubsonic):
//
//	ping                    connectivity check at startup
//	search3                 matching and the "wrong track?" search
//	getSong                 a chosen track's details
//	stream (format=raw)     the audio, proxied with Range support
//	getCoverArt             album art, proxied
//	getLyricsBySongId       OpenSubsonic structured (synced) lyrics
//
// Every answer is wrapped as {"subsonic-response": {"status": "ok"|"failed",
// "version", "type": "navidrome", "serverVersion", "openSubsonic": true,
// "error": {"code", "message"}, ...}}; errors come with HTTP 200 (checked
// against a real server's unauthenticated ping, Dec 2026).

import (
	"context"
	"crypto/md5"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

type NavidromeConfig struct {
	URL      string // e.g. https://nav.example.com (no /rest)
	User     string
	Password string
	// Timeout for API calls (search, lyrics, cover art). Streams have no
	// overall timeout, only one for the response headers.
	Timeout time.Duration
	// MaxConcurrent caps simultaneous API calls to the server.
	MaxConcurrent int
	// Interval between background (backfill) matches.
	Interval time.Duration
	// Recheck: how long a "no match" stands before it's searched again;
	// RefreshAuto: the same for an automatic match.
	Recheck     time.Duration
	RefreshAuto time.Duration
}

func DefaultNavidromeConfig() NavidromeConfig {
	return NavidromeConfig{
		Timeout:       10 * time.Second,
		MaxConcurrent: 4,
		Interval:      1500 * time.Millisecond,
		Recheck:       30 * 24 * time.Hour,
		RefreshAuto:   180 * 24 * time.Hour,
	}
}

func navidromeConfigFromEnv() NavidromeConfig {
	c := DefaultNavidromeConfig()
	c.URL = strings.TrimRight(strings.TrimSpace(getenv("NAVIDROME_URL")), "/")
	c.User = strings.TrimSpace(getenv("NAVIDROME_USER"))
	c.Password = getenv("NAVIDROME_PASSWORD")
	return c
}

// Enabled: all three settings are present.
func (c NavidromeConfig) Enabled() bool { return c.URL != "" && c.User != "" && c.Password != "" }

const (
	subsonicVersion = "1.16.1"
	subsonicClient  = "tabernacle"
)

type Navidrome struct {
	cfg    NavidromeConfig
	api    *http.Client
	stream *http.Client
	sem    chan struct{}
}

// NewNavidrome returns nil when the feature is off (nil is safe to use:
// Enabled reports false).
func NewNavidrome(cfg NavidromeConfig) *Navidrome {
	if !cfg.Enabled() {
		return nil
	}
	if cfg.Timeout <= 0 {
		cfg.Timeout = 10 * time.Second
	}
	if cfg.MaxConcurrent <= 0 {
		cfg.MaxConcurrent = 4
	}
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.ResponseHeaderTimeout = 20 * time.Second
	tr.MaxIdleConnsPerHost = 8
	return &Navidrome{
		cfg:    cfg,
		api:    &http.Client{Timeout: cfg.Timeout, Transport: tr},
		stream: &http.Client{Transport: tr}, // no overall timeout: a song plays for minutes
		sem:    make(chan struct{}, cfg.MaxConcurrent),
	}
}

func (n *Navidrome) Enabled() bool { return n != nil }

// authParams are the token-auth parameters, with a fresh salt.
func (n *Navidrome) authParams() url.Values {
	salt := make([]byte, 8)
	rand.Read(salt)
	s := hex.EncodeToString(salt)
	sum := md5.Sum([]byte(n.cfg.Password + s))
	return url.Values{
		"u": {n.cfg.User},
		"t": {hex.EncodeToString(sum[:])},
		"s": {s},
		"v": {subsonicVersion},
		"c": {subsonicClient},
		"f": {"json"},
	}
}

// endpoint builds <base>/rest/<name>?<auth>&<params>.
func (n *Navidrome) endpoint(name string, params url.Values) string {
	q := n.authParams()
	for k, v := range params {
		q[k] = v
	}
	return n.cfg.URL + "/rest/" + name + "?" + q.Encode()
}

// SubsonicError is a "failed" answer.
type SubsonicError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

func (e *SubsonicError) Error() string {
	return fmt.Sprintf("navidrome error %d: %s", e.Code, e.Message)
}

// Subsonic error codes that matter here.
const (
	subsonicErrNotFound = 70
	subsonicErrAuth     = 40
)

func isNotFound(err error) bool {
	var se *SubsonicError
	return errors.As(err, &se) && se.Code == subsonicErrNotFound
}

var errUpstream = errors.New("navidrome unavailable")

// upstreamErr strips the URL (which carries the token and salt) from a
// client error.
func upstreamErr(err error) error {
	var ue *url.Error
	if errors.As(err, &ue) {
		err = ue.Err
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return fmt.Errorf("%w: timed out", errUpstream)
	}
	if errors.Is(err, context.Canceled) {
		return context.Canceled
	}
	return fmt.Errorf("%w: %v", errUpstream, err)
}

func (n *Navidrome) acquire(ctx context.Context) error {
	select {
	case n.sem <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (n *Navidrome) release() { <-n.sem }

// call fetches a JSON endpoint and decodes the inside of
// "subsonic-response" into out (nil = just check the status).
func (n *Navidrome) call(ctx context.Context, name string, params url.Values, out any) error {
	if err := n.acquire(ctx); err != nil {
		return err
	}
	defer n.release()
	req, err := http.NewRequestWithContext(ctx, "GET", n.endpoint(name, params), nil)
	if err != nil {
		return upstreamErr(err)
	}
	req.Header.Set("Accept", "application/json")
	res, err := n.api.Do(req)
	if err != nil {
		return upstreamErr(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("%w: HTTP %d", errUpstream, res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return upstreamErr(err)
	}
	var env struct {
		R json.RawMessage `json:"subsonic-response"`
	}
	if err := json.Unmarshal(body, &env); err != nil || len(env.R) == 0 {
		return fmt.Errorf("%w: not a Subsonic answer", errUpstream)
	}
	var head struct {
		Status string         `json:"status"`
		Error  *SubsonicError `json:"error"`
	}
	if err := json.Unmarshal(env.R, &head); err != nil {
		return fmt.Errorf("%w: unreadable answer", errUpstream)
	}
	if head.Status != "ok" {
		if head.Error != nil {
			return head.Error
		}
		return fmt.Errorf("%w: status %q", errUpstream, head.Status)
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(env.R, out); err != nil {
		return fmt.Errorf("%w: unreadable answer", errUpstream)
	}
	return nil
}

// Ping checks the server and the credentials; returns the server version.
func (n *Navidrome) Ping(ctx context.Context) (string, error) {
	var r struct {
		Type          string `json:"type"`
		ServerVersion string `json:"serverVersion"`
	}
	if err := n.call(ctx, "ping", nil, &r); err != nil {
		return "", err
	}
	return strings.TrimSpace(r.Type + " " + r.ServerVersion), nil
}

// navSong is a Subsonic "Child" (a song), with the fields used here.
type navSong struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Album       string `json:"album"`
	Artist      string `json:"artist"`
	DisplayArt  string `json:"displayArtist"`
	CoverArt    string `json:"coverArt"`
	Duration    int    `json:"duration"`
	Year        int    `json:"year"`
	Suffix      string `json:"suffix"`
	ContentType string `json:"contentType"`
	Size        int64  `json:"size"`
	Artists     []struct {
		Name string `json:"name"`
	} `json:"artists"`
	IsDir bool   `json:"isDir"`
	Type  string `json:"type"`
}

// Search runs search3 for songs only.
func (n *Navidrome) Search(ctx context.Context, query string, count int) ([]navSong, error) {
	var r struct {
		Result struct {
			Song []navSong `json:"song"`
		} `json:"searchResult3"`
	}
	params := url.Values{
		"query":       {query},
		"songCount":   {fmt.Sprint(count)},
		"artistCount": {"0"},
		"albumCount":  {"0"},
	}
	if err := n.call(ctx, "search3", params, &r); err != nil {
		return nil, err
	}
	out := r.Result.Song[:0]
	for _, s := range r.Result.Song {
		if s.ID != "" && !s.IsDir {
			out = append(out, s)
		}
	}
	return out, nil
}

// Song fetches one song's details.
func (n *Navidrome) Song(ctx context.Context, id string) (navSong, error) {
	var r struct {
		Song navSong `json:"song"`
	}
	err := n.call(ctx, "getSong", url.Values{"id": {id}}, &r)
	if err == nil && r.Song.ID == "" {
		err = &SubsonicError{Code: subsonicErrNotFound, Message: "song not found"}
	}
	return r.Song, err
}

// ---- Lyrics ----

// LyricLine: start in milliseconds (offset applied), and the words.
type LyricLine struct {
	T    int    `json:"t"`
	Text string `json:"text"`
}

type Lyrics struct {
	Synced bool        `json:"synced"`
	Lang   string      `json:"lang,omitempty"`
	Lines  []LyricLine `json:"lines"`
}

// structuredLyrics is OpenSubsonic's lyricsList.structuredLyrics[i].
type structuredLyrics struct {
	DisplayArtist string `json:"displayArtist"`
	DisplayTitle  string `json:"displayTitle"`
	Lang          string `json:"lang"`
	Offset        int    `json:"offset"`
	Synced        bool   `json:"synced"`
	Line          []struct {
		Start *int   `json:"start"`
		Value string `json:"value"`
	} `json:"line"`
}

// parseLyrics picks the synced lyrics (the first, preferring a language
// other than "xxx", the OpenSubsonic "unknown"), applies the offset and
// sorts the lines. Unsynced lyrics come back as Synced=false with no lines:
// the player only uses timed lines.
func parseLyrics(list []structuredLyrics) Lyrics {
	var best *structuredLyrics
	for i := range list {
		l := &list[i]
		if !l.Synced || len(l.Line) == 0 {
			continue
		}
		if best == nil || (best.Lang == "xxx" && l.Lang != "xxx") {
			best = l
		}
	}
	if best == nil {
		return Lyrics{Lines: []LyricLine{}}
	}
	out := Lyrics{Synced: true, Lang: best.Lang, Lines: []LyricLine{}}
	for _, ln := range best.Line {
		if ln.Start == nil {
			continue
		}
		// LRC's [offset:+n] means "show n ms sooner"; Navidrome passes the
		// tag through as offset.
		t := *ln.Start - best.Offset
		if t < 0 {
			t = 0
		}
		out.Lines = append(out.Lines, LyricLine{T: t, Text: strings.TrimSpace(ln.Value)})
	}
	sort.SliceStable(out.Lines, func(i, j int) bool { return out.Lines[i].T < out.Lines[j].T })
	if len(out.Lines) == 0 {
		out.Synced = false
	}
	return out
}

// LyricsFor fetches structured lyrics; a server without the OpenSubsonic
// extension, or a song without lyrics, gives empty lyrics (not an error).
func (n *Navidrome) LyricsFor(ctx context.Context, id string) (Lyrics, error) {
	var r struct {
		List struct {
			Structured []structuredLyrics `json:"structuredLyrics"`
		} `json:"lyricsList"`
	}
	err := n.call(ctx, "getLyricsBySongId", url.Values{"id": {id}}, &r)
	var se *SubsonicError
	if errors.As(err, &se) {
		// 0 generic / 70 not found / unknown endpoint: no lyrics.
		return Lyrics{Lines: []LyricLine{}}, nil
	}
	if err != nil {
		return Lyrics{}, err
	}
	return parseLyrics(r.List.Structured), nil
}

// ---- Matching ----

// A recording is accepted automatically at or above this score (0..1),
// and only with a close title and artist.
const (
	trackAutoScore  = 0.78
	trackMinTitle   = 0.85
	trackMinArtist  = 0.75
	trackCandidates = 12
)

// dashSuffixRE cuts " - Remastered 2011", " - Live at Leeds", " - Radio Edit".
var dashSuffixRE = regexp.MustCompile(`(?i)\s+[-–—]\s+[^-–—]*\b(remaster(ed)?|live|version|edit|mix|mono|stereo|demo|acoustic|single|radio|bonus|deluxe|re-?recorded|session|take|instrumental|karaoke)\b.*$`)

// normTrackTitle: normName without bracketed or dashed version notes.
func normTrackTitle(s string) string {
	return normName(dashSuffixRE.ReplaceAllString(s, ""))
}

// albumVersionRE marks an album that is a live record, a karaoke set….
var albumVersionRE = regexp.MustCompile(`(?i)\b(live|karaoke|instrumental|demo|demos|remix|remixes|acoustic|unplugged|tribute|lullaby|8[- ]?bit)\b`)

type trackCandidate struct {
	ID       string  `json:"id"`
	Title    string  `json:"title"`
	Artist   string  `json:"artist"`
	Album    string  `json:"album"`
	Duration int     `json:"duration"`
	CoverID  string  `json:"cover_id"`
	Year     int     `json:"year,omitempty"`
	Score    float64 `json:"score"`
	// For the auto-accept rule.
	titleSim, artistSim float64
}

func (s navSong) artistNames() []string {
	names := []string{s.Artist, s.DisplayArt}
	for _, a := range s.Artists {
		names = append(names, a.Name)
	}
	return names
}

// scoreTrack rates a search result for a song: title similarity (weight
// 0.55), artist similarity (0.3) and closeness in length (0.15), minus
// penalties for a live take, demo, remix, karaoke… (unless the song's title
// says so too) and for live/karaoke albums.
func scoreTrack(title, artist string, duration int, s navSong) trackCandidate {
	want := normTrackTitle(title)
	ts := math.Max(similarity(want, normTrackTitle(s.Title)), similarity(normName(title), normName(s.Title)))
	as := 0.0
	for _, a := range s.artistNames() {
		if strings.TrimSpace(a) != "" {
			as = math.Max(as, artistSimilarity(artist, a))
		}
	}
	if strings.TrimSpace(artist) == "" {
		as = 0.5 // nothing to compare: neutral
	}
	ds := 0.5 // length unknown: neutral
	if duration > 0 && s.Duration > 0 {
		diff := math.Abs(float64(s.Duration - duration))
		tol := math.Max(30, 0.2*float64(duration))
		switch {
		case diff <= 3:
			ds = 1
		case diff >= tol:
			ds = 0
		default:
			ds = 1 - (diff-3)/(tol-3)
		}
	}
	score := 0.55*ts + 0.3*as + 0.15*ds
	if d := versionDiff(title, s.Title); d > 0 {
		score -= 0.15 + 0.1*float64(min(d, 3))
	}
	if albumVersionRE.MatchString(s.Album) && !albumVersionRE.MatchString(title) {
		score -= 0.08
	}
	if duration > 0 && s.Duration > 0 && math.Abs(float64(s.Duration-duration)) > math.Max(45, 0.3*float64(duration)) {
		score -= 0.2 // a different recording altogether (an extended mix, a medley)
	}
	name := s.Artist
	if name == "" {
		name = s.DisplayArt
	}
	return trackCandidate{
		ID: s.ID, Title: s.Title, Artist: name, Album: s.Album, Duration: s.Duration, CoverID: s.CoverArt, Year: s.Year,
		Score: math.Round(math.Max(0, score)*1000) / 1000, titleSim: ts, artistSim: as,
	}
}

// rankTracks scores and orders results (best first, the closer length on a
// tie), dropping duplicates and results that are nothing like the song.
func rankTracks(title, artist string, duration int, results []navSong) []trackCandidate {
	seen := map[string]bool{}
	var out []trackCandidate
	for _, s := range results {
		if s.ID == "" || seen[s.ID] {
			continue
		}
		seen[s.ID] = true
		c := scoreTrack(title, artist, duration, s)
		out = append(out, c)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if math.Abs(out[i].Score-out[j].Score) > 0.0005 {
			return out[i].Score > out[j].Score
		}
		if duration > 0 {
			di, dj := math.Abs(float64(out[i].Duration-duration)), math.Abs(float64(out[j].Duration-duration))
			if di != dj {
				return di < dj
			}
		}
		return false
	})
	return out
}

// pickTrack: the best candidate if it's confident enough to use without
// asking, else nil.
func pickTrack(ranked []trackCandidate) *trackCandidate {
	if len(ranked) == 0 {
		return nil
	}
	b := ranked[0]
	if b.Score >= trackAutoScore && b.titleSim >= trackMinTitle && b.artistSim >= trackMinArtist {
		return &b
	}
	return nil
}

// plausible: worth showing as a candidate.
func plausible(c trackCandidate) bool { return c.titleSim >= 0.6 || c.Score >= 0.5 }

// searchQueries: artist + title, then the title alone (a different artist
// spelling), each without version notes.
func searchQueries(title, artist string) []string {
	t := strings.TrimSpace(dashSuffixRE.ReplaceAllString(bracketed.ReplaceAllString(title, " "), ""))
	t = strings.Join(strings.Fields(t), " ")
	a := strings.TrimSpace(featRE.ReplaceAllString(artist, ""))
	var qs []string
	if a != "" {
		qs = append(qs, a+" "+t)
	}
	qs = append(qs, t)
	return qs
}

// FindTrack searches for a song's recording. best is nil when nothing is a
// confident match; candidates are the plausible results either way.
func (n *Navidrome) FindTrack(ctx context.Context, title, artist string, duration int) (best *trackCandidate, candidates []trackCandidate, err error) {
	var all []navSong
	for i, q := range searchQueries(title, artist) {
		res, err := n.Search(ctx, q, 20)
		if err != nil {
			return nil, nil, err
		}
		all = append(all, res...)
		ranked := rankTracks(title, artist, duration, all)
		if b := pickTrack(ranked); b != nil && i == 0 && b.Score >= 0.9 {
			break // clearly found: skip the title-only search
		}
	}
	ranked := rankTracks(title, artist, duration, all)
	for _, c := range ranked {
		if plausible(c) && len(candidates) < trackCandidates {
			candidates = append(candidates, c)
		}
	}
	return pickTrack(ranked), candidates, nil
}
