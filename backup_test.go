package main

import (
	"bytes"
	"compress/gzip"
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"
)

// backupEnv is a server with a backup manager the test controls.
func newBackupEnv(t *testing.T, mod func(*BackupConfig)) (*testEnv, *Backups) {
	t.Helper()
	dir := t.TempDir()
	store, err := OpenStore(filepath.Join(dir, "tabernacle.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	cfg := DefaultBackupConfig(dir)
	cfg.Enabled = false
	if mod != nil {
		mod(&cfg)
	}
	b := NewBackups(store, cfg)
	h, band := newApp(store, AuthConfig{}, fstest.MapFS{"index.html": {Data: []byte("app")}}, nil, b)
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	t.Cleanup(band.Close)
	return &testEnv{t: t, srv: srv, store: store}, b
}

// openBackup unpacks a backup into a temp file and opens it.
func openBackup(t *testing.T, path string) *sql.DB {
	t.Helper()
	dst := filepath.Join(t.TempDir(), "x.db")
	if _, err := gunzipTo(path, dst); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", "file:"+dst)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func TestBackupSnapshotIsConsistentWhileWriting(t *testing.T) {
	_, b := newBackupEnv(t, nil)
	db := b.store.db
	// Each write adds a pair of rows in one transaction; a consistent
	// snapshot always has as many A rows as B rows.
	pair := func(i int) error {
		tx, err := db.Begin()
		if err != nil {
			return err
		}
		defer tx.Rollback()
		for _, title := range []string{"A", "B"} {
			if _, err := tx.Exec("INSERT INTO songs (title, content, created_at, updated_at) VALUES (?, ?, ?, ?)",
				title, strings.Repeat("x", 2000)+fmt.Sprint(i), now(), now()); err != nil {
				return err
			}
		}
		return tx.Commit()
	}
	for i := 0; i < 500; i++ {
		if err := pair(i); err != nil {
			t.Fatal(err)
		}
	}
	var writes atomic.Int64
	stop := make(chan struct{})
	var wg sync.WaitGroup
	defer wg.Wait()
	var stopOnce sync.Once
	defer stopOnce.Do(func() { close(stop) })
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			if err := pair(1000 + i); err != nil {
				t.Error(err)
				return
			}
			writes.Add(1)
		}
	}()
	var names []string
	for i := 0; i < 4; i++ {
		before := writes.Load()
		info, err := b.Run("manual")
		if err != nil {
			t.Fatal(err)
		}
		if info.Status != "verified" {
			t.Fatalf("backup not verified: %+v", info)
		}
		names = append(names, info.Name)
		for writes.Load() == before {
			time.Sleep(time.Millisecond)
		}
	}
	stopOnce.Do(func() { close(stop) })
	wg.Wait()
	if writes.Load() == 0 {
		t.Fatal("writes never ran during the backups")
	}
	for _, n := range names {
		bdb := openBackup(t, filepath.Join(b.cfg.Dir, n))
		var a, bb int
		bdb.QueryRow("SELECT COUNT(*) FROM songs WHERE title = 'A'").Scan(&a)
		bdb.QueryRow("SELECT COUNT(*) FROM songs WHERE title = 'B'").Scan(&bb)
		if a != bb || a < 500 {
			t.Fatalf("%s: inconsistent snapshot: %d A rows, %d B rows", n, a, bb)
		}
		var ok string
		bdb.QueryRow("PRAGMA integrity_check").Scan(&ok)
		var mode string
		bdb.QueryRow("PRAGMA journal_mode").Scan(&mode)
		if ok != "ok" || mode != "delete" {
			t.Fatalf("%s: integrity %q, journal mode %q", n, ok, mode)
		}
	}
	// No temp files left behind.
	ents, _ := os.ReadDir(b.cfg.Dir)
	for _, e := range ents {
		if strings.HasPrefix(e.Name(), ".tmp-") {
			t.Fatalf("left over: %s", e.Name())
		}
	}
}

