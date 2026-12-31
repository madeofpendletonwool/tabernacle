package main

// Takes: recordings on a draft's audio tracks (tracks.go), and the mixdown
// attached to a draft. The audio is losslessly compressed in the browser
// (24-bit FLAC, web/src/lib/write/studio/flac.ts) and stored by hash in the
// same store as score files and memos, so backups include it and the
// collector removes it once nothing uses it.
//
// Uploads are resumable: POST …/takes says what's coming (and gets how much
// the server already has), PUT /api/takes/uploads/{id}?offset= appends a
// chunk of at most takeChunkMax, and the last one checks the whole file's
// hash and what's in it before the take exists. A dropped connection, a
// closed laptop or a restarted server continues where it was.
//
// Who: like memos, a take is heard by anyone who can see the draft (those
// who only see it through a library or setlist hear what the song plays, no
// more), added by its owner and editors, and deleted by whoever recorded it
// or the draft's owner. Editors can change what the timeline plays but not
// remove audio. People who may suggest send takes as parts (collab.go).
// Deleting puts a take in the trash (it still counts toward the quota);
// it's purged after takeTrashKeep, or at once when asked again. Saving a
// structure that uses a trashed take (an undo, an earlier version) takes it
// out of the trash.

import (
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	maxDraftTakes = 512
	maxTakeChunk  = 8 << 20
	maxTakePeaks  = 120_000 // bytes: 50 a second for 40 minutes
	maxTakeRec    = 16 << 10
)

var (
	// How long a deleted take can still be got back.
	takeTrashKeep = 14 * 24 * time.Hour
	// An upload nobody continued for this long is dropped (the device that
	// recorded it still has it, and starts again).
	takeUploadKeep = 14 * 24 * time.Hour
	// One change to uploads, or to who has room for one, at a time.
	takeMu sync.Mutex
)

// maxTakeBytes is the most one take can be: a 4-minute stereo take is about
// 40 MB, twenty minutes about 200.
func maxTakeBytes() int64 { return envMB("TAKE_MAX_MB", 256) }

func (s *Store) uploadsDir() string { return filepath.Join(s.dir, "uploads") }
func (s *Store) uploadPath(id int64) string {
	return filepath.Join(s.uploadsDir(), strconv.FormatInt(id, 10)+".part")
}

// Take is one recording.
type Take struct {
	ID         int64   `json:"id"`
	UID        string  `json:"uid"`
	Kind       string  `json:"kind"`
	Name       string  `json:"name"`
	Mime       string  `json:"mime"`
	Size       int64   `json:"size"`
	DurationMs int64   `json:"duration_ms"`
	SampleRate int     `json:"sample_rate"`
	Channels   int     `json:"channels"`
	Bits       int     `json:"bits"`
	Rec        TakeRec `json:"rec"`
	CreatedAt  string  `json:"created_at"`
	// RecordedAt is when it was played, by the device's clock (deviceTime);
	// "" for takes from before devices said.
	RecordedAt string  `json:"recorded_at,omitempty"`
	DeletedAt  string  `json:"deleted_at,omitempty"`
	By         *Person `json:"by"` // who recorded it (nil: their account is gone)
	URL        string  `json:"url"`
	HasPeaks   bool    `json:"has_peaks"`
	CanDelete  bool    `json:"can_delete"`
	// Print: a code for what a mixdown was made from (mixprint.go).
	Print string `json:"print,omitempty"`
}

// TakeRec: where and how a take was recorded. Track, Item, Bar, Tick, Ms:
// what At (seconds into the audio) was lined up with, for Dur seconds; Loop:
// seconds a pass, for a loop recording (each pass follows the one before).
// Tempo: [seconds into the audio, BPM] wherever the tempo was new, so a
// region can tell it was recorded at another tempo than it plays at.
type TakeRec struct {
	Track     string       `json:"track,omitempty"`
	Item      string       `json:"item,omitempty"`
	Bar       int          `json:"bar,omitempty"`
	Tick      int          `json:"tick,omitempty"`
	Ms        float64      `json:"ms,omitempty"`
	At        float64      `json:"at,omitempty"`
	Dur       float64      `json:"dur,omitempty"`
	Loop      float64      `json:"loop,omitempty"`
	LatencyMs float64      `json:"latency_ms,omitempty"`
	Latency   string       `json:"latency,omitempty"` // measured, reported, manual
	Tempo     [][2]float64 `json:"tempo,omitempty"`
}

