package main

// Play-along: each song's recording in Navidrome (see navidrome.go), the
// section timestamps people map onto it, and the media proxy the player uses.
//
// Data: one song_tracks row per song (shared by everyone who can see the
// song, like its tempo). track_id '' means "no recording": chosen_by 'auto'
// when the search found nothing confident (searched again after 30 days),
// 'user' when an editor said there is none. A recording an editor picked is
// never replaced by a search; an automatic one is checked again after 180
// days, or when the song's title or artist changes.
//
// Access:
//   - every route needs a session (auth middleware), so public-link viewers
//     can't play anything;
//   - the song routes need view access to the song (404 otherwise); changing
//     the recording or the section map needs edit access (403);
//   - the stream, cover and lyrics proxies only serve ids matched to a song
//     the user can see, or returned to this user by a "wrong track?" search
//     in the last 30 minutes (for previews). The proxy is not a way to
//     browse the whole Navidrome library.
//   - with Navidrome off, every media route is a 404.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log"
	"math"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type SectionMark struct {
	Line  int     `json:"line"`
	Label string  `json:"label"`
	T     float64 `json:"t"` // seconds into the recording
}

type SongTrack struct {
	SongID        int64
	TrackID       string
	Title         string
	Artist        string
	Album         string
	Duration      int
	CoverID       string
	Score         float64
	ChosenBy      string
	HasCandidates bool
	Sections      []SectionMark
	CheckedAt     string
}

const (
	maxSectionMarks = 200
	maxLabelLen     = 60
	allowTTL        = 30 * time.Minute
	maxStreams      = 32
)

type Media struct {
	nav   *Navidrome
	store *Store
	cfg   NavidromeConfig
	// yt is never nil: pasting a link works without an API key.
	yt     *YouTube
	vlocks sync.Map // song id → *sync.Mutex: one video search per song at a time

	locks sync.Map // song id → *sync.Mutex: one search per song at a time

	mu    sync.Mutex
	allow map[int64]map[string]time.Time // user → ids from their recent searches

	lyricsMu sync.Mutex
	lyrics   map[string]lyricsEntry

	streams chan struct{}

	kick   chan struct{}
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}
}

type lyricsEntry struct {
	l  Lyrics
	at time.Time
}

// NewMedia: nav may be nil (off); the routes then answer 404.
func NewMedia(store *Store, nav *Navidrome) *Media {
	ctx, cancel := context.WithCancel(context.Background())
	m := &Media{nav: nav, store: store, allow: map[int64]map[string]time.Time{}, lyrics: map[string]lyricsEntry{},
		streams: make(chan struct{}, maxStreams), kick: make(chan struct{}, 1), ctx: ctx, cancel: cancel,
		yt: NewYouTube(store, DefaultYouTubeConfig())}
	if nav != nil {
		m.cfg = nav.cfg
	}
	return m
}

func (m *Media) Enabled() bool { return m != nil && m.nav.Enabled() }

// ---- Background backfill (like tempo lookups) ----

func (m *Media) Kick() {
	if !m.Enabled() {
		return
	}
	select {
	case m.kick <- struct{}{}:
	default:
	}
}

// Start matches songs in the background: at start, on Kick and hourly. One
// search at a time, Interval apart; a run stops at the first upstream
// failure (the server is down: try again next hour).
func (m *Media) Start() {
	if !m.Enabled() || m.done != nil {
		return
	}
	m.done = make(chan struct{})
	go func() {
		defer close(m.done)
		tick := time.NewTicker(time.Hour)
		defer tick.Stop()
		// Let the server settle (and the startup ping log) first.
		select {
		case <-m.ctx.Done():
			return
		case <-time.After(5 * time.Second):
		}
		m.Kick()
		for {
			select {
			case <-m.ctx.Done():
				return
			case <-m.kick:
			case <-tick.C:
			}
			m.RunDue(m.ctx)
		}
	}()
}

func (m *Media) Close() {
	if m == nil {
		return
	}
	m.cancel()
	if m.done != nil {
		<-m.done
	}
}