func TestBackupWritesWhileSnapshotting(t *testing.T) {
	// The snapshot runs on its own connection, so a write isn't stuck
	// behind it: the store's connection stays free during VACUUM INTO.
	_, b := newBackupEnv(t, nil)
	for i := 0; i < 2000; i++ {
		b.store.db.Exec("INSERT INTO songs (title, content, created_at, updated_at) VALUES ('x', ?, ?, ?)", strings.Repeat("y", 4000), now(), now())
	}
	done := make(chan error)
	go func() { _, err := b.Run("manual"); done <- err }()
	time.Sleep(5 * time.Millisecond)
	start := time.Now()
	if _, err := b.store.db.Exec("INSERT INTO songs (title, content, created_at, updated_at) VALUES ('late', '', ?, ?)", now(), now()); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Fatalf("a write waited %v for the backup", d)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func day(s string) time.Time {
	t, err := time.ParseInLocation("2006-01-02 15:04", s, time.Local)
	if err != nil {
		panic(err)
	}
	return t
}

func TestKeepBackupsRetention(t *testing.T) {
	// A nightly backup for 400 days up to Wed 9 Dec 2026, plus a manual one
	// that afternoon.
	var times []time.Time
	end := day("2026-12-09 03:30")
	for d := 0; d < 400; d++ {
		times = append(times, end.AddDate(0, 0, -d))
	}
	times = append(times, day("2026-12-09 15:00"))
	keep := keepBackups(times, 7, 4, 6)
	var kept []string
	for i, k := range keep {
		if k {
			kept = append(kept, times[i].Format("2006-01-02 15:04"))
		}
	}
	sort.Strings(kept)
	want := []string{
		"2026-07-31 03:30", "2026-08-31 03:30", "2026-09-30 03:30", "2026-10-31 03:30", // monthly
		"2026-11-22 03:30", "2026-11-29 03:30", // weekly (Sundays)
		"2026-11-30 03:30", // monthly: November
		"2026-12-03 03:30", "2026-12-04 03:30", "2026-12-05 03:30", "2026-12-06 03:30", "2026-12-07 03:30", "2026-12-08 03:30",
		"2026-12-09 03:30", "2026-12-09 15:00", // everything from the last 24 hours
	}
	if strings.Join(kept, ",") != strings.Join(want, ",") {
		t.Fatalf("kept:\n%s\nwant:\n%s", strings.Join(kept, "\n"), strings.Join(want, "\n"))
	}

	// With everything set to 0, only the last 24 hours stay.
	keep = keepBackups(times, 0, 0, 0)
	n := 0
	for i, k := range keep {
		if k {
			n++
			if times[i].Before(day("2026-12-09 00:00")) {
				t.Fatalf("kept %v", times[i])
			}
		}
	}
	if n != 2 {
		t.Fatalf("kept %d", n)
	}

	// Gaps: with backups only every few days, "7 daily" means the 7 newest days that have one.
	times = nil
	for d := 0; d < 60; d += 5 {
		times = append(times, end.AddDate(0, 0, -d))
	}
	keep = keepBackups(times, 7, 0, 0)
	n = 0
	for _, k := range keep {
		if k {
			n++
		}
	}
	if n != 7 {
		t.Fatalf("with gaps kept %d, want 7", n)
	}
}

func TestPruneDirOnlyTouchesBackups(t *testing.T) {
	dir := t.TempDir()
	end := day("2026-12-09 03:30")
	for d := 0; d < 120; d++ {
		os.WriteFile(filepath.Join(dir, backupName(end.AddDate(0, 0, -d))), []byte("x"), 0o644)
	}
	others := []string{"notes.txt", "tabernacle.db", "tabernacle-2026.db.gz", backupStateFile}
	for _, o := range others {
		os.WriteFile(filepath.Join(dir, o), []byte("keep me"), 0o644)
	}
	removed, err := pruneDir(dir, 7, 4, 6)
	if err != nil {
		t.Fatal(err)
	}
	ents, _ := os.ReadDir(dir)
	var backups int
	for _, e := range ents {
		if _, ok := backupTime(e.Name()); ok {
			backups++
		}
	}
	// 7 days + Sundays 22 Nov/29 Nov + month-ends 30 Nov/31 Oct/30 Sep/31 Aug (120 days back reaches 12 Aug).
	if backups != 13 || len(removed) != 120-13 {
		t.Fatalf("kept %d, removed %d", backups, len(removed))
	}
	for _, o := range others {
		if _, err := os.Stat(filepath.Join(dir, o)); err != nil {
			t.Fatalf("%s was removed", o)
		}
	}
}

func TestBackupRotationRunsAfterEachBackup(t *testing.T) {
	_, b := newBackupEnv(t, func(c *BackupConfig) { c.KeepDaily, c.KeepWeekly, c.KeepMonthly = 2, 0, 0 })
	start := day("2026-12-01 03:30")
	for d := 0; d < 5; d++ {
		at := start.AddDate(0, 0, d)
		b.now = func() time.Time { return at }
		if _, err := b.Run("scheduled"); err != nil {
			t.Fatal(err)
		}
	}
	list, _ := b.List()
	if len(list) != 2 || list[0].Name != backupName(start.AddDate(0, 0, 4)) || list[1].Name != backupName(start.AddDate(0, 0, 3)) {
		t.Fatalf("after rotation: %+v", list)
	}
	// The state file forgets rotated-out backups.
	b2 := NewBackups(b.store, b.cfg)
	if len(b2.state.Files) != 2 {
		t.Fatalf("state files: %v", b2.state.Files)
	}
}

func TestIntegrityCheckCatchesDamage(t *testing.T) {
	_, b := newBackupEnv(t, nil)
	for i := 0; i < 300; i++ {
		b.store.db.Exec("INSERT INTO songs (title, content, created_at, updated_at) VALUES (?, ?, ?, ?)", fmt.Sprint("song", i), strings.Repeat("la ", 500), now(), now())
	}
	info, err := b.Run("manual")
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(b.cfg.Dir, info.Name)

	// A database with damaged pages fails integrity_check.
	raw := filepath.Join(t.TempDir(), "raw.db")
	if _, err := gunzipTo(p, raw); err != nil {
		t.Fatal(err)
	}
	if err := checkDatabase(raw, false); err != nil {
		t.Fatalf("good backup: %v", err)
	}
	data, _ := os.ReadFile(raw)
	for i := 4096 * 3; i < 4096*6 && i < len(data); i++ {
		data[i] = 0xA5
	}
	os.WriteFile(raw, data, 0o644)
	if err := checkDatabase(raw, false); err == nil {
		t.Fatal("damaged database passed the check")
	}
	// Not a database at all.
	junk := filepath.Join(t.TempDir(), "junk.db")
	os.WriteFile(junk, []byte(strings.Repeat("not sqlite ", 1000)), 0o644)
	if err := checkDatabase(junk, false); err == nil {
		t.Fatal("junk passed the check")
	}

	// A damaged backup file shows up as damaged when checked again.
	gz, _ := os.ReadFile(p)
	gz[len(gz)/2] ^= 0xFF
	os.WriteFile(p, gz, 0o644)
	got, err := b.Verify(info.Name)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != "damaged" || got.Error == "" {
		t.Fatalf("after damage: %+v", got)
	}
}

func TestBackupSkipsWhenDiskIsFull(t *testing.T) {
	e, b := newBackupEnv(t, nil)
	alice, bob := e.adminAndUser()
	b.freeSpace = func(string) (uint64, error) { return 10 << 20, nil }
	var errResp map[string]string
	alice.mustDo(500, "POST", "/api/backups", nil, &errResp)
	if !strings.Contains(errResp["error"], "not enough disk space") {
		t.Fatalf("error: %v", errResp)
	}
	var st BackupStatus
	alice.mustDo(200, "GET", "/api/backups", nil, &st)
	if st.Failures != 1 || st.LastRun == nil || st.LastRun.OK || len(st.Backups) != 0 {
		t.Fatalf("status: %+v", st)
	}
	ents, _ := os.ReadDir(b.cfg.Dir)
	for _, en := range ents {
		if en.Name() != backupStateFile {
			t.Fatalf("left a file: %s", en.Name())
		}
	}
	// Admins see a warning; others don't.
	var as, bs stateResponse
	alice.mustDo(200, "GET", "/api/auth/state", nil, &as)
	bob.mustDo(200, "GET", "/api/auth/state", nil, &bs)
	if as.BackupWarning == "" || bs.BackupWarning != "" {
		t.Fatalf("warnings: admin %q, user %q", as.BackupWarning, bs.BackupWarning)
	}
	b.freeSpace = func(string) (uint64, error) { return 1 << 40, nil }
	alice.mustDo(201, "POST", "/api/backups", nil, nil)
	var after stateResponse
	alice.mustDo(200, "GET", "/api/auth/state", nil, &after)
	if after.BackupWarning != "" {
		t.Fatalf("warning after success: %q", after.BackupWarning)
	}
}

func TestBackupAPIIsAdminOnly(t *testing.T) {
	e, b := newBackupEnv(t, nil)
	alice, bob := e.adminAndUser()
	var info BackupInfo
	alice.mustDo(201, "POST", "/api/backups", nil, &info)
	name := info.Name

	anon := e.client()
	for _, c := range []struct {
		cl   *client
		want int
	}{{anon, 401}, {bob, 403}} {
		c.cl.mustDo(c.want, "GET", "/api/backups", nil, nil)
		c.cl.mustDo(c.want, "POST", "/api/backups", nil, nil)
		c.cl.mustDo(c.want, "GET", "/api/backups/"+name, nil, nil)
		c.cl.mustDo(c.want, "DELETE", "/api/backups/"+name, nil, nil)
		c.cl.mustDo(c.want, "POST", "/api/backups/"+name+"/verify", nil, nil)
		c.cl.mustDo(c.want, "POST", "/api/backups/"+name+"/restore", map[string]string{"confirm": name}, nil)
	}
	if _, err := b.Path(name); err != nil {
		t.Fatal("backup gone after refused requests")
	}

	// The admin can download it: a gzipped SQLite database.
	res, err := alice.hc.Get(e.srv.URL + "/api/backups/" + name)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "application/gzip" ||
		!strings.Contains(res.Header.Get("Content-Disposition"), name) || res.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("download: %d %v", res.StatusCode, res.Header)
	}
	zr, err := gzip.NewReader(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	head := make([]byte, 16)
	io.ReadFull(zr, head)
	if string(head) != "SQLite format 3\x00" {
		t.Fatalf("not a database: %q", head)
	}

	var st BackupStatus
	alice.mustDo(200, "GET", "/api/backups", nil, &st)
	if len(st.Backups) != 1 || st.Backups[0].Kind != "manual" || st.Backups[0].Status != "verified" || st.Time != "03:30" || st.KeepWeekly != 4 {
		t.Fatalf("status: %+v", st)
	}
	alice.mustDo(200, "POST", "/api/backups/"+name+"/verify", nil, nil)
	alice.mustDo(204, "DELETE", "/api/backups/"+name, nil, nil)
	alice.mustDo(404, "GET", "/api/backups/"+name, nil, nil)
}

func TestBackupPathTraversal(t *testing.T) {
	e, b := newBackupEnv(t, nil)
	alice, _ := e.adminAndUser()
	alice.mustDo(201, "POST", "/api/backups", nil, nil)
	// Something named like a backup that's really a link to the database.
	link := backupName(day("2020-01-01 00:00"))
	if err := os.Symlink(b.store.path, filepath.Join(b.cfg.Dir, link)); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(b.cfg.Dir, "secret.txt"), []byte("secret"), 0o644)

	paths := []string{
		"/api/backups/..%2Ftabernacle.db",
		"/api/backups/%2e%2e%2ftabernacle.db",
		"/api/backups/..%2F..%2F..%2Fetc%2Fpasswd",
		"/api/backups/%2Fetc%2Fpasswd",
		"/api/backups/secret.txt",
		"/api/backups/" + backupStateFile,
		"/api/backups/tabernacle-20260101-000000.db.gz%00.txt",
		"/api/backups/..%5Ctabernacle.db",
		"/api/backups/" + link,
		"/api/backups/tabernacle-20990101-000000.db.gz",
	}
	for _, p := range paths {
		for _, method := range []string{"GET", "DELETE"} {
			req, _ := http.NewRequest(method, e.srv.URL+p, nil)
			req.Header.Set("X-Requested-With", "fetch")
			res, err := alice.hc.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			body, _ := io.ReadAll(res.Body)
			res.Body.Close()
			if res.StatusCode == 200 || res.StatusCode == 204 || bytes.Contains(body, []byte("SQLite")) || bytes.Contains(body, []byte("secret")) {
				t.Fatalf("%s %s: %d %q", method, p, res.StatusCode, body[:min(len(body), 60)])
			}
		}
		res, _ := alice.hc.Post(e.srv.URL+p+"/restore", "application/json", strings.NewReader(`{"confirm":"x"}`))
		if res.StatusCode == 200 {
			t.Fatalf("restore %s succeeded", p)
		}
		res.Body.Close()
	}
	for _, f := range []string{b.store.path, filepath.Join(b.cfg.Dir, "secret.txt"), filepath.Join(b.cfg.Dir, link)} {
		if _, err := os.Lstat(f); err != nil {
			t.Fatalf("%s was removed", f)
		}
	}
	if _, err := b.Path("../tabernacle.db"); err == nil {
		t.Fatal("Path accepted ../")
	}
}