func (r *TakeRec) check() error {
	bad := userError("bad recording details")
	for _, id := range []string{r.Track, r.Item} {
		if id != "" && !sectionIDRe.MatchString(id) {
			return bad
		}
	}
	if r.Bar < 0 || r.Bar > maxPlayedBars || r.Tick < 0 || r.Tick >= maxBarSlots*riffTPC || !within(r.Ms, -1000, 1000) ||
		!within(r.At, -maxRegionSec, maxRegionSec) || !within(r.Dur, 0, maxRegionSec) || !within(r.Loop, 0, maxRegionSec) ||
		!within(r.LatencyMs, -1000, 2000) || len(r.Tempo) > 512 {
		return bad
	}
	if r.Latency != "" && r.Latency != "measured" && r.Latency != "reported" && r.Latency != "manual" {
		return bad
	}
	for _, t := range r.Tempo {
		if !within(t[0], -maxRegionSec, maxRegionSec) || !within(t[1], 10, 500) {
			return bad
		}
	}
	return nil
}

// TakeInput is what a device says about a take it's about to send.
type TakeInput struct {
	UID    string  `json:"uid"`
	Kind   string  `json:"kind"`
	Name   string  `json:"name"`
	Size   int64   `json:"size"`
	SHA256 string  `json:"sha256"`
	Rec    TakeRec `json:"rec"`
	Peaks  []byte  `json:"peaks"`
	// For formats the server doesn't look into (MP3, Opus…).
	DurationMs int64 `json:"duration_ms"`
	// When it was recorded, and the device's own clock as it sends this
	// (deviceTime makes one honest time of the two).
	RecordedAt string `json:"recorded_at"`
	SentAt     string `json:"sent_at"`
	// Print: a mixdown's code for what it was made from ("": it doesn't say).
	Print string `json:"print,omitempty"`
	// Part: it's a suggestion for the song, not a take on its tracks. The
	// suggestion is made when the last byte is here.
	Part *PartInput `json:"part,omitempty"`
}

func (in *TakeInput) clean() error {
	if !takeUIDRe.MatchString(in.UID) {
		return userError("bad take id")
	}
	if in.Kind == "" {
		in.Kind = "take"
	}
	if in.Kind != "take" && in.Kind != "mix" {
		return userError("bad kind of take")
	}
	in.Name = strings.Join(strings.Fields(in.Name), " ")
	if utf8.RuneCountInString(in.Name) > 80 {
		return userError("names are at most 80 characters")
	}
	if !validSHA(in.SHA256) {
		return userError("the take needs its SHA-256")
	}
	if in.Size <= 0 {
		return userError("the recording is empty")
	}
	if m := maxTakeBytes(); in.Size > m {
		return errTooBig{fmt.Sprintf("a take is at most %d MB", m>>20)}
	}
	if len(in.Peaks) > maxTakePeaks {
		in.Peaks = nil
	}
	if in.DurationMs < 0 || in.DurationMs > maxRegionSec*1000 {
		in.DurationMs = 0
	}
	if in.Print != "" && (in.Kind != "mix" || !mixPrintRe.MatchString(in.Print)) {
		return userError("bad mixdown details")
	}
	in.RecordedAt, in.SentAt = deviceTime(in.RecordedAt, in.SentAt), ""
	if in.Part != nil {
		if in.Kind != "take" {
			return userError("a suggested part is a take")
		}
		if err := in.Part.clean(in.UID); err != nil {
			return err
		}
	}
	return in.Rec.check()
}

