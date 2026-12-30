package main

// Server backups: a consistent snapshot of the live database, gzipped into
// <data dir>/backups, verified, rotated, and optionally copied to a second
// folder (a NAS mount, say). Nightly at a set time, at startup when the last
// one is too old, and on demand from the admin page.
//
// Artist pictures are not backed up: they are public, re-fetched by the
// enricher, and a restore clears links to any that are missing so they're
// fetched again (see repairArtistImages). Score files (Guitar Pro…) are,
// in a store shared by all backups (see backup_files.go).

import (
	"compress/gzip"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	sqlite "modernc.org/sqlite"
)

type BackupConfig struct {
	Enabled      bool   // the schedule (nightly + catch-up at startup); manual backups always work
	Dir          string // where backups go
	CopyDir      string // optional second copy, e.g. a NAS mount
	Hour, Minute int    // nightly, server local time
	KeepDaily    int
	KeepWeekly   int
	KeepMonthly  int
}

// DefaultBackupConfig is nightly at 03:30, keeping 7 daily, 4 weekly and 6 monthly.
func DefaultBackupConfig(dataDir string) BackupConfig {
	return BackupConfig{
		Enabled: true, Dir: filepath.Join(dataDir, "backups"),
		Hour: 3, Minute: 30, KeepDaily: 7, KeepWeekly: 4, KeepMonthly: 6,
	}
}

// backupConfigFromEnv reads TABERNACLE_BACKUP*. A bad value is an error, not a default.
func backupConfigFromEnv(dataDir string) (BackupConfig, error) {
	c := DefaultBackupConfig(dataDir)
	c.Enabled = envBool("BACKUP", true)
	c.Dir = env("BACKUP_DIR", c.Dir)
	c.CopyDir = getenv("BACKUP_COPY_DIR")
	if t := getenv("BACKUP_TIME"); t != "" {
		h, m, ok := parseClock(t)
		if !ok {
			return c, fmt.Errorf("TABERNACLE_BACKUP_TIME=%q: use HH:MM, 24-hour, e.g. 03:30", t)
		}
		c.Hour, c.Minute = h, m
	}
	for _, k := range []struct {
		name string
		dst  *int
	}{{"BACKUP_KEEP_DAILY", &c.KeepDaily}, {"BACKUP_KEEP_WEEKLY", &c.KeepWeekly}, {"BACKUP_KEEP_MONTHLY", &c.KeepMonthly}} {
		if v := getenv(k.name); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 || n > 1000 {
				return c, fmt.Errorf("TABERNACLE_%s=%q: use a whole number from 0 to 1000", k.name, v)
			}
			*k.dst = n
		}
	}
	if c.CopyDir != "" {
		a, _ := filepath.Abs(c.Dir)
		b, _ := filepath.Abs(c.CopyDir)
		if a == b {
			return c, errors.New("TABERNACLE_BACKUP_COPY_DIR must be a different folder from TABERNACLE_BACKUP_DIR")
		}
	}
	return c, nil
}

func parseClock(s string) (int, int, bool) {
	h, m, ok := strings.Cut(strings.TrimSpace(s), ":")
	if !ok || len(m) != 2 || len(h) < 1 || len(h) > 2 {
		return 0, 0, false
	}
	hh, err1 := strconv.Atoi(h)
	mm, err2 := strconv.Atoi(m)
	if err1 != nil || err2 != nil || hh < 0 || hh > 23 || mm < 0 || mm > 59 {
		return 0, 0, false
	}
	return hh, mm, true
}

// nextRun is the first hh:mm (in t's location) strictly after t.
func nextRun(t time.Time, hour, minute int) time.Time {
	n := time.Date(t.Year(), t.Month(), t.Day(), hour, minute, 0, 0, t.Location())
	if !n.After(t) {
		n = time.Date(t.Year(), t.Month(), t.Day()+1, hour, minute, 0, 0, t.Location())
	}
	return n
}

// ---- names ----

const backupStamp = "20060102-150405"

var backupNameRE = regexp.MustCompile(`^tabernacle-(\d{8}-\d{6})\.db\.gz$`)

func backupName(t time.Time) string { return "tabernacle-" + t.Format(backupStamp) + ".db.gz" }

// backupTime parses the time out of a backup's file name (server local time).
// ok is false for anything that isn't a backup name, which is also how
// requests for other files are refused.
func backupTime(name string) (time.Time, bool) {
	m := backupNameRE.FindStringSubmatch(name)
	if m == nil {
		return time.Time{}, false
	}
	t, err := time.ParseInLocation(backupStamp, m[1], time.Local)
	return t, err == nil
}