func TestBackupCopyDir(t *testing.T) {
	copyDir := filepath.Join(t.TempDir(), "nas", "tabernacle")
	_, b := newBackupEnv(t, func(c *BackupConfig) { c.CopyDir = copyDir; c.KeepDaily, c.KeepWeekly, c.KeepMonthly = 3, 0, 0 })
	// Older copies on the NAS get the same rotation.
	os.MkdirAll(copyDir, 0o755)
	for d := 1; d <= 6; d++ {
		os.WriteFile(filepath.Join(copyDir, backupName(day("2026-11-20 03:30").AddDate(0, 0, d))), []byte("old"), 0o644)
	}
	os.WriteFile(filepath.Join(copyDir, "other.txt"), []byte("x"), 0o644)
	b.now = func() time.Time { return day("2026-12-09 03:30") }
	info, err := b.Run("scheduled")
	if err != nil {
		t.Fatal(err)
	}
	a, _ := os.ReadFile(filepath.Join(b.cfg.Dir, info.Name))
	c, err := os.ReadFile(filepath.Join(copyDir, info.Name))
	if err != nil || !bytes.Equal(a, c) {
		t.Fatalf("copy: %v", err)
	}
	if !info.Copied {
		t.Fatal("not marked copied")
	}
	ents, _ := os.ReadDir(copyDir)
	var names []string
	for _, e := range ents {
		names = append(names, e.Name())
	}
	want := []string{"other.txt", backupName(day("2026-11-25 03:30")), backupName(day("2026-11-26 03:30")), info.Name, sidecarName(info.Name)}
	if strings.Join(names, ",") != strings.Join(want, ",") {
		t.Fatalf("copy dir after rotation: %v", names)
	}

	// A copy folder that can't be written is reported, and the backup itself stands.
	blocker := filepath.Join(t.TempDir(), "file")
	os.WriteFile(blocker, nil, 0o644)
	b.cfg.CopyDir = filepath.Join(blocker, "sub")
	b.now = func() time.Time { return day("2026-12-10 03:30") }
	info, err = b.Run("scheduled")
	if err != nil {
		t.Fatal(err)
	}
	st, _ := b.Status()
	if st.CopyError == "" || b.Warning() == "" || info.Copied {
		t.Fatalf("copy failure not surfaced: %+v", st)
	}
}