// deviceTime: when something was recorded, as a device says it, by the
// server's clock. `sent` is what the device's clock showed as it sent this:
// when that's well off, so is the recording's time, by as much. Never in the
// future, and "" (not known: when it arrived stands in for it) for no time at
// all or a clock that was never set. A recording is never refused over it.
func deviceTime(at, sent string) string {
	t, err := time.Parse(time.RFC3339, at)
	if err != nil {
		return ""
	}
	n := clock()
	if s, err := time.Parse(time.RFC3339, sent); err == nil {
		if off := n.Sub(s); off.Abs() > clockSkew {
			t = t.Add(off)
		}
	}
	if t.After(n) {
		t = n
	}
	if t.Year() < 2020 {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

// clockSkew: a device's clock may be this far off (or the sending this slow) before it's corrected.
const clockSkew = 10 * time.Minute

// errTooBig: there's no room (quota, or one take's limit): sending it again
// won't help until something changes. HTTP 413.
type errTooBig struct{ msg string }

func (e errTooBig) Error() string { return e.msg }

// errOffset: a chunk that doesn't continue what's here. HTTP 409 with where to go on from.
type errOffset struct{ at int64 }

func (e errOffset) Error() string { return "that isn't where the upload is" }

const takeCols = `t.id, t.uid, t.kind, t.name, t.mime, t.size, t.duration_ms, t.sample_rate, t.channels, t.bits, t.rec, t.created_at, COALESCE(t.recorded_at, ''),
	COALESCE(t.deleted_at, ''), t.print, t.sha256, t.peaks IS NOT NULL, t.owner_id, b.id, b.username, b.display_name, s.owner_id
	FROM draft_takes t JOIN songs s ON s.id = t.song_id LEFT JOIN users b ON b.id = t.by_id`

type takeRow struct {
	Take
	sha    string
	songID int64
}

func scanTakes(rows *sql.Rows, user int64) ([]takeRow, error) {
	defer rows.Close()
	out := []takeRow{}
	for rows.Next() {
		var t takeRow
		var rec string
		var owner, by *int64
		var bu, bd *string
		var songOwner int64
		if err := rows.Scan(&t.ID, &t.UID, &t.Kind, &t.Name, &t.Mime, &t.Size, &t.DurationMs, &t.SampleRate, &t.Channels, &t.Bits, &rec, &t.CreatedAt, &t.RecordedAt,
			&t.DeletedAt, &t.Print, &t.sha, &t.HasPeaks, &owner, &by, &bu, &bd, &songOwner); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(rec), &t.Rec); err != nil {
			t.Rec = TakeRec{}
		}
		if by != nil {
			t.By = &Person{ID: *by, Username: *bu, DisplayName: *bd}
		}
		t.CanDelete = songOwner == user || (owner != nil && *owner == user) || (by != nil && *by == user)
		t.URL = takeURL(t.ID, t.sha)
		out = append(out, t)
	}
	return out, rows.Err()
}

// songTakes: a draft's takes (the trashed ones only for people who may get
// them back), and its mixdown. The caller has checked the user may see it.
func (s *Store) songTakes(user, song int64) ([]Take, *Take, error) {
	hidden, err := s.hiddenTakes(user, song)
	if err != nil {
		return nil, nil, err
	}
	rows, err := s.db.Query("SELECT "+takeCols+" WHERE t.song_id = ? ORDER BY t.id", song)
	if err != nil {
		return nil, nil, err
	}
	list, err := scanTakes(rows, user)
	if err != nil {
		return nil, nil, err
	}
	out := []Take{}
	var mix *Take
	for i := range list {
		t := list[i].Take
		switch {
		case t.Kind == "mix":
			mix = &t
		case hidden(t.UID):
		case t.DeletedAt == "" || t.CanDelete:
			out = append(out, t)
		}
	}
	return out, mix, nil
}

func (s *Store) songMix(user, song int64) (*Take, error) {
	rows, err := s.db.Query("SELECT "+takeCols+" WHERE t.song_id = ? AND t.kind = 'mix' ORDER BY t.id DESC LIMIT 1", song)
	if err != nil {
		return nil, err
	}
	list, err := scanTakes(rows, user)
	if err != nil || len(list) == 0 {
		return nil, err
	}
	return &list[0].Take, nil
}

// takeFor is a take the user may hear; ErrNotFound otherwise.
func (s *Store) takeFor(user, id int64) (takeRow, error) {
	var song int64
	if err := s.db.QueryRow("SELECT song_id FROM draft_takes WHERE id = ?", id).Scan(&song); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			err = ErrNotFound
		}
		return takeRow{}, err
	}
	if _, err := s.songAccess(user, song); err != nil {
		return takeRow{}, ErrNotFound
	}
	rows, err := s.db.Query("SELECT "+takeCols+" WHERE t.id = ?", id)
	if err != nil {
		return takeRow{}, err
	}
	list, err := scanTakes(rows, user)
	if err != nil {
		return takeRow{}, err
	}
	if len(list) == 0 || (list[0].DeletedAt != "" && !list[0].CanDelete) {
		return takeRow{}, ErrNotFound
	}
	list[0].songID = song
	if list[0].Kind == "take" {
		if _, err := s.collabAccess(user, song); errors.Is(err, ErrNotFound) {
			if used, err := s.takeInUse(song, list[0].UID); err != nil || !used {
				return takeRow{}, ErrNotFound
			}
		} else if err != nil {
			return takeRow{}, err
		}
	}
	return list[0], nil
}

// hiddenTakes says which takes aren't on the draft's own list: suggested
// parts (they're with the suggestions until they're in the song), and, for
// people the draft isn't shared with directly, all it doesn't play.
func (s *Store) hiddenTakes(user, song int64) (func(uid string) bool, error) {
	r, err := s.draftRowOf(s.db, song)
	if err != nil {
		return nil, err
	}
	st, err := readStoredStructure(r.structure)
	if err != nil {
		return nil, err
	}
	refs := st.takeRefs()
	switch _, err := s.collabAccess(user, song); {
	case errors.Is(err, ErrNotFound):
		return func(uid string) bool { return !refs[uid] }, nil
	case err != nil:
		return nil, err
	}
	rows, err := s.db.Query("SELECT take_uid FROM draft_parts WHERE song_id = ? AND status != 'added'", song)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	parts := map[string]bool{}
	for rows.Next() {
		var u string
		if err := rows.Scan(&u); err != nil {
			return nil, err
		}
		parts[u] = true
	}
	return func(uid string) bool { return parts[uid] && !refs[uid] }, rows.Err()
}

