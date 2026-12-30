package main

// Score files: Guitar Pro 3–8, MusicXML and alphaTex songs.
//
// A file song is an ordinary songs row (so the library, artists, versions,
// sharing, bands, friends, setlists, search, home and feed all work as for
// any song) with type "Guitar Pro" / "MusicXML" / "alphaTex", format "file",
// and content a searchable summary (track names, album, transcriber,
// lyrics; see fileSongContent). Its song_files row names the original file
// by SHA-256.
//
// Storage: the bytes live once per content under <data dir>/files/ab/cdef…
// (the first two hex digits are a folder), written to a temp file, synced
// and renamed into place, never modified after. The same file in two
// libraries (or a copy, "Save a copy") is stored once. A library never holds
// the same file twice: (owner_id, sha256) is unique, and importing it again
// is a "duplicate". When the last song_files row for a hash goes (the song
// or its owner deleted), the trigger queues the hash in file_gc, and
// collectFiles removes the file, an hour after anything last wrote or reused
// it (so an import running in another process, the import-files command,
// can't lose a file it's about to point at).
//
// Bytes are only ever served through GET /api/songs/{id}/file (songVisible
// decides, like for the song itself) or a public link that covers the song,
// never by path.

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// SongFile is a file song's original file.
type SongFile struct {
	SHA256 string     `json:"sha256"`
	Format string     `json:"format"` // gp3, gp4, gp5, gpx, gp, musicxml, mxl, alphatex
	Size   int64      `json:"size"`
	Name   string     `json:"name"` // as uploaded (no folders)
	Meta   *ScoreMeta `json:"meta,omitempty"`
}

const (
	maxFilesRequest  = 64 << 20  // one upload request
	maxZipUnpacked   = 512 << 20 // everything inside one uploaded zip
	maxZipScoreFiles = 20000
	fileBatch        = 500 // songs per transaction
	ActFilesImported = "files_imported"
)

// fileGCGrace: a file is only removed this long after it was last written
// or reused (tests set it to 0).
var fileGCGrace = time.Hour

func (s *Store) filesDir() string { return filepath.Join(s.dir, "files") }

