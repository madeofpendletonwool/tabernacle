package main

// "Download my library": a zip of everything a person owns, readable by a
// person and importable by Tabernacle.
//
//	README.txt      what's what
//	manifest.json   every song's details, the person's own settings, setlists,
//	                albums and sound templates (library_albums.go)
//	songs/*.txt     each song's text exactly as stored (UG markup or plain text)
//
// "Restore from export" reads it back into the signed-in account. Songs are
// matched to ones already there by UG id, then source URL, then (for songs
// written by hand) title + artist + creation time, so importing twice changes
// nothing. A song is only overwritten when the export's copy is newer.

import (
	"archive/zip"
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const (
	libraryFormat  = "tabernacle-library"
	libraryVersion = 1
	maxLibraryZip  = 4 << 30   // upload size (spooled to disk; score files make exports big)
	maxManifest    = 32 << 20  // manifest.json, uncompressed
	maxLibraryText = 256 << 20 // all files together, uncompressed
)

type libraryManifest struct {
	Format      string          `json:"format"`
	Version     int             `json:"version"`
	ExportedAt  string          `json:"exported_at"`
	App         string          `json:"app"`
	User        libraryUser     `json:"user"`
	Songs       []libSong       `json:"songs"`
	Setlists    []libSetlist    `json:"setlists"`
	SharedSongs []libSharedSong `json:"shared_songs"`
	Artists     []libArtist     `json:"artists"`
	// Added after version 1 of the format; absent in older files.
	Albums    []libAlbum      `json:"albums,omitempty"`
	Templates []SoundTemplate `json:"templates,omitempty"`
	Sessions  []libWork       `json:"sessions,omitempty"`
	SelfNotes []libSelfNote   `json:"notes_to_self,omitempty"`
}

type libraryUser struct {
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
}

// libPrefs is one person's own settings for a song.
type libPrefs struct {
	Favorite     bool     `json:"favorite"`
	Transpose    int      `json:"transpose"`
	ScrollSpeed  int      `json:"scroll_speed"`
	MyCapo       *int     `json:"my_capo"`
	Instrument   *string  `json:"instrument"`
	Notes        string   `json:"notes"`
	LastOpenedAt *string  `json:"last_opened_at"`
	ScrollMode   string   `json:"scroll_mode,omitempty"`
	ScrollNudge  int      `json:"scroll_nudge,omitempty"`
	BarsPerLine  *float64 `json:"bars_per_line,omitempty"`
	Simplify     string   `json:"simplify,omitempty"`
	ViewMode     string   `json:"view_mode,omitempty"`
}

// libSong is one of the person's own songs. Ref names it inside this file.
type libSong struct {
	Ref        string   `json:"ref"`
	File       string   `json:"file"`
	Title      string   `json:"title"`
	Artist     string   `json:"artist"`
	ArtistRef  string   `json:"artist_ref,omitempty"`
	Type       string   `json:"type"`
	Key        string   `json:"key"`
	Capo       int      `json:"capo"`
	Tuning     string   `json:"tuning"`
	TuningName string   `json:"tuning_name"`
	Difficulty string   `json:"difficulty"`
	Rating     *float64 `json:"rating"`
	Votes      *int64   `json:"votes"`
	Format     string   `json:"format"`
	SourceURL  string   `json:"source_url"`
	UGID       *int64   `json:"ug_id"`
	UGSongID   *int64   `json:"ug_song_id"`
	Version    *int     `json:"version"`
	// Tempo (added after version 1 of the format; absent in older files).
	BPM            *float64        `json:"bpm,omitempty"`
	BPMSource      string          `json:"bpm_source,omitempty"`
	TimeSignature  string          `json:"time_signature,omitempty"`
	DurationSec    *int            `json:"duration_sec,omitempty"`
	DurationSource string          `json:"duration_source,omitempty"`
	Strummings     json.RawMessage `json:"strummings,omitempty"`
	Patterns       json.RawMessage `json:"patterns,omitempty"` // written in Tabernacle (strum.go); absent = none
	CreatedAt      string          `json:"created_at"`
	UpdatedAt      string          `json:"updated_at"`
	Prefs          *libPrefs       `json:"prefs,omitempty"`
	// A score file song (format "file"): its original file in the zip
	// (originals/…), its SHA-256 and name. Added after version 1.
	Original     string `json:"original,omitempty"`
	SHA256       string `json:"sha256,omitempty"`
	OriginalName string `json:"original_name,omitempty"`
}

// libraryOriginals reads score files out of an export, by path.
type libraryOriginals map[string]func() ([]byte, error)

// libSharedSong is someone else's song the person has settings for or keeps
// in a setlist. Only what they can already see about it, never its text.
type libSharedSong struct {
	Ref       string    `json:"ref"`
	Owner     string    `json:"owner"` // username
	Title     string    `json:"title"`
	Artist    string    `json:"artist"`
	Type      string    `json:"type"`
	UGID      *int64    `json:"ug_id"`
	SourceURL string    `json:"source_url"`
	Prefs     *libPrefs `json:"prefs,omitempty"`
}

type libSetlist struct {
	Name      string   `json:"name"`
	CreatedAt string   `json:"created_at"`
	UpdatedAt string   `json:"updated_at"`
	Songs     []string `json:"songs"` // refs, in order
	// The gig (added after version 1 of the format; absent in older files).
	GigDate string `json:"gig_date,omitempty"`
	Venue   string `json:"venue,omitempty"`
	Notes   string `json:"notes,omitempty"`
	// The set builder (added later still): Entries[i] is how Songs[i] is
	// played in the set; absent when no entry has anything set.
	Entries   []libEntry `json:"entries,omitempty"`
	TargetSec *int       `json:"target_sec,omitempty"`
}

// libEntry is a setlist entry's own settings (see setbuilder.go).
type libEntry struct {
	Transpose *int    `json:"transpose,omitempty"`
	Capo      *int    `json:"capo,omitempty"`
	Notes     string  `json:"notes,omitempty"`
	SetBreak  *string `json:"set_break,omitempty"`
}

type libArtist struct {
	Ref           string   `json:"ref"`
	Name          string   `json:"name"`
	UGArtistID    *int64   `json:"ug_artist_id"`
	UGURL         string   `json:"ug_url"`
	Links         []string `json:"links"`
	MusicBrainzID string   `json:"musicbrainz_id"`
	WikipediaURL  string   `json:"wikipedia_url"`
}

func (a *API) registerLibrary(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/library/export", a.exportLibrary)
	mux.HandleFunc("POST /api/library/import", a.importLibrary)
}

// ---- export ----

func scanPrefs(has bool, p libPrefs) *libPrefs {
	if !has {
		return nil
	}
	return &p
}

// ExportLibrary gathers the person's own songs (with text), setlists, their
// settings on songs shared with them, and the artists their songs link to.
func (s *Store) ExportLibrary(user int64) (libraryManifest, map[string]string, error) {
	m := libraryManifest{Format: libraryFormat, Version: libraryVersion, ExportedAt: now(), App: "Tabernacle " + appVersion,
		Songs: []libSong{}, Setlists: []libSetlist{}, SharedSongs: []libSharedSong{}, Artists: []libArtist{}}
	files := map[string]string{}
	u, err := s.GetUser(user)
	if err != nil {
		return m, nil, err
	}
	m.User = libraryUser{Username: u.Username, DisplayName: u.DisplayName}

	rows, err := s.db.Query(`SELECT s.id, s.ug_id, s.title, s.artist, s.type, s.song_key, s.capo, s.tuning, s.tuning_name,
		s.difficulty, s.rating, s.votes, s.content, s.format, s.source_url, s.ug_song_id, s.version, s.created_at, s.updated_at,
		s.artist_id, p.user_id IS NOT NULL, COALESCE(p.favorite, 0), COALESCE(p.transpose, 0), COALESCE(p.scroll_speed, 0),
		p.capo, p.instrument, COALESCE(p.notes, ''), p.last_opened_at,
		COALESCE(p.scroll_mode, ''), COALESCE(p.scroll_nudge, 0), p.bars_per_line,
		COALESCE(p.simplify, ''), COALESCE(p.view_mode, ''),
		s.bpm, s.bpm_source, s.time_signature, s.duration_sec, s.duration_source, s.strummings, s.patterns,
		COALESCE(sf.sha256, ''), COALESCE(sf.format, ''), COALESCE(sf.original_name, '')
		FROM songs s LEFT JOIN user_song_prefs p ON p.song_id = s.id AND p.user_id = s.owner_id
		LEFT JOIN song_files sf ON sf.song_id = s.id
		WHERE s.owner_id = ? ORDER BY s.artist COLLATE NOCASE, s.title COLLATE NOCASE, s.id`, user)
	if err != nil {
		return m, nil, err
	}
	used := map[string]bool{}
	artistIDs := map[int64]bool{}
	for rows.Next() {
		var x libSong
		var id int64
		var artistID *int64
		var content string
		var has bool
		var p libPrefs
		var strum, patterns, fileFormat string
		if err := rows.Scan(&id, &x.UGID, &x.Title, &x.Artist, &x.Type, &x.Key, &x.Capo, &x.Tuning, &x.TuningName,
			&x.Difficulty, &x.Rating, &x.Votes, &content, &x.Format, &x.SourceURL, &x.UGSongID, &x.Version, &x.CreatedAt, &x.UpdatedAt,
			&artistID, &has, &p.Favorite, &p.Transpose, &p.ScrollSpeed, &p.MyCapo, &p.Instrument, &p.Notes, &p.LastOpenedAt,
			&p.ScrollMode, &p.ScrollNudge, &p.BarsPerLine, &p.Simplify, &p.ViewMode,
			&x.BPM, &x.BPMSource, &x.TimeSignature, &x.DurationSec, &x.DurationSource, &strum, &patterns,
			&x.SHA256, &fileFormat, &x.OriginalName); err != nil {
			rows.Close()
			return m, nil, err
		}
		if strum != "" {
			x.Strummings = json.RawMessage(strum)
		}
		if patterns != "" {
			x.Patterns = json.RawMessage(patterns)
		}
		x.Ref = "s" + strconv.FormatInt(id, 10)
		x.Prefs = scanPrefs(has, p)
		if artistID != nil {
			x.ArtistRef = "a" + strconv.FormatInt(*artistID, 10)
			artistIDs[*artistID] = true
		}
		x.File = uniqueName(used, "songs/"+songFileName(x.Artist, x.Title, x.Type, x.Version), ".txt")
		files[x.File] = content
		if x.SHA256 != "" {
			x.Original = uniqueName(used, "originals/"+songFileName(x.Artist, x.Title, "", x.Version), scoreExtOf[fileFormat])
		}
		m.Songs = append(m.Songs, x)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return m, nil, err
	}

	// Someone else's songs: settings on ones the person can still see.
	shared := map[int64]*libSharedSong{}
	var sharedOrder []int64
	addShared := func(id int64, x libSharedSong) *libSharedSong {
		if p := shared[id]; p != nil {
			return p
		}
		x.Ref = "x" + strconv.FormatInt(id, 10)
		shared[id] = &x
		sharedOrder = append(sharedOrder, id)
		return &x
	}
	rows, err = s.db.Query(`SELECT s.id, o.username, s.title, s.artist, s.type, s.ug_id, s.source_url,
		p.favorite, p.transpose, p.scroll_speed, p.capo, p.instrument, p.notes, p.last_opened_at,
		p.scroll_mode, p.scroll_nudge, p.bars_per_line, p.simplify, p.view_mode
		FROM user_song_prefs p JOIN songs s ON s.id = p.song_id JOIN users o ON o.id = s.owner_id
		WHERE p.user_id = @u AND s.owner_id != @u AND `+songVisible+` ORDER BY s.id`, sql.Named("u", user))
	if err != nil {
		return m, nil, err
	}
	for rows.Next() {
		var id int64
		var x libSharedSong
		var p libPrefs
		if err := rows.Scan(&id, &x.Owner, &x.Title, &x.Artist, &x.Type, &x.UGID, &x.SourceURL,
			&p.Favorite, &p.Transpose, &p.ScrollSpeed, &p.MyCapo, &p.Instrument, &p.Notes, &p.LastOpenedAt,
			&p.ScrollMode, &p.ScrollNudge, &p.BarsPerLine, &p.Simplify, &p.ViewMode); err != nil {
			rows.Close()
			return m, nil, err
		}
		x.Prefs = &p
		addShared(id, x)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return m, nil, err
	}

	// Own setlists, with the songs shown in them.
	type setl struct {
		id int64
		libSetlist
	}
	var lists []setl
	rows, err = s.db.Query(`SELECT id, name, created_at, updated_at, COALESCE(gig_date, ''), venue, gig_notes, target_sec
		FROM setlists WHERE owner_id = ? ORDER BY name COLLATE NOCASE, id`, user)
	if err != nil {
		return m, nil, err
	}
	for rows.Next() {
		var l setl
		if err := rows.Scan(&l.id, &l.Name, &l.CreatedAt, &l.UpdatedAt, &l.GigDate, &l.Venue, &l.Notes, &l.TargetSec); err != nil {
			rows.Close()
			return m, nil, err
		}
		l.Songs = []string{}
		lists = append(lists, l)
	}
	rows.Close()
	for _, l := range lists {
		rows, err := s.db.Query(`SELECT s.id, s.owner_id, o.username, s.title, s.artist, s.type, s.ug_id, s.source_url,
			ls.transpose, ls.capo, ls.notes, ls.set_break
			FROM setlist_songs ls JOIN songs s ON s.id = ls.song_id JOIN setlists l ON l.id = ls.setlist_id
			JOIN users o ON o.id = s.owner_id
			WHERE ls.setlist_id = ? AND `+songInSetlistOK+` ORDER BY ls.position`, l.id)
		if err != nil {
			return m, nil, err
		}
		var entries []libEntry
		anySet := false
		for rows.Next() {
			var id, owner int64
			var x libSharedSong
			var e libEntry
			if err := rows.Scan(&id, &owner, &x.Owner, &x.Title, &x.Artist, &x.Type, &x.UGID, &x.SourceURL,
				&e.Transpose, &e.Capo, &e.Notes, &e.SetBreak); err != nil {
				rows.Close()
				return m, nil, err
			}
			entries = append(entries, e)
			anySet = anySet || e != (libEntry{})
			if owner == user {
				l.Songs = append(l.Songs, "s"+strconv.FormatInt(id, 10))
			} else {
				l.Songs = append(l.Songs, addShared(id, x).Ref)
			}
		}
		rows.Close()
		if anySet {
			l.Entries = entries
		}
		m.Setlists = append(m.Setlists, l.libSetlist)
	}
	ref := func(id int64) (string, error) {
		var x libSharedSong
		var owner int64
		if err := s.db.QueryRow(`SELECT s.owner_id, o.username, s.title, s.artist, s.type, s.ug_id, s.source_url
			FROM songs s JOIN users o ON o.id = s.owner_id WHERE s.id = ?`, id).
			Scan(&owner, &x.Owner, &x.Title, &x.Artist, &x.Type, &x.UGID, &x.SourceURL); err != nil {
			return "", err
		}
		if owner == user {
			return "s" + strconv.FormatInt(id, 10), nil
		}
		return addShared(id, x).Ref, nil
	}
	if err := s.exportAlbums(user, &m, ref); err != nil {
		return m, nil, err
	}
	if err := s.exportWork(user, &m, ref); err != nil {
		return m, nil, err
	}
	for _, id := range sharedOrder {
		m.SharedSongs = append(m.SharedSongs, *shared[id])
	}

	if len(artistIDs) > 0 {
		ids := make([]string, 0, len(artistIDs))
		for id := range artistIDs {
			ids = append(ids, strconv.FormatInt(id, 10))
		}
		rows, err := s.db.Query(`SELECT id, ug_artist_id, name, ug_url, links, musicbrainz_id, wikipedia_url
			FROM artists WHERE id IN (` + strings.Join(ids, ",") + `) ORDER BY name COLLATE NOCASE, id`)
		if err != nil {
			return m, nil, err
		}
		for rows.Next() {
			var a libArtist
			var id int64
			var links string
			if err := rows.Scan(&id, &a.UGArtistID, &a.Name, &a.UGURL, &links, &a.MusicBrainzID, &a.WikipediaURL); err != nil {
				rows.Close()
				return m, nil, err
			}
			a.Ref = "a" + strconv.FormatInt(id, 10)
			a.Links = []string{}
			json.Unmarshal([]byte(links), &a.Links)
			m.Artists = append(m.Artists, a)
		}
		rows.Close()
	}
	return m, files, nil
}

// songFileName is "Artist - Title (Type)", safe on any filesystem.
func songFileName(artist, title, typ string, version *int) string {
	name := strings.TrimSpace(title)
	if name == "" {
		name = "Untitled"
	}
	if a := strings.TrimSpace(artist); a != "" {
		name = a + " - " + name
	}
	if t := strings.TrimSpace(typ); t != "" {
		name += " (" + t + ")"
	}
	if version != nil && *version > 1 {
		name += fmt.Sprintf(" v%d", *version)
	}
	return safeFileName(name)
}

func safeFileName(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case strings.ContainsRune(`/\:*?"<>|`, r):
			b.WriteRune('_')
		case unicode.IsControl(r):
		default:
			b.WriteRune(r)
		}
	}
	out := strings.Join(strings.Fields(b.String()), " ")
	if r := []rune(out); len(r) > 120 {
		out = string(r[:120])
	}
	out = strings.Trim(out, " .")
	if out == "" {
		out = "Untitled"
	}
	return out
}