// ---- retention ----

// keepBackups picks which backups to keep, grandfather-father-son style: the
// newest of each of the last `daily` days that have a backup, of the last
// `weekly` ISO weeks, and of the last `monthly` months. Everything from the
// 24 hours before the newest backup is kept too, so a manual or pre-restore
// backup doesn't push out the nightly one from earlier that day. times may be
// in any order; the result is indexed like times.
func keepBackups(times []time.Time, daily, weekly, monthly int) []bool {
	order := make([]int, len(times))
	for i := range order {
		order[i] = i
	}
	sort.SliceStable(order, func(a, b int) bool { return times[order[a]].After(times[order[b]]) })
	keep := make([]bool, len(times))
	if len(times) == 0 {
		return keep
	}
	newest := times[order[0]]
	for _, i := range order {
		if newest.Sub(times[i]) < 24*time.Hour {
			keep[i] = true
		}
	}
	bucket := func(n int, key func(time.Time) string) {
		last := ""
		for _, i := range order {
			if n <= 0 {
				return
			}
			if k := key(times[i]); k != last {
				keep[i] = true
				last = k
				n--
			}
		}
	}
	bucket(daily, func(t time.Time) string { return t.Format("2006-01-02") })
	bucket(weekly, func(t time.Time) string { y, w := t.ISOWeek(); return fmt.Sprintf("%d-W%02d", y, w) })
	bucket(monthly, func(t time.Time) string { return t.Format("2006-01") })
	return keep
}

// ---- state ----

// backupFile is what the server knows about one backup beyond its name.
type backupFile struct {
	Kind       string `json:"kind"`   // scheduled, startup, manual, pre-restore
	SHA256     string `json:"sha256"` // of the uncompressed database
	Verified   bool   `json:"verified"`
	VerifiedAt string `json:"verified_at"`
	Error      string `json:"error,omitempty"` // a later check failed
	Copied     bool   `json:"copied"`
	Duration   int64  `json:"duration_ms"`
	// Score files it needs (in the shared store, listed in its sidecar), and
	// how many the live store was missing when it was made.
	Files        int `json:"files"`
	FilesMissing int `json:"files_missing,omitempty"`
}

type backupRun struct {
	At       string `json:"at"`
	Kind     string `json:"kind"`
	OK       bool   `json:"ok"`
	Name     string `json:"name,omitempty"`
	Error    string `json:"error,omitempty"`
	Duration int64  `json:"duration_ms"`
}

// backupState is kept as JSON next to the backups.
type backupState struct {
	Files       map[string]*backupFile `json:"files"`
	LastRun     *backupRun             `json:"last_run"`
	LastSuccess string                 `json:"last_success"`
	Failures    int                    `json:"consecutive_failures"`
	CopyError   string                 `json:"copy_error"`
}

const backupStateFile = ".tabernacle-backups.json"

// ---- manager ----

// Backups makes, checks, rotates and restores backups. One operation at a time.
type Backups struct {
	cfg    BackupConfig
	store  *Store
	mu     sync.Mutex // one backup or restore at a time
	smu    sync.Mutex // state
	state  backupState
	stop   chan struct{}
	once   sync.Once
	nextAt time.Time

	// Swapped out by tests.
	freeSpace func(dir string) (uint64, error)
	now       func() time.Time

	// Set by newApp: band sessions end around a restore; the enricher picks
	// up artists whose pictures need fetching again.
	beforeRestore func()
	afterRestore  func()
}

func NewBackups(store *Store, cfg BackupConfig) *Backups {
	b := &Backups{cfg: cfg, store: store, stop: make(chan struct{}), freeSpace: diskFree, now: time.Now}
	b.state.Files = map[string]*backupFile{}
	if data, err := os.ReadFile(filepath.Join(cfg.Dir, backupStateFile)); err == nil {
		if err := json.Unmarshal(data, &b.state); err != nil {
			log.Printf("backup: ignoring unreadable %s: %v", backupStateFile, err)
		}
		if b.state.Files == nil {
			b.state.Files = map[string]*backupFile{}
		}
	}
	return b
}

func (b *Backups) saveState() {
	b.smu.Lock()
	data, err := json.MarshalIndent(b.state, "", "  ")
	b.smu.Unlock()
	if err != nil {
		return
	}
	if err := writeFileAtomic(filepath.Join(b.cfg.Dir, backupStateFile), data); err != nil {
		log.Printf("backup: save state: %v", err)
	}
}