// RunDue matches every song that's due; returns how many were searched.
func (m *Media) RunDue(ctx context.Context) int {
	n := 0
	seen := map[int64]bool{}
	for ctx.Err() == nil {
		ids, err := m.store.dueForTrack(20, m.cfg)
		if err != nil {
			log.Printf("navidrome: %v", err)
			return n
		}
		progress := false
		for _, id := range ids {
			if seen[id] || ctx.Err() != nil {
				continue
			}
			seen[id] = true
			progress = true
			if n > 0 && m.cfg.Interval > 0 {
				select {
				case <-ctx.Done():
					return n
				case <-time.After(m.cfg.Interval):
				}
			}
			n++
			if _, err := m.ensureTrack(ctx, id); err != nil {
				if ctx.Err() == nil {
					log.Printf("navidrome: matching paused: %v", err)
				}
				return n
			}
		}
		if !progress {
			return n
		}
	}
	return n
}

// ---- Store ----

const trackCols = `song_id, track_id, title, artist, album, duration, cover_id, score, chosen_by, has_candidates, sections, checked_at`

func scanTrack(row scanner) (SongTrack, error) {
	var t SongTrack
	var sections string
	var cand int
	err := row.Scan(&t.SongID, &t.TrackID, &t.Title, &t.Artist, &t.Album, &t.Duration, &t.CoverID, &t.Score, &t.ChosenBy, &cand, &sections, &t.CheckedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return t, ErrNotFound
	}
	t.HasCandidates = cand != 0
	t.Sections = []SectionMark{}
	json.Unmarshal([]byte(sections), &t.Sections)
	return t, err
}

func (s *Store) songTrack(songID int64) (SongTrack, error) {
	return scanTrack(s.db.QueryRow("SELECT "+trackCols+" FROM song_tracks WHERE song_id = ?", songID))
}

// saveTrack writes a match. An automatic one never replaces an editor's
// choice. Section marks stay only while the recording stays the same.
func (s *Store) saveTrack(t SongTrack) error {
	if t.Sections == nil {
		t.Sections = []SectionMark{}
	}
	secs, _ := json.Marshal(t.Sections)
	cand := 0
	if t.HasCandidates {
		cand = 1
	}
	q := `INSERT INTO song_tracks (song_id, provider, ` + strings.TrimPrefix(trackCols, "song_id, ") + `)
		VALUES (?, 'navidrome', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (song_id) DO UPDATE SET track_id = excluded.track_id, title = excluded.title, artist = excluded.artist,
			album = excluded.album, duration = excluded.duration, cover_id = excluded.cover_id, score = excluded.score,
			chosen_by = excluded.chosen_by, has_candidates = excluded.has_candidates,
			sections = CASE WHEN song_tracks.track_id = excluded.track_id AND excluded.track_id != '' THEN song_tracks.sections ELSE excluded.sections END,
			checked_at = excluded.checked_at`
	if t.ChosenBy == "auto" {
		q += ` WHERE song_tracks.chosen_by = 'auto'`
	}
	_, err := s.db.Exec(q, t.SongID, t.TrackID, t.Title, t.Artist, t.Album, t.Duration, t.CoverID, t.Score, t.ChosenBy, cand, string(secs), t.CheckedAt)
	return err
}

func (s *Store) saveSections(songID int64, marks []SectionMark) error {
	secs, _ := json.Marshal(marks)
	res, err := s.db.Exec("UPDATE song_tracks SET sections = ? WHERE song_id = ? AND track_id != ''", string(secs), songID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return userError("this song has no recording to map sections onto")
	}
	return nil
}

// forgetAutoTrack drops an automatic match (the song was renamed).
func (s *Store) forgetAutoTrack(songID int64) error {
	_, err := s.db.Exec("DELETE FROM song_tracks WHERE song_id = ? AND chosen_by = 'auto'", songID)
	return err
}

type trackSource struct {
	Title, Artist string
	Duration      int
}

func (s *Store) trackSource(songID int64) (trackSource, error) {
	var t trackSource
	var d sql.NullInt64
	err := s.db.QueryRow("SELECT title, artist, duration_sec FROM songs WHERE id = ?", songID).Scan(&t.Title, &t.Artist, &d)
	if errors.Is(err, sql.ErrNoRows) {
		return t, ErrNotFound
	}
	t.Duration = int(d.Int64)
	return t, err
}

