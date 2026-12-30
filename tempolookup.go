package main

// Song tempo and length from public music databases, looked up in the
// background (the same pattern as enrich.go for artists).
//
//  1. GetSongBPM (optional, only with TABERNACLE_GETSONGBPM_KEY): a search by
//     title and artist gives a tempo and time signature. Their terms ask for
//     a visible backlink, which the app shows wherever their BPM is shown.
//  2. Deezer (public API, no key): a search, then the best match's track
//     record, which has the length (duration) and often a BPM (0 = unknown).
//
// Rules: a lookup never replaces a BPM set by hand or tapped, nor one that
// came with the UG tab; Deezer never replaces GetSongBPM's. A length typed by
// hand is never replaced. The length is taken whenever the match is
// confident, even when the BPM is unknown: it is what song-length scrolling
// needs.
//
// Politeness: one request at a time, at least Interval apart (1 s; Deezer
// allows 50 per 5 s), with retries and backoff on errors. A song whose tempo
// is still unknown is looked up again at most every 30 days. The result is
// shared by every song with the same title and artist (versions of one song,
// or several people's copies), so each is looked up once.
// TABERNACLE_TEMPO_LOOKUP=false turns all of this off.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type TempoConfig struct {
	Enabled       bool
	DeezerURL     string // https://api.deezer.com
	GetSongBPMURL string // https://api.getsong.co
	GetSongBPMKey string // "" = GetSongBPM is not used
	UserAgent     string
	Interval      time.Duration // between requests, all services together
	Timeout       time.Duration
	Retries       int
	RetryBase     time.Duration
	Recheck       time.Duration // when the BPM or length is still unknown
	RefreshKnown  time.Duration // when both are known
}

func DefaultTempoConfig() TempoConfig {
	return TempoConfig{
		Enabled:       true,
		DeezerURL:     "https://api.deezer.com",
		GetSongBPMURL: "https://api.getsong.co",
		UserAgent:     "Tabernacle/" + appVersion + " (self-hosted chord library)",
		Interval:      1000 * time.Millisecond,
		Timeout:       20 * time.Second,
		Retries:       3,
		RetryBase:     3 * time.Second,
		Recheck:       30 * 24 * time.Hour,
		RefreshKnown:  365 * 24 * time.Hour,
	}
}

type TempoLookup struct {
	cfg    TempoConfig
	store  *Store
	client *http.Client

	kick   chan struct{}
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}

	mu   sync.Mutex
	last time.Time
}

func NewTempoLookup(store *Store, cfg TempoConfig) *TempoLookup {
	ctx, cancel := context.WithCancel(context.Background())
	return &TempoLookup{cfg: cfg, store: store, client: &http.Client{Timeout: cfg.Timeout},
		kick: make(chan struct{}, 1), ctx: ctx, cancel: cancel}
}

func (t *TempoLookup) Enabled() bool { return t != nil && t.cfg.Enabled }

// Kick asks the worker to look for songs that need a lookup (new imports).
func (t *TempoLookup) Kick() {
	if !t.Enabled() {
		return
	}
	select {
	case t.kick <- struct{}{}:
	default:
	}
}

// Start runs the worker until Close: at start (the backfill of existing
// songs), on every Kick, and hourly.
func (t *TempoLookup) Start() {
	if !t.Enabled() || t.done != nil {
		return
	}
	t.done = make(chan struct{})
	go func() {
		defer close(t.done)
		tick := time.NewTicker(time.Hour)
		defer tick.Stop()
		t.Kick()
		for {
			select {
			case <-t.ctx.Done():
				return
			case <-t.kick:
			case <-tick.C:
			}
			t.RunDue(t.ctx)
		}
	}()
}

func (t *TempoLookup) Close() {
	if t == nil {
		return
	}
	t.cancel()
	if t.done != nil {
		<-t.done
	}
}

// RunDue looks up every song that is due, one at a time; returns how many.
func (t *TempoLookup) RunDue(ctx context.Context) int {
	n := 0
	seen := map[int64]bool{}
	for ctx.Err() == nil {
		ids, err := t.store.dueForTempo(20)
		if err != nil {
			log.Printf("tempo: %v", err)
			return n
		}
		progress := false
		for _, id := range ids {
			if seen[id] || ctx.Err() != nil {
				continue
			}
			if !t.store.tempoDue(id) {
				continue // done meanwhile, along with a song of the same name
			}
			seen[id] = true
			progress = true
			n++
			if err := t.LookupSong(ctx, id); err != nil && ctx.Err() == nil {
				log.Printf("tempo song %d: %v", id, err)
			}
		}
		if !progress {
			return n
		}
	}
	return n
}

