package main

// tabernacle import-files: bulk import of score files from the server's own
// disk, for collections too big to upload (tens of thousands of files).
//
//	tabernacle import-files --user robin [--dry-run] [--workers 8] /music/tabs /more/tabs.zip
//
// It walks each folder (or zip), reads and hashes files on several workers,
// stores the bytes, and inserts songs in transactions of fileBatch. Folders
// name artists when a file's own title or artist is missing or junk
// ("Metallica/One.gp5", "Metallica - One.gp5"; see nameFromPath).
//
// Safe next to a running server: the database is in WAL mode, every batch is
// one short transaction (the server waits on it via busy_timeout), and files
// are written under their hash before the row that points at them. Running
// it again is harmless: files already in the library (same content) are
// counted as duplicates, and an unfinished run with the same paths carries
// on as the same import (one feed item, one home card). A list of files it
// couldn't read is written next to the summary.

import (
	"archive/zip"
	"bufio"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

type importJob struct {
	rel  string                 // relative path: names artist/title when the file doesn't
	read func() ([]byte, error) // the bytes
	size int64
}

type importStats struct {
	Seen, Imported, Duplicates, Failed int
	Bytes                              int64
	Elapsed                            time.Duration
	Failures                           []FileResult
}

// runImportFiles is the import-files command. It returns the exit code.
func runImportFiles(args []string, stdout, stderr io.Writer) int {
	fl := flag.NewFlagSet("import-files", flag.ContinueOnError)
	fl.SetOutput(stderr)
	user := fl.String("user", "", "username whose library the files go into (required)")
	dry := fl.Bool("dry-run", false, "read and check everything, change nothing")
	workers := fl.Int("workers", runtime.NumCPU(), "files read and parsed at once")
	dbPath := fl.String("db", legacyDBPath(env("DB", "data/tabernacle.db")), "the database (TABERNACLE_DB)")
	failPath := fl.String("failures", "", "where to write the list of files that failed (default: next to the database)")
	quiet := fl.Bool("quiet", false, "no progress lines")
	fl.Usage = func() {
		fmt.Fprintln(stderr, "usage: tabernacle import-files --user NAME [--dry-run] [--workers N] DIR-OR-ZIP...")
		fl.PrintDefaults()
	}
	if err := fl.Parse(args); err != nil {
		return 2
	}
	if *user == "" || fl.NArg() == 0 {
		fl.Usage()
		return 2
	}
	if _, err := os.Stat(*dbPath); err != nil {
		fmt.Fprintf(stderr, "no database at %s (set --db or TABERNACLE_DB): %v\n", *dbPath, err)
		return 1
	}
	store, err := OpenStore(*dbPath)
	if err != nil {
		fmt.Fprintf(stderr, "open database: %v\n", err)
		return 1
	}
	defer store.Close()
	var owner int64
	if err := store.db.QueryRow("SELECT id FROM users WHERE username = ? COLLATE NOCASE", *user).Scan(&owner); err != nil {
		fmt.Fprintf(stderr, "no user %q\n", *user)
		return 1
	}
	var progress io.Writer = stdout
	if *quiet {
		progress = io.Discard
	}
	st, err := importFiles(store, owner, fl.Args(), importOptions{DryRun: *dry, Workers: *workers, Progress: progress})
	if err != nil {
		fmt.Fprintf(stderr, "import failed: %v\n", err)
		return 1
	}
	mode := ""
	if *dry {
		mode = " (dry run: nothing was changed)"
	}
	rate := 0.0
	if st.Elapsed > 0 {
		rate = float64(st.Seen) / st.Elapsed.Seconds()
	}
	fmt.Fprintf(stdout, "%d files in %s (%.0f/s, %s)%s: %d imported, %d already in the library, %d failed\n",
		st.Seen, st.Elapsed.Round(time.Millisecond), rate, formatBytes(st.Bytes), mode, st.Imported, st.Duplicates, st.Failed)
	if len(st.Failures) > 0 {
		p := *failPath
		if p == "" {
			p = filepath.Join(filepath.Dir(*dbPath), "import-failures-"+time.Now().Format("20060102-150405")+".txt")
		}
		if err := writeFailures(p, st.Failures); err != nil {
			fmt.Fprintf(stderr, "couldn't write the failures list: %v\n", err)
			for _, f := range st.Failures[:min(20, len(st.Failures))] {
				fmt.Fprintf(stderr, "  %s: %s\n", f.Name, f.Error)
			}
		} else {
			fmt.Fprintf(stdout, "files that failed, and why: %s\n", p)
		}
	}
	return 0
}

func writeFailures(p string, list []FileResult) error {
	f, err := os.Create(p)
	if err != nil {
		return err
	}
	w := bufio.NewWriter(f)
	for _, r := range list {
		fmt.Fprintf(w, "%s\t%s\n", r.Name, r.Error)
	}
	if err := w.Flush(); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

type importOptions struct {
	DryRun   bool
	Workers  int
	Progress io.Writer
}

// collectJobs lists the score files under each source: a folder (walked;
// paths start with the folder's own name, which may be the artist) or a zip.
func collectJobs(sources []string) ([]importJob, []func() error, error) {
	var jobs []importJob
	var closers []func() error
	for _, src := range sources {
		fi, err := os.Stat(src)
		if err != nil {
			return nil, closers, err
		}
		base := filepath.Base(filepath.Clean(src))
		if !fi.IsDir() {
			if strings.EqualFold(filepath.Ext(src), ".zip") {
				zr, err := zip.OpenReader(src)
				if err != nil {
					return nil, closers, fmt.Errorf("%s: %w", src, err)
				}
				closers = append(closers, zr.Close)
				for _, f := range zr.File {
					if f.FileInfo().IsDir() || strings.Contains(f.Name, "__MACOSX/") || strings.HasPrefix(path.Base(f.Name), ".") || !isScoreName(f.Name) {
						continue
					}
					f := f
					jobs = append(jobs, importJob{rel: cleanRelPath(f.Name), size: int64(f.UncompressedSize64), read: func() ([]byte, error) {
						if f.UncompressedSize64 > maxScoreFile {
							return nil, scoreErr("too large (at most %s)", formatBytes(maxScoreFile))
						}
						return zipEntry(f, maxScoreFile)
					}})
				}
				continue
			}
			p := src
			jobs = append(jobs, importJob{rel: base, size: fi.Size(), read: func() ([]byte, error) { return readCapped(p) }})
			continue
		}
		err = filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil // unreadable folder: skip it
			}
			name := d.Name()
			if d.IsDir() {
				if strings.HasPrefix(name, ".") && p != src {
					return filepath.SkipDir
				}
				return nil
			}
			if strings.HasPrefix(name, ".") || !isScoreName(name) || !d.Type().IsRegular() {
				return nil
			}
			rel, _ := filepath.Rel(src, p)
			info, _ := d.Info()
			var size int64
			if info != nil {
				size = info.Size()
			}
			jobs = append(jobs, importJob{rel: filepath.ToSlash(filepath.Join(base, rel)), size: size,
				read: func() ([]byte, error) { return readCapped(p) }})
			return nil
		})
		if err != nil {
			return nil, closers, err
		}
	}
	// A stable order makes reruns (and their failures lists) comparable.
	sort.SliceStable(jobs, func(i, j int) bool { return jobs[i].rel < jobs[j].rel })
	return jobs, closers, nil
}