// namesakeChoice: a recording an editor picked for another copy of the same
// song (same title and artist), if any.
func (s *Store) namesakeChoice(songID int64, src trackSource) (SongTrack, bool) {
	t, err := scanTrack(s.db.QueryRow(`SELECT `+prefixCols("t.", trackCols)+` FROM song_tracks t JOIN songs s ON s.id = t.song_id
		WHERE t.song_id != @id AND t.chosen_by = 'user' AND t.track_id != ''
		AND LOWER(TRIM(s.title)) = LOWER(TRIM(@title)) AND LOWER(TRIM(s.artist)) = LOWER(TRIM(@artist))
		ORDER BY t.checked_at DESC LIMIT 1`,
		sql.Named("id", songID), sql.Named("title", src.Title), sql.Named("artist", src.Artist)))
	return t, err == nil
}

func prefixCols(p, cols string) string {
	parts := strings.Split(cols, ", ")
	for i := range parts {
		parts[i] = p + parts[i]
	}
	return strings.Join(parts, ", ")
}

// trackStale: a row that should be searched again.
func trackStale(t SongTrack, cfg NavidromeConfig) bool {
	if t.ChosenBy == "user" {
		return false
	}
	at, err := time.Parse(time.RFC3339, t.CheckedAt)
	if err != nil {
		return true
	}
	if t.TrackID == "" {
		return clock().Sub(at) >= cfg.Recheck
	}
	return clock().Sub(at) >= cfg.RefreshAuto
}