// uniqueName adds " (2)", " (3)"… until the name is new (case-insensitively,
// for filesystems that fold case).
func uniqueName(used map[string]bool, base, ext string) string {
	name := base + ext
	for i := 2; used[strings.ToLower(name)]; i++ {
		name = fmt.Sprintf("%s (%d)%s", base, i, ext)
	}
	used[strings.ToLower(name)] = true
	return name
}

const libraryReadme = `Your Tabernacle library
=======================

songs/          One text file per song, exactly as stored in Tabernacle.
                Chords are marked [ch]G[/ch], sections [Verse], tab blocks
                [tab]...[/tab] (Ultimate Guitar's markup). Some songs are
                plain text.
originals/      Guitar Pro, MusicXML and alphaTex songs: the original files.
covers/         The pictures on your albums.
manifest.json   Every song's details (title, artist, key, capo, tuning, where
                it came from), your own settings for it (transpose, capo,
                diagrams, scroll speed, notes, favorite), your setlists,
                albums and sound templates, your writing sessions and notes
                to yourself, and your settings on songs other people shared
                with you.

To put it back: in Tabernacle, open the account menu and choose
"Restore from export". Songs you already have aren't duplicated; a song is
only replaced when the copy in this file is newer. If you edit a song's text
file here, update its "updated_at" in manifest.json to now so the import
takes your edit.
`