func readCapped(p string) ([]byte, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, maxScoreFile+1))
	if err != nil {
		return nil, err
	}
	if len(b) > maxScoreFile {
		return nil, scoreErr("too large (at most %s)", formatBytes(maxScoreFile))
	}
	return b, nil
}

// importFiles runs a bulk import into owner's library.
func importFiles(store *Store, owner int64, sources []string, o importOptions) (importStats, error) {
	start := time.Now()
	var st importStats
	if o.Workers < 1 {
		o.Workers = 1
	}
	if o.Progress == nil {
		o.Progress = io.Discard
	}
	jobs, closers, err := collectJobs(sources)
	for _, c := range closers {
		defer c()
	}
	if err != nil {
		return st, err
	}
	var importID int64
	if !o.DryRun {
		var abs []string
		for _, s := range sources {
			a, err := filepath.Abs(s)
			if err != nil {
				a = s
			}
			abs = append(abs, a)
		}
		if importID, err = store.StartFileImport(owner, "cli", strings.Join(abs, " ")); err != nil {
			return st, err
		}
	}
	fmt.Fprintf(o.Progress, "%d score files found\n", len(jobs))

	// Workers read, hash, parse and store the bytes; the batcher inserts rows
	// in order, fileBatch at a time.
	in := make(chan int)
	parsed := make([]parsedFile, len(jobs))
	done := make([]chan struct{}, len(jobs))
	for i := range done {
		done[i] = make(chan struct{})
	}
	var wg sync.WaitGroup
	filesDir := store.filesDir()
	for w := 0; w < o.Workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range in {
				j := jobs[i]
				data, err := j.read()
				var p parsedFile
				if err != nil {
					var bs badScore
					if !errors.As(err, &bs) {
						err = scoreErr("can't read it: %v", err)
					}
					p = parsedFile{Rel: j.rel, Err: err}
				} else {
					p = prepareFile(j.rel, data)
					if p.Err == nil && !o.DryRun {
						if err := putBlob(filesDir, p.SHA, data); err != nil {
							p.Err = scoreErr("couldn't store it: %v", err)
						}
					}
				}
				parsed[i] = p
				close(done[i])
			}
		}()
	}
	// At most this many files are read ahead of the batcher (memory).
	window := make(chan struct{}, fileBatch+4*o.Workers)
	go func() {
		for i := range jobs {
			window <- struct{}{}
			in <- i
		}
		close(in)
	}()

	last := time.Now()
	var batch []parsedFile
	flush := func() error {
		if len(batch) == 0 {
			return nil
		}
		res, err := store.StoreFiles(owner, importID, batch, o.DryRun)
		if err != nil {
			return err
		}
		for _, r := range res {
			switch r.Status {
			case "imported":
				st.Imported++
			case "duplicate":
				st.Duplicates++
			default:
				st.Failed++
				if len(st.Failures) < 100000 {
					st.Failures = append(st.Failures, r)
				}
			}
		}
		batch = batch[:0]
		return nil
	}
	var ferr error
	for i := range jobs {
		<-done[i]
		<-window
		p := parsed[i]
		parsed[i] = parsedFile{} // let the bytes go
		st.Seen++
		st.Bytes += int64(len(p.Data))
		if ferr == nil {
			batch = append(batch, p)
			if len(batch) >= fileBatch {
				ferr = flush()
			}
		}
		if time.Since(last) > 2*time.Second {
			last = time.Now()
			fmt.Fprintf(o.Progress, "  %d/%d files (%d imported, %d duplicates, %d failed)\n", st.Seen, len(jobs), st.Imported, st.Duplicates, st.Failed)
		}
	}
	wg.Wait()
	if ferr == nil {
		ferr = flush()
	}
	if ferr != nil {
		return st, ferr
	}
	if importID > 0 {
		if err := store.FinishFileImport(owner, importID); err != nil {
			return st, err
		}
	}
	st.Elapsed = time.Since(start)
	return st, nil
}
