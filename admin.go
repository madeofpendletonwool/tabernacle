package main

// The admin dashboard's server side: stats, the per-user table, the activity
// log and server settings. Everything under /api/admin is admins only
// (Middleware, and again in each handler).

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ---- build info ----

// Set at build time: go build -ldflags "-X main.version=1.4.0 -X main.commit=$(git rev-parse --short HEAD)".
var (
	version   = "dev"
	commit    = ""
	buildDate = ""
)

var startedAt = time.Now()

type BuildInfo struct {
	Version   string `json:"version"`
	Commit    string `json:"commit"`
	BuildDate string `json:"build_date"`
	GoVersion string `json:"go_version"`
	Schema    int    `json:"schema"`
	SQLite    string `json:"sqlite"`
	StartedAt string `json:"started_at"`
	UptimeSec int64  `json:"uptime_sec"`
}

func buildInfo() BuildInfo {
	b := BuildInfo{Version: version, Commit: commit, BuildDate: buildDate, GoVersion: runtime.Version(),
		Schema: len(migrations), StartedAt: startedAt.UTC().Format(time.RFC3339), UptimeSec: int64(time.Since(startedAt).Seconds())}
	if b.Commit == "" {
		// Built from a git checkout without -ldflags: Go records the revision.
		if bi, ok := debug.ReadBuildInfo(); ok {
			for _, s := range bi.Settings {
				switch s.Key {
				case "vcs.revision":
					if len(s.Value) > 12 {
						b.Commit = s.Value[:12]
					} else {
						b.Commit = s.Value
					}
				case "vcs.time":
					if b.BuildDate == "" {
						b.BuildDate = s.Value
					}
				}
			}
		}
	}
	return b
}

// ---- activity log ----

type execer interface {
	Exec(query string, args ...any) (sql.Result, error)
}

const maxAdminEvents = 1000

// logEvent records something admins should be able to look back on, and
// keeps the log to the newest maxAdminEvents.
func logEvent(q execer, actor *User, kind, detail string) error {
	var id any
	name := ""
	if actor != nil {
		id, name = actor.ID, actor.Username
	}
	// The actor may be gone (deleted, or not in a database just restored).
	if _, err := q.Exec("INSERT INTO admin_events (at, actor_id, actor_name, kind, detail) VALUES (?, (SELECT id FROM users WHERE id = ?), ?, ?, ?)",
		now(), id, name, kind, detail); err != nil {
		return err
	}
	_, err := q.Exec(`DELETE FROM admin_events WHERE id <= (SELECT id FROM admin_events ORDER BY id DESC LIMIT 1 OFFSET ?)`, maxAdminEvents)
	return err
}

// LogEvent is logEvent outside a transaction; failures are only logged.
func (s *Store) LogEvent(actor *User, kind, detail string) {
	if err := logEvent(s.db, actor, kind, detail); err != nil {
		log.Printf("admin events: %v", err)
	}
}

type AdminEvent struct {
	ID      int64  `json:"id"`
	At      string `json:"at"`
	ActorID *int64 `json:"actor_id"`
	Actor   string `json:"actor"`
	Kind    string `json:"kind"`
	Detail  string `json:"detail"`
}