func (a *API) exportLibrary(w http.ResponseWriter, r *http.Request) {
	m, files, err := a.store.ExportLibrary(uid(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	manifest, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		a.fail(w, err)
		return
	}
	stamp := clock().Format("20060102")
	name := fmt.Sprintf("tabernacle-library-%s-%s.zip", safeFileName(m.User.Username), stamp)
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	zw := zip.NewWriter(w)
	mod := clock()
	add := func(name string, data []byte, t time.Time) error {
		f, err := zw.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Deflate, Modified: t})
		if err != nil {
			return err
		}
		_, err = f.Write(data)
		return err
	}
	if err := add("README.txt", []byte(libraryReadme), mod); err != nil {
		return
	}
	if err := add("manifest.json", manifest, mod); err != nil {
		return
	}
	for _, s := range m.Songs {
		t, err := time.Parse(time.RFC3339, s.UpdatedAt)
		if err != nil {
			t = mod
		}
		if err := add(s.File, []byte(files[s.File]), t); err != nil {
			return
		}
		if s.Original != "" && validSHA(s.SHA256) {
			b, err := os.ReadFile(blobPath(a.store.filesDir(), s.SHA256))
			if err != nil {
				log.Printf("library export: %s: its file is missing: %v", s.Title, err)
				continue
			}
			if err := add(s.Original, b, t); err != nil {
				return
			}
		}
	}
	for _, x := range m.Albums {
		if x.cover == "" || !validSHA(x.cover) {
			continue
		}
		b, err := os.ReadFile(blobPath(a.store.filesDir(), x.cover))
		if err != nil {
			log.Printf("library export: %s: its cover is missing: %v", x.Title, err)
			continue
		}
		if err := add(x.Cover, b, mod); err != nil {
			return
		}
	}
	zw.Close()
}

