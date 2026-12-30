package main

// Score files in backups. The database snapshot names every file it needs
// (song_files.sha256); the files themselves go into one content-addressed
// store shared by all backups, <backup dir>/files/ab/cdef…, so a nightly
// backup only adds the files that are new since the last one (50,000 Guitar
// Pro files are stored once, not once a night). Each backup lists its files
// in a sidecar, tabernacle-YYYYMMDD-HHMMSS.files (one hash per line), and
// rotation removes a file from the store once no remaining backup lists it.
//
// Files are hard-linked into the store when it's on the same disk (no space
// used; they're never modified in place, only added and removed) and copied
// (then checked) otherwise, like into the second copy folder. A backup made
// before score files existed has no sidecar and needs no files; one whose
// sidecar is missing gets it rebuilt from its database when rotation needs it.

import (
	"bufio"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const filesStoreDir = "files"

func sidecarName(backup string) string { return strings.TrimSuffix(backup, ".db.gz") + ".files" }

// dbFileHashes lists the files a database (a snapshot or the live one) needs.
func dbFileHashes(path string) ([]string, error) {
	db, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		return nil, err
	}
	defer db.Close()
	return queryFileHashes(db)
}

func queryFileHashes(db interface {
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
}) ([]string, error) {
	var n int
	if err := db.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'song_files'").Scan(&n); err != nil {
		return nil, err
	}
	if n == 0 {
		return nil, nil // from before score files
	}
	q := "SELECT sha256 FROM song_files"
	// Notebook recordings (migration 20) and takes on tracks (21) are files too.
	for _, tbl := range []string{"draft_clips", "draft_takes"} {
		if err := db.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?", tbl).Scan(&n); err != nil {
			return nil, err
		}
		if n > 0 {
			q += " UNION SELECT sha256 FROM " + tbl
		}
	}
	q = "SELECT DISTINCT sha256 FROM (" + q + ") ORDER BY sha256"
	rows, err := db.Query(q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var h string
		if err := rows.Scan(&h); err != nil {
			return nil, err
		}
		if validSHA(h) {
			out = append(out, h)
		}
	}
	return out, rows.Err()
}

func readSidecar(p string) ([]string, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var out []string
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		if h := strings.TrimSpace(sc.Text()); validSHA(h) {
			out = append(out, h)
		}
	}
	return out, sc.Err()
}

func writeSidecar(p string, hashes []string) error {
	return writeFileAtomic(p, []byte(strings.Join(hashes, "\n")+"\n"))
}

// copyBlob copies one stored file into a store, checking the copy's hash.
func copyBlob(src, dstDir, h string) error {
	dst := blobPath(dstDir, h)
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	if err := copyFileAtomic(src, dst); err != nil {
		return err
	}
	sum, err := fileSHA(dst)
	if err != nil {
		return err
	}
	if sum != h {
		os.Remove(dst)
		return fmt.Errorf("copy of %s doesn't match its hash", h)
	}
	return nil
}

// addToStore puts each file into the store under dstDir (from srcDirs, the
// first that has it), linking when allowed and possible. It returns how
// many it couldn't find anywhere.
func (b *Backups) addToStore(hashes []string, dstDir string, srcDirs []string, link bool) (missing int, err error) {
	var need []string
	for _, h := range hashes {
		if _, err := os.Stat(blobPath(dstDir, h)); err != nil {
			need = append(need, h)
		}
	}
	if len(need) == 0 {
		return 0, nil
	}
	checkedSpace := false
	for _, h := range need {
		src := ""
		for _, d := range srcDirs {
			if _, err := os.Stat(blobPath(d, h)); err == nil {
				src = blobPath(d, h)
				break
			}
		}
		if src == "" {
			missing++
			continue
		}
		dst := blobPath(dstDir, h)
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return missing, err
		}
		if link && os.Link(src, dst) == nil {
			continue
		}
		if !checkedSpace {
			// Copying, not linking: make sure everything still to come fits.
			checkedSpace = true
			var total int64
			for _, x := range need {
				for _, d := range srcDirs {
					if fi, err := os.Stat(blobPath(d, x)); err == nil {
						total += fi.Size()
						break
					}
				}
			}
			if free, err := b.freeSpace(dstDir); err == nil && free < uint64(total+minHeadroom) {
				return missing, fmt.Errorf("not enough disk space for the score files in %s: %s free, need %s",
					dstDir, formatBytes(int64(free)), formatBytes(total+minHeadroom))
			}
		}
		if err := copyBlob(src, dstDir, h); err != nil {
			return missing, err
		}
	}
	return missing, nil
}

// backupFiles stores the files the snapshot at raw needs and writes the
// backup's sidecar. It returns how many files it has, and how many the
// live store was missing (logged; the backup is still good for the rest).
func (b *Backups) backupFiles(raw, name string) (count, missing int, err error) {
	hashes, err := dbFileHashes(raw)
	if err != nil {
		return 0, 0, fmt.Errorf("list score files: %w", err)
	}
	store := filepath.Join(b.cfg.Dir, filesStoreDir)
	missing, err = b.addToStore(hashes, store, []string{b.store.filesDir()}, true)
	if err != nil {
		return 0, missing, err
	}
	if missing > 0 {
		log.Printf("backup: %d score file(s) the database names are missing from %s", missing, b.store.filesDir())
	}
	if err := writeSidecar(filepath.Join(b.cfg.Dir, sidecarName(name)), hashes); err != nil {
		return 0, missing, err
	}
	return len(hashes), missing, nil
}