func (s *Store) AdminEvents(limit int) ([]AdminEvent, error) {
	rows, err := s.db.Query(`SELECT e.id, e.at, e.actor_id, COALESCE(NULLIF(u.display_name, ''), u.username, e.actor_name), e.kind, e.detail
		FROM admin_events e LEFT JOIN users u ON u.id = e.actor_id ORDER BY e.id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AdminEvent{}
	for rows.Next() {
		var e AdminEvent
		if err := rows.Scan(&e.ID, &e.At, &e.ActorID, &e.Actor, &e.Kind, &e.Detail); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// ---- counters ----

const counterBandSessions = "band_sessions"

func (s *Store) bumpCounter(name string) {
	if _, err := s.db.Exec(`INSERT INTO stat_counters (name, value) VALUES (?, 1)
		ON CONFLICT (name) DO UPDATE SET value = value + 1`, name); err != nil {
		log.Printf("counter %s: %v", name, err)
	}
}

func (s *Store) counter(name string) int64 {
	var n int64
	s.db.QueryRow("SELECT value FROM stat_counters WHERE name = ?", name).Scan(&n)
	return n
}

// ---- last seen ----

// lastSeenEvery: how often a signed-in person's last_seen_at is written.
const lastSeenEvery = 5 * time.Minute

type seenTracker struct {
	mu   sync.Mutex
	last map[int64]time.Time
}

// touch notes that the user used the app now: users.last_seen_at and the
// day in user_days, at most once per lastSeenEvery per user (in memory, so
// a restart writes once more).
func (t *seenTracker) touch(s *Store, userID int64) {
	at := clock().UTC()
	t.mu.Lock()
	if prev, ok := t.last[userID]; ok && at.Sub(prev) < lastSeenEvery && at.Format("2006-01-02") == prev.Format("2006-01-02") {
		t.mu.Unlock()
		return
	}
	t.last[userID] = at
	if len(t.last) > 10000 {
		t.last = map[int64]time.Time{userID: at}
	}
	t.mu.Unlock()
	if _, err := s.db.Exec("UPDATE users SET last_seen_at = ? WHERE id = ?", at.Format(time.RFC3339), userID); err != nil {
		log.Printf("last seen: %v", err)
		return
	}
	s.db.Exec("INSERT OR IGNORE INTO user_days (user_id, day) VALUES (?, ?)", userID, at.Format("2006-01-02"))
}

// ---- the admin API ----

type Admin struct {
	store    *Store
	auth     *Auth
	backups  *Backups
	media    *Media
	tempo    *TempoLookup
	enricher *Enricher
	band     *BandHub

	navMu      sync.Mutex
	navChecked time.Time
	navVersion string
	navErr     string
}

func (ad *Admin) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/admin/stats", adminOnly(ad.handleStats))
	mux.HandleFunc("GET /api/admin/users", adminOnly(ad.handleUsers))
	mux.HandleFunc("GET /api/admin/events", adminOnly(ad.handleEvents))
	mux.HandleFunc("GET /api/admin/settings", adminOnly(ad.handleSettings))
	mux.HandleFunc("PATCH /api/admin/settings", adminOnly(ad.handlePatchSettings))
}

func adminOnly(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if u := currentUser(r); u == nil || !u.IsAdmin {
			writeErr(w, http.StatusForbidden, "admins only")
			return
		}
		h(w, r)
	}
}

// ---- stats ----

type CountBy struct {
	Key   string `json:"key"`
	Count int    `json:"count"`
}

type WeekPoint struct {
	Week        string `json:"week"` // Monday, YYYY-MM-DD (UTC)
	SongsAdded  int    `json:"songs_added"`
	ActiveUsers int    `json:"active_users"`
}

type ImportBatchStat struct {
	BatchID  string `json:"batch_id"`
	Owner    string `json:"owner"`
	Failures int    `json:"failures"`
	At       string `json:"at"`
}

type Stats struct {
	GeneratedAt string `json:"generated_at"`
	Users       struct {
		Total     int       `json:"total"`
		Admins    int       `json:"admins"`
		Active7   int       `json:"active_7d"`
		Active30  int       `json:"active_30d"`
		New30     int       `json:"new_30d"`
		CreatedBy []CountBy `json:"created_via"`
	} `json:"users"`
	Songs struct {
		Total        int       `json:"total"`
		Added7       int       `json:"added_7d"`
		ByType       []CountBy `json:"by_type"`
		ByInstrument []CountBy `json:"by_instrument"`
	} `json:"songs"`
	Artists struct {
		Total     int `json:"total"`
		Enriched  int `json:"enriched"`
		WithImage int `json:"with_image"`
	} `json:"artists"`
	Setlists struct {
		Total        int `json:"total"`
		UpcomingGigs int `json:"upcoming_gigs"`
	} `json:"setlists"`
	Bands struct {
		Total   int `json:"total"`
		Members int `json:"members"`
	} `json:"bands"`
	BandSessions struct {
		Live      int   `json:"live"`
		Connected int   `json:"connected"`
		Started   int64 `json:"started"` // since this version (counted on start)
	} `json:"band_sessions"`
	Imports struct {
		FromUG7  int               `json:"from_ug_7d"`
		Failures int               `json:"failures"`
		Batches  []ImportBatchStat `json:"recent_failed_batches"`
	} `json:"imports"`
	Invites struct {
		Active int `json:"active"`
		Total  int `json:"total"`
		Joined int `json:"joined"` // accounts made through invites
	} `json:"invites"`
	Storage struct {
		DB      int64   `json:"db_bytes"`
		WAL     int64   `json:"wal_bytes"`
		Images  int64   `json:"images_bytes"`
		Backups int64   `json:"backups_bytes"`
		Free    *uint64 `json:"free_bytes"`
		// Notebook recordings (clips.go): their bytes, how many, and each
		// person's allowance.
		Audio      int64 `json:"audio_bytes"`
		AudioClips int   `json:"audio_clips"`
		AudioQuota int64 `json:"audio_quota_bytes"`
		Drafts     int   `json:"drafts"`
	} `json:"storage"`
	Backups struct {
		Enabled     bool   `json:"enabled"`
		Count       int    `json:"count"`
		LastSuccess string `json:"last_success"`
		NextRun     string `json:"next_run"`
		Failures    int    `json:"consecutive_failures"`
		Warning     string `json:"warning"`
		Error       string `json:"error,omitempty"`
	} `json:"backups"`
	Integrations struct {
		Navidrome struct {
			Configured bool   `json:"configured"`
			OK         bool   `json:"ok"`
			Version    string `json:"version"`
			Error      string `json:"error"`
			Matched    int    `json:"matched"` // songs with a recording
			Checked    int    `json:"checked"` // songs looked up at all
		} `json:"navidrome"`
		YouTube struct {
			KeySet   bool `json:"key_set"`
			Searches int  `json:"searches_today"` // search.list calls since midnight Pacific
			Budget   int  `json:"budget"`         // the daily cap on them
			Units    int  `json:"units_today"`    // quota units spent (of 10,000)
			Cached   int  `json:"cached"`         // searches kept for reuse
			Videos   int  `json:"videos"`         // songs with a video
		} `json:"youtube"`
		Tempo struct {
			Enabled       bool `json:"enabled"`
			GetSongBPMKey bool `json:"getsongbpm_key"`
			WithBPM       int  `json:"with_bpm"`
			WithLength    int  `json:"with_length"`
		} `json:"tempo"`
		Search struct {
			Indexed  int  `json:"indexed"`
			Trigrams int  `json:"trigrams"`
			OK       bool `json:"ok"`
		} `json:"search"`
		Enrich bool `json:"enrich"`
		OIDC   struct {
			Configured bool   `json:"configured"`
			Name       string `json:"name"`
		} `json:"oidc"`
	} `json:"integrations"`
	Weeks []WeekPoint `json:"weeks"`
	Build BuildInfo   `json:"build"`
}

// songKind mirrors the frontend's typeKind (web/src/lib/parts.ts).
func songKind(t string) string {
	t = strings.ToLower(strings.TrimSpace(t))
	switch {
	case t == "":
		return "other"
	case strings.HasPrefix(t, "ukulele") || strings.HasPrefix(t, "uke"):
		return "ukulele"
	case strings.HasPrefix(t, "bass"):
		return "bass"
	case strings.HasPrefix(t, "drum"):
		return "drums"
	case t == "chords" || t == "chord":
		return "chords"
	case t == "tab" || t == "tabs" || t == "guitar tab" || t == "guitar tabs":
		return "tab"
	case t == "lyrics":
		return "lyrics"
	case isFileSongType(t):
		return "score"
	}
	return "other"
}

func kindInstrument(k string) string {
	switch k {
	case "bass", "ukulele", "drums", "score":
		return k
	case "lyrics", "other":
		return "other"
	}
	return "guitar"
}

// weekStart is the Monday (UTC) of t's week.
func weekStart(t time.Time) time.Time {
	t = t.UTC()
	d := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
	return d.AddDate(0, 0, -((int(d.Weekday()) + 6) % 7))
}

const statWeeks = 12

func dirSize(dir string) int64 {
	var n int64
	filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			if info, err := d.Info(); err == nil {
				n += info.Size()
			}
		}
		return nil
	})
	return n
}

func (ad *Admin) count(q string, args ...any) int {
	var n int
	if err := ad.store.db.QueryRow(q, args...).Scan(&n); err != nil {
		log.Printf("stats: %s: %v", q, err)
	}
	return n
}

// Stats gathers the overview. Cheap enough to run on each page view of a
// small server: COUNTs over indexed tables, plus one Navidrome ping cached
// for five minutes.
func (ad *Admin) Stats(ctx context.Context) (Stats, error) {
	var st Stats
	t := clock().UTC()
	st.GeneratedAt = t.Format(time.RFC3339)
	ago := func(d time.Duration) string { return t.Add(-d).Format(time.RFC3339) }
	db := ad.store.db

	st.Users.Total = ad.count("SELECT COUNT(*) FROM users")
	st.Users.Admins = ad.count("SELECT COUNT(*) FROM users WHERE is_admin = 1")
	st.Users.Active7 = ad.count("SELECT COUNT(*) FROM users WHERE last_seen_at >= ?", ago(7*24*time.Hour))
	st.Users.Active30 = ad.count("SELECT COUNT(*) FROM users WHERE last_seen_at >= ?", ago(30*24*time.Hour))
	st.Users.New30 = ad.count("SELECT COUNT(*) FROM users WHERE created_at >= ?", ago(30*24*time.Hour))
	var err error
	if st.Users.CreatedBy, err = countBy(db, "SELECT created_via, COUNT(*) FROM users GROUP BY created_via ORDER BY COUNT(*) DESC"); err != nil {
		return st, err
	}

	st.Songs.Total = ad.count("SELECT COUNT(*) FROM songs")
	st.Songs.Added7 = ad.count("SELECT COUNT(*) FROM songs WHERE created_at >= ?", ago(7*24*time.Hour))
	types, err := countBy(db, "SELECT type, COUNT(*) FROM songs GROUP BY type")
	if err != nil {
		return st, err
	}
	byKind, byInst := map[string]int{}, map[string]int{}
	for _, c := range types {
		k := songKind(c.Key)
		byKind[k] += c.Count
		byInst[kindInstrument(k)] += c.Count
	}
	st.Songs.ByType = sortedCounts(byKind)
	st.Songs.ByInstrument = sortedCounts(byInst)

	st.Artists.Total = ad.count("SELECT COUNT(*) FROM artists")
	st.Artists.Enriched = ad.count("SELECT COUNT(*) FROM artists WHERE enriched_at IS NOT NULL")
	st.Artists.WithImage = ad.count("SELECT COUNT(*) FROM artists WHERE image_path != ''")
	st.Setlists.Total = ad.count("SELECT COUNT(*) FROM setlists")
	st.Setlists.UpcomingGigs = ad.count("SELECT COUNT(*) FROM setlists WHERE gig_date >= ?", time.Now().Format("2006-01-02"))
	st.Bands.Total = ad.count("SELECT COUNT(*) FROM groups")
	st.Bands.Members = ad.count("SELECT COUNT(*) FROM group_members")
	st.BandSessions.Live, st.BandSessions.Connected = ad.band.LiveStats()
	st.BandSessions.Started = ad.store.counter(counterBandSessions)

	st.Imports.FromUG7 = ad.count("SELECT COUNT(*) FROM songs WHERE ug_id IS NOT NULL AND created_at >= ?", ago(7*24*time.Hour))
	st.Imports.Failures = ad.count("SELECT COUNT(*) FROM import_failures")
	st.Imports.Batches = []ImportBatchStat{}
	rows, err := db.Query(`SELECT f.batch_id, COALESCE(u.username, ''), COUNT(*), MAX(f.created_at)
		FROM import_failures f LEFT JOIN users u ON u.id = f.owner_id
		GROUP BY f.batch_id, f.owner_id ORDER BY MAX(f.created_at) DESC LIMIT 5`)
	if err != nil {
		return st, err
	}
	for rows.Next() {
		var b ImportBatchStat
		if err := rows.Scan(&b.BatchID, &b.Owner, &b.Failures, &b.At); err != nil {
			rows.Close()
			return st, err
		}
		st.Imports.Batches = append(st.Imports.Batches, b)
	}
	rows.Close()

	st.Invites.Total = ad.count("SELECT COUNT(*) FROM invites")
	st.Invites.Active = ad.count(`SELECT COUNT(*) FROM invites WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
		AND (max_uses IS NULL OR uses < max_uses)`, now())
	st.Invites.Joined = ad.count("SELECT COUNT(*) FROM users WHERE created_via = 'invite'")

	st.Storage.DB = fileSize(ad.store.path)
	st.Storage.WAL = fileSize(ad.store.path+"-wal") + fileSize(ad.store.path+"-shm")
	st.Storage.Images = dirSize(ad.store.imageDir())
	ad.store.db.QueryRow(`SELECT COALESCE(SUM(size), 0) FROM (SELECT MAX(size) AS size FROM
		(SELECT sha256, size FROM draft_clips UNION ALL SELECT sha256, size FROM draft_takes UNION ALL SELECT sha256, size FROM album_covers) GROUP BY sha256)`).Scan(&st.Storage.Audio)
	st.Storage.AudioClips = ad.count("SELECT (SELECT COUNT(*) FROM draft_clips) + (SELECT COUNT(*) FROM draft_takes)")
	st.Storage.AudioQuota = audioQuota()
	st.Storage.Drafts = ad.count("SELECT COUNT(*) FROM songs WHERE draft = 1")
	if ad.backups != nil {
		bs, err := ad.backups.Status()
		if err != nil {
			st.Backups.Error = err.Error()
		} else {
			st.Backups.Enabled, st.Backups.Count = bs.Enabled, len(bs.Backups)
			st.Backups.LastSuccess, st.Backups.NextRun, st.Backups.Failures = bs.LastSuccess, bs.NextRun, bs.Failures
			for _, b := range bs.Backups {
				st.Storage.Backups += b.Size
			}
			st.Storage.Free = bs.FreeBytes
		}
		st.Backups.Warning = ad.backups.Warning()
	}
	if st.Storage.Free == nil {
		if free, err := diskFree(ad.store.dir); err == nil {
			st.Storage.Free = &free
		}
	}

	nav := &st.Integrations.Navidrome
	nav.Configured = ad.media.Enabled()
	nav.Matched = ad.count("SELECT COUNT(*) FROM song_tracks WHERE track_id != ''")
	nav.Checked = ad.count("SELECT COUNT(*) FROM song_tracks")
	if nav.Configured {
		nav.Version, nav.Error = ad.navidromeStatus(ctx)
		nav.OK = nav.Error == ""
	}
	yt := &st.Integrations.YouTube
	yt.KeySet = ad.media.yt.CanSearch()
	yt.Budget = ad.media.yt.cfg.DailySearches
	yt.Searches, yt.Units = ad.store.ytUsage(ytDay(clock()))
	yt.Cached = ad.count("SELECT COUNT(*) FROM youtube_searches")
	yt.Videos = ad.count("SELECT COUNT(*) FROM song_videos WHERE video_id != ''")
	tm := &st.Integrations.Tempo
	tm.Enabled = ad.tempo.Enabled()
	tm.GetSongBPMKey = ad.tempo != nil && ad.tempo.cfg.GetSongBPMKey != ""
	tm.WithBPM = ad.count("SELECT COUNT(*) FROM songs WHERE bpm IS NOT NULL")
	tm.WithLength = ad.count("SELECT COUNT(*) FROM songs WHERE duration_sec IS NOT NULL")
	// The FTS5 docsize tables have one row per indexed song.
	st.Integrations.Search.Indexed = ad.count("SELECT COUNT(*) FROM song_fts_docsize")
	st.Integrations.Search.Trigrams = ad.count("SELECT COUNT(*) FROM song_tri_docsize")
	st.Integrations.Search.OK = st.Integrations.Search.Indexed == st.Songs.Total && st.Integrations.Search.Trigrams == st.Songs.Total
	st.Integrations.Enrich = ad.enricher != nil && ad.enricher.cfg.Enabled
	st.Integrations.OIDC.Configured = ad.auth.oidc != nil
	st.Integrations.OIDC.Name = ad.auth.cfg.OIDC.Name

	if st.Weeks, err = ad.weekly(t); err != nil {
		return st, err
	}
	st.Build = buildInfo()
	db.QueryRow("SELECT sqlite_version()").Scan(&st.Build.SQLite)
	return st, nil
}

func countBy(db *sql.DB, q string, args ...any) ([]CountBy, error) {
	rows, err := db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []CountBy{}
	for rows.Next() {
		var c CountBy
		if err := rows.Scan(&c.Key, &c.Count); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func sortedCounts(m map[string]int) []CountBy {
	out := make([]CountBy, 0, len(m))
	for k, n := range m {
		out = append(out, CountBy{k, n})
	}
	// Biggest first; ties by name, so the answer is stable.
	for i := 1; i < len(out); i++ {
		for j := i; j > 0 && (out[j].Count > out[j-1].Count || out[j].Count == out[j-1].Count && out[j].Key < out[j-1].Key); j-- {
			out[j], out[j-1] = out[j-1], out[j]
		}
	}
	return out
}

// weekly: songs added and distinct active people per week, oldest first,
// for the last statWeeks weeks (this one included).
func (ad *Admin) weekly(t time.Time) ([]WeekPoint, error) {
	first := weekStart(t).AddDate(0, 0, -7*(statWeeks-1))
	weeks := make([]WeekPoint, statWeeks)
	for i := range weeks {
		weeks[i].Week = first.AddDate(0, 0, 7*i).Format("2006-01-02")
	}
	index := func(at time.Time) int {
		i := int(at.Sub(first).Hours() / (24 * 7))
		if at.Before(first) || i >= statWeeks {
			return -1
		}
		return i
	}
	rows, err := ad.store.db.Query("SELECT created_at FROM songs WHERE created_at >= ?", first.Format(time.RFC3339))
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			rows.Close()
			return nil, err
		}
		if at, err := time.Parse(time.RFC3339, s); err == nil {
			if i := index(at); i >= 0 {
				weeks[i].SongsAdded++
			}
		}
	}
	rows.Close()
	rows, err = ad.store.db.Query("SELECT user_id, day FROM user_days WHERE day >= ?", first.Format("2006-01-02"))
	if err != nil {
		return nil, err
	}
	seen := make([]map[int64]bool, statWeeks)
	for rows.Next() {
		var id int64
		var day string
		if err := rows.Scan(&id, &day); err != nil {
			rows.Close()
			return nil, err
		}
		if at, err := time.Parse("2006-01-02", day); err == nil {
			if i := index(at); i >= 0 {
				if seen[i] == nil {
					seen[i] = map[int64]bool{}
				}
				seen[i][id] = true
			}
		}
	}
	rows.Close()
	for i := range weeks {
		weeks[i].ActiveUsers = len(seen[i])
	}
	return weeks, rows.Err()
}

const navStatusTTL = 5 * time.Minute

// navidromeStatus pings the music server, at most every navStatusTTL.
func (ad *Admin) navidromeStatus(ctx context.Context) (version, errMsg string) {
	ad.navMu.Lock()
	defer ad.navMu.Unlock()
	if !ad.navChecked.IsZero() && time.Since(ad.navChecked) < navStatusTTL {
		return ad.navVersion, ad.navErr
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	v, err := ad.media.nav.Ping(ctx)
	ad.navChecked, ad.navVersion, ad.navErr = time.Now(), v, ""
	if err != nil {
		ad.navErr = err.Error()
	}
	return ad.navVersion, ad.navErr
}

func (ad *Admin) handleStats(w http.ResponseWriter, r *http.Request) {
	st, err := ad.Stats(r.Context())
	if err != nil {
		log.Printf("stats: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, st)
}

// ---- users table ----

type AdminUser struct {
	User
	LastSeenAt  *string    `json:"last_seen_at"`
	CreatedVia  string     `json:"created_via"`
	InviteLabel string     `json:"invite_label"`
	InvitedBy   string     `json:"invited_by"`
	Songs       int        `json:"songs"`
	Setlists    int        `json:"setlists"`
	Bands       []GroupRef `json:"bands"`
}

func (s *Store) AdminUsers() ([]AdminUser, error) {
	rows, err := s.db.Query(`SELECT u.id, u.username, u.display_name, COALESCE(u.password_hash, ''), u.is_admin, u.oidc_subject IS NOT NULL, u.created_at,
		u.last_seen_at, u.created_via, u.invite_label, COALESCE(NULLIF(iu.display_name, ''), iu.username, ''),
		(SELECT COUNT(*) FROM songs WHERE owner_id = u.id), (SELECT COUNT(*) FROM setlists WHERE owner_id = u.id)
		FROM users u LEFT JOIN invites i ON i.id = u.invite_id LEFT JOIN users iu ON iu.id = i.created_by
		ORDER BY u.username COLLATE NOCASE`)
	if err != nil {
		return nil, err
	}
	out := []AdminUser{}
	idx := map[int64]int{}
	for rows.Next() {
		var a AdminUser
		if err := rows.Scan(&a.ID, &a.Username, &a.DisplayName, &a.passwordHash, &a.IsAdmin, &a.OIDCLinked, &a.CreatedAt,
			&a.LastSeenAt, &a.CreatedVia, &a.InviteLabel, &a.InvitedBy, &a.Songs, &a.Setlists); err != nil {
			rows.Close()
			return nil, err
		}
		a.HasPassword = a.passwordHash != ""
		a.Bands = []GroupRef{}
		idx[a.ID] = len(out)
		out = append(out, a)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows, err = s.db.Query(`SELECT m.user_id, g.id, g.name, g.emoji, g.color FROM group_members m JOIN groups g ON g.id = m.group_id
		ORDER BY g.name COLLATE NOCASE`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var uid int64
		var g GroupRef
		if err := rows.Scan(&uid, &g.ID, &g.Name, &g.Emoji, &g.Color); err != nil {
			return nil, err
		}
		if i, ok := idx[uid]; ok {
			out[i].Bands = append(out[i].Bands, g)
		}
	}
	return out, rows.Err()
}

func (ad *Admin) handleUsers(w http.ResponseWriter, r *http.Request) {
	list, err := ad.store.AdminUsers()
	if err != nil {
		log.Printf("admin users: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (ad *Admin) handleEvents(w http.ResponseWriter, r *http.Request) {
	limit := 200
	if n, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && n > 0 {
		limit = min(n, maxAdminEvents)
	}
	list, err := ad.store.AdminEvents(limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// ---- settings ----

type settingsResponse struct {
	Settings ServerSettings `json:"settings"`
	Env      EnvStatus      `json:"env"`
}

func (ad *Admin) envStatus() EnvStatus {
	var e EnvStatus
	cfg := ad.auth.cfg
	e.PublicURL, e.TrustProxy = cfg.PublicURL, cfg.TrustProxy
	e.OIDC.Configured = ad.auth.oidc != nil
	if e.OIDC.Configured {
		e.OIDC.Name, e.OIDC.IssuerHost = cfg.OIDC.Name, hostOf(cfg.OIDC.Issuer)
		e.OIDC.AutoCreate, e.OIDC.AdminGroup, e.OIDC.SecretSet = cfg.OIDC.AutoCreate, cfg.OIDC.AdminGroup, cfg.OIDC.ClientSecret != ""
	}
	if ad.media.Enabled() {
		e.Navidrome.Configured = true
		e.Navidrome.Host, e.Navidrome.User = hostOf(ad.media.cfg.URL), ad.media.cfg.User
	}
	e.Tempo.Enabled = ad.tempo.Enabled()
	e.Tempo.GetSongBPMKey = ad.tempo != nil && ad.tempo.cfg.GetSongBPMKey != ""
	e.Enrich = ad.enricher != nil && ad.enricher.cfg.Enabled
	if ad.backups != nil {
		c := ad.backups.cfg
		e.Backups.Enabled, e.Backups.Dir, e.Backups.CopyDir = c.Enabled, c.Dir, c.CopyDir
		e.Backups.Time = fmt.Sprintf("%02d:%02d", c.Hour, c.Minute)
	}
	return e
}

func (ad *Admin) handleSettings(w http.ResponseWriter, r *http.Request) {
	ss, err := ad.auth.settings()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, settingsResponse{Settings: ss, Env: ad.envStatus()})
}

// handlePatchSettings takes {"allow_signup": true|false|null, "members_can_invite": …};
// null removes the saved value (back to the environment or default).
func (ad *Admin) handlePatchSettings(w http.ResponseWriter, r *http.Request) {
	var p map[string]json.RawMessage
	if !decode(w, r, &p) {
		return
	}
	known := map[string]bool{settingAllowSignup: true, settingMembersCanInvite: true}
	type change struct {
		key string
		val *string
	}
	var changes []change
	for k, raw := range p {
		if !known[k] {
			writeErr(w, http.StatusBadRequest, "unknown setting "+strconv.Quote(k))
			return
		}
		if string(raw) == "null" {
			changes = append(changes, change{k, nil})
			continue
		}
		var b bool
		if err := json.Unmarshal(raw, &b); err != nil {
			writeErr(w, http.StatusBadRequest, k+" must be true, false or null")
			return
		}
		v := strconv.FormatBool(b)
		changes = append(changes, change{k, &v})
	}
	u := currentUser(r)
	for _, c := range changes {
		if err := ad.store.SetSetting(c.key, c.val, u.ID); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal error")
			return
		}
		detail := c.key + " reset to the default"
		if c.val != nil {
			detail = c.key + " set to " + *c.val
		}
		ad.store.LogEvent(u, "settings.changed", detail)
	}
	ad.handleSettings(w, r)
}