// Start runs the schedule: a catch-up backup now if the newest one is older
// than a day (or there is none), then nightly.
func (b *Backups) Start() {
	b.cleanTemp(b.cfg.Dir)
	if b.cfg.CopyDir != "" {
		b.cleanTemp(b.cfg.CopyDir)
	}
	if !b.cfg.Enabled {
		log.Printf("backup: scheduled backups are off (TABERNACLE_BACKUP=false)")
		return
	}
	log.Printf("backup: nightly at %02d:%02d %s into %s, keeping %d daily, %d weekly, %d monthly",
		b.cfg.Hour, b.cfg.Minute, time.Now().Format("MST"), b.cfg.Dir, b.cfg.KeepDaily, b.cfg.KeepWeekly, b.cfg.KeepMonthly)
	if b.cfg.CopyDir != "" {
		log.Printf("backup: copies go to %s too", b.cfg.CopyDir)
	}
	go func() {
		if last := b.newest(); last.IsZero() || b.now().Sub(last) >= 24*time.Hour {
			b.Run("startup")
		}
		for {
			next := nextRun(b.now(), b.cfg.Hour, b.cfg.Minute)
			b.smu.Lock()
			b.nextAt = next
			b.smu.Unlock()
			t := time.NewTimer(next.Sub(b.now()))
			select {
			case <-b.stop:
				t.Stop()
				return
			case <-t.C:
				b.Run("scheduled")
			}
		}
	}()
}

func (b *Backups) Close() { b.once.Do(func() { close(b.stop) }) }