type tempoResult struct {
	BPM         float64
	BPMSource   string
	TimeSig     string
	DurationSec int
	DurSource   string
	Note        string
}

type tempoSource struct {
	ID          int64
	Title       string
	Artist      string
	BPMSource   string
	DurationSec *int
	DurSource   string
	Tries       int
}

// LookupSong looks one song up and saves what it finds. Temporary failures
// are retried later with backoff (1 h, 2 h, 4 h … at most a week).
func (t *TempoLookup) LookupSong(ctx context.Context, id int64) error {
	src, err := t.store.tempoSource(id)
	if err != nil {
		return err
	}
	res, err := t.lookup(ctx, src)
	if err != nil {
		if ctx.Err() != nil {
			return err
		}
		tries := src.Tries + 1
		wait := time.Duration(math.Min(float64(time.Hour)*math.Pow(2, float64(tries-1)), float64(7*24*time.Hour)))
		if serr := t.store.tempoFailed(src, tries, clock().Add(wait), err.Error()); serr != nil {
			return serr
		}
		return err
	}
	return t.store.saveTempo(src, res, t.cfg)
}

func (t *TempoLookup) lookup(ctx context.Context, src tempoSource) (tempoResult, error) {
	var res tempoResult
	var notes []string
	known := 0
	if src.DurationSec != nil {
		known = *src.DurationSec
	}
	if t.cfg.GetSongBPMKey != "" && bpmSourceRank[src.BPMSource] <= bpmSourceRank["getsongbpm"] {
		m, err := t.getSongBPM(ctx, src.Title, src.Artist)
		if err != nil {
			return res, err
		}
		if m != nil {
			res.BPM, res.BPMSource, res.TimeSig = m.BPM, "getsongbpm", m.TimeSig
		} else {
			notes = append(notes, "no GetSongBPM match")
		}
	}
	needBPM := res.BPM == 0 && bpmSourceRank[src.BPMSource] <= bpmSourceRank["deezer"]
	needLen := src.DurationSec == nil || src.DurSource != "manual"
	if needBPM || needLen {
		tr, err := t.deezer(ctx, src.Title, src.Artist, known)
		if err != nil {
			return res, err
		}
		if tr == nil {
			notes = append(notes, "no Deezer match")
		} else {
			if tr.Duration > 0 {
				res.DurationSec, res.DurSource = tr.Duration, "deezer"
			}
			if needBPM && validBPM(tr.BPM) {
				res.BPM, res.BPMSource = roundBPM(tr.BPM), "deezer"
			} else if needBPM {
				notes = append(notes, "Deezer has no BPM")
			}
		}
	}
	res.Note = strings.Join(notes, "; ")
	return res, nil
}

// ---- HTTP ----

func (t *TempoLookup) wait(ctx context.Context) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if d := time.Until(t.last.Add(t.cfg.Interval)); d > 0 {
		tm := time.NewTimer(d)
		select {
		case <-ctx.Done():
			tm.Stop()
			return ctx.Err()
		case <-tm.C:
		}
	}
	t.last = time.Now()
	return nil
}