// copyFilesOut brings the copy folder's store and sidecar up to date for a backup.
func (b *Backups) copyFilesOut(name string) error {
	side := filepath.Join(b.cfg.Dir, sidecarName(name))
	hashes, err := readSidecar(side)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if _, err := b.addToStore(hashes, filepath.Join(b.cfg.CopyDir, filesStoreDir), []string{filepath.Join(b.cfg.Dir, filesStoreDir), b.store.filesDir()}, false); err != nil {
		return err
	}
	return copyFileAtomic(side, filepath.Join(b.cfg.CopyDir, sidecarName(name)))
}

// sidecarHashes is a backup's file list, rebuilt from its database if the
// sidecar is missing.
func (b *Backups) sidecarHashes(dir, name string) ([]string, error) {
	side := filepath.Join(dir, sidecarName(name))
	hashes, err := readSidecar(side)
	if err == nil {
		return hashes, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	tmp := filepath.Join(dir, ".tmp-sidecar.db")
	defer removeDB(tmp)
	if _, err := gunzipTo(filepath.Join(dir, name), tmp); err != nil {
		return nil, err
	}
	if hashes, err = dbFileHashes(tmp); err != nil {
		return nil, err
	}
	if err := writeSidecar(side, hashes); err != nil {
		return nil, err
	}
	return hashes, nil
}

// pruneFiles removes sidecars of backups that are gone, then every file in
// dir's store that no remaining backup lists. If any backup's list can't be
// worked out, nothing is removed.
func (b *Backups) pruneFiles(dir string) (int, error) {
	store := filepath.Join(dir, filesStoreDir)
	ents, err := os.ReadDir(dir)
	if err != nil {
		return 0, err
	}
	backups := map[string]bool{}
	for _, e := range ents {
		if _, ok := backupTime(e.Name()); ok && e.Type().IsRegular() {
			backups[e.Name()] = true
		}
	}
	for _, e := range ents {
		if n := e.Name(); strings.HasSuffix(n, ".files") && strings.HasPrefix(n, "tabernacle-") && !backups[strings.TrimSuffix(n, ".files")+".db.gz"] {
			os.Remove(filepath.Join(dir, n))
		}
	}
	if _, err := os.Stat(store); errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	keep := map[string]bool{}
	for name := range backups {
		hashes, err := b.sidecarHashes(dir, name)
		if err != nil {
			return 0, fmt.Errorf("%s: can't tell which score files it needs, so none were removed: %w", name, err)
		}
		for _, h := range hashes {
			keep[h] = true
		}
	}
	removed := 0
	tops, err := os.ReadDir(store)
	if err != nil {
		return 0, err
	}
	for _, t := range tops {
		if !t.IsDir() || len(t.Name()) != 2 {
			continue
		}
		files, err := os.ReadDir(filepath.Join(store, t.Name()))
		if err != nil {
			continue
		}
		for _, f := range files {
			h := t.Name() + f.Name()
			if strings.HasPrefix(f.Name(), ".tmp-") || (validSHA(h) && !keep[h]) {
				if os.Remove(filepath.Join(store, t.Name(), f.Name())) == nil {
					removed++
				}
			}
		}
	}
	return removed, nil
}

// verifyFiles checks that every file a backup lists is in its store and
// matches its hash.
func (b *Backups) verifyFiles(name string) error {
	hashes, err := b.sidecarHashes(b.cfg.Dir, name)
	if err != nil {
		return fmt.Errorf("score files: %w", err)
	}
	store := filepath.Join(b.cfg.Dir, filesStoreDir)
	bad := 0
	for _, h := range hashes {
		f, err := os.Open(blobPath(store, h))
		if err != nil {
			bad++
			continue
		}
		hs := sha256.New()
		_, err = io.Copy(hs, f)
		f.Close()
		if err != nil || hex.EncodeToString(hs.Sum(nil)) != h {
			bad++
		}
	}
	if bad > 0 {
		return fmt.Errorf("%d of its %d score files are missing or damaged", bad, len(hashes))
	}
	return nil
}

// restoreFiles puts back every file the (just restored) live database
// needs that isn't in the live store, from the backup stores. It returns how
// many couldn't be found.
func (b *Backups) restoreFiles() (int, error) {
	hashes, err := queryFileHashes(b.store.db)
	if err != nil {
		return 0, err
	}
	srcs := []string{filepath.Join(b.cfg.Dir, filesStoreDir)}
	if b.cfg.CopyDir != "" {
		srcs = append(srcs, filepath.Join(b.cfg.CopyDir, filesStoreDir))
	}
	sort.Strings(hashes)
	return b.addToStore(hashes, b.store.filesDir(), srcs, true)
}