// canRecordOn: owner or editors of a song with a notebook side; for a
// suggested part, whoever may suggest.
func (s *Store) canRecordOn(user, songID int64, part bool) error {
	song, err := s.GetSong(user, songID)
	if err != nil {
		return err
	}
	if !song.Written || !(canEditAccess(song.Access) || part && song.Access == AccessSuggest) {
		return ErrForbidden
	}
	return nil
}

// TakeUpload is where an upload is: Take once it's all here.
type TakeUpload struct {
	ID     int64 `json:"id,omitempty"`
	Offset int64 `json:"offset"`
	Take   *Take `json:"take,omitempty"`
}

// BeginTake starts (or picks up again) sending a take. Safe to repeat.
func (s *Store) BeginTake(user, songID int64, in TakeInput) (TakeUpload, error) {
	if err := in.clean(); err != nil {
		return TakeUpload{}, err
	}
	if err := s.canRecordOn(user, songID, in.Part != nil); err != nil {
		return TakeUpload{}, err
	}
	takeMu.Lock()
	defer takeMu.Unlock()
	// Already here (the answer to the last chunk got lost)?
	var id int64
	var sha string
	switch err := s.db.QueryRow("SELECT id, sha256 FROM draft_takes WHERE song_id = ? AND uid = ?", songID, in.UID).Scan(&id, &sha); {
	case err == nil:
		if sha != in.SHA256 {
			return TakeUpload{}, userError("another take has that id")
		}
		t, err := s.takeFor(user, id)
		return TakeUpload{Offset: in.Size, Take: &t.Take}, err
	case !errors.Is(err, sql.ErrNoRows):
		return TakeUpload{}, err
	}
	meta, _ := json.Marshal(in)
	var owner, size int64
	switch err := s.db.QueryRow("SELECT id, owner_id, sha256, size FROM take_uploads WHERE song_id = ? AND uid = ?", songID, in.UID).Scan(&id, &owner, &sha, &size); {
	case err == nil && owner != user:
		return TakeUpload{}, userError("another take has that id")
	case err == nil && sha == in.SHA256 && size == in.Size:
		_, err := s.db.Exec("UPDATE take_uploads SET meta = ?, updated_at = ? WHERE id = ?", string(meta), now(), id)
		return TakeUpload{ID: id, Offset: min(fileSize(s.uploadPath(id)), size)}, err
	case err == nil:
		// The same take, encoded again: start over.
		if err := s.dropUpload(id); err != nil {
			return TakeUpload{}, err
		}
	case !errors.Is(err, sql.ErrNoRows):
		return TakeUpload{}, err
	}
	var n int
	if err := s.db.QueryRow("SELECT (SELECT COUNT(*) FROM draft_takes WHERE song_id = ?) + (SELECT COUNT(*) FROM take_uploads WHERE song_id = ?)", songID, songID).Scan(&n); err != nil {
		return TakeUpload{}, err
	}
	if n >= maxDraftTakes {
		return TakeUpload{}, errTooBig{fmt.Sprintf("a song keeps at most %d takes: delete some you don't need", maxDraftTakes)}
	}
	if in.Part != nil {
		if err := s.roomForPart(user, songID); err != nil {
			return TakeUpload{}, err
		}
	}
	use, err := s.clipUsage(user)
	if err != nil {
		return TakeUpload{}, err
	}
	if use.Bytes+in.Size > use.Quota {
		return TakeUpload{}, errTooBig{errQuota.Error()}
	}
	res, err := s.db.Exec(`INSERT INTO take_uploads (uid, song_id, owner_id, sha256, size, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
		in.UID, songID, user, in.SHA256, in.Size, string(meta), now(), now())
	if err != nil {
		return TakeUpload{}, err
	}
	id, _ = res.LastInsertId()
	os.Remove(s.uploadPath(id)) // a leftover of a restored database's
	return TakeUpload{ID: id}, nil
}

func (s *Store) dropUpload(id int64) error {
	if _, err := s.db.Exec("DELETE FROM take_uploads WHERE id = ?", id); err != nil {
		return err
	}
	os.Remove(s.uploadPath(id))
	return nil
}

// AppendTake adds a chunk at offset; the last one makes the take.
func (s *Store) AppendTake(user, id, offset int64, chunk []byte) (TakeUpload, error) {
	takeMu.Lock()
	defer takeMu.Unlock()
	var songID, owner, size int64
	var sha, meta string
	err := s.db.QueryRow("SELECT song_id, owner_id, size, sha256, meta FROM take_uploads WHERE id = ?", id).Scan(&songID, &owner, &size, &sha, &meta)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && owner != user) {
		return TakeUpload{}, ErrNotFound
	}
	if err != nil {
		return TakeUpload{}, err
	}
	var in TakeInput
	if err := json.Unmarshal([]byte(meta), &in); err != nil {
		return TakeUpload{}, err
	}
	if err := s.canRecordOn(user, songID, in.Part != nil); err != nil {
		return TakeUpload{}, err // unshared meanwhile
	}
	p := s.uploadPath(id)
	have := fileSize(p)
	if have > size {
		os.Remove(p)
		have = 0
	}
	if offset != have {
		return TakeUpload{}, errOffset{have}
	}
	if have+int64(len(chunk)) > size {
		return TakeUpload{}, userError("that's more than the take said it was")
	}
	if len(chunk) > 0 {
		if err := os.MkdirAll(s.uploadsDir(), 0o755); err != nil {
			return TakeUpload{}, err
		}
		f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o640)
		if err != nil {
			return TakeUpload{}, err
		}
		_, err = f.Write(chunk)
		if cerr := f.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return TakeUpload{}, err
		}
		have += int64(len(chunk))
		s.db.Exec("UPDATE take_uploads SET updated_at = ? WHERE id = ?", now(), id)
	}
	if have < size {
		return TakeUpload{ID: id, Offset: have}, nil
	}
	return s.finishTake(user, songID, id, sha, size, in)
}

// finishTake checks a whole upload and makes it a take.
func (s *Store) finishTake(user, songID, id int64, sha string, size int64, in TakeInput) (TakeUpload, error) {
	p := s.uploadPath(id)
	got, err := fileSHA(p)
	if err != nil {
		return TakeUpload{}, err
	}
	if got != sha {
		os.Remove(p) // damaged on the way: from the start again
		return TakeUpload{}, errOffset{0}
	}
	head, err := readHead(p, 4096)
	if err != nil {
		return TakeUpload{}, err
	}
	mt := sniffAudio(head)
	if mt == "" {
		s.dropUpload(id)
		return TakeUpload{}, userError("that isn't a recording this app can keep (FLAC, WAV, WebM, Ogg, MP4/AAC or MP3)")
	}
	t := Take{UID: in.UID, Kind: in.Kind, Name: in.Name, Mime: mt, Size: size, DurationMs: in.DurationMs}
	if mt == "audio/flac" {
		fi, ok := flacInfo(head)
		if !ok {
			s.dropUpload(id)
			return TakeUpload{}, userError("that FLAC file is damaged")
		}
		t.SampleRate, t.Channels, t.Bits = fi.rate, fi.channels, fi.bits
		t.DurationMs = fi.samples * 1000 / int64(fi.rate)
	}
	if t.Name == "" {
		t.Name = map[string]string{"take": "Take ", "mix": "Mixdown "}[t.Kind] + clock().Local().Format("Jan 2, 15:04")
	}
	if err := moveBlob(p, s.filesDir(), sha); err != nil {
		return TakeUpload{}, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return TakeUpload{}, err
	}
	defer tx.Rollback()
	if t.Kind == "mix" {
		// One mixdown a song: the new one takes the old one's place.
		if _, err := tx.Exec("DELETE FROM draft_takes WHERE song_id = ? AND kind = 'mix'", songID); err != nil {
			return TakeUpload{}, err
		}
	}
	rec, _ := json.Marshal(in.Rec)
	var peaks any
	if len(in.Peaks) > 0 {
		peaks = in.Peaks
	}
	res, err := tx.Exec(`INSERT INTO draft_takes (uid, song_id, owner_id, by_id, kind, name, sha256, mime, size, duration_ms, sample_rate, channels, bits, rec, peaks, created_at, recorded_at, print)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, t.UID, songID, user, user, t.Kind, t.Name, sha, mt, size, t.DurationMs, t.SampleRate, t.Channels, t.Bits, string(rec), peaks, now(), nullIf(in.RecordedAt), in.Print)
	if err != nil {
		return TakeUpload{}, err
	}
	tid, _ := res.LastInsertId()
	if _, err := tx.Exec("DELETE FROM take_uploads WHERE id = ?", id); err != nil {
		return TakeUpload{}, err
	}
	if in.Part != nil {
		if err := addPart(tx, user, songID, in.UID, in.Part); err != nil {
			return TakeUpload{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return TakeUpload{}, err
	}
	row, err := s.takeFor(user, tid)
	return TakeUpload{Offset: size, Take: &row.Take}, err
}

// CancelUpload forgets an upload in progress (the take was thrown away).
func (s *Store) CancelUpload(user, id int64) error {
	takeMu.Lock()
	defer takeMu.Unlock()
	var n int
	if err := s.db.QueryRow("SELECT COUNT(*) FROM take_uploads WHERE id = ? AND owner_id = ?", id, user).Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return s.dropUpload(id)
}

// TakeFromClip puts one of the draft's memos on a track: a take with the
// same audio (stored once, counted once).
func (s *Store) TakeFromClip(user, songID, clipID int64, uid string) (Take, error) {
	if !takeUIDRe.MatchString(uid) {
		return Take{}, userError("bad take id")
	}
	if err := s.canRecordOn(user, songID, false); err != nil {
		return Take{}, err
	}
	c, sha, err := s.clipFor(user, clipID)
	if err != nil {
		return Take{}, err
	}
	if c.SongID == nil || *c.SongID != songID {
		return Take{}, ErrNotFound
	}
	var n int
	if err := s.db.QueryRow("SELECT COUNT(*) FROM draft_takes WHERE song_id = ?", songID).Scan(&n); err != nil {
		return Take{}, err
	}
	if n >= maxDraftTakes {
		return Take{}, errTooBig{fmt.Sprintf("a song keeps at most %d takes: delete some you don't need", maxDraftTakes)}
	}
	res, err := s.db.Exec(`INSERT INTO draft_takes (uid, song_id, owner_id, by_id, name, sha256, mime, size, duration_ms, created_at, recorded_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?)`, uid, songID, c.Owner.ID, c.Owner.ID, c.Name, sha, c.Mime, c.Size, c.DurationMs, c.CreatedAt, nullIf(c.RecordedAt))
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return Take{}, userError("another take has that id")
		}
		return Take{}, err
	}
	id, _ := res.LastInsertId()
	t, err := s.takeFor(user, id)
	return t.Take, err
}