// getJSON fetches and decodes, retrying temporary failures (network, 429,
// 5xx, and Deezer's in-band "quota exceeded"). A 404 is (false, nil).
func (t *TempoLookup) getJSON(ctx context.Context, u string, out any) (bool, error) {
	var last error
	for attempt := 0; attempt <= t.cfg.Retries; attempt++ {
		if attempt > 0 {
			wait := t.cfg.RetryBase * time.Duration(1<<(attempt-1))
			if ra, ok := last.(retryAfter); ok && ra.d > wait && ra.d <= time.Minute {
				wait = ra.d
			}
			tm := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				tm.Stop()
				return false, ctx.Err()
			case <-tm.C:
			}
		}
		if err := t.wait(ctx); err != nil {
			return false, err
		}
		req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
		if err != nil {
			return false, err
		}
		req.Header.Set("User-Agent", t.cfg.UserAgent)
		req.Header.Set("Accept", "application/json")
		res, err := t.client.Do(req)
		if err != nil {
			if ctx.Err() != nil {
				return false, ctx.Err()
			}
			last = fmt.Errorf("%w: %v", errTemporary, cleanNetErr(err))
			continue
		}
		body, rerr := io.ReadAll(io.LimitReader(res.Body, 2<<20))
		res.Body.Close()
		switch {
		case res.StatusCode == http.StatusOK:
			if rerr != nil {
				last = fmt.Errorf("%w: %v", errTemporary, rerr)
				continue
			}
			// Deezer reports errors in a 200: {"error":{"code":4,"message":"Quota limit exceeded"}}.
			var e struct {
				Error *struct {
					Code    int    `json:"code"`
					Message string `json:"message"`
				} `json:"error"`
			}
			if json.Unmarshal(body, &e) == nil && e.Error != nil && e.Error.Code != 0 {
				if e.Error.Code == 4 || e.Error.Code == 700 { // quota, service busy
					last = fmt.Errorf("%w: %s from %s", errTemporary, e.Error.Message, hostOf(u))
					continue
				}
				if e.Error.Code == 800 { // no data
					return false, nil
				}
				return false, fmt.Errorf("%s: %s", hostOf(u), e.Error.Message)
			}
			if err := json.Unmarshal(body, out); err != nil {
				return false, fmt.Errorf("unreadable answer from %s: %v", hostOf(u), err)
			}
			return true, nil
		case res.StatusCode == http.StatusNotFound:
			return false, nil
		case res.StatusCode == http.StatusTooManyRequests || res.StatusCode >= 500:
			ra := retryAfter{err: fmt.Errorf("%w: %v from %s", errTemporary, httpStatusError{res.StatusCode}, hostOf(u))}
			if s, err := strconv.Atoi(res.Header.Get("Retry-After")); err == nil && s > 0 {
				ra.d = time.Duration(s) * time.Second
			}
			last = ra
		default:
			return false, httpStatusError{res.StatusCode}
		}
	}
	return false, last
}

// ---- Matching ----

// versionWords mark a recording that isn't the song as people play it.
var versionWords = regexp.MustCompile(`(?i)\b(live|remix|mix|acoustic|unplugged|karaoke|instrumental|cover|tribute|demo|edit|version|rehearsal|session|sped|slowed|reprise|orchestral|piano|medley|8[- ]?bit|lullaby)\b`)

// versionDiff counts the version words in one title but not the other.
func versionDiff(a, b string) int {
	set := func(s string) map[string]bool {
		m := map[string]bool{}
		for _, w := range versionWords.FindAllString(strings.ToLower(s), -1) {
			m[w] = true
		}
		return m
	}
	x, y := set(a), set(b)
	n := 0
	for w := range x {
		if !y[w] {
			n++
		}
	}
	for w := range y {
		if !x[w] {
			n++
		}
	}
	return n
}

// featRE cuts "feat. X" and the like off a name.
var featRE = regexp.MustCompile(`(?i)\s+(feat\.?|ft\.?|featuring|with)\s+.*$`)

// normName: lowercase letters and digits, accents dropped, brackets and
// "feat." removed, "&" as "and", a leading "the" dropped.
func normName(s string) string {
	s = featRE.ReplaceAllString(s, "")
	s = strings.ReplaceAll(s, "&", " and ")
	n := normTitle(foldAccents(s))
	n = strings.TrimPrefix(n, "the ")
	return n
}

// foldAccents maps common Latin accented letters to plain ones.
func foldAccents(s string) string {
	const from = "àáâãäåèéêëìíîïòóôõöùúûüýÿñçÀÁÂÃÄÅÈÉÊËÌÍÎÏÒÓÔÕÖÙÚÛÜÝÑÇ"
	const to = "aaaaaaeeeeiiiiooooouuuuyyncAAAAAAEEEEIIIIOOOOOUUUUYNC"
	fr, tr := []rune(from), []rune(to)
	m := make(map[rune]rune, len(fr))
	for i, r := range fr {
		m[r] = tr[i]
	}
	return strings.Map(func(r rune) rune {
		if x, ok := m[r]; ok {
			return x
		}
		return r
	}, s)
}