// cleanTemp removes leftovers of a backup or copy interrupted by a crash.
func (b *Backups) cleanTemp(dir string) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range ents {
		if strings.HasPrefix(e.Name(), ".tmp-") {
			os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}

// BackupInfo is one backup as the admin page lists it.
type BackupInfo struct {
	Name       string `json:"name"`
	Size       int64  `json:"size"`
	CreatedAt  string `json:"created_at"` // RFC 3339 with the server's offset
	Kind       string `json:"kind"`
	Status     string `json:"status"` // verified, unverified (not made or checked here), damaged
	VerifiedAt string `json:"verified_at"`
	Error      string `json:"error,omitempty"`
	Copied     bool   `json:"copied"`
	Files      int    `json:"files"` // score files it needs (see backup_files.go)
}

// List returns the backups in the backup folder, newest first.
func (b *Backups) List() ([]BackupInfo, error) {
	ents, err := os.ReadDir(b.cfg.Dir)
	if errors.Is(err, os.ErrNotExist) {
		return []BackupInfo{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := []BackupInfo{}
	b.smu.Lock()
	defer b.smu.Unlock()
	for _, e := range ents {
		t, ok := backupTime(e.Name())
		if !ok || !e.Type().IsRegular() {
			continue
		}
		fi, err := e.Info()
		if err != nil {
			continue
		}
		info := BackupInfo{Name: e.Name(), Size: fi.Size(), CreatedAt: t.Format(time.RFC3339), Status: "unverified"}
		if f := b.state.Files[e.Name()]; f != nil {
			info.Kind, info.VerifiedAt, info.Copied, info.Error, info.Files = f.Kind, f.VerifiedAt, f.Copied, f.Error, f.Files
			switch {
			case f.Error != "":
				info.Status = "damaged"
			case f.Verified:
				info.Status = "verified"
			}
		}
		out = append(out, info)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name > out[j].Name })
	return out, nil
}

func (b *Backups) newest() time.Time {
	list, err := b.List()
	if err != nil || len(list) == 0 {
		return time.Time{}
	}
	t, _ := backupTime(list[0].Name)
	return t
}

// Path is the file for a backup name, or ErrNotFound. Only exact backup
// names are accepted, so no other file can be reached through it.
func (b *Backups) Path(name string) (string, error) {
	if _, ok := backupTime(name); !ok || filepath.Base(name) != name {
		return "", ErrNotFound
	}
	p := filepath.Join(b.cfg.Dir, name)
	fi, err := os.Lstat(p)
	if err != nil || !fi.Mode().IsRegular() {
		return "", ErrNotFound
	}
	return p, nil
}

// Run makes a backup and records how it went; failures are logged and kept
// for the admin page.
func (b *Backups) Run(kind string) (BackupInfo, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.runLocked(kind)
}

func (b *Backups) runLocked(kind string) (BackupInfo, error) {
	start := b.now()
	name, err := b.create(kind)
	run := &backupRun{At: start.Format(time.RFC3339), Kind: kind, OK: err == nil, Name: name, Duration: time.Since(start).Milliseconds()}
	b.smu.Lock()
	b.state.LastRun = run
	if err != nil {
		run.Error = err.Error()
		b.state.Failures++
	} else {
		b.state.Failures = 0
		b.state.LastSuccess = run.At
	}
	failures := b.state.Failures
	b.smu.Unlock()
	if err != nil {
		log.Printf("backup FAILED (%s, %d in a row): %v", kind, failures, err)
		b.saveState()
		return BackupInfo{}, err
	}
	b.copyOut(name)
	b.prune()
	b.saveState()
	list, _ := b.List()
	for _, i := range list {
		if i.Name == name {
			log.Printf("backup ok: %s (%s, %s, verified)", name, kind, formatBytes(i.Size))
			return i, nil
		}
	}
	return BackupInfo{Name: name}, nil
}

// minHeadroom is free space left over after a backup, so a backup never
// fills the disk the live database needs.
const minHeadroom = 64 << 20

// create writes one verified backup and returns its name.
func (b *Backups) create(kind string) (string, error) {
	if err := os.MkdirAll(b.cfg.Dir, 0o755); err != nil {
		return "", fmt.Errorf("create backup folder: %w", err)
	}
	dbSize := fileSize(b.store.path) + fileSize(b.store.path+"-wal")
	// Room for the uncompressed snapshot, its compressed copy (at worst the
	// same size), and headroom.
	if free, err := b.freeSpace(b.cfg.Dir); err == nil {
		if need := uint64(2*dbSize + minHeadroom); free < need {
			return "", fmt.Errorf("not enough disk space in %s: %s free, need %s", b.cfg.Dir, formatBytes(int64(free)), formatBytes(int64(need)))
		}
	}

	t := b.now()
	name := backupName(t)
	for {
		if _, err := os.Lstat(filepath.Join(b.cfg.Dir, name)); errors.Is(err, os.ErrNotExist) {
			break
		}
		t = t.Add(time.Second)
		name = backupName(t)
	}
	start := time.Now()
	raw := filepath.Join(b.cfg.Dir, ".tmp-"+strings.TrimSuffix(name, ".gz"))
	defer removeDB(raw)
	if err := b.store.Snapshot(raw); err != nil {
		return "", fmt.Errorf("snapshot: %w", err)
	}
	if err := checkDatabase(raw, true); err != nil {
		return "", fmt.Errorf("snapshot failed its check: %w", err)
	}
	nfiles, missing, err := b.backupFiles(raw, name)
	if err != nil {
		os.Remove(filepath.Join(b.cfg.Dir, sidecarName(name)))
		return "", fmt.Errorf("score files: %w", err)
	}
	part := filepath.Join(b.cfg.Dir, ".tmp-"+name)
	defer os.Remove(part)
	sum, err := gzipFile(raw, part)
	if err != nil {
		return "", fmt.Errorf("compress: %w", err)
	}
	// Read the compressed file back: it must hold exactly the checked snapshot.
	if got, err := gunzipSum(part); err != nil || got != sum {
		if err == nil {
			err = errors.New("contents differ from the snapshot")
		}
		return "", fmt.Errorf("compressed backup failed its check: %w", err)
	}
	if err := os.Rename(part, filepath.Join(b.cfg.Dir, name)); err != nil {
		os.Remove(filepath.Join(b.cfg.Dir, sidecarName(name)))
		return "", err
	}
	syncDir(b.cfg.Dir)
	b.smu.Lock()
	b.state.Files[name] = &backupFile{Kind: kind, SHA256: sum, Verified: true, VerifiedAt: b.now().Format(time.RFC3339),
		Duration: time.Since(start).Milliseconds(), Files: nfiles, FilesMissing: missing}
	b.smu.Unlock()
	return name, nil
}

// copyOut puts a copy of a new backup in the copy folder, with the same rotation.
func (b *Backups) copyOut(name string) {
	if b.cfg.CopyDir == "" {
		return
	}
	err := func() error {
		if err := os.MkdirAll(b.cfg.CopyDir, 0o755); err != nil {
			return err
		}
		src := filepath.Join(b.cfg.Dir, name)
		if free, err := b.freeSpace(b.cfg.CopyDir); err == nil {
			if need := uint64(fileSize(src) + 16<<20); free < need {
				return fmt.Errorf("not enough disk space: %s free, need %s", formatBytes(int64(free)), formatBytes(int64(need)))
			}
		}
		if err := b.copyFilesOut(name); err != nil {
			return fmt.Errorf("score files: %w", err)
		}
		return copyFileAtomic(src, filepath.Join(b.cfg.CopyDir, name))
	}()
	b.smu.Lock()
	if err != nil {
		b.state.CopyError = fmt.Sprintf("%s: copy to %s failed: %v", name, b.cfg.CopyDir, err)
	} else {
		b.state.CopyError = ""
		if f := b.state.Files[name]; f != nil {
			f.Copied = true
		}
	}
	b.smu.Unlock()
	if err != nil {
		log.Printf("backup: copy FAILED: %v", err)
	}
}

// prune applies the rotation to the backup folder and the copy folder. Only
// files named like backups are ever removed.
func (b *Backups) prune() {
	for _, dir := range []string{b.cfg.Dir, b.cfg.CopyDir} {
		if dir == "" {
			continue
		}
		removed, err := pruneDir(dir, b.cfg.KeepDaily, b.cfg.KeepWeekly, b.cfg.KeepMonthly)
		if err != nil {
			log.Printf("backup: rotate %s: %v", dir, err)
		}
		if dir == b.cfg.Dir {
			b.smu.Lock()
			for _, n := range removed {
				delete(b.state.Files, n)
			}
			b.smu.Unlock()
		}
		if len(removed) > 0 {
			log.Printf("backup: rotated out %d old backup(s) in %s", len(removed), dir)
		}
		if n, err := b.pruneFiles(dir); err != nil {
			log.Printf("backup: score files in %s: %v", dir, err)
		} else if n > 0 {
			log.Printf("backup: removed %d score file(s) no backup in %s needs any more", n, dir)
		}
	}
}

func pruneDir(dir string, daily, weekly, monthly int) ([]string, error) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var names []string
	var times []time.Time
	for _, e := range ents {
		if t, ok := backupTime(e.Name()); ok && e.Type().IsRegular() {
			names = append(names, e.Name())
			times = append(times, t)
		}
	}
	keep := keepBackups(times, daily, weekly, monthly)
	var removed []string
	var errs []error
	for i, n := range names {
		if keep[i] {
			continue
		}
		if err := os.Remove(filepath.Join(dir, n)); err != nil {
			errs = append(errs, err)
			continue
		}
		removed = append(removed, n)
	}
	return removed, errors.Join(errs...)
}

// Delete removes one backup (not its off-box copy).
func (b *Backups) Delete(name string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	p, err := b.Path(name)
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil {
		return err
	}
	b.smu.Lock()
	delete(b.state.Files, name)
	b.smu.Unlock()
	b.saveState()
	if _, err := b.pruneFiles(b.cfg.Dir); err != nil {
		log.Printf("backup: score files: %v", err)
	}
	return nil
}

// Verify checks a backup again: it decompresses and passes integrity_check.
func (b *Backups) Verify(name string) (BackupInfo, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	p, err := b.Path(name)
	if err != nil {
		return BackupInfo{}, err
	}
	tmp := filepath.Join(b.cfg.Dir, ".tmp-verify.db")
	defer removeDB(tmp)
	sum, cerr := gunzipTo(p, tmp)
	if cerr == nil {
		cerr = checkDatabase(tmp, false)
	}
	if cerr == nil {
		cerr = b.verifyFiles(name)
	}
	b.smu.Lock()
	f := b.state.Files[name]
	if f == nil {
		f = &backupFile{}
		b.state.Files[name] = f
	}
	f.VerifiedAt = b.now().Format(time.RFC3339)
	if cerr == nil && f.SHA256 != "" && f.SHA256 != sum {
		cerr = errors.New("contents changed since the backup was made")
	}
	if cerr != nil {
		f.Verified, f.Error = false, cerr.Error()
	} else {
		f.Verified, f.Error, f.SHA256 = true, "", sum
	}
	b.smu.Unlock()
	b.saveState()
	list, _ := b.List()
	for _, i := range list {
		if i.Name == name {
			return i, nil
		}
	}
	return BackupInfo{}, ErrNotFound
}

// BackupStatus is the admin page's summary.
type BackupStatus struct {
	Enabled     bool         `json:"enabled"`
	Dir         string       `json:"dir"`
	CopyDir     string       `json:"copy_dir"`
	Time        string       `json:"time"`
	TimeZone    string       `json:"time_zone"`
	KeepDaily   int          `json:"keep_daily"`
	KeepWeekly  int          `json:"keep_weekly"`
	KeepMonthly int          `json:"keep_monthly"`
	NextRun     string       `json:"next_run,omitempty"`
	LastRun     *backupRun   `json:"last_run"`
	LastSuccess string       `json:"last_success"`
	Failures    int          `json:"consecutive_failures"`
	CopyError   string       `json:"copy_error"`
	FreeBytes   *uint64      `json:"free_bytes"`
	Backups     []BackupInfo `json:"backups"`
}

func (b *Backups) Status() (BackupStatus, error) {
	list, err := b.List()
	if err != nil {
		return BackupStatus{}, err
	}
	zone, _ := b.now().Zone()
	if tz := os.Getenv("TZ"); tz != "" {
		zone = tz + " (" + zone + ")"
	}
	st := BackupStatus{Enabled: b.cfg.Enabled, Dir: b.cfg.Dir, CopyDir: b.cfg.CopyDir,
		Time: fmt.Sprintf("%02d:%02d", b.cfg.Hour, b.cfg.Minute), TimeZone: zone,
		KeepDaily: b.cfg.KeepDaily, KeepWeekly: b.cfg.KeepWeekly, KeepMonthly: b.cfg.KeepMonthly, Backups: list}
	b.smu.Lock()
	if !b.nextAt.IsZero() {
		st.NextRun = b.nextAt.Format(time.RFC3339)
	}
	st.LastRun, st.LastSuccess, st.Failures, st.CopyError = b.state.LastRun, b.state.LastSuccess, b.state.Failures, b.state.CopyError
	b.smu.Unlock()
	dir := b.cfg.Dir
	if _, err := os.Stat(dir); err != nil {
		dir = filepath.Dir(dir)
	}
	if free, err := b.freeSpace(dir); err == nil {
		st.FreeBytes = &free
	}
	return st, nil
}

// Warning is a short message for admins when backups are failing, else "".
func (b *Backups) Warning() string {
	if b == nil {
		return ""
	}
	b.smu.Lock()
	defer b.smu.Unlock()
	switch {
	case b.state.Failures == 1:
		return "The last backup failed."
	case b.state.Failures > 1:
		return fmt.Sprintf("The last %d backups failed.", b.state.Failures)
	case b.state.CopyError != "":
		return "Copying the last backup to the second folder failed."
	}
	return ""
}

// ---- restore ----

// ErrBadBackup: the file can't be restored (damaged, from a newer version, no admin).
var ErrBadBackup = errors.New("bad backup")

// badBackup carries why, and matches ErrBadBackup.
type badBackup struct{ error }

func (badBackup) Is(target error) bool { return target == ErrBadBackup }

// RestoreResult says how a restore went for the admin who asked.
type RestoreResult struct {
	Restored   string `json:"restored"`
	SafetyCopy string `json:"safety_copy"` // the backup of what was there before
	SignedOut  bool   `json:"signed_out"`  // the admin's account isn't an admin in the backup
	// Score files the restored database names that no backup store had.
	MissingFiles int `json:"missing_files"`
}

// Restore replaces the live database with a backup, in place and atomically:
// the backup is checked first, a fresh backup of the current database is
// made, then SQLite's backup API copies the backup's pages into the live
// database in one transaction (a crash halfway leaves the old database).
// Migrations run on the result, and the admin who asked keeps their session
// if their account is an admin in the backup.
func (b *Backups) Restore(name, sessionToken, username string) (RestoreResult, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	var res RestoreResult
	p, err := b.Path(name)
	if err != nil {
		return res, err
	}
	// Unpack and check it before touching anything.
	tmp := filepath.Join(b.store.dir, ".tmp-restore.db")
	defer removeDB(tmp)
	if free, err := b.freeSpace(b.store.dir); err == nil && free < uint64(4*fileSize(p)+minHeadroom) {
		return res, fmt.Errorf("not enough disk space to restore: %s free", formatBytes(int64(free)))
	}
	if _, err := gunzipTo(p, tmp); err != nil {
		return res, badBackup{fmt.Errorf("can't unpack it: %v", err)}
	}
	if err := checkDatabase(tmp, false); err != nil {
		return res, badBackup{err}
	}
	if err := checkRestorable(tmp); err != nil {
		return res, badBackup{err}
	}

	safety, err := b.runLocked("pre-restore")
	if err != nil {
		return res, fmt.Errorf("couldn't back up the current database first, so nothing was restored: %w", err)
	}
	res.SafetyCopy = safety.Name

	if b.beforeRestore != nil {
		b.beforeRestore()
	}
	signedIn, err := b.store.restoreFrom(tmp, sessionToken, username)
	if err == nil {
		// The files the restored songs need, from the backup stores.
		missing, ferr := b.restoreFiles()
		if ferr != nil {
			log.Printf("backup: restore of %s: score files: %v", name, ferr)
		}
		if missing > 0 {
			log.Printf("backup: restore of %s: %d score file(s) weren't in any backup", name, missing)
		}
		res.MissingFiles = missing
	}
	if b.afterRestore != nil {
		b.afterRestore()
	}
	if err != nil {
		log.Printf("backup: restore of %s FAILED: %v", name, err)
		return res, err
	}
	log.Printf("backup: restored %s (the database before it is in %s)", name, safety.Name)
	res.Restored, res.SignedOut = name, !signedIn
	return res, nil
}

// checkRestorable refuses backups this build can't run, and ones without an
// admin (restoring one would reopen first-run setup to anyone).
func checkRestorable(path string) error {
	db, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		return err
	}
	defer db.Close()
	var v, admins int
	if err := db.QueryRow("PRAGMA user_version").Scan(&v); err != nil {
		return err
	}
	if v > len(migrations) {
		return fmt.Errorf("it's from a newer version of Tabernacle (schema v%d, this one knows v%d)", v, len(migrations))
	}
	if v < 2 {
		return errors.New("it's from before accounts; restore it by hand (see docs/administration.md)")
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM users WHERE is_admin = 1").Scan(&admins); err != nil {
		return err
	}
	if admins == 0 {
		return errors.New("it has no admin account")
	}
	return nil
}