// takeEditable: whoever recorded it, or the draft's owner.
func (s *Store) takeEditable(user, id int64) (takeRow, error) {
	t, err := s.takeFor(user, id)
	if err == nil && !t.CanDelete {
		err = ErrForbidden
	}
	return t, err
}

func (s *Store) RenameTake(user, id int64, name string) (Take, error) {
	if _, err := s.takeEditable(user, id); err != nil {
		return Take{}, err
	}
	name = strings.Join(strings.Fields(name), " ")
	if name == "" || utf8.RuneCountInString(name) > 80 {
		return Take{}, userError("give the take a name (up to 80 characters)")
	}
	if _, err := s.db.Exec("UPDATE draft_takes SET name = ? WHERE id = ?", name, id); err != nil {
		return Take{}, err
	}
	t, err := s.takeFor(user, id)
	return t.Take, err
}

// TrashTake deletes a take: into the trash, or (forever) for good, which it
// refuses while the draft still plays it. A mixdown just goes.
func (s *Store) TrashTake(user, id int64, forever bool) error {
	t, err := s.takeEditable(user, id)
	if err != nil {
		return err
	}
	if t.Kind == "mix" {
		_, err := s.db.Exec("DELETE FROM draft_takes WHERE id = ?", id)
		return err
	}
	var part bool
	if err := s.db.QueryRow("SELECT EXISTS (SELECT 1 FROM draft_parts WHERE song_id = ? AND take_uid = ? AND status = 'new')", t.songID, t.UID).Scan(&part); err != nil {
		return err
	}
	if part {
		return userError("this take is a suggested part: answer it (or take it back) first")
	}
	if !forever {
		_, err := s.db.Exec("UPDATE draft_takes SET deleted_at = COALESCE(deleted_at, ?) WHERE id = ?", now(), id)
		return err
	}
	used, err := s.takeInUse(t.songID, t.UID)
	if err != nil {
		return err
	}
	if used {
		return userError("this take is still on the timeline")
	}
	if v, err := s.takeInVersion(t.songID, t.UID); err != nil {
		return err
	} else if v != "" {
		return userError(fmt.Sprintf("the version “%s” still plays this take", v))
	}
	_, err = s.db.Exec("DELETE FROM draft_takes WHERE id = ?", id)
	return err
}