func validSHA(h string) bool {
	if len(h) != 64 {
		return false
	}
	for _, c := range h {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

// blobPath is where a file with this hash lives under dir.
func blobPath(dir, sha string) string { return filepath.Join(dir, sha[:2], sha[2:]) }

func sha256Hex(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// putBlob stores data under its hash (if it isn't there already) and marks
// it as just used, so the collector leaves it alone for a while.
func putBlob(dir, sha string, data []byte) error {
	p := blobPath(dir, sha)
	if fi, err := os.Stat(p); err == nil && fi.Size() == int64(len(data)) {
		t := time.Now()
		os.Chtimes(p, t, t)
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(p), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := syncFile(tmp); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), p)
}

// fileSongType is a file song's type, by format.
func fileSongType(format string) string {
	switch format {
	case "musicxml", "mxl":
		return "MusicXML"
	case "alphatex":
		return "alphaTex"
	}
	return "Guitar Pro"
}

// isFileSongType: one of the types above (any case).
func isFileSongType(t string) bool {
	switch strings.ToLower(strings.TrimSpace(t)) {
	case "guitar pro", "musicxml", "alphatex":
		return true
	}
	return false
}

var noteNames = []string{"C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"}

// tuningText spells a track's tuning lowest string first, like UG: "D A D G B E".
func tuningText(t []int) string {
	var out []string
	for i := len(t) - 1; i >= 0; i-- {
		out = append(out, noteNames[((t[i]%12)+12)%12])
	}
	return strings.Join(out, " ")
}

// fileSongContent is what search sees of a file song (and what its text
// shows elsewhere): its tracks, album and transcriber, then its lyrics.
func fileSongContent(m ScoreMeta) string {
	var b strings.Builder
	var names []string
	for _, t := range m.Tracks {
		if t.Name != "" {
			names = append(names, t.Name)
		}
	}
	if len(names) > 0 {
		b.WriteString("Tracks: " + strings.Join(names, " · ") + "\n")
	}
	if m.Album != "" {
		b.WriteString("Album: " + m.Album + "\n")
	}
	if m.Tabber != "" {
		b.WriteString("Transcribed by: " + m.Tabber + "\n")
	}
	if m.Lyrics != "" {
		b.WriteString("\n" + m.Lyrics + "\n")
	}
	return clip(strings.TrimRight(b.String(), "\n"), maxContent)
}

// fileSong is the song a score file makes; rel names it (folders give
// artist and title when the file's own are missing or junk).
func fileSong(m ScoreMeta, rel string) Song {
	artist, title := pickNames(m, rel)
	s := Song{Title: clip(title, 300), Artist: clip(artist, 300), Type: fileSongType(m.Format), Key: clip(m.Key, 30),
		Capo: m.Capo, Content: fileSongContent(m), Format: "file", TimeSignature: m.TimeSignature}
	for _, t := range m.Tracks {
		if !t.Percussion && len(t.Tuning) > 0 && (t.Instrument == "guitar" || t.Instrument == "bass" || t.Instrument == "ukulele") {
			s.Tuning = tuningText(t.Tuning)
			break
		}
	}
	if m.Tempo > 0 && validBPM(float64(m.Tempo)) {
		v := float64(m.Tempo)
		s.BPM, s.BPMSource = &v, "file"
	}
	if m.DurationSec > 0 {
		d := m.DurationSec
		s.DurationSec = &d
	}
	if _, ok := normTimeSig(s.TimeSignature); !ok {
		s.TimeSignature = ""
	}
	return s
}

// parsedFile is one file read and hashed, ready to store.
type parsedFile struct {
	Rel  string
	Data []byte
	SHA  string
	Meta ScoreMeta
	Err  error
}

func prepareFile(rel string, data []byte) parsedFile {
	p := parsedFile{Rel: rel, Data: data}
	if len(data) > maxScoreFile {
		p.Err = scoreErr("too large (%s, at most %s)", formatBytes(int64(len(data))), formatBytes(maxScoreFile))
		return p
	}
	p.SHA = sha256Hex(data)
	p.Meta, p.Err = ParseScore(rel, data)
	return p
}

// FileResult says what happened to one file.
type FileResult struct {
	Name   string `json:"name"`
	Status string `json:"status"` // imported, duplicate, failed
	Error  string `json:"error,omitempty"`
	SongID int64  `json:"song_id,omitempty"`
	Title  string `json:"title,omitempty"`
	Artist string `json:"artist,omitempty"`
	Type   string `json:"type,omitempty"`
}

// FileImport is a bulk import's summary.
type FileImport struct {
	ID         int64         `json:"id"`
	Source     string        `json:"source"`
	Label      string        `json:"label"`
	StartedAt  string        `json:"started_at"`
	UpdatedAt  string        `json:"updated_at"`
	Imported   int           `json:"imported"`
	Duplicates int           `json:"duplicates"`
	Failed     int           `json:"failed"`
	Finished   bool          `json:"finished"`
	Failures   []FileFailure `json:"failures,omitempty"`
}

type FileFailure struct {
	Name  string `json:"name"`
	Error string `json:"error"`
}

// StartFileImport opens a bulk import for owner. A cli import with the same
// label that never finished is picked up again (a resumed run).
func (s *Store) StartFileImport(owner int64, source, label string) (int64, error) {
	label = clip(strings.TrimSpace(label), 500)
	if source == "cli" {
		var id int64
		err := s.db.QueryRow(`SELECT id FROM file_imports WHERE owner_id = ? AND source = 'cli' AND label = ? AND finished = 0
			ORDER BY id DESC LIMIT 1`, owner, label).Scan(&id)
		if err == nil {
			return id, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return 0, err
		}
	}
	ts := now()
	res, err := s.db.Exec(`INSERT INTO file_imports (owner_id, source, label, started_at, updated_at) VALUES (?,?,?,?,?)`,
		owner, source, label, ts, ts)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// FinishFileImport marks an import done.
func (s *Store) FinishFileImport(owner, id int64) error {
	res, err := s.db.Exec("UPDATE file_imports SET finished = 1, updated_at = ? WHERE id = ? AND owner_id = ?", now(), id, owner)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// GetFileImport returns one of owner's imports with (up to 500 of) its failures.
func (s *Store) GetFileImport(owner, id int64) (FileImport, error) {
	var f FileImport
	err := s.db.QueryRow(`SELECT id, source, label, started_at, updated_at, imported, duplicates, failed, finished
		FROM file_imports WHERE id = ? AND owner_id = ?`, id, owner).
		Scan(&f.ID, &f.Source, &f.Label, &f.StartedAt, &f.UpdatedAt, &f.Imported, &f.Duplicates, &f.Failed, &f.Finished)
	if errors.Is(err, sql.ErrNoRows) {
		return f, ErrNotFound
	}
	if err != nil {
		return f, err
	}
	rows, err := s.db.Query("SELECT name, error FROM file_import_failures WHERE import_id = ? ORDER BY rowid LIMIT 500", id)
	if err != nil {
		return f, err
	}
	defer rows.Close()
	f.Failures = []FileFailure{}
	for rows.Next() {
		var x FileFailure
		if err := rows.Scan(&x.Name, &x.Error); err != nil {
			return f, err
		}
		f.Failures = append(f.Failures, x)
	}
	return f, rows.Err()
}

// ListFileImports is owner's latest imports, newest first.
func (s *Store) ListFileImports(owner int64, limit int) ([]FileImport, error) {
	rows, err := s.db.Query(`SELECT id, source, label, started_at, updated_at, imported, duplicates, failed, finished
		FROM file_imports WHERE owner_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?`, owner, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []FileImport{}
	for rows.Next() {
		var f FileImport
		if err := rows.Scan(&f.ID, &f.Source, &f.Label, &f.StartedAt, &f.UpdatedAt, &f.Imported, &f.Duplicates, &f.Failed, &f.Finished); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// StoreFiles adds parsed files to owner's library as part of import
// importID: duplicates (same content already in the library, or twice in
// this batch) are skipped, unreadable files recorded as failures, the rest
// stored and inserted in one transaction. dryRun checks without writing.
func (s *Store) StoreFiles(owner, importID int64, files []parsedFile, dryRun bool) ([]FileResult, error) {
	out := make([]FileResult, len(files))
	var shas []string
	for i, f := range files {
		out[i] = FileResult{Name: f.Rel}
		if f.Err != nil {
			out[i].Status, out[i].Error = "failed", f.Err.Error()
			continue
		}
		shas = append(shas, "'"+f.SHA+"'") // validated hex: safe to inline
	}
	have := map[string]int64{}
	if len(shas) > 0 {
		rows, err := s.db.Query("SELECT sha256, song_id FROM song_files WHERE owner_id = ? AND sha256 IN ("+strings.Join(shas, ",")+")", owner)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var h string
			var id int64
			if err := rows.Scan(&h, &id); err != nil {
				rows.Close()
				return nil, err
			}
			have[h] = id
		}
		rows.Close()
	}
	seen := map[string]bool{}
	var todo []int
	for i, f := range files {
		if f.Err != nil {
			continue
		}
		if id, ok := have[f.SHA]; ok {
			out[i].Status, out[i].SongID = "duplicate", id
			continue
		}
		if seen[f.SHA] {
			out[i].Status = "duplicate"
			continue
		}
		seen[f.SHA] = true
		song := fileSong(f.Meta, f.Rel)
		out[i].Title, out[i].Artist, out[i].Type = song.Title, song.Artist, song.Type
		if dryRun {
			out[i].Status = "imported"
			continue
		}
		if err := putBlob(s.filesDir(), f.SHA, f.Data); err != nil {
			out[i].Status, out[i].Error = "failed", "couldn't store it: "+err.Error()
			continue
		}
		todo = append(todo, i)
	}
	if dryRun {
		return out, nil
	}

	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	artists := map[string]*int64{}
	ts := now()
	imported := 0
	for _, i := range todo {
		f := files[i]
		song := fileSong(f.Meta, f.Rel)
		key := strings.ToLower(strings.Join(strings.Fields(song.Artist), " "))
		aid, ok := artists[key]
		if !ok {
			if aid, err = artistForName(tx, song.Artist); err != nil {
				return nil, err
			}
			artists[key] = aid
		}
		durSource := ""
		if song.DurationSec != nil {
			durSource = "file"
		}
		var imp *int64
		if importID > 0 {
			imp = &importID
		}
		res, err := tx.Exec(`INSERT INTO songs (owner_id, title, artist, type, song_key, capo, tuning, tuning_name, difficulty,
			content, format, source_url, artist_id, bpm, bpm_source, time_signature, duration_sec, duration_source,
			tempo_next_at, import_id, created_at, updated_at)
			VALUES (?,?,?,?,?,?,?,'','',?,'file','',?,?,?,?,?,?,'9999-12-31T00:00:00Z',?,?,?)`,
			owner, song.Title, song.Artist, song.Type, song.Key, song.Capo, song.Tuning, song.Content, aid,
			song.BPM, song.BPMSource, song.TimeSignature, song.DurationSec, durSource, imp, ts, ts)
		if err != nil {
			return nil, err
		}
		id, _ := res.LastInsertId()
		meta, _ := json.Marshal(f.Meta)
		res, err = tx.Exec(`INSERT INTO song_files (song_id, owner_id, sha256, format, size, original_name, meta, created_at)
			VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (owner_id, sha256) DO NOTHING`,
			id, owner, f.SHA, f.Meta.Format, len(f.Data), clip(path.Base(strings.ReplaceAll(f.Rel, `\`, "/")), 255), string(meta), ts)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			// Another import got there first.
			if _, err := tx.Exec("DELETE FROM songs WHERE id = ?", id); err != nil {
				return nil, err
			}
			out[i].Status = "duplicate"
			continue
		}
		out[i].Status, out[i].SongID = "imported", id
		imported++
	}
	if importID > 0 {
		dup, failed := 0, 0
		for _, r := range out {
			switch r.Status {
			case "duplicate":
				dup++
			case "failed", "":
				failed++
				if _, err := tx.Exec("INSERT INTO file_import_failures (import_id, name, error) VALUES (?,?,?)",
					importID, clip(r.Name, 1000), clip(r.Error, 500)); err != nil {
					return nil, err
				}
			}
		}
		if _, err := tx.Exec(`UPDATE file_imports SET imported = imported + ?, duplicates = duplicates + ?, failed = failed + ?,
			updated_at = ? WHERE id = ?`, imported, dup, failed, ts, importID); err != nil {
			return nil, err
		}
		if imported > 0 {
			if err := recordFilesImported(tx, owner, importID); err != nil {
				return nil, err
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	if imported > 0 {
		s.forgetRecs(owner)
	}
	return out, nil
}

// recordFilesImported keeps one feed item per import, however many files it
// brings: "imported 1,204 Guitar Pro files". Its time moves with the import.
func recordFilesImported(tx *sql.Tx, owner, importID int64) error {
	var n int
	if err := tx.QueryRow("SELECT imported FROM file_imports WHERE id = ?", importID).Scan(&n); err != nil {
		return err
	}
	meta, _ := json.Marshal(map[string]any{"import": importID, "count": n})
	res, err := tx.Exec(`UPDATE activity SET meta = ?, at = ? WHERE actor_id = ? AND kind = ? AND json_extract(meta, '$.import') = ?`,
		string(meta), now(), owner, ActFilesImported, importID)
	if err != nil {
		return err
	}
	if k, _ := res.RowsAffected(); k > 0 {
		return nil
	}
	return addActivity(tx, activityRow{actor: owner, kind: ActFilesImported, meta: map[string]any{"import": importID, "count": n}})
}

func (s *Store) songFileMeta(id int64) *ScoreMeta {
	var raw string
	if err := s.db.QueryRow("SELECT meta FROM song_files WHERE song_id = ?", id).Scan(&raw); err != nil {
		return nil
	}
	var m ScoreMeta
	if json.Unmarshal([]byte(raw), &m) != nil {
		return nil
	}
	return &m
}

// songFileRow is the file behind a song, if it has one.
func (s *Store) songFileRow(id int64) (SongFile, error) {
	var f SongFile
	err := s.db.QueryRow("SELECT sha256, format, size, original_name FROM song_files WHERE song_id = ?", id).
		Scan(&f.SHA256, &f.Format, &f.Size, &f.Name)
	if errors.Is(err, sql.ErrNoRows) {
		return f, ErrNotFound
	}
	return f, err
}

// copySongFile gives a copied song its source's file (the bytes are shared).
func copySongFile(tx *sql.Tx, owner, from, to int64) error {
	_, err := tx.Exec(`INSERT INTO song_files (song_id, owner_id, sha256, format, size, original_name, meta, created_at)
		SELECT ?, ?, sha256, format, size, original_name, meta, ? FROM song_files WHERE song_id = ?
		ON CONFLICT (owner_id, sha256) DO NOTHING`, to, owner, now(), from)
	return err
}

// ---- Collecting unused files ----

var gcMu sync.Mutex

// collectFiles removes files no song uses any more (queued in file_gc),
// once they haven't been written or reused for fileGCGrace.
func (s *Store) collectFiles() (int, error) {
	gcMu.Lock()
	defer gcMu.Unlock()
	rows, err := s.db.Query(`SELECT g.sha256 FROM file_gc g WHERE NOT EXISTS (SELECT 1 FROM song_files f WHERE f.sha256 = g.sha256)
		AND NOT EXISTS (SELECT 1 FROM draft_clips c WHERE c.sha256 = g.sha256)
		AND NOT EXISTS (SELECT 1 FROM draft_takes t WHERE t.sha256 = g.sha256) LIMIT 10000`)
	if err != nil {
		return 0, err
	}
	var shas []string
	for rows.Next() {
		var h string
		if err := rows.Scan(&h); err != nil {
			rows.Close()
			return 0, err
		}
		shas = append(shas, h)
	}
	rows.Close()
	removed := 0
	for _, h := range shas {
		if !validSHA(h) {
			s.db.Exec("DELETE FROM file_gc WHERE sha256 = ?", h)
			continue
		}
		p := blobPath(s.filesDir(), h)
		if fi, err := os.Stat(p); err == nil {
			if time.Since(fi.ModTime()) < fileGCGrace {
				continue // used lately: maybe by an import in progress
			}
			var used int
			if err := s.db.QueryRow(`SELECT (SELECT COUNT(*) FROM song_files WHERE sha256 = ?) + (SELECT COUNT(*) FROM draft_clips WHERE sha256 = ?)
				+ (SELECT COUNT(*) FROM draft_takes WHERE sha256 = ?)`, h, h, h).Scan(&used); err != nil || used > 0 {
				continue
			}
			if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
				continue
			}
			removed++
		}
		s.db.Exec(`DELETE FROM file_gc WHERE sha256 = ? AND NOT EXISTS (SELECT 1 FROM song_files f WHERE f.sha256 = ?)
			AND NOT EXISTS (SELECT 1 FROM draft_clips c WHERE c.sha256 = ?)
			AND NOT EXISTS (SELECT 1 FROM draft_takes t WHERE t.sha256 = ?)`, h, h, h, h)
	}
	// Hashes in use again since they were queued.
	s.db.Exec(`DELETE FROM file_gc WHERE EXISTS (SELECT 1 FROM song_files f WHERE f.sha256 = file_gc.sha256)
		OR EXISTS (SELECT 1 FROM draft_clips c WHERE c.sha256 = file_gc.sha256)
		OR EXISTS (SELECT 1 FROM draft_takes t WHERE t.sha256 = file_gc.sha256)`)
	return removed, nil
}

// sweepOrphanFiles removes files on disk no row knows (an import that
// stored a file and then failed), past the grace period.
func (s *Store) sweepOrphanFiles() (int, error) {
	gcMu.Lock()
	defer gcMu.Unlock()
	known := map[string]bool{}
	rows, err := s.db.Query("SELECT sha256 FROM song_files UNION SELECT sha256 FROM draft_clips UNION SELECT sha256 FROM draft_takes")
	if err != nil {
		return 0, err
	}
	for rows.Next() {
		var h string
		if err := rows.Scan(&h); err != nil {
			rows.Close()
			return 0, err
		}
		known[h] = true
	}
	rows.Close()
	// A list cut short would make files in use look like strays.
	if err := rows.Err(); err != nil {
		return 0, err
	}
	removed := 0
	dir := s.filesDir()
	tops, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	for _, t := range tops {
		if !t.IsDir() || len(t.Name()) != 2 {
			continue
		}
		ents, err := os.ReadDir(filepath.Join(dir, t.Name()))
		if err != nil {
			continue
		}
		for _, e := range ents {
			h := t.Name() + e.Name()
			p := filepath.Join(dir, t.Name(), e.Name())
			fi, err := e.Info()
			if err != nil || time.Since(fi.ModTime()) < fileGCGrace {
				continue
			}
			if strings.HasPrefix(e.Name(), ".tmp-") || (validSHA(h) && !known[h]) {
				if os.Remove(p) == nil {
					removed++
				}
			}
		}
	}
	return removed, nil
}

// StartFileGC collects unused files at startup and then every hour.
func (s *Store) StartFileGC(stop <-chan struct{}) {
	go func() {
		run := func(sweep bool) {
			if err := s.purgeTakes(); err != nil {
				log.Printf("takes: purge: %v", err)
			}
			if n, err := s.collectFiles(); err != nil {
				log.Printf("files: collect: %v", err)
			} else if n > 0 {
				log.Printf("files: removed %d unused file(s)", n)
			}
			if sweep {
				if n, err := s.sweepOrphanFiles(); err != nil {
					log.Printf("files: sweep: %v", err)
				} else if n > 0 {
					log.Printf("files: removed %d stray file(s)", n)
				}
			}
		}
		run(true)
		t := time.NewTicker(time.Hour)
		defer t.Stop()
		for i := 1; ; i++ {
			select {
			case <-stop:
				return
			case <-t.C:
				run(i%24 == 0)
			}
		}
	}()
}

// ---- HTTP ----

func (a *API) registerFiles(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/songs/{id}/file", a.songFile)
	mux.HandleFunc("GET /api/public/{token}/file", a.publicFile)
	mux.HandleFunc("GET /api/public/{token}/songs/{id}/file", a.publicSetlistFile)
	mux.HandleFunc("GET /api/files/imports", a.listFileImports)
	mux.HandleFunc("POST /api/files/imports", a.startFileImport)
	mux.HandleFunc("GET /api/files/imports/{id}", a.getFileImport)
	mux.HandleFunc("POST /api/files/imports/{id}/files", a.uploadFiles)
	mux.HandleFunc("POST /api/files/imports/{id}/finish", a.finishFileImport)
}

var scoreTypes = map[string]string{
	"gp3": "application/x-guitar-pro", "gp4": "application/x-guitar-pro", "gp5": "application/x-guitar-pro",
	"gpx": "application/x-guitar-pro", "gp": "application/x-guitar-pro",
	"musicxml": "application/vnd.recordare.musicxml+xml", "mxl": "application/vnd.recordare.musicxml",
	"alphatex": "text/plain; charset=utf-8",
}

var scoreExtOf = map[string]string{"gp3": ".gp3", "gp4": ".gp4", "gp5": ".gp5", "gpx": ".gpx", "gp": ".gp",
	"musicxml": ".musicxml", "mxl": ".mxl", "alphatex": ".alphatex"}

// serveSongFile sends a song's original file. Content-addressed, so it's
// cached for good (privately: it's someone's library) and revalidated by hash.
func (a *API) serveSongFile(w http.ResponseWriter, r *http.Request, id int64, title, artist string) {
	f, err := a.store.songFileRow(id)
	if err != nil {
		a.fail(w, err)
		return
	}
	if !validSHA(f.SHA256) {
		a.fail(w, ErrNotFound)
		return
	}
	fh, err := os.Open(blobPath(a.store.filesDir(), f.SHA256))
	if err != nil {
		log.Printf("files: song %d: its file %s is missing: %v", id, f.SHA256, err)
		writeErr(w, http.StatusNotFound, "this song's file is missing on the server")
		return
	}
	defer fh.Close()
	ct := scoreTypes[f.Format]
	if ct == "" {
		ct = "application/octet-stream"
	}
	name := f.Name
	if name == "" || !isScoreName(name) {
		name = songFileName(artist, title, "", nil) + scoreExtOf[f.Format]
	}
	disp := "inline"
	if r.URL.Query().Has("download") {
		disp = "attachment"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disp, map[string]string{"filename": safeFileName(name)}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("ETag", `"`+f.SHA256+`"`)
	if r.URL.Query().Get("v") == f.SHA256 {
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "private, no-cache")
	}
	http.ServeContent(w, r, "", time.Time{}, fh)
}

func (a *API) songFile(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	song, err := a.store.GetSong(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	a.serveSongFile(w, r, song.ID, song.Title, song.Artist)
}

func (a *API) publicFile(w http.ResponseWriter, r *http.Request) {
	songID, _, err := a.store.resolveLink(r.PathValue("token"))
	if err != nil {
		a.fail(w, err)
		return
	}
	if songID == nil {
		a.fail(w, ErrNotFound)
		return
	}
	var title, artist string
	a.store.db.QueryRow("SELECT title, artist FROM songs WHERE id = ?", *songID).Scan(&title, &artist)
	a.serveSongFile(w, r, *songID, title, artist)
}

func (a *API) publicSetlistFile(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	song, err := a.store.PublicSetlistSong(r.PathValue("token"), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	a.serveSongFile(w, r, song.ID, song.Title, song.Artist)
}

func (a *API) listFileImports(w http.ResponseWriter, r *http.Request) {
	list, err := a.store.ListFileImports(uid(r), 20)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (a *API) startFileImport(w http.ResponseWriter, r *http.Request) {
	var p struct {
		Label string `json:"label"`
	}
	json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&p)
	id, err := a.store.StartFileImport(uid(r), "web", p.Label)
	if err != nil {
		a.fail(w, err)
		return
	}
	f, err := a.store.GetFileImport(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, f)
}

func (a *API) getFileImport(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	f, err := a.store.GetFileImport(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, f)
}

func (a *API) finishFileImport(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if err := a.store.FinishFileImport(uid(r), id); err != nil {
		a.fail(w, err)
		return
	}
	f, err := a.store.GetFileImport(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, f)
}

// uploadFiles takes one or more files (multipart "file" fields; the file
// name may carry folders, which name artist and title when the file's own
// are missing) into an import. A .zip is unpacked here: every score in it,
// with its path inside the zip.
func (a *API) uploadFiles(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	user := uid(r)
	imp, err := a.store.GetFileImport(user, id)
	if err != nil {
		a.fail(w, err)
		return
	}
	if imp.Finished {
		writeErr(w, http.StatusConflict, "that import is finished; start a new one")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxFilesRequest)
	mr, err := r.MultipartReader()
	if err != nil {
		writeErr(w, http.StatusBadRequest, "send the files as multipart/form-data")
		return
	}
	var files []parsedFile
	tooBig := false
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			var mbe *http.MaxBytesError
			if errors.As(err, &mbe) {
				tooBig = true
				break
			}
			writeErr(w, http.StatusBadRequest, "upload interrupted: "+err.Error())
			return
		}
		if part.FormName() != "file" {
			part.Close()
			continue
		}
		// part.FileName() drops folders; the raw name keeps them.
		raw := part.FileName()
		if _, params, err := mime.ParseMediaType(part.Header.Get("Content-Disposition")); err == nil && params["filename"] != "" {
			raw = params["filename"]
		}
		name := cleanRelPath(raw)
		data, err := io.ReadAll(io.LimitReader(part, maxScoreFile+1))
		if err != nil {
			var mbe *http.MaxBytesError
			if errors.As(err, &mbe) {
				tooBig = true
				break
			}
			writeErr(w, http.StatusBadRequest, "upload interrupted: "+err.Error())
			return
		}
		if strings.EqualFold(path.Ext(name), ".zip") {
			if len(data) > maxScoreFile {
				// A big zip: keep reading it, up to the request limit.
				rest, err := io.ReadAll(part)
				if err != nil {
					tooBig = true
					break
				}
				data = append(data, rest...)
			}
			files = append(files, unpackZip(name, data)...)
			continue
		}
		if len(data) > maxScoreFile {
			io.Copy(io.Discard, part)
			files = append(files, parsedFile{Rel: name, Err: scoreErr("too large (at most %s)", formatBytes(maxScoreFile))})
			continue
		}
		if !isScoreName(name) {
			files = append(files, parsedFile{Rel: name, Err: scoreErr("not a Guitar Pro, MusicXML or alphaTex file")})
			continue
		}
		files = append(files, prepareFile(name, data))
	}
	if tooBig {
		writeErr(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("too much in one upload (%s at most); send fewer files at a time", formatBytes(maxFilesRequest)))
		return
	}
	var results []FileResult
	for start := 0; start < len(files); start += fileBatch {
		res, err := a.store.StoreFiles(user, id, files[start:min(start+fileBatch, len(files))], false)
		if err != nil {
			a.fail(w, err)
			return
		}
		results = append(results, res...)
	}
	if results == nil {
		results = []FileResult{}
	}
	imp, _ = a.store.GetFileImport(user, id)
	imp.Failures = nil
	writeJSON(w, http.StatusOK, map[string]any{"results": results, "import": imp})
}

// cleanRelPath makes an uploaded name a tidy relative path ("Artist/Song.gp5").
func cleanRelPath(name string) string {
	name = strings.ReplaceAll(name, `\`, "/")
	var parts []string
	for _, p := range strings.Split(name, "/") {
		p = strings.TrimSpace(p)
		if p == "" || p == "." || p == ".." {
			continue
		}
		parts = append(parts, clip(p, 255))
	}
	if len(parts) == 0 {
		return "file"
	}
	if len(parts) > 8 {
		parts = parts[len(parts)-8:]
	}
	return strings.Join(parts, "/")
}

// unpackZip reads every score in a zip (paths inside it kept, under the
// zip's own name when the zip holds loose files), refusing what would
// unpack past maxZipUnpacked.
func unpackZip(zipName string, data []byte) []parsedFile {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return []parsedFile{{Rel: zipName, Err: scoreErr("not a zip file I can read")}}
	}
	var out []parsedFile
	var budget int64 = maxZipUnpacked
	n := 0
	for _, f := range zr.File {
		if f.FileInfo().IsDir() || strings.HasPrefix(path.Base(f.Name), ".") || strings.Contains(f.Name, "__MACOSX/") {
			continue
		}
		rel := cleanRelPath(f.Name)
		if !isScoreName(rel) {
			continue
		}
		n++
		if n > maxZipScoreFiles {
			out = append(out, parsedFile{Rel: zipName, Err: scoreErr("more than %d files in one zip; the rest were skipped", maxZipScoreFiles)})
			break
		}
		if f.UncompressedSize64 > maxScoreFile {
			out = append(out, parsedFile{Rel: rel, Err: scoreErr("too large (at most %s)", formatBytes(maxScoreFile))})
			continue
		}
		if int64(f.UncompressedSize64) > budget {
			out = append(out, parsedFile{Rel: rel, Err: scoreErr("the zip unpacks to more than %s", formatBytes(maxZipUnpacked))})
			break
		}
		b, err := zipEntry(f, maxScoreFile)
		if err != nil {
			out = append(out, parsedFile{Rel: rel, Err: err})
			continue
		}
		budget -= int64(len(b))
		out = append(out, prepareFile(rel, b))
	}
	if len(out) == 0 {
		return []parsedFile{{Rel: zipName, Err: scoreErr("no Guitar Pro, MusicXML or alphaTex files in this zip")}}
	}
	return out
}