// ---- import ----

// LibraryImportResult says what an import did.
type LibraryImportResult struct {
	SongsCreated      int      `json:"songs_created"`
	SongsUpdated      int      `json:"songs_updated"`
	SongsUnchanged    int      `json:"songs_unchanged"`
	SetlistsCreated   int      `json:"setlists_created"`
	SetlistsUpdated   int      `json:"setlists_updated"`
	SetlistsUnchanged int      `json:"setlists_unchanged"`
	SettingsApplied   int      `json:"settings_applied"` // on songs shared with you
	AlbumsCreated     int      `json:"albums_created"`
	AlbumsUpdated     int      `json:"albums_updated"`
	TemplatesAdded    int      `json:"templates_added"`
	Skipped           []string `json:"skipped"`
}

func (res *LibraryImportResult) skip(format string, args ...any) {
	if len(res.Skipped) < 100 {
		res.Skipped = append(res.Skipped, fmt.Sprintf(format, args...))
	}
}

// ErrBadLibrary: the upload isn't a library export we can read.
var ErrBadLibrary = errors.New("not a Tabernacle library export")

type badLibrary struct{ msg string }

func (e badLibrary) Error() string      { return e.msg }
func (badLibrary) Is(target error) bool { return target == ErrBadLibrary }

// readLibraryZip parses an export: the manifest and each song's text. The
// files may sit in one folder (someone unzipped and re-zipped it).
func readLibraryZip(data []byte) (libraryManifest, map[string]string, error) {
	m, files, _, err := readLibraryZipAt(bytes.NewReader(data), int64(len(data)))
	return m, files, err
}