// ---- store side ----

// Snapshot writes a consistent copy of the live database to path with
// VACUUM INTO, on a separate connection: under WAL it reads one snapshot
// while the app goes on writing.
func (s *Store) Snapshot(path string) error {
	db, err := sql.Open("sqlite", fmt.Sprintf("file:%s?_pragma=busy_timeout(10000)", s.path))
	if err != nil {
		return err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	_, err = db.Exec("VACUUM INTO ?", path)
	return err
}

type sqliteRestorer interface {
	NewRestore(srcURI string) (*sqlite.Backup, error)
}

// restoreFrom copies the database at src over the live one, holding the
// store's only connection so nothing else runs meanwhile, then migrates it,
// re-links the session token for username if they're an admin in it, and
// clears links to artist pictures that aren't on disk.
func (s *Store) restoreFrom(src, sessionToken, username string) (signedIn bool, err error) {
	ctx := context.Background()
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return false, err
	}
	defer conn.Close()
	err = conn.Raw(func(dc any) error {
		r, ok := dc.(sqliteRestorer)
		if !ok {
			return errors.New("the SQLite driver can't restore backups")
		}
		bk, err := r.NewRestore(src)
		if err != nil {
			return err
		}
		if _, err := bk.Step(-1); err != nil {
			bk.Finish()
			return err
		}
		return bk.Finish()
	})
	if err != nil {
		return false, fmt.Errorf("restore: %w", err)
	}
	if _, err := conn.ExecContext(ctx, "PRAGMA journal_mode = WAL"); err != nil {
		return false, err
	}
	if err := migrateConn(ctx, conn); err != nil {
		return false, fmt.Errorf("migrate restored database: %w", err)
	}
	if sessionToken != "" && username != "" {
		var id int64
		err := conn.QueryRowContext(ctx, "SELECT id FROM users WHERE username = ? AND is_admin = 1", username).Scan(&id)
		if err == nil {
			t := clock().UTC()
			_, err = conn.ExecContext(ctx, `INSERT OR REPLACE INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at)
				VALUES (?,?,?,?,?)`, hashToken(sessionToken), id, t.Format(time.RFC3339), t.Add(sessionTTL).Format(time.RFC3339), t.Format(time.RFC3339))
			signedIn = err == nil
		}
	}
	if err := repairArtistImages(ctx, conn, s.imageDir()); err != nil {
		log.Printf("restore: artist pictures: %v", err)
	}
	return signedIn, nil
}

