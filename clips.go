package main

// Audio memos in the notebook: a riff or a voice memo recorded in the
// browser (MediaRecorder: WebM/Opus, or MP4/AAC on Safari), attached to a
// draft (and one of its sections) or to an idea in the inbox. The bytes are
// stored once per content in the same store as score files
// (<data dir>/files/ab/cdef…, songfiles.go), so backups include them
// (backup_files.go lists draft_clips' hashes too) and the collector removes
// a file once no song file or clip uses it.
//
// A clip is served only to its owner, or to people who may see the draft
// it's attached to (songVisible); never through a public link. Each person
// has a storage quota (TABERNACLE_AUDIO_QUOTA_MB, 4 GB by default), shown
// in the notebook and on the admin overview.

import (
	"bytes"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const maxClipBytes = 40 << 20 // about 20 minutes of Opus at 256 kb/s

// audioQuota is each person's allowance for recordings (memos, takes and
// mixdowns), in bytes. A song of 8 mono tracks of 4 minutes is 100–190 MB
// (24-bit FLAC), so 4 GB is some twenty to forty finished songs.
func audioQuota() int64 { return envMB("AUDIO_QUOTA_MB", 4096) }

func envMB(name string, def int64) int64 {
	mb, err := strconv.ParseInt(env(name, strconv.FormatInt(def, 10)), 10, 64)
	if err != nil || mb < 0 || mb > 1<<40 {
		mb = def
	}
	return mb << 20
}

type Clip struct {
	ID         int64  `json:"id"`
	SongID     *int64 `json:"song_id"`
	IdeaID     *int64 `json:"idea_id"`
	SectionID  string `json:"section_id"`
	Name       string `json:"name"`
	Mime       string `json:"mime"`
	Size       int64  `json:"size"`
	DurationMs int64  `json:"duration_ms"`
	CreatedAt  string `json:"created_at"`
	RecordedAt string `json:"recorded_at,omitempty"` // when it was played, if the device said (deviceTime)
	Owner      Person `json:"owner"`
	URL        string `json:"url"`
	Mine       bool   `json:"mine"`
}

type ClipUsage struct {
	Bytes int64 `json:"bytes"`
	Quota int64 `json:"quota"`
	Count int   `json:"count"`
}

const clipCols = `c.id, c.song_id, c.idea_id, c.section_id, c.name, c.mime, c.size, c.duration_ms, c.created_at, COALESCE(c.recorded_at, ''), c.sha256,
	o.id, o.username, o.display_name`

func scanClips(rows *sql.Rows, user int64) ([]Clip, error) {
	defer rows.Close()
	out := []Clip{}
	for rows.Next() {
		var c Clip
		var sha string
		if err := rows.Scan(&c.ID, &c.SongID, &c.IdeaID, &c.SectionID, &c.Name, &c.Mime, &c.Size, &c.DurationMs, &c.CreatedAt, &c.RecordedAt, &sha,
			&c.Owner.ID, &c.Owner.Username, &c.Owner.DisplayName); err != nil {
			return nil, err
		}
		c.URL = fmt.Sprintf("/api/clips/%d/audio?v=%s", c.ID, sha[:16])
		c.Mine = c.Owner.ID == user
		out = append(out, c)
	}
	return out, rows.Err()
}

// songClips: the recordings on a draft (the caller has checked the user may see it).
func (s *Store) songClips(user, song int64) ([]Clip, error) {
	rows, err := s.db.Query(`SELECT `+clipCols+` FROM draft_clips c JOIN users o ON o.id = c.owner_id WHERE c.song_id = ? ORDER BY c.id`, song)
	if err != nil {
		return nil, err
	}
	return scanClips(rows, user)
}

// ideaClips: the recordings in someone's inbox, by idea.
func (s *Store) ideaClips(user int64) (map[int64][]Clip, error) {
	rows, err := s.db.Query(`SELECT `+clipCols+` FROM draft_clips c JOIN users o ON o.id = c.owner_id
		WHERE c.owner_id = ? AND c.idea_id IS NOT NULL ORDER BY c.id`, user)
	if err != nil {
		return nil, err
	}
	list, err := scanClips(rows, user)
	if err != nil {
		return nil, err
	}
	out := map[int64][]Clip{}
	for _, c := range list {
		out[*c.IdeaID] = append(out[*c.IdeaID], c)
	}
	return out, nil
}

func (s *Store) clipUsage(user int64) (ClipUsage, error) { return clipUsageIn(s.db, user) }

func clipUsageIn(db interface{ QueryRow(string, ...any) *sql.Row }, user int64) (ClipUsage, error) {
	u := ClipUsage{Quota: audioQuota()}
	// The same audio used twice (a memo put on a track, a copied draft) is
	// stored once and counts once. Uploads under way have their room kept.
	err := db.QueryRow(`WITH a AS (SELECT sha256, size FROM draft_clips WHERE owner_id = @u
			UNION ALL SELECT sha256, size FROM draft_takes WHERE owner_id = @u
			UNION ALL SELECT sha256, size FROM album_covers WHERE owner_id = @u)
		SELECT (SELECT COALESCE(SUM(size), 0) FROM (SELECT MAX(size) AS size FROM a GROUP BY sha256))
			+ (SELECT COALESCE(SUM(size), 0) FROM take_uploads WHERE owner_id = @u),
			(SELECT COUNT(*) FROM a)`, sql.Named("u", user)).Scan(&u.Bytes, &u.Count)
	return u, err
}

// clipFor is a clip the user may hear, with its hash; ErrNotFound otherwise.
func (s *Store) clipFor(user, id int64) (Clip, string, error) {
	rows, err := s.db.Query(`SELECT `+clipCols+` FROM draft_clips c JOIN users o ON o.id = c.owner_id WHERE c.id = ?`, id)
	if err != nil {
		return Clip{}, "", err
	}
	list, err := scanClips(rows, user)
	if err != nil {
		return Clip{}, "", err
	}
	if len(list) == 0 {
		return Clip{}, "", ErrNotFound
	}
	c := list[0]
	if c.Owner.ID != user {
		if c.SongID == nil {
			return Clip{}, "", ErrNotFound
		}
		if _, err := s.songAccess(user, *c.SongID); err != nil {
			return Clip{}, "", ErrNotFound
		}
	}
	var sha string
	if err := s.db.QueryRow("SELECT sha256 FROM draft_clips WHERE id = ?", id).Scan(&sha); err != nil {
		return Clip{}, "", err
	}
	return c, sha, nil
}

// sniffAudio names the container of a recording from its first bytes, or
// "" for anything that isn't one we take.
func sniffAudio(b []byte) string {
	switch {
	case len(b) >= 4 && string(b[:4]) == "fLaC":
		return "audio/flac"
	case len(b) >= 4 && bytes.Equal(b[:4], []byte{0x1A, 0x45, 0xDF, 0xA3}):
		return "audio/webm"
	case len(b) >= 4 && string(b[:4]) == "OggS":
		return "audio/ogg"
	case len(b) >= 12 && string(b[4:8]) == "ftyp":
		return "audio/mp4"
	case len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WAVE":
		return "audio/wav"
	case len(b) >= 3 && string(b[:3]) == "ID3", len(b) >= 2 && b[0] == 0xFF && b[1]&0xE0 == 0xE0:
		return "audio/mpeg"
	}
	return ""
}

type ClipInput struct {
	SongID     *int64
	IdeaID     *int64
	SectionID  string
	Name       string
	DurationMs int64
	RecordedAt string // from deviceTime
}

var errQuota = userError("you're out of space for recordings: delete some, or ask an admin for more")

// AddClip stores a recording for user. On a draft: owner or editors; on an
// idea: its owner.
func (s *Store) AddClip(user int64, in ClipInput, data []byte) (Clip, error) {
	if (in.SongID == nil) == (in.IdeaID == nil) {
		return Clip{}, userError("attach the recording to a draft or an idea")
	}
	if len(data) == 0 {
		return Clip{}, userError("the recording is empty")
	}
	if len(data) > maxClipBytes {
		return Clip{}, userError(fmt.Sprintf("recordings are at most %d MB", maxClipBytes>>20))
	}
	mt := sniffAudio(data)
	if mt == "" {
		return Clip{}, userError("that isn't a recording this app can keep (WebM, Ogg, MP4/AAC, WAV, FLAC or MP3)")
	}
	if in.SectionID != "" && !sectionIDRe.MatchString(in.SectionID) {
		return Clip{}, userError("bad section")
	}
	in.Name = strings.TrimSpace(in.Name)
	if utf8.RuneCountInString(in.Name) > 80 {
		return Clip{}, userError("names are at most 80 characters")
	}
	if in.DurationMs < 0 || in.DurationMs > 6*3600*1000 {
		in.DurationMs = 0
	}
	if in.SongID != nil {
		song, err := s.GetSong(user, *in.SongID)
		if err != nil {
			return Clip{}, err
		}
		if !canEditAccess(song.Access) || !song.Written {
			return Clip{}, ErrForbidden
		}
	} else {
		var n int
		if err := s.db.QueryRow("SELECT COUNT(*) FROM draft_ideas WHERE id = ? AND owner_id = ?", *in.IdeaID, user).Scan(&n); err != nil {
			return Clip{}, err
		}
		if n == 0 {
			return Clip{}, ErrNotFound
		}
	}
	use, err := s.clipUsage(user)
	if err != nil {
		return Clip{}, err
	}
	if use.Bytes+int64(len(data)) > use.Quota {
		return Clip{}, errQuota
	}
	sha := sha256Hex(data)
	if err := putBlob(s.filesDir(), sha, data); err != nil {
		return Clip{}, err
	}
	if in.Name == "" {
		in.Name = "Recording " + clock().Local().Format("Jan 2, 15:04")
	}
	res, err := s.db.Exec(`INSERT INTO draft_clips (owner_id, song_id, idea_id, section_id, name, sha256, mime, size, duration_ms, created_at, recorded_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?)`, user, in.SongID, in.IdeaID, in.SectionID, in.Name, sha, mt, len(data), in.DurationMs, now(), nullIf(in.RecordedAt))
	if err != nil {
		return Clip{}, err
	}
	id, _ := res.LastInsertId()
	c, _, err := s.clipFor(user, id)
	return c, err
}

// clipEditable: the clip's owner, or the owner of the draft it's on.
func (s *Store) clipEditable(user, id int64) error {
	c, _, err := s.clipFor(user, id)
	if err != nil {
		return err
	}
	if c.Mine {
		return nil
	}
	if c.SongID != nil {
		if a, err := s.songAccess(user, *c.SongID); err == nil && a == AccessOwner {
			return nil
		}
	}
	return ErrForbidden
}

func (s *Store) PatchClip(user, id int64, name, section *string) (Clip, error) {
	if err := s.clipEditable(user, id); err != nil {
		return Clip{}, err
	}
	var c setter
	if name != nil {
		n := strings.TrimSpace(*name)
		if n == "" || utf8.RuneCountInString(n) > 80 {
			return Clip{}, userError("give the recording a name (up to 80 characters)")
		}
		c.add("name", n)
	}
	if section != nil {
		if *section != "" && !sectionIDRe.MatchString(*section) {
			return Clip{}, userError("bad section")
		}
		c.add("section_id", *section)
	}
	if len(c.sets) > 0 {
		if _, err := s.db.Exec("UPDATE draft_clips SET "+strings.Join(c.sets, ", ")+" WHERE id = ?", append(c.args, id)...); err != nil {
			return Clip{}, err
		}
	}
	cl, _, err := s.clipFor(user, id)
	return cl, err
}

func (s *Store) DeleteClip(user, id int64) error {
	if err := s.clipEditable(user, id); err != nil {
		return err
	}
	_, err := s.db.Exec("DELETE FROM draft_clips WHERE id = ?", id)
	return err
}

// ---- HTTP ----

func (a *API) registerClips(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/clips", a.uploadClip)
	mux.HandleFunc("GET /api/clips/usage", a.clipUsageAPI)
	mux.HandleFunc("GET /api/clips/{id}/audio", a.clipAudio)
	mux.HandleFunc("PATCH /api/clips/{id}", a.patchClip)
	mux.HandleFunc("DELETE /api/clips/{id}", a.deleteClip)
}

func optFormID(r *http.Request, name string) (*int64, error) {
	v := r.FormValue(name)
	if v == "" {
		return nil, nil
	}
	id, err := strconv.ParseInt(v, 10, 64)
	if err != nil || id <= 0 {
		return nil, userError("bad " + name)
	}
	return &id, nil
}

func (a *API) uploadClip(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxClipBytes+1<<20)
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("send the recording as a form (at most %d MB)", maxClipBytes>>20))
		return
	}
	defer r.MultipartForm.RemoveAll()
	var in ClipInput
	var err error
	if in.SongID, err = optFormID(r, "song_id"); err != nil {
		a.fail(w, err)
		return
	}
	if in.IdeaID, err = optFormID(r, "idea_id"); err != nil {
		a.fail(w, err)
		return
	}
	in.SectionID, in.Name = r.FormValue("section_id"), r.FormValue("name")
	in.DurationMs, _ = strconv.ParseInt(r.FormValue("duration_ms"), 10, 64)
	in.RecordedAt = deviceTime(r.FormValue("recorded_at"), r.FormValue("sent_at"))
	f, _, err := r.FormFile("file")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "no recording in the request")
		return
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxClipBytes+1))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "couldn't read the recording")
		return
	}
	c, err := a.store.AddClip(uid(r), in, data)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, c)
}