// dueForTrack: songs never matched, or whose automatic result is stale.
func (s *Store) dueForTrack(limit int, cfg NavidromeConfig) ([]int64, error) {
	none := clock().Add(-cfg.Recheck).UTC().Format(time.RFC3339)
	auto := clock().Add(-cfg.RefreshAuto).UTC().Format(time.RFC3339)
	rows, err := s.db.Query(`SELECT s.id FROM songs s LEFT JOIN song_tracks t ON t.song_id = s.id
		WHERE TRIM(s.title) NOT IN ('', 'Untitled') AND s.format != 'file'
		AND (t.song_id IS NULL OR (t.chosen_by = 'auto' AND ((t.track_id = '' AND t.checked_at <= ?) OR (t.track_id != '' AND t.checked_at <= ?))))
		ORDER BY t.song_id IS NOT NULL, s.id LIMIT ?`, none, auto, limit)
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

// trackVisible: the id is the recording (or its cover) of a song @u can see.
func (s *Store) trackVisible(user int64, col, id string) bool {
	var n int
	s.db.QueryRow(`SELECT COUNT(*) FROM song_tracks t JOIN songs s ON s.id = t.song_id
		WHERE t.`+col+` = @tid AND t.`+col+` != '' AND `+songVisible+` LIMIT 1`,
		sql.Named("tid", id), sql.Named("u", user)).Scan(&n)
	return n > 0
}

// ---- Matching ----

func (m *Media) songLock(id int64) *sync.Mutex {
	l, _ := m.locks.LoadOrStore(id, &sync.Mutex{})
	return l.(*sync.Mutex)
}

// ensureTrack returns the song's match, searching first if there is none
// yet or it's stale. Upstream failures are returned (nothing is saved).
func (m *Media) ensureTrack(ctx context.Context, songID int64) (SongTrack, error) {
	t, err := m.store.songTrack(songID)
	if err == nil && !trackStale(t, m.cfg) {
		return t, nil
	}
	if err != nil && !errors.Is(err, ErrNotFound) {
		return t, err
	}
	l := m.songLock(songID)
	l.Lock()
	defer l.Unlock()
	// Someone else may have just done it.
	if t2, err := m.store.songTrack(songID); err == nil && !trackStale(t2, m.cfg) {
		return t2, nil
	}
	src, err := m.store.trackSource(songID)
	if err != nil {
		return t, err
	}
	row := SongTrack{SongID: songID, ChosenBy: "auto", CheckedAt: now()}
	if n, ok := m.store.namesakeChoice(songID, src); ok {
		row.TrackID, row.Title, row.Artist, row.Album, row.Duration, row.CoverID, row.Score =
			n.TrackID, n.Title, n.Artist, n.Album, n.Duration, n.CoverID, n.Score
		row.HasCandidates = true
	} else {
		best, cands, err := m.nav.FindTrack(ctx, src.Title, src.Artist, src.Duration)
		if err != nil {
			return t, err
		}
		row.HasCandidates = len(cands) > 0
		if best != nil {
			row.TrackID, row.Title, row.Artist, row.Album, row.Duration, row.CoverID, row.Score =
				best.ID, best.Title, best.Artist, best.Album, best.Duration, best.CoverID, best.Score
			row.HasCandidates = len(cands) > 1
		} else if len(cands) > 0 {
			row.Score = cands[0].Score
		}
	}
	if err := m.store.saveTrack(row); err != nil {
		return row, err
	}
	return m.store.songTrack(songID)
}

// ---- Allow-list for previews ----

func (m *Media) allowIDs(user int64, ids ...string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	set := m.allow[user]
	if set == nil {
		set = map[string]time.Time{}
		m.allow[user] = set
	}
	t := clock()
	for k, exp := range set {
		if t.After(exp) {
			delete(set, k)
		}
	}
	for _, id := range ids {
		if id != "" && len(set) < 500 {
			set[id] = t.Add(allowTTL)
		}
	}
}

func (m *Media) allowed(user int64, id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	exp, ok := m.allow[user][id]
	return ok && clock().Before(exp)
}

func (m *Media) canPlay(user int64, trackID string) bool {
	return m.allowed(user, "t:"+trackID) || m.store.trackVisible(user, "track_id", trackID)
}

func (m *Media) canCover(user int64, coverID string) bool {
	return m.allowed(user, "c:"+coverID) || m.store.trackVisible(user, "cover_id", coverID)
}

// ---- HTTP ----

func (a *API) registerMedia(mux *http.ServeMux) {
	m := a.media
	mux.HandleFunc("GET /api/media/status", func(w http.ResponseWriter, r *http.Request) {
		// enabled: Navidrome; youtube: the fallback (always on); youtube_search: an API key is set.
		writeJSON(w, http.StatusOK, map[string]bool{"enabled": m.Enabled(), "youtube": true, "youtube_search": m.yt.CanSearch()})
	})
	a.registerYouTube(mux)
	off := func(h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if !m.Enabled() {
				writeErr(w, http.StatusNotFound, "music playback is off on this server")
				return
			}
			h(w, r)
		}
	}
	mux.HandleFunc("GET /api/songs/{id}/track", off(a.getTrack))
	mux.HandleFunc("PUT /api/songs/{id}/track", off(a.putTrack))
	mux.HandleFunc("DELETE /api/songs/{id}/track", off(a.deleteTrack))
	mux.HandleFunc("GET /api/songs/{id}/track/candidates", off(a.trackCandidates))
	mux.HandleFunc("PUT /api/songs/{id}/track/sections", off(a.putSections))
	mux.HandleFunc("GET /api/media/stream/{tid}", off(a.streamTrack))
	mux.HandleFunc("GET /api/media/cover/{cid}", off(a.coverArt))
	mux.HandleFunc("GET /api/media/lyrics/{tid}", off(a.trackLyrics))
}

type trackInfo struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Artist   string `json:"artist"`
	Album    string `json:"album"`
	Duration int    `json:"duration"`
	CoverID  string `json:"cover_id"`
}

type trackResponse struct {
	Enabled bool `json:"enabled"`
	// matched: track is set; none: no recording (chosen_by says whether an
	// editor said so or the search found nothing); unavailable: Navidrome
	// couldn't be reached, try again later.
	Status        string        `json:"status"`
	Track         *trackInfo    `json:"track"`
	ChosenBy      string        `json:"chosen_by"`
	Score         float64       `json:"score"`
	HasCandidates bool          `json:"has_candidates"`
	Sections      []SectionMark `json:"sections"`
	CanEdit       bool          `json:"can_edit"`
}

func trackResp(t SongTrack, access string) trackResponse {
	r := trackResponse{Enabled: true, Status: "none", ChosenBy: t.ChosenBy, Score: t.Score, HasCandidates: t.HasCandidates,
		Sections: t.Sections, CanEdit: access == AccessOwner || access == AccessEdit}
	if r.Sections == nil {
		r.Sections = []SectionMark{}
	}
	if t.TrackID != "" {
		r.Status = "matched"
		r.Track = &trackInfo{ID: t.TrackID, Title: t.Title, Artist: t.Artist, Album: t.Album, Duration: t.Duration, CoverID: t.CoverID}
	}
	return r
}