// repairArtistImages forgets pictures whose files are gone (pictures aren't
// in backups) and queues those artists so the enricher fetches them again.
func repairArtistImages(ctx context.Context, q interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, dir string) error {
	rows, err := q.QueryContext(ctx, "SELECT id, image_path FROM artists WHERE image_path != ''")
	if err != nil {
		return err
	}
	var missing []int64
	for rows.Next() {
		var id int64
		var p string
		if err := rows.Scan(&id, &p); err != nil {
			rows.Close()
			return err
		}
		if filepath.Base(p) != p {
			missing = append(missing, id)
			continue
		}
		if _, err := os.Stat(filepath.Join(dir, p)); err != nil {
			missing = append(missing, id)
		}
	}
	rows.Close()
	for _, id := range missing {
		if _, err := q.ExecContext(ctx, `UPDATE artists SET image_path = '', image_source = '', image_from = '',
			enrich_next_at = NULL, enrich_tries = 0 WHERE id = ?`, id); err != nil {
			return err
		}
	}
	if len(missing) > 0 {
		log.Printf("artist pictures: %d missing file(s); they'll be fetched again", len(missing))
	}
	return nil
}

// ---- files ----

// checkDatabase opens a database file and runs PRAGMA integrity_check.
// toRollback switches it out of WAL mode first, so the file stands alone.
func checkDatabase(path string, toRollback bool) error {
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		return err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if toRollback {
		if _, err := db.Exec("PRAGMA journal_mode = DELETE"); err != nil {
			return err
		}
	}
	rows, err := db.Query("PRAGMA integrity_check")
	if err != nil {
		return err
	}
	defer rows.Close()
	var msgs []string
	for rows.Next() {
		var m string
		if err := rows.Scan(&m); err != nil {
			return err
		}
		msgs = append(msgs, m)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(msgs) != 1 || msgs[0] != "ok" {
		if len(msgs) > 5 {
			msgs = append(msgs[:5], "…")
		}
		return fmt.Errorf("integrity check: %s", strings.Join(msgs, "; "))
	}
	var n int
	if err := db.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE name = 'songs'").Scan(&n); err != nil || n == 0 {
		return errors.New("not a Tabernacle database")
	}
	return nil
}