func TestStartupBackupWhenStale(t *testing.T) {
	_, b := newBackupEnv(t, func(c *BackupConfig) { c.Enabled = true })
	// A recent backup: no startup backup.
	b.now = func() time.Time { return day("2026-12-09 12:00") }
	os.MkdirAll(b.cfg.Dir, 0o755)
	os.WriteFile(filepath.Join(b.cfg.Dir, backupName(day("2026-12-09 03:30"))), []byte("x"), 0o644)
	b.Start()
	time.Sleep(300 * time.Millisecond)
	b.Close()
	if list, _ := b.List(); len(list) != 1 {
		t.Fatalf("made a backup though the last is fresh: %+v", list)
	}
	// A day and more old: one at startup.
	_, b = newBackupEnv(t, func(c *BackupConfig) { c.Enabled = true })
	b.now = func() time.Time { return day("2026-12-10 12:00") }
	os.MkdirAll(b.cfg.Dir, 0o755)
	os.WriteFile(filepath.Join(b.cfg.Dir, backupName(day("2026-12-09 03:30"))), []byte("x"), 0o644)
	b.Start()
	defer b.Close()
	deadline := time.Now().Add(10 * time.Second)
	for {
		list, _ := b.List()
		if len(list) == 2 && list[0].Kind == "startup" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("no startup backup: %+v", list)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestBackupScheduleAndConfig(t *testing.T) {
	loc := time.FixedZone("X", -6*3600)
	at := func(s string) time.Time { t, _ := time.ParseInLocation("2006-01-02 15:04", s, loc); return t }
	cases := [][2]string{
		{"2026-12-09 01:00", "2026-12-09 03:30"},
		{"2026-12-09 03:30", "2026-12-10 03:30"},
		{"2026-12-09 23:59", "2026-12-10 03:30"},
		{"2026-12-31 04:00", "2027-01-01 03:30"},
	}
	for _, c := range cases {
		if got := nextRun(at(c[0]), 3, 30); !got.Equal(at(c[1])) {
			t.Errorf("nextRun(%s) = %v, want %s", c[0], got, c[1])
		}
	}
	for s, ok := range map[string]bool{"03:30": true, "3:05": true, "23:59": true, "24:00": false, "3:5": false, "0330": false, "ab:cd": false, "": false} {
		if _, _, got := parseClock(s); got != ok {
			t.Errorf("parseClock(%q) = %v", s, got)
		}
	}

	t.Setenv("TABERNACLE_BACKUP", "false")
	t.Setenv("TABERNACLE_BACKUP_TIME", "04:15")
	t.Setenv("TABERNACLE_BACKUP_KEEP_DAILY", "14")
	t.Setenv("TABERNACLE_BACKUP_KEEP_WEEKLY", "0")
	t.Setenv("TABERNACLE_BACKUP_COPY_DIR", "/mnt/nas")
	c, err := backupConfigFromEnv("/data")
	if err != nil {
		t.Fatal(err)
	}
	if c.Enabled || c.Hour != 4 || c.Minute != 15 || c.KeepDaily != 14 || c.KeepWeekly != 0 || c.KeepMonthly != 6 ||
		c.Dir != filepath.Join("/data", "backups") || c.CopyDir != "/mnt/nas" {
		t.Fatalf("config: %+v", c)
	}
	t.Setenv("TABERNACLE_BACKUP_TIME", "25:00")
	if _, err := backupConfigFromEnv("/data"); err == nil {
		t.Fatal("bad time accepted")
	}
	t.Setenv("TABERNACLE_BACKUP_TIME", "")
	t.Setenv("TABERNACLE_BACKUP_KEEP_MONTHLY", "-1")
	if _, err := backupConfigFromEnv("/data"); err == nil {
		t.Fatal("negative count accepted")
	}
	t.Setenv("TABERNACLE_BACKUP_KEEP_MONTHLY", "")
	t.Setenv("TABERNACLE_BACKUP_COPY_DIR", "/data/backups")
	if _, err := backupConfigFromEnv("/data"); err == nil {
		t.Fatal("copy dir = backup dir accepted")
	}
}

func TestRestoreFromBackup(t *testing.T) {
	e, b := newBackupEnv(t, nil)
	alice, bob := e.adminAndUser()
	var before struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/songs", map[string]any{"title": "Before", "content": "[ch]G[/ch]"}, &before)
	// An artist picture whose file will be gone: the restore forgets it.
	b.store.db.Exec("INSERT INTO artists (name, ug_artist_id, image_path, image_source, enrich_next_at, created_at, updated_at) VALUES ('Pic', 99, '99-abc.jpg', 'ug', '2099-01-01T00:00:00Z', ?, ?)", now(), now())
	var snap BackupInfo
	alice.mustDo(201, "POST", "/api/backups", nil, &snap)

	// Life goes on after the backup.
	alice.mustDo(201, "POST", "/api/songs", map[string]any{"title": "After", "content": "x"}, nil)
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d", before.ID), nil, nil)
	alice.mustDo(201, "POST", "/api/users", map[string]any{"username": "carol", "password": "carol-password"}, nil)

	bob.mustDo(403, "POST", "/api/backups/"+snap.Name+"/restore", map[string]string{"confirm": snap.Name}, nil)
	alice.mustDo(400, "POST", "/api/backups/"+snap.Name+"/restore", map[string]string{"confirm": "nope"}, nil)
	var res RestoreResult
	alice.mustDo(200, "POST", "/api/backups/"+snap.Name+"/restore", map[string]string{"confirm": snap.Name}, &res)
	if res.Restored != snap.Name || res.SafetyCopy == "" || res.SignedOut {
		t.Fatalf("result: %+v", res)
	}
	// Alice is still signed in, and sees the library as it was.
	var songs []Song
	alice.mustDo(200, "GET", "/api/songs", nil, &songs)
	if len(songs) != 1 || songs[0].Title != "Before" {
		t.Fatalf("songs after restore: %+v", songs)
	}
	var users []User
	alice.mustDo(200, "GET", "/api/users", nil, &users)
	if len(users) != 2 {
		t.Fatalf("users after restore: %+v", users)
	}
	// The safety copy holds what was there before the restore.
	sdb := openBackup(t, filepath.Join(b.cfg.Dir, res.SafetyCopy))
	var n int
	sdb.QueryRow("SELECT COUNT(*) FROM songs WHERE title = 'After'").Scan(&n)
	if n != 1 {
		t.Fatal("safety copy doesn't have the newer song")
	}
	var mode string
	var version int
	b.store.db.QueryRow("PRAGMA journal_mode").Scan(&mode)
	b.store.db.QueryRow("PRAGMA user_version").Scan(&version)
	if mode != "wal" || version != len(migrations) {
		t.Fatalf("after restore: journal %s, schema v%d", mode, version)
	}
	var img string
	var next sql.NullString
	b.store.db.QueryRow("SELECT image_path, enrich_next_at FROM artists WHERE ug_artist_id = 99").Scan(&img, &next)
	if img != "" || next.Valid {
		t.Fatalf("missing picture kept: %q %v", img, next)
	}
	// The app keeps working on the restored database.
	alice.mustDo(201, "POST", "/api/songs", map[string]any{"title": "New", "content": "x"}, nil)
	var check string
	b.store.db.QueryRow("PRAGMA integrity_check").Scan(&check)
	if check != "ok" {
		t.Fatal(check)
	}
	// Restoring the safety copy brings "After" back (and alice stays signed in).
	alice.mustDo(200, "POST", "/api/backups/"+res.SafetyCopy+"/restore", map[string]string{"confirm": res.SafetyCopy}, &res)
	alice.mustDo(200, "GET", "/api/songs", nil, &songs)
	if len(songs) != 1 || songs[0].Title != "After" {
		t.Fatalf("songs after second restore: %+v", songs)
	}
}

func TestRestoreRefusesBadBackups(t *testing.T) {
	e, b := newBackupEnv(t, nil)
	alice, _ := e.adminAndUser()
	put := func(name string, build func(db *sql.DB)) {
		raw := filepath.Join(t.TempDir(), "x.db")
		db, _ := sql.Open("sqlite", "file:"+raw)
		build(db)
		db.Close()
		os.MkdirAll(b.cfg.Dir, 0o755)
		if _, err := gzipFile(raw, filepath.Join(b.cfg.Dir, name)); err != nil {
			t.Fatal(err)
		}
	}
	noAdmin := backupName(day("2026-01-01 00:00"))
	put(noAdmin, func(db *sql.DB) {
		if err := migrate(db); err != nil {
			t.Fatal(err)
		}
	})
	future := backupName(day("2026-01-02 00:00"))
	put(future, func(db *sql.DB) {
		migrate(db)
		db.Exec("INSERT INTO users (username, is_admin, created_at) VALUES ('x', 1, 'now')")
		db.Exec(fmt.Sprintf("PRAGMA user_version = %d", len(migrations)+1))
	})
	junk := backupName(day("2026-01-03 00:00"))
	os.WriteFile(filepath.Join(b.cfg.Dir, junk), []byte("not gzip"), 0o644)

	for _, n := range []string{noAdmin, future, junk} {
		var r map[string]string
		alice.mustDo(422, "POST", "/api/backups/"+n+"/restore", map[string]string{"confirm": n}, &r)
		t.Logf("%s: %s", n, r["error"])
	}
	// Nothing changed, and no safety copies were made for refused restores.
	var users []User
	alice.mustDo(200, "GET", "/api/users", nil, &users)
	if len(users) != 2 {
		t.Fatal("database changed")
	}
	if list, _ := b.List(); len(list) != 3 {
		t.Fatalf("backups: %+v", list)
	}
}