// songFor checks view access; writes the error and returns false otherwise.
func (a *API) songFor(w http.ResponseWriter, r *http.Request, edit bool) (int64, string, bool) {
	id, ok := pathID(w, r)
	if !ok {
		return 0, "", false
	}
	access, err := a.store.songAccess(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return 0, "", false
	}
	if edit && access != AccessOwner && access != AccessEdit {
		writeErr(w, http.StatusForbidden, "only people who can edit this song can change its recording")
		return 0, "", false
	}
	return id, access, true
}

func (a *API) getTrack(w http.ResponseWriter, r *http.Request) {
	id, access, ok := a.songFor(w, r, false)
	if !ok {
		return
	}
	// A slow server never holds the song up: the page asks for this on its own.
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	t, err := a.media.ensureTrack(ctx, id)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			a.fail(w, err)
			return
		}
		if r.Context().Err() == nil {
			log.Printf("navidrome: song %d: %v", id, err)
		}
		// An old answer is better than none.
		if old, oerr := a.store.songTrack(id); oerr == nil {
			writeJSON(w, http.StatusOK, trackResp(old, access))
			return
		}
		resp := trackResponse{Enabled: true, Status: "unavailable", Sections: []SectionMark{},
			CanEdit: access == AccessOwner || access == AccessEdit}
		writeJSON(w, http.StatusOK, resp)
		return
	}
	writeJSON(w, http.StatusOK, trackResp(t, access))
}