// gzipFile compresses src into dst (fsynced) and returns the SHA-256 of src.
func gzipFile(src, dst string) (string, error) {
	in, err := os.Open(src)
	if err != nil {
		return "", err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o640)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	zw, _ := gzip.NewWriterLevel(out, gzip.BestCompression)
	zw.Name = strings.TrimPrefix(strings.TrimSuffix(filepath.Base(dst), ".gz"), ".tmp-")
	_, err = io.Copy(io.MultiWriter(zw, h), in)
	if cerr := zw.Close(); err == nil {
		err = cerr
	}
	if serr := out.Sync(); err == nil {
		err = serr
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	return hex.EncodeToString(h.Sum(nil)), err
}

// gunzipSum reads a gzip file through (checking its CRC) and returns the
// SHA-256 of what's inside.
func gunzipSum(path string) (string, error) { return gunzipTo(path, "") }

// gunzipTo decompresses path into dst ("" to just read it) and returns the
// SHA-256 of the contents.
func gunzipTo(path, dst string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	var w io.Writer = h
	var out *os.File
	if dst != "" {
		out, err = os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o640)
		if err != nil {
			return "", err
		}
		defer out.Close()
		w = io.MultiWriter(out, h)
	}
	if _, err := io.Copy(w, zr); err != nil {
		return "", err
	}
	if err := zr.Close(); err != nil {
		return "", err
	}
	if out != nil {
		if err := out.Close(); err != nil {
			return "", err
		}
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// copyFileAtomic copies src to dst through a temp file in dst's folder.
func copyFileAtomic(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := filepath.Join(filepath.Dir(dst), ".tmp-"+filepath.Base(dst))
	out, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o640)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if serr := out.Sync(); err == nil {
		err = serr
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, dst)
	}
	if err != nil {
		os.Remove(tmp)
		return err
	}
	syncDir(filepath.Dir(dst))
	return nil
}

func writeFileAtomic(path string, data []byte) error {
	tmp := filepath.Join(filepath.Dir(path), ".tmp-"+filepath.Base(path))
	if err := os.WriteFile(tmp, data, 0o640); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		d.Sync()
		d.Close()
	}
}

// removeDB deletes a scratch database and any journal files beside it.
func removeDB(path string) {
	for _, suffix := range []string{"", "-journal", "-wal", "-shm"} {
		os.Remove(path + suffix)
	}
}

func fileSize(path string) int64 {
	fi, err := os.Stat(path)
	if err != nil {
		return 0
	}
	return fi.Size()
}

func formatBytes(n int64) string {
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.1f GB", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.0f KB", float64(n)/(1<<10))
	}
	return fmt.Sprintf("%d B", n)
}