// readLibraryZipAt is readLibraryZip over a file on disk; score files are
// read only when the import gets to them.
func readLibraryZipAt(ra io.ReaderAt, size int64) (libraryManifest, map[string]string, libraryOriginals, error) {
	var m libraryManifest
	zr, err := zip.NewReader(ra, size)
	if err != nil {
		return m, nil, nil, badLibrary{"that isn't a zip file"}
	}
	var mf *zip.File
	for _, f := range zr.File {
		if path.Base(f.Name) == "manifest.json" && (mf == nil || len(f.Name) < len(mf.Name)) {
			mf = f
		}
	}
	if mf == nil {
		return m, nil, nil, badLibrary{"there's no manifest.json in it; use a file from \"Download my library\""}
	}
	prefix := strings.TrimSuffix(mf.Name, "manifest.json")
	budget := int64(maxLibraryText)
	read := func(f *zip.File, limit int64) ([]byte, error) {
		rc, err := f.Open()
		if err != nil {
			return nil, err
		}
		defer rc.Close()
		b, err := io.ReadAll(io.LimitReader(rc, min(limit, budget)+1))
		if err != nil {
			return nil, err
		}
		if int64(len(b)) > min(limit, budget) {
			return nil, badLibrary{f.Name + " is too large"}
		}
		budget -= int64(len(b))
		return b, nil
	}
	raw, err := read(mf, maxManifest)
	if err != nil {
		return m, nil, nil, err
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return m, nil, nil, badLibrary{"manifest.json is damaged: " + err.Error()}
	}
	if m.Format != libraryFormat {
		return m, nil, nil, badLibrary{"manifest.json isn't from Tabernacle"}
	}
	if m.Version > libraryVersion {
		return m, nil, nil, badLibrary{"this export is from a newer version of Tabernacle"}
	}
	want := map[string]bool{}
	wantOrig := map[string]bool{}
	for _, s := range m.Songs {
		want[prefix+s.File] = true
		if s.Original != "" {
			wantOrig[prefix+s.Original] = true
		}
	}
	for _, a := range m.Albums {
		if a.Cover != "" {
			wantOrig[prefix+a.Cover] = true
		}
	}
	files := map[string]string{}
	originals := libraryOriginals{}
	for _, f := range zr.File {
		if wantOrig[f.Name] {
			f := f
			originals[strings.TrimPrefix(f.Name, prefix)] = func() ([]byte, error) { return zipEntry(f, maxScoreFile) }
			continue
		}
		if !want[f.Name] {
			continue
		}
		b, err := read(f, maxContent)
		if err != nil {
			return m, nil, nil, err
		}
		files[strings.TrimPrefix(f.Name, prefix)] = string(b)
	}
	return m, files, originals, nil
}