func (s *Store) RestoreTake(user, id int64) (Take, error) {
	if _, err := s.takeEditable(user, id); err != nil {
		return Take{}, err
	}
	if _, err := s.db.Exec("UPDATE draft_takes SET deleted_at = NULL WHERE id = ?", id); err != nil {
		return Take{}, err
	}
	t, err := s.takeFor(user, id)
	return t.Take, err
}

// takeInUse: the draft as saved plays this take.
func (s *Store) takeInUse(song int64, uid string) (bool, error) {
	r, err := s.draftRowOf(s.db, song)
	if err != nil {
		return false, err
	}
	st, err := readStoredStructure(r.structure)
	if err != nil {
		return true, err
	}
	return st.takeRefs()[uid], nil
}

// untrashTakes: a structure just saved uses these takes, so none of them
// are deleted (an undo, or an earlier version put back).
func untrashTakes(tx *sql.Tx, song int64, st *DraftStructure) error {
	refs := st.takeRefs()
	if len(refs) == 0 {
		return nil
	}
	uids := make([]string, 0, len(refs))
	for u := range refs {
		uids = append(uids, u)
	}
	b, _ := json.Marshal(uids)
	_, err := tx.Exec("UPDATE draft_takes SET deleted_at = NULL WHERE song_id = ? AND deleted_at IS NOT NULL AND uid IN (SELECT value FROM json_each(?))", song, string(b))
	return err
}