func (a *API) trackCandidates(w http.ResponseWriter, r *http.Request) {
	id, _, ok := a.songFor(w, r, false)
	if !ok {
		return
	}
	src, err := a.store.trackSource(id)
	if err != nil {
		a.fail(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) > 200 {
		q = q[:200]
	}
	var cands []trackCandidate
	if q == "" {
		_, cands, err = a.media.nav.FindTrack(ctx, src.Title, src.Artist, src.Duration)
	} else {
		var res []navSong
		res, err = a.media.nav.Search(ctx, q, 25)
		if err == nil {
			cands = rankTracks(src.Title, src.Artist, src.Duration, res)
			if len(cands) > 25 {
				cands = cands[:25]
			}
		}
	}
	if err != nil {
		if r.Context().Err() == nil {
			log.Printf("navidrome: search for song %d: %v", id, err)
		}
		writeErr(w, http.StatusBadGateway, "couldn't reach the music server")
		return
	}
	if cands == nil {
		cands = []trackCandidate{}
	}
	ids := make([]string, 0, 2*len(cands))
	for _, c := range cands {
		ids = append(ids, "t:"+c.ID, "c:"+c.CoverID)
	}
	a.media.allowIDs(uid(r), ids...)
	writeJSON(w, http.StatusOK, map[string]any{"candidates": cands})
}

func (a *API) putTrack(w http.ResponseWriter, r *http.Request) {
	id, access, ok := a.songFor(w, r, true)
	if !ok {
		return
	}
	var p struct {
		TrackID string `json:"track_id"`
		Auto    bool   `json:"auto"`
	}
	if !decode(w, r, &p) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if p.Auto {
		// Back to automatic matching.
		if _, err := a.store.db.Exec("DELETE FROM song_tracks WHERE song_id = ?", id); err != nil {
			a.fail(w, err)
			return
		}
		a.getTrack(w, r)
		return
	}
	if !validMediaID(p.TrackID) {
		writeErr(w, http.StatusBadRequest, "track_id is required")
		return
	}
	s, err := a.media.nav.Song(ctx, p.TrackID)
	if err != nil {
		if isNotFound(err) {
			writeErr(w, http.StatusBadRequest, "that track isn't on the music server")
			return
		}
		log.Printf("navidrome: song %d: %v", id, err)
		writeErr(w, http.StatusBadGateway, "couldn't reach the music server")
		return
	}
	src, err := a.store.trackSource(id)
	if err != nil {
		a.fail(w, err)
		return
	}
	c := scoreTrack(src.Title, src.Artist, src.Duration, s)
	row := SongTrack{SongID: id, TrackID: c.ID, Title: c.Title, Artist: c.Artist, Album: c.Album, Duration: c.Duration,
		CoverID: c.CoverID, Score: c.Score, ChosenBy: "user", HasCandidates: true, CheckedAt: now()}
	if err := a.store.saveTrack(row); err != nil {
		a.fail(w, err)
		return
	}
	t, err := a.store.songTrack(id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, trackResp(t, access))
}

// deleteTrack: an editor says there's no recording of this song.
func (a *API) deleteTrack(w http.ResponseWriter, r *http.Request) {
	id, access, ok := a.songFor(w, r, true)
	if !ok {
		return
	}
	row := SongTrack{SongID: id, ChosenBy: "user", HasCandidates: true, CheckedAt: now()}
	if err := a.store.saveTrack(row); err != nil {
		a.fail(w, err)
		return
	}
	t, err := a.store.songTrack(id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, trackResp(t, access))
}

func (a *API) putSections(w http.ResponseWriter, r *http.Request) {
	id, access, ok := a.songFor(w, r, true)
	if !ok {
		return
	}
	var p struct {
		Sections []SectionMark `json:"sections"`
	}
	if !decode(w, r, &p) {
		return
	}
	marks, err := cleanSections(p.Sections)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := a.store.saveSections(id, marks); err != nil {
		a.fail(w, err)
		return
	}
	t, err := a.store.songTrack(id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, trackResp(t, access))
}

// cleanSections validates section marks and orders them by time.
func cleanSections(in []SectionMark) ([]SectionMark, error) {
	if len(in) > maxSectionMarks {
		return nil, userError("too many section marks")
	}
	out := make([]SectionMark, 0, len(in))
	for _, s := range in {
		if s.Line < 0 || s.Line > 1_000_000 {
			return nil, userError("bad section line")
		}
		if math.IsNaN(s.T) || math.IsInf(s.T, 0) || s.T < 0 || s.T > maxDurationSec {
			return nil, userError("section times must be within the recording")
		}
		label := strings.TrimSpace(s.Label)
		if r := []rune(label); len(r) > maxLabelLen {
			label = string(r[:maxLabelLen])
		}
		out = append(out, SectionMark{Line: s.Line, Label: label, T: math.Round(s.T*100) / 100})
	}
	sortSections(out)
	return out, nil
}

func sortSections(s []SectionMark) {
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j].T < s[j-1].T; j-- {
			s[j], s[j-1] = s[j-1], s[j]
		}
	}
}