// similarity of two normalized names, 0..1: the better of an edit-distance
// ratio and word overlap.
func similarity(a, b string) float64 {
	if a == "" || b == "" {
		return 0
	}
	if a == b {
		return 1
	}
	ar, br := []rune(a), []rune(b)
	d := levenshtein(ar, br)
	lev := 1 - float64(d)/float64(max(len(ar), len(br)))
	aw, bw := strings.Fields(a), strings.Fields(b)
	set := map[string]bool{}
	for _, w := range aw {
		set[w] = true
	}
	common := 0
	for _, w := range bw {
		if set[w] {
			common++
			delete(set, w)
		}
	}
	dice := 2 * float64(common) / float64(len(aw)+len(bw))
	return math.Max(lev, dice)
}

func levenshtein(a, b []rune) int {
	prev := make([]int, len(b)+1)
	cur := make([]int, len(b)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(a); i++ {
		cur[0] = i
		for j := 1; j <= len(b); j++ {
			c := 1
			if a[i-1] == b[j-1] {
				c = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+c)
		}
		prev, cur = cur, prev
	}
	return prev[len(b)]
}

var artistSplitRE = regexp.MustCompile(`(?i)\s*(,|&|\band\b|/|\+|\bx\b)\s*`)

// artistSimilarity compares against each of the song's credited artists
// ("A & B", "A, B", "A feat. B"), taking the best.
func artistSimilarity(song, candidate string) float64 {
	c := normName(candidate)
	best := similarity(normName(song), c)
	for _, part := range artistSplitRE.Split(featRE.ReplaceAllString(song, ""), -1) {
		best = math.Max(best, similarity(normName(part), c))
	}
	return best
}

// Thresholds for a confident match.
const (
	minTitleSim  = 0.85
	minArtistSim = 0.8
	minDuration  = 30
	maxDuration  = 30 * 60
)

type deezerTrack struct {
	ID           int64   `json:"id"`
	Title        string  `json:"title"`
	TitleShort   string  `json:"title_short"`
	TitleVersion string  `json:"title_version"`
	Duration     int     `json:"duration"`
	Rank         int64   `json:"rank"`
	BPM          float64 `json:"bpm"`
	Artist       struct {
		Name string `json:"name"`
	} `json:"artist"`
}

type scoredTrack struct {
	deezerTrack
	score float64
}

// pickDeezer chooses the best search result for a song, or nil when none is
// a confident match. knownDuration (seconds, 0 = unknown) rules out
// recordings of a clearly different length.
func pickDeezer(title, artist string, results []deezerTrack, knownDuration int) *deezerTrack {
	want := normName(title)
	var ok []scoredTrack
	for _, r := range results {
		if r.ID <= 0 || r.Duration < minDuration || r.Duration > maxDuration {
			continue
		}
		short := r.TitleShort
		if short == "" {
			short = r.Title
		}
		ts := math.Max(similarity(want, normName(short)), similarity(want, normName(r.Title)))
		as := artistSimilarity(artist, r.Artist.Name)
		if ts < minTitleSim || as < minArtistSim {
			continue
		}
		score := ts + as
		full := r.Title + " " + r.TitleVersion
		// A live take or a remix, unless that's what the tab is of: each
		// version word the two don't share costs.
		if diff := versionDiff(title, full); diff > 0 {
			score -= 0.4 + 0.2*float64(min(diff, 3))
		}
		if strings.Contains(strings.ToLower(full), "remaster") {
			score -= 0.05
		}
		if knownDuration > 0 && math.Abs(float64(r.Duration-knownDuration)) > math.Max(20, 0.15*float64(knownDuration)) {
			continue
		}
		ok = append(ok, scoredTrack{r, score})
	}
	if len(ok) == 0 {
		return nil
	}
	// Plausible length: with several matches, drop the ones far from the
	// typical length (an extended mix, a medley) before picking.
	if len(ok) >= 3 && knownDuration == 0 {
		ds := make([]int, len(ok))
		for i, s := range ok {
			ds[i] = s.Duration
		}
		sort.Ints(ds)
		median := float64(ds[len(ds)/2])
		var kept []scoredTrack
		for _, s := range ok {
			if math.Abs(float64(s.Duration)-median) <= math.Max(25, 0.2*median) {
				kept = append(kept, s)
			}
		}
		if len(kept) > 0 {
			ok = kept
		}
	}
	sort.SliceStable(ok, func(i, j int) bool {
		if math.Abs(ok[i].score-ok[j].score) > 0.001 {
			return ok[i].score > ok[j].score
		}
		return ok[i].Rank > ok[j].Rank
	})
	best := ok[0].deezerTrack
	return &best
}

func (t *TempoLookup) deezerURL(p string, q url.Values) string {
	return strings.TrimRight(t.cfg.DeezerURL, "/") + p + "?" + q.Encode()
}

// deezer finds the song on Deezer and reads its track record. nil = no
// confident match.
func (t *TempoLookup) deezer(ctx context.Context, title, artist string, knownDuration int) (*deezerTrack, error) {
	quote := func(s string) string { return `"` + strings.ReplaceAll(strings.TrimSpace(s), `"`, ``) + `"` }
	var found struct {
		Data []deezerTrack `json:"data"`
	}
	q := url.Values{"q": {"artist:" + quote(artist) + " track:" + quote(title)}, "limit": {"25"}}
	if _, err := t.getJSON(ctx, t.deezerURL("/search", q), &found); err != nil {
		return nil, err
	}
	best := pickDeezer(title, artist, found.Data, knownDuration)
	if best == nil {
		// The advanced syntax sometimes finds nothing (it did in a live check
		// in Dec 2026); a plain search still ranks the right song first.
		found.Data = nil
		q = url.Values{"q": {strings.TrimSpace(artist) + " " + strings.TrimSpace(title)}, "limit": {"25"}}
		if _, err := t.getJSON(ctx, t.deezerURL("/search", q), &found); err != nil {
			return nil, err
		}
		best = pickDeezer(title, artist, found.Data, knownDuration)
	}
	if best == nil {
		return nil, nil
	}
	var tr deezerTrack
	ok, err := t.getJSON(ctx, t.deezerURL("/track/"+strconv.FormatInt(best.ID, 10), nil), &tr)
	if err != nil {
		return nil, err
	}
	if !ok || tr.ID == 0 {
		return best, nil // the search's length is still good
	}
	if tr.Duration < minDuration || tr.Duration > maxDuration {
		tr.Duration = best.Duration
	}
	return &tr, nil
}

// ---- GetSongBPM ----
//
// API (https://getsongbpm.com/api): GET <base>/search/?api_key=K&type=both&
// lookup=song:<title> artist:<artist> answers {"search": [{"id", "title",
// "tempo": "92", "time_sig": "4/4", "artist": {"name"}}, ...]}, or
// {"search": {"error": "no result"}} when nothing matches. Their site was
// behind a Cloudflare challenge when this was written, so the base URL is
// configurable (TABERNACLE_GETSONGBPM_URL); the parser accepts numbers or
// strings for tempo.

type gsbMatch struct {
	BPM     float64
	TimeSig string
}

func (t *TempoLookup) getSongBPM(ctx context.Context, title, artist string) (*gsbMatch, error) {
	q := url.Values{"api_key": {t.cfg.GetSongBPMKey}, "type": {"both"},
		"lookup": {"song:" + strings.TrimSpace(title) + " artist:" + strings.TrimSpace(artist)}}
	var res struct {
		Search json.RawMessage `json:"search"`
	}
	u := strings.TrimRight(t.cfg.GetSongBPMURL, "/") + "/search/?" + q.Encode()
	if _, err := t.getJSON(ctx, u, &res); err != nil {
		// Don't let the key end up in logs or the stored note.
		return nil, errors.New(strings.ReplaceAll(err.Error(), t.cfg.GetSongBPMKey, "…"))
	}
	var items []struct {
		Title   string `json:"title"`
		Tempo   any    `json:"tempo"`
		TimeSig string `json:"time_sig"`
		Artist  struct {
			Name string `json:"name"`
		} `json:"artist"`
	}
	if json.Unmarshal(res.Search, &items) != nil {
		return nil, nil // {"error": "no result"}
	}
	want := normName(title)
	best, bestScore := (*gsbMatch)(nil), 0.0
	for _, it := range items {
		ts := similarity(want, normName(it.Title))
		as := artistSimilarity(artist, it.Artist.Name)
		if ts < minTitleSim || as < minArtistSim {
			continue
		}
		bpm, ok := numberish(it.Tempo)
		if !ok || !validBPM(bpm) {
			continue
		}
		if s := ts + as; s > bestScore {
			sig, okSig := normTimeSig(it.TimeSig)
			if !okSig {
				sig = ""
			}
			best, bestScore = &gsbMatch{BPM: roundBPM(bpm), TimeSig: sig}, s
		}
	}
	return best, nil
}

// ---- Store ----

// Songs worth a lookup: with a title and an artist, not fully set by hand,
// and due (never looked up, or their re-check time has come).
func (s *Store) dueForTempo(limit int) ([]int64, error) {
	rows, err := s.db.Query(`SELECT id FROM songs
		WHERE (tempo_next_at IS NULL OR tempo_next_at <= ?)
		AND TRIM(title) NOT IN ('', 'Untitled') AND TRIM(artist) != ''
		AND NOT (bpm_source IN ('manual', 'tap') AND duration_sec IS NOT NULL AND duration_source = 'manual')
		ORDER BY tempo_next_at IS NOT NULL, tempo_next_at, id LIMIT ?`, now(), limit)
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

func (s *Store) tempoDue(id int64) bool {
	var n int
	s.db.QueryRow("SELECT COUNT(*) FROM songs WHERE id = ? AND (tempo_next_at IS NULL OR tempo_next_at <= ?)", id, now()).Scan(&n)
	return n > 0
}

func (s *Store) tempoSource(id int64) (tempoSource, error) {
	var t tempoSource
	err := s.db.QueryRow(`SELECT id, title, artist, bpm_source, duration_sec, duration_source, tempo_tries FROM songs WHERE id = ?`, id).
		Scan(&t.ID, &t.Title, &t.Artist, &t.BPMSource, &t.DurationSec, &t.DurSource, &t.Tries)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return t, err
}

// sameSong matches every song with the same title and artist as src.
const sameSong = `LOWER(TRIM(title)) = LOWER(TRIM(@title)) AND LOWER(TRIM(artist)) = LOWER(TRIM(@artist))`

// saveTempo applies a lookup to the song and its namesakes. Each write is
// conditional, so a value someone set meanwhile is never overwritten.
func (s *Store) saveTempo(src tempoSource, r tempoResult, cfg TempoConfig) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	args := func(extra ...any) []any {
		return append([]any{sql.Named("title", src.Title), sql.Named("artist", src.Artist)}, extra...)
	}
	if r.BPM > 0 && r.BPMSource != "" {
		if _, err := tx.Exec(`UPDATE songs SET bpm = @bpm, bpm_source = @src WHERE `+sameSong+
			` AND bpm_source IN `+sourcesAtOrBelow(r.BPMSource), args(sql.Named("bpm", r.BPM), sql.Named("src", r.BPMSource))...); err != nil {
			return err
		}
	}
	if r.TimeSig != "" {
		if _, err := tx.Exec(`UPDATE songs SET time_signature = @ts WHERE `+sameSong+` AND time_signature = ''`,
			args(sql.Named("ts", r.TimeSig))...); err != nil {
			return err
		}
	}
	if r.DurationSec > 0 {
		if _, err := tx.Exec(`UPDATE songs SET duration_sec = @d, duration_source = @src WHERE `+sameSong+
			` AND (duration_sec IS NULL OR duration_source IN ('', 'deezer', 'getsongbpm'))`,
			args(sql.Named("d", r.DurationSec), sql.Named("src", r.DurSource))...); err != nil {
			return err
		}
	}
	// Next look: much later when both are known, else in Recheck.
	rows, err := tx.Query(`SELECT id, bpm IS NOT NULL AND duration_sec IS NOT NULL FROM songs WHERE `+sameSong, args()...)
	if err != nil {
		return err
	}
	type next struct {
		id    int64
		known bool
	}
	var all []next
	for rows.Next() {
		var n next
		if err := rows.Scan(&n.id, &n.known); err != nil {
			rows.Close()
			return err
		}
		all = append(all, n)
	}
	rows.Close()
	ts := now()
	for _, n := range all {
		when := clock().Add(cfg.Recheck)
		if n.known {
			when = clock().Add(cfg.RefreshKnown)
		}
		if _, err := tx.Exec(`UPDATE songs SET bpm_checked_at = ?, tempo_next_at = ?, tempo_tries = 0, tempo_note = ? WHERE id = ?`,
			ts, when.UTC().Format(time.RFC3339), clip(r.Note, 300), n.id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) tempoFailed(src tempoSource, tries int, next time.Time, msg string) error {
	_, err := s.db.Exec(`UPDATE songs SET tempo_tries = @tries, tempo_next_at = @next, tempo_note = @msg WHERE `+sameSong,
		sql.Named("tries", tries), sql.Named("next", next.UTC().Format(time.RFC3339)), sql.Named("msg", clip(msg, 300)),
		sql.Named("title", src.Title), sql.Named("artist", src.Artist))
	return err
}