// copyTakes: a copy of a draft plays the same recordings (stored once). It's
// the copier's now, but still says who played.
func copyTakes(tx *sql.Tx, user, from, to int64) error {
	var raw string
	err := tx.QueryRow("SELECT structure FROM song_drafts WHERE song_id = ?", from).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	st, err := readStoredStructure(raw)
	if err != nil {
		return err
	}
	refs := st.takeRefs()
	uids := make([]string, 0, len(refs))
	for u := range refs {
		uids = append(uids, u)
	}
	b, _ := json.Marshal(uids)
	_, err = tx.Exec(`INSERT INTO draft_takes (uid, song_id, owner_id, by_id, kind, name, sha256, mime, size, duration_ms, sample_rate, channels, bits, rec, peaks, created_at, recorded_at)
		SELECT uid, ?, ?, by_id, kind, name, sha256, mime, size, duration_ms, sample_rate, channels, bits, rec, peaks, created_at, recorded_at
		FROM draft_takes WHERE song_id = ? AND kind = 'take' AND uid IN (SELECT value FROM json_each(?))`, to, user, from, string(b))
	return err
}

// purgeTakes removes takes that have been in the trash long enough (never
// one the draft or a named version of it plays, or one that's waiting as a
// suggested part), and uploads nobody finished.
func (s *Store) purgeTakes() error {
	type row struct {
		id, song int64
		uid      string
	}
	list := func(q string, cutoff time.Duration) ([]row, error) {
		rows, err := s.db.Query(q, clock().UTC().Add(-cutoff).Format(time.RFC3339))
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var out []row
		for rows.Next() {
			var r row
			if err := rows.Scan(&r.id, &r.song, &r.uid); err != nil {
				return nil, err
			}
			out = append(out, r)
		}
		return out, rows.Err()
	}
	old, err := list("SELECT id, song_id, uid FROM draft_takes WHERE deleted_at IS NOT NULL AND deleted_at < ?", takeTrashKeep)
	if err != nil {
		return err
	}
	for _, r := range old {
		used, err := s.takeInUse(r.song, r.uid)
		if err != nil {
			continue // can't tell: keep it
		}
		if used {
			s.db.Exec("UPDATE draft_takes SET deleted_at = NULL WHERE id = ?", r.id)
			continue
		}
		if v, err := s.takeInVersion(r.song, r.uid); err != nil || v != "" {
			continue // stays in the trash for as long as the version has its name
		}
		if _, err := s.db.Exec("DELETE FROM draft_takes WHERE id = ? AND NOT EXISTS (SELECT 1 FROM draft_parts p WHERE p.song_id = draft_takes.song_id AND p.take_uid = draft_takes.uid AND p.status = 'new')", r.id); err != nil {
			return err
		}
	}
	takeMu.Lock()
	defer takeMu.Unlock()
	stale, err := list("SELECT id, song_id, uid FROM take_uploads WHERE updated_at < ?", takeUploadKeep)
	if err != nil {
		return err
	}
	for _, r := range stale {
		if err := s.dropUpload(r.id); err != nil {
			return err
		}
	}
	// Part files whose upload is gone (its draft or person was deleted).
	ents, _ := os.ReadDir(s.uploadsDir())
	for _, e := range ents {
		id, err := strconv.ParseInt(strings.TrimSuffix(e.Name(), ".part"), 10, 64)
		if err != nil {
			continue
		}
		var n int
		if err := s.db.QueryRow("SELECT COUNT(*) FROM take_uploads WHERE id = ?", id).Scan(&n); err == nil && n == 0 {
			os.Remove(s.uploadPath(id))
		}
	}
	return nil
}

// ---- files ----

func fileSHA(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func readHead(p string, n int64) ([]byte, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, n))
}

func takeURL(id int64, sha string) string {
	return fmt.Sprintf("/api/takes/%d/audio?v=%s", id, sha[:min(16, len(sha))])
}