var mediaIDRE = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,100}$`)

func validMediaID(s string) bool { return mediaIDRE.MatchString(s) }

// isSubsonicBody: the server answered with an error document instead of media.
func isSubsonicBody(ct string) bool {
	mt, _, _ := mime.ParseMediaType(ct)
	return mt == "application/json" || mt == "text/xml" || mt == "application/xml"
}

// streamTrack proxies the audio. Range / If-Range pass through so the
// browser can seek; the body is copied as it arrives (never buffered), and
// the upstream request ends when the browser goes away.
func (a *API) streamTrack(w http.ResponseWriter, r *http.Request) {
	tid := r.PathValue("tid")
	if !validMediaID(tid) || !a.media.canPlay(uid(r), tid) {
		writeErr(w, http.StatusNotFound, "not found")
		return
	}
	select {
	case a.media.streams <- struct{}{}:
		defer func() { <-a.media.streams }()
	default:
		writeErr(w, http.StatusServiceUnavailable, "too many streams")
		return
	}
	nav := a.media.nav
	req, err := http.NewRequestWithContext(r.Context(), r.Method, nav.endpoint("stream", url.Values{"id": {tid}, "format": {"raw"}}), nil)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	for _, h := range []string{"Range", "If-Range"} {
		if v := r.Header.Get(h); v != "" {
			req.Header.Set(h, v)
		}
	}
	res, err := nav.stream.Do(req)
	if err != nil {
		if r.Context().Err() == nil {
			log.Printf("navidrome: stream: %v", upstreamErr(err))
			writeErr(w, http.StatusBadGateway, "couldn't reach the music server")
		}
		return
	}
	defer res.Body.Close()
	if isSubsonicBody(res.Header.Get("Content-Type")) {
		writeErr(w, http.StatusNotFound, "that recording isn't available")
		return
	}
	switch res.StatusCode {
	case http.StatusOK, http.StatusPartialContent, http.StatusRequestedRangeNotSatisfiable, http.StatusNotModified:
	case http.StatusNotFound:
		writeErr(w, http.StatusNotFound, "that recording isn't available")
		return
	default:
		writeErr(w, http.StatusBadGateway, "the music server answered "+strconv.Itoa(res.StatusCode))
		return
	}
	for _, h := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"} {
		if v := res.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	if w.Header().Get("Accept-Ranges") == "" && res.StatusCode == http.StatusOK && res.ContentLength > 0 {
		// Navidrome serves raw files with ServeContent, which takes ranges.
		w.Header().Set("Accept-Ranges", "bytes")
	}
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(res.StatusCode)
	if r.Method == http.MethodHead {
		return
	}
	copyFlushing(w, res.Body)
}

// copyFlushing copies as data arrives, flushing each piece so playback can
// start before a slow server has sent a whole buffer. Stops at the first
// write error (the browser went away).
func copyFlushing(w http.ResponseWriter, r io.Reader) {
	rc := http.NewResponseController(w)
	buf := make([]byte, 64<<10)
	for {
		n, err := r.Read(buf)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				return
			}
			rc.Flush()
		}
		if err != nil {
			return
		}
	}
}

// coverArt proxies album art (cached by the browser for a day).
func (a *API) coverArt(w http.ResponseWriter, r *http.Request) {
	cid := r.PathValue("cid")
	if !validMediaID(cid) || !a.media.canCover(uid(r), cid) {
		writeErr(w, http.StatusNotFound, "not found")
		return
	}
	size := 300
	if v, err := strconv.Atoi(r.URL.Query().Get("size")); err == nil {
		size = max(32, min(1200, v))
	}
	nav := a.media.nav
	ctx, cancel := context.WithTimeout(r.Context(), nav.cfg.Timeout)
	defer cancel()
	if err := nav.acquire(ctx); err != nil {
		return
	}
	defer nav.release()
	req, _ := http.NewRequestWithContext(ctx, "GET", nav.endpoint("getCoverArt", url.Values{"id": {cid}, "size": {strconv.Itoa(size)}}), nil)
	res, err := nav.api.Do(req)
	if err != nil {
		if r.Context().Err() == nil {
			writeErr(w, http.StatusBadGateway, "couldn't reach the music server")
		}
		return
	}
	defer res.Body.Close()
	ct := res.Header.Get("Content-Type")
	if res.StatusCode != http.StatusOK || !strings.HasPrefix(ct, "image/") {
		writeErr(w, http.StatusNotFound, "no cover art")
		return
	}
	w.Header().Set("Content-Type", ct)
	if cl := res.Header.Get("Content-Length"); cl != "" {
		w.Header().Set("Content-Length", cl)
	}
	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	io.Copy(w, io.LimitReader(res.Body, 16<<20))
}

func (a *API) trackLyrics(w http.ResponseWriter, r *http.Request) {
	tid := r.PathValue("tid")
	if !validMediaID(tid) || !a.media.canPlay(uid(r), tid) {
		writeErr(w, http.StatusNotFound, "not found")
		return
	}
	m := a.media
	m.lyricsMu.Lock()
	e, ok := m.lyrics[tid]
	m.lyricsMu.Unlock()
	if ok && clock().Sub(e.at) < 6*time.Hour {
		writeJSON(w, http.StatusOK, e.l)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), m.nav.cfg.Timeout)
	defer cancel()
	l, err := m.nav.LyricsFor(ctx, tid)
	if err != nil {
		if r.Context().Err() == nil {
			writeErr(w, http.StatusBadGateway, "couldn't reach the music server")
		}
		return
	}
	m.lyricsMu.Lock()
	if len(m.lyrics) > 500 {
		m.lyrics = map[string]lyricsEntry{}
	}
	m.lyrics[tid] = lyricsEntry{l, clock()}
	m.lyricsMu.Unlock()
	writeJSON(w, http.StatusOK, l)
}