func (a *API) clipUsageAPI(w http.ResponseWriter, r *http.Request) {
	u, err := a.store.clipUsage(uid(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, u)
}

func (a *API) clipAudio(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	c, sha, err := a.store.clipFor(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	a.serveAudio(w, r, sha, c.Mime, c.Name)
}

// serveAudio sends a stored recording (the caller has checked who may hear it).
func (a *API) serveAudio(w http.ResponseWriter, r *http.Request, sha, mt, name string) {
	if !validSHA(sha) {
		a.fail(w, ErrNotFound)
		return
	}
	fh, err := os.Open(blobPath(a.store.filesDir(), sha))
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			log.Printf("audio: %s: %v", sha, err)
		}
		writeErr(w, http.StatusNotFound, "this recording's file is missing on the server")
		return
	}
	defer fh.Close()
	ext := map[string]string{"audio/webm": ".webm", "audio/ogg": ".ogg", "audio/mp4": ".m4a", "audio/wav": ".wav", "audio/mpeg": ".mp3", "audio/flac": ".flac"}[mt]
	disp := "inline"
	if r.URL.Query().Has("download") {
		disp = "attachment"
	}
	w.Header().Set("Content-Type", mt)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disp, map[string]string{"filename": safeFileName(name) + ext}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("ETag", `"`+sha+`"`)
	if strings.HasPrefix(sha, r.URL.Query().Get("v")) && r.URL.Query().Get("v") != "" {
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "private, no-cache")
	}
	// Ranges: Safari won't play audio without them.
	http.ServeContent(w, r, "", time.Time{}, fh)
}

func (a *API) patchClip(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in struct {
		Name      *string `json:"name"`
		SectionID *string `json:"section_id"`
	}
	if !decode(w, r, &in) {
		return
	}
	c, err := a.store.PatchClip(uid(r), id, in.Name, in.SectionID)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (a *API) deleteClip(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if err := a.store.DeleteClip(uid(r), id); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