// moveBlob puts a finished file (its hash checked) into the store.
func moveBlob(src, dir, sha string) error {
	dst := blobPath(dir, sha)
	t := time.Now()
	if fi, err := os.Stat(dst); err == nil && fi.Size() == fileSize(src) {
		os.Chtimes(dst, t, t) // just used: the collector leaves it for now
		return os.Remove(src)
	}
	f, err := os.OpenFile(src, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	err = syncFile(f)
	f.Close()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	os.Chtimes(src, t, t)
	return os.Rename(src, dst)
}

type flacHead struct {
	rate, channels, bits int
	samples              int64
}

// flacInfo reads a FLAC file's STREAMINFO.
func flacInfo(b []byte) (flacHead, bool) {
	if len(b) < 42 || string(b[:4]) != "fLaC" || b[4]&0x7f != 0 || b[5] != 0 || b[6] != 0 || b[7] != 34 {
		return flacHead{}, false
	}
	x := binary.BigEndian.Uint64(b[18:26])
	h := flacHead{rate: int(x >> 44), channels: int(x>>41&7) + 1, bits: int(x>>36&31) + 1, samples: int64(x & (1<<36 - 1))}
	ok := h.rate >= 8000 && h.rate <= 192000 && h.channels <= 2 && h.bits >= 8 && h.samples > 0 && h.samples/int64(h.rate) <= maxRegionSec
	return h, ok
}

// ---- HTTP ----

func (a *API) registerTakes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/drafts/{id}/takes", a.beginTake)
	mux.HandleFunc("POST /api/drafts/{id}/takes/clip", a.takeFromClip)
	mux.HandleFunc("PUT /api/takes/uploads/{id}", a.appendTake)
	mux.HandleFunc("DELETE /api/takes/uploads/{id}", a.cancelUpload)
	mux.HandleFunc("GET /api/takes/{id}/audio", a.takeAudio)
	mux.HandleFunc("GET /api/takes/{id}/peaks", a.takePeaks)
	mux.HandleFunc("PATCH /api/takes/{id}", a.patchTake)
	mux.HandleFunc("DELETE /api/takes/{id}", a.deleteTake)
	mux.HandleFunc("POST /api/takes/{id}/restore", a.restoreTake)
}

func (a *API) failTake(w http.ResponseWriter, err error) {
	var big errTooBig
	var off errOffset
	switch {
	case errors.As(err, &big):
		writeErr(w, http.StatusRequestEntityTooLarge, big.msg)
	case errors.As(err, &off):
		writeJSON(w, http.StatusConflict, map[string]any{"error": off.Error(), "offset": off.at})
	default:
		a.fail(w, err)
	}
}

func (a *API) beginTake(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in TakeInput
	if !decode(w, r, &in) {
		return
	}
	u, err := a.store.BeginTake(uid(r), id, in)
	if err != nil {
		a.failTake(w, err)
		return
	}
	writeJSON(w, http.StatusOK, u)
}

func (a *API) appendTake(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil || offset < 0 {
		writeErr(w, http.StatusBadRequest, "say where the chunk goes (offset)")
		return
	}
	// The whole chunk first: a slow or broken connection holds nothing up.
	chunk, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxTakeChunk))
	if err != nil {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("couldn't read the chunk (at most %d MB each)", maxTakeChunk>>20))
		return
	}
	u, err := a.store.AppendTake(uid(r), id, offset, chunk)
	if err != nil {
		a.failTake(w, err)
		return
	}
	writeJSON(w, http.StatusOK, u)
}

func (a *API) cancelUpload(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if err := a.store.CancelUpload(uid(r), id); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) takeFromClip(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in struct {
		ClipID int64  `json:"clip_id"`
		UID    string `json:"uid"`
	}
	if !decode(w, r, &in) {
		return
	}
	t, err := a.store.TakeFromClip(uid(r), id, in.ClipID, in.UID)
	if err != nil {
		a.failTake(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, t)
}

func (a *API) takeAudio(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	t, err := a.store.takeFor(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	a.serveAudio(w, r, t.sha, t.Mime, t.Name)
}

func (a *API) takePeaks(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if _, err := a.store.takeFor(uid(r), id); err != nil {
		a.fail(w, err)
		return
	}
	var b []byte
	if err := a.store.db.QueryRow("SELECT peaks FROM draft_takes WHERE id = ?", id).Scan(&b); err != nil {
		a.fail(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	if _, err := w.Write(b); err != nil {
		log.Printf("takes: %d: peaks: %v", id, err)
	}
}

func (a *API) patchTake(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in struct {
		Name string `json:"name"`
	}
	if !decode(w, r, &in) {
		return
	}
	t, err := a.store.RenameTake(uid(r), id, in.Name)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (a *API) deleteTake(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if err := a.store.TrashTake(uid(r), id, r.URL.Query().Get("forever") == "1"); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) restoreTake(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	t, err := a.store.RestoreTake(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, t)
}