func normTime(s string) string {
	t, err := time.Parse(time.RFC3339, strings.TrimSpace(s))
	if err != nil {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

func clampInt(v, lo, hi int) int { return max(lo, min(hi, v)) }

// tidy makes an imported song safe to store, like a UG import, but allows
// empty text (hand-written songs may be blank).
func (x *libSong) tidy(content string) (Song, string) {
	content = strings.ReplaceAll(content, "\r\n", "\n")
	if len(content) > maxContent {
		return Song{}, "its text is too long"
	}
	title := clip(x.Title, 300)
	if title == "" {
		title = "Untitled"
	}
	format := "ug"
	if x.Format == "text" || (x.Format == "file" && x.Original != "") {
		format = x.Format
	}
	s := Song{Title: title, Artist: clip(x.Artist, 300), Type: clip(x.Type, 60), Key: clip(x.Key, 30),
		Capo: x.Capo, Tuning: clip(x.Tuning, 100), TuningName: clip(x.TuningName, 100), Difficulty: clip(x.Difficulty, 60),
		Rating: x.Rating, Votes: x.Votes, Content: content, Format: format, SourceURL: httpURL(x.SourceURL),
		UGID: x.UGID, UGSongID: x.UGSongID, Version: x.Version, CreatedAt: normTime(x.CreatedAt), UpdatedAt: normTime(x.UpdatedAt)}
	if s.Capo < 0 || s.Capo > 24 {
		s.Capo = 0
	}
	if s.UGID != nil && *s.UGID <= 0 {
		s.UGID = nil
	}
	if s.UGSongID != nil && *s.UGSongID <= 0 {
		s.UGSongID = nil
	}
	if s.Version != nil && (*s.Version <= 0 || *s.Version > 10000) {
		s.Version = nil
	}
	if x.BPM != nil && validBPM(*x.BPM) {
		if _, known := bpmSourceRank[x.BPMSource]; known && x.BPMSource != "" {
			v := roundBPM(*x.BPM)
			s.BPM, s.BPMSource = &v, x.BPMSource
		}
	}
	if ts, ok := normTimeSig(x.TimeSignature); ok {
		s.TimeSignature = ts
	}
	if x.DurationSec != nil && *x.DurationSec >= 1 && *x.DurationSec <= maxDurationSec {
		s.DurationSec = x.DurationSec
		s.durationSource = "manual"
		if x.DurationSource == "deezer" || x.DurationSource == "getsongbpm" {
			s.durationSource = x.DurationSource
		}
	}
	s.Strummings = tidyStrummings(x.Strummings)
	if len(x.Patterns) > 0 {
		// Unreadable patterns are dropped, not a reason to skip the song.
		var ps []StrumPattern
		if json.Unmarshal(x.Patterns, &ps) == nil && ps != nil {
			s.patternsRaw, _ = tidyPatterns(ps)
		}
	}
	ts := now()
	if s.CreatedAt == "" {
		s.CreatedAt = ts
	}
	if s.UpdatedAt == "" {
		s.UpdatedAt = s.CreatedAt
	}
	return s, ""
}

func (p *libPrefs) tidy() libPrefs {
	out := libPrefs{Favorite: p.Favorite, Transpose: clampInt(p.Transpose, -24, 24), ScrollSpeed: clampInt(p.ScrollSpeed, 0, 1000),
		Notes: clip(p.Notes, 20000)}
	if p.MyCapo != nil && *p.MyCapo >= 0 && *p.MyCapo <= 24 {
		out.MyCapo = p.MyCapo
	}
	if p.Instrument != nil && validInstrument(*p.Instrument) {
		out.Instrument = p.Instrument
	}
	if p.LastOpenedAt != nil {
		if t := normTime(*p.LastOpenedAt); t != "" {
			out.LastOpenedAt = &t
		}
	}
	switch p.ScrollMode {
	case "length", "tempo", "manual", "recording":
		out.ScrollMode = p.ScrollMode
	}
	out.ScrollNudge = clampInt(p.ScrollNudge, -50, 100)
	if p.BarsPerLine != nil && *p.BarsPerLine >= 0.25 && *p.BarsPerLine <= 16 {
		out.BarsPerLine = p.BarsPerLine
	}
	if validSimplify(p.Simplify) {
		out.Simplify = p.Simplify
	}
	if validViewMode(p.ViewMode) {
		out.ViewMode = p.ViewMode
	}
	return out
}

// setPrefs gives the person these settings for a song unless they already
// have settings for it (theirs win).
func setPrefs(tx *sql.Tx, user, song int64, p *libPrefs) (bool, error) {
	if p == nil {
		return false, nil
	}
	t := p.tidy()
	res, err := tx.Exec(`INSERT INTO user_song_prefs (user_id, song_id, favorite, transpose, scroll_speed, capo, instrument, notes, last_opened_at,
		scroll_mode, scroll_nudge, bars_per_line, simplify, view_mode)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`, user, song, t.Favorite, t.Transpose, t.ScrollSpeed, t.MyCapo, t.Instrument, t.Notes, t.LastOpenedAt,
		t.ScrollMode, t.ScrollNudge, t.BarsPerLine, t.Simplify, t.ViewMode)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// newer says export time a is after stored time b.
func newer(a, b string) bool {
	ta, err1 := time.Parse(time.RFC3339, a)
	tb, err2 := time.Parse(time.RFC3339, b)
	if err1 != nil || err2 != nil {
		return false
	}
	return ta.After(tb)
}

// ImportLibrary brings an export into user's account. All or nothing.
func (s *Store) ImportLibrary(user int64, m libraryManifest, files map[string]string) (LibraryImportResult, error) {
	return s.ImportLibraryFiles(user, m, files, nil)
}

// ImportLibraryFiles is ImportLibrary with the export's score files. A
// score file song already in the library (same file) is matched by its
// hash; the bytes are stored before the transaction (an import that fails
// leaves unused files, which the collector removes).
func (s *Store) ImportLibraryFiles(user int64, m libraryManifest, files map[string]string, originals libraryOriginals) (LibraryImportResult, error) {
	res := LibraryImportResult{Skipped: []string{}}
	artists := map[string]libArtist{}
	for _, a := range m.Artists {
		artists[a.Ref] = a
	}

	// Tidy every song first, and link UG artists (outside the transaction:
	// UpsertUGArtist has its own, and the store has one connection).
	type item struct {
		x    libSong
		song Song
		ok   bool
		file *parsedFile // a score file song's original
	}
	items := make([]item, len(m.Songs))
	ugArtist := map[int64]*int64{}
	for i, x := range m.Songs {
		content, found := files[x.File]
		if !found {
			res.skip("%s: its file %s is missing", x.Title, x.File)
			continue
		}
		song, msg := x.tidy(content)
		if msg != "" {
			res.skip("%s: %s", x.Title, msg)
			continue
		}
		var pf *parsedFile
		if song.Format == "file" {
			read := originals[x.Original]
			if read == nil {
				res.skip("%s: its file %s is missing", x.Title, x.Original)
				continue
			}
			b, err := read()
			if err != nil {
				res.skip("%s: %s: %v", x.Title, x.Original, err)
				continue
			}
			p := prepareFile(x.Original, b)
			if p.Err != nil {
				res.skip("%s: %s: %v", x.Title, x.Original, p.Err)
				continue
			}
			if x.SHA256 != "" && x.SHA256 != p.SHA {
				res.skip("%s: %s doesn't match the export's checksum", x.Title, x.Original)
				continue
			}
			if err := putBlob(s.filesDir(), p.SHA, b); err != nil {
				return res, err
			}
			p.Data = nil
			if x.OriginalName != "" {
				p.Rel = x.OriginalName
			}
			pf = &p
		}
		if a, ok := artists[x.ArtistRef]; ok && a.UGArtistID != nil && *a.UGArtistID > 0 && strings.TrimSpace(a.Name) != "" {
			id := *a.UGArtistID
			if ugArtist[id] == nil {
				var existing int64
				err := s.db.QueryRow("SELECT id FROM artists WHERE ug_artist_id = ?", id).Scan(&existing)
				if errors.Is(err, sql.ErrNoRows) {
					existing, err = s.UpsertUGArtist(UGArtist{UGArtistID: id, Name: a.Name, URL: a.UGURL, Links: a.Links})
				}
				if err != nil && !errors.Is(err, ErrBadArtist) {
					return res, err
				}
				if err == nil {
					ugArtist[id] = &existing
				}
			}
			song.ArtistID = ugArtist[id]
		}
		items[i] = item{x: x, song: song, ok: true, file: pf}
	}

	tx, err := s.db.Begin()
	if err != nil {
		return res, err
	}
	defer tx.Rollback()

	refs := map[string]int64{} // manifest ref -> song id in this account
	for _, it := range items {
		if !it.ok {
			continue
		}
		in := it.song
		var existing int64
		var updatedAt string
		var err error
		switch {
		case it.file != nil:
			err = tx.QueryRow("SELECT s.id, s.updated_at FROM song_files f JOIN songs s ON s.id = f.song_id WHERE f.owner_id = ? AND f.sha256 = ?",
				user, it.file.SHA).Scan(&existing, &updatedAt)
		case in.UGID != nil:
			err = tx.QueryRow("SELECT id, updated_at FROM songs WHERE owner_id = ? AND ug_id = ?", user, *in.UGID).Scan(&existing, &updatedAt)
		case in.SourceURL != "":
			err = tx.QueryRow("SELECT id, updated_at FROM songs WHERE owner_id = ? AND source_url = ? ORDER BY id LIMIT 1", user, in.SourceURL).Scan(&existing, &updatedAt)
		default:
			err = tx.QueryRow("SELECT id, updated_at FROM songs WHERE owner_id = ? AND ug_id IS NULL AND source_url = '' AND title = ? AND artist = ? AND created_at = ? ORDER BY id LIMIT 1",
				user, in.Title, in.Artist, in.CreatedAt).Scan(&existing, &updatedAt)
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return res, err
		}
		if in.ArtistID == nil {
			if in.ArtistID, err = artistForName(tx, in.Artist); err != nil {
				return res, err
			}
		}
		switch {
		case existing == 0:
			r, err := tx.Exec(`INSERT INTO songs (owner_id, ug_id, title, artist, type, song_key, capo, tuning, tuning_name,
				difficulty, rating, votes, content, format, source_url, artist_id, ug_song_id, version,
				bpm, bpm_source, time_signature, duration_sec, duration_source, strummings, patterns, created_at, updated_at)
				VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
				user, in.UGID, in.Title, in.Artist, in.Type, in.Key, in.Capo, in.Tuning, in.TuningName, in.Difficulty,
				in.Rating, in.Votes, in.Content, in.Format, in.SourceURL, in.ArtistID, in.UGSongID, in.Version,
				in.BPM, in.BPMSource, in.TimeSignature, in.DurationSec, in.durationSource, in.Strummings, in.patternsRaw, in.CreatedAt, in.UpdatedAt)
			if err != nil {
				return res, err
			}
			existing, _ = r.LastInsertId()
			res.SongsCreated++
			if it.file != nil {
				meta, _ := json.Marshal(it.file.Meta)
				if _, err := tx.Exec(`UPDATE songs SET tempo_next_at = '9999-12-31T00:00:00Z' WHERE id = ?`, existing); err != nil {
					return res, err
				}
				if _, err := tx.Exec(`INSERT INTO song_files (song_id, owner_id, sha256, format, size, original_name, meta, created_at)
					VALUES (?,?,?,?,?,?,?,?)`, existing, user, it.file.SHA, it.file.Meta.Format, fileSize(blobPath(s.filesDir(), it.file.SHA)),
					clip(path.Base(it.file.Rel), 255), string(meta), now()); err != nil {
					return res, err
				}
			}
		case newer(in.UpdatedAt, updatedAt):
			if _, err := tx.Exec(`UPDATE songs SET ug_id=?, title=?, artist=?, type=?, song_key=?, capo=?, tuning=?,
				tuning_name=?, difficulty=?, rating=?, votes=?, content=?, format=?, source_url=?, artist_id=?,
				ug_song_id=COALESCE(?, ug_song_id), version=COALESCE(?, version),
				bpm=COALESCE(?, bpm), bpm_source=CASE WHEN ? IS NOT NULL THEN ? ELSE bpm_source END,
				time_signature=CASE WHEN ? != '' THEN ? ELSE time_signature END,
				duration_sec=COALESCE(?, duration_sec), duration_source=CASE WHEN ? IS NOT NULL THEN ? ELSE duration_source END,
				strummings=CASE WHEN ? != '' THEN ? ELSE strummings END,
				patterns=CASE WHEN ? != '' THEN ? ELSE patterns END, updated_at=? WHERE id=?`,
				in.UGID, in.Title, in.Artist, in.Type, in.Key, in.Capo, in.Tuning, in.TuningName, in.Difficulty,
				in.Rating, in.Votes, in.Content, in.Format, in.SourceURL, in.ArtistID, in.UGSongID, in.Version,
				in.BPM, in.BPM, in.BPMSource, in.TimeSignature, in.TimeSignature,
				in.DurationSec, in.DurationSec, in.durationSource, in.Strummings, in.Strummings,
				in.patternsRaw, in.patternsRaw, in.UpdatedAt, existing); err != nil {
				return res, err
			}
			res.SongsUpdated++
		default:
			res.SongsUnchanged++
		}
		refs[it.x.Ref] = existing
		if _, err := setPrefs(tx, user, existing, it.x.Prefs); err != nil {
			return res, err
		}
		if in.UGID != nil {
			if _, err := tx.Exec("DELETE FROM import_failures WHERE owner_id = ? AND ug_id = ?", user, *in.UGID); err != nil {
				return res, err
			}
		}
	}

	// Other people's songs: found again only if the person can see them.
	shared := map[string]int64{}
	for _, x := range m.SharedSongs {
		args := []any{sql.Named("u", user), sql.Named("owner", x.Owner)}
		var where string
		switch {
		case x.UGID != nil:
			where = "s.ug_id = @k"
			args = append(args, sql.Named("k", *x.UGID))
		case x.SourceURL != "":
			where = "s.source_url = @k"
			args = append(args, sql.Named("k", x.SourceURL))
		default:
			where = "s.title = @title AND s.artist = @artist"
			args = append(args, sql.Named("title", x.Title), sql.Named("artist", x.Artist))
		}
		var id int64
		err := tx.QueryRow(`SELECT s.id FROM songs s JOIN users o ON o.id = s.owner_id
			WHERE o.username = @owner AND s.owner_id != @u AND `+where+` AND `+songVisible+` ORDER BY s.id LIMIT 1`,
			args...).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			if x.Prefs != nil {
				res.skip("Your settings for %s (from %s): that song isn't shared with you here", x.Title, x.Owner)
			}
			continue
		}
		if err != nil {
			return res, err
		}
		shared[x.Ref] = id
		applied, err := setPrefs(tx, user, id, x.Prefs)
		if err != nil {
			return res, err
		}
		if applied {
			res.SettingsApplied++
		}
	}

	for _, l := range m.Setlists {
		name := clip(l.Name, 300)
		if name == "" {
			continue
		}
		created, updated := normTime(l.CreatedAt), normTime(l.UpdatedAt)
		if created == "" {
			created = now()
		}
		if updated == "" {
			updated = created
		}
		// A gig date that doesn't make sense is dropped, not the setlist.
		var gig *string
		if d, err := cleanGigDate(l.GigDate); err == nil && d != "" {
			gig = &d
		}
		venue, notes := clip(strings.TrimSpace(l.Venue), 200), clip(strings.TrimSpace(l.Notes), 4000)
		var target *int
		if l.TargetSec != nil && *l.TargetSec > 0 && *l.TargetSec <= 24*3600 {
			target = l.TargetSec
		}
		var id int64
		var storedUpdated string
		err := tx.QueryRow("SELECT id, updated_at FROM setlists WHERE owner_id = ? AND name = ? AND created_at = ? ORDER BY id LIMIT 1",
			user, name, created).Scan(&id, &storedUpdated)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return res, err
		}
		switch {
		case id == 0:
			r, err := tx.Exec("INSERT INTO setlists (owner_id, name, created_at, updated_at, gig_date, venue, gig_notes, target_sec) VALUES (?,?,?,?,?,?,?,?)",
				user, name, created, updated, gig, venue, notes, target)
			if err != nil {
				return res, err
			}
			id, _ = r.LastInsertId()
			res.SetlistsCreated++
		case newer(updated, storedUpdated):
			if _, err := tx.Exec("UPDATE setlists SET updated_at = ?, gig_date = ?, venue = ?, gig_notes = ?, target_sec = ? WHERE id = ?",
				updated, gig, venue, notes, target, id); err != nil {
				return res, err
			}
			if _, err := tx.Exec("DELETE FROM setlist_songs WHERE setlist_id = ?", id); err != nil {
				return res, err
			}
			res.SetlistsUpdated++
		default:
			res.SetlistsUnchanged++
			continue
		}
		pos := 0
		for i, ref := range l.Songs {
			sid, own := refs[ref]
			if !own {
				sid = shared[ref]
			}
			if sid != 0 && !own {
				// Someone else's song only shows in a setlist they can edit.
				var ok int
				if err := tx.QueryRow(`SELECT COUNT(*) FROM songs s, setlists l WHERE s.id = ? AND l.id = ? AND `+songInSetlistOK, sid, id).Scan(&ok); err != nil {
					return res, err
				}
				if ok == 0 {
					sid = 0
				}
			}
			if sid == 0 {
				res.skip("Setlist %s: a song that isn't in your library", name)
				continue
			}
			e := EntryInput{SongID: sid}
			if i < len(l.Entries) {
				x := l.Entries[i]
				e.Transpose, e.Capo, e.Notes, e.SetBreak = x.Transpose, x.Capo, x.Notes, x.SetBreak
				// Settings that don't make sense are dropped, not the song.
				if e.Transpose != nil && (*e.Transpose < -11 || *e.Transpose > 11) {
					e.Transpose = nil
				}
				if e.Capo != nil && (*e.Capo < 0 || *e.Capo > 12) {
					e.Capo = nil
				}
				e.Notes = clip(strings.TrimSpace(e.Notes), maxEntryNotes)
				if e.SetBreak != nil {
					b := clip(strings.TrimSpace(*e.SetBreak), maxSetLabel)
					e.SetBreak = &b
				}
			}
			if err := insertEntry(tx, id, pos, e); err != nil {
				return res, err
			}
			pos++
		}
	}
	find := func(ref string) int64 {
		if id, ok := refs[ref]; ok {
			return id
		}
		return shared[ref]
	}
	if err := s.importAlbums(tx, user, &m, &res, originals, find); err != nil {
		return res, err
	}
	if err := s.importWork(tx, user, &m, &res, find); err != nil {
		return res, err
	}
	return res, tx.Commit()
}

func (a *API) importLibrary(w http.ResponseWriter, r *http.Request) {
	// Spooled to disk: with score files an export can be gigabytes.
	r.Body = http.MaxBytesReader(w, r.Body, maxLibraryZip)
	tmp, err := os.CreateTemp(a.store.dir, ".tmp-library-*.zip")
	if err != nil {
		a.fail(w, err)
		return
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	size, err := io.Copy(tmp, r.Body)
	if err != nil {
		writeErr(w, http.StatusRequestEntityTooLarge, "that file is too large ("+formatBytes(maxLibraryZip)+" at most) or the upload was cut off")
		return
	}
	m, files, originals, err := readLibraryZipAt(tmp, size)
	if err != nil {
		if errors.Is(err, ErrBadLibrary) {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeErr(w, http.StatusBadRequest, "can't read that file: "+err.Error())
		return
	}
	res, err := a.store.ImportLibraryFiles(uid(r), m, files, originals)
	if err != nil {
		a.fail(w, err)
		return
	}
	a.enricher.Kick()
	a.tempo.Kick()
	a.media.Kick()
	sort.Strings(res.Skipped)
	writeJSON(w, http.StatusOK, res)
}
