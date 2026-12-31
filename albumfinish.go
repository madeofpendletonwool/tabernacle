package main

// Finishing an album: how it's mastered, what was set for each song (where
// it starts and ends, fades, the quiet after it), what mastering made of
// each mixdown, and the cover. The audio work is all in the browser
// (web/src/lib/write/album/master.ts): a master is a few numbers, applied to
// the mixdown whenever it's played or exported, so no new audio is stored
// and a mixdown is never changed.
//
// The cover is a file like the recordings (songfiles.go): in the backups and
// the owner's storage, and collected once nothing uses it. Like the album,
// only its owner can open it.

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	_ "image/png"
	"io"
	"math"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"
)

// AlbumFinish: a few plain choices for the whole album.
type AlbumFinish struct {
	Loudness string `json:"loudness"` // gentle, even, loud, asis
	Quiet    bool   `json:"quiet"`    // songs meant to be quiet stay quieter
	Tone     bool   `json:"tone"`     // nudge the tone of songs far from the rest
	Year     int    `json:"year,omitempty"`
	Pick     int64  `json:"pick,omitempty"` // the track to send as the album's one MP3
}

// TrackFinish is what the person set for a song (seconds in its mixdown, or
// dB); absent: worked out.
type TrackFinish struct {
	Start   *float64 `json:"start,omitempty"`
	End     *float64 `json:"end,omitempty"`
	FadeIn  *float64 `json:"fade_in,omitempty"`
	FadeOut *float64 `json:"fade_out,omitempty"`
	Gap     *float64 `json:"gap,omitempty"`
	Nudge   *float64 `json:"nudge,omitempty"`
}

// TrackMaster is a song's master, as numbers: what was heard in the mixdown
// Mix (a take's uid), and what was made of it.
type TrackMaster struct {
	Mix    string        `json:"mix"`
	Heard  MasterHeard   `json:"heard"`
	Result *MasterResult `json:"result,omitempty"`
}

type MasterHeard struct {
	LUFS    float64 `json:"lufs"`
	Peak    float64 `json:"peak"`
	Low     float64 `json:"low"`
	High    float64 `json:"high"`
	Seconds float64 `json:"seconds"`
	Start   float64 `json:"start"`
	End     float64 `json:"end"`
	Cut     bool    `json:"cut"`
	Clips   int     `json:"clips"`
}

type MasterResult struct {
	Key     string  `json:"key"` // the settings it was made with
	Gain    float64 `json:"gain"`
	Low     float64 `json:"low"`
	High    float64 `json:"high"`
	LUFS    float64 `json:"lufs"`
	Peak    float64 `json:"peak"`
	Limited float64 `json:"limited"`
	Share   float64 `json:"share"`
	At      string  `json:"at"`
}

type AlbumMix struct {
	UID        string `json:"uid"`
	URL        string `json:"url"`
	Mime       string `json:"mime"`
	Size       int64  `json:"size"`
	DurationMS int64  `json:"duration_ms"`
	CreatedAt  string `json:"created_at"`
}

type AlbumCover struct {
	URL  string `json:"url"`
	Size int64  `json:"size"`
}

var masterKeyRe = regexp.MustCompile(`^[a-z0-9.|-]{0,40}$`)

func (f *AlbumFinish) check() bool {
	switch f.Loudness {
	case "gentle", "even", "loud", "asis":
	default:
		return false
	}
	return (f.Year == 0 || f.Year >= 1900 && f.Year <= 2200) && f.Pick >= 0
}

func (f *TrackFinish) check() bool {
	for _, x := range []struct {
		v      *float64
		lo, hi float64
	}{{f.Start, 0, 7200}, {f.End, 0, 7200}, {f.FadeIn, 0, 30}, {f.FadeOut, 0, 30}, {f.Gap, 0, 30}, {f.Nudge, -6, 6}} {
		if x.v != nil && !within(*x.v, x.lo, x.hi) {
			return false
		}
	}
	return true
}

func (m *TrackMaster) check() bool {
	h := m.Heard
	if !takeUIDRe.MatchString(m.Mix) || h.Clips < 0 || h.Clips > 1e6 {
		return false
	}
	for _, v := range []float64{h.LUFS, h.Peak, h.Low, h.High} {
		if !within(v, -200, 200) {
			return false
		}
	}
	for _, v := range []float64{h.Seconds, h.Start, h.End} {
		if !within(v, 0, 7200) {
			return false
		}
	}
	if r := m.Result; r != nil {
		for _, v := range []float64{r.Gain, r.Low, r.High, r.LUFS, r.Peak, r.Limited} {
			if !within(v, -200, 200) {
				return false
			}
		}
		if !masterKeyRe.MatchString(r.Key) || !within(r.Share, 0, 1) || normTime(r.At) == "" {
			return false
		}
	}
	return true
}

// checked reads one of the above strictly, and answers what to store ("" for null).
func checked[T any, P interface {
	*T
	check() bool
}](raw json.RawMessage) (string, error) {
	if strings.TrimSpace(string(raw)) == "null" {
		return "", nil
	}
	var v T
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&v); err != nil || !P(&v).check() {
		return "", userError("the album's finishing settings aren't right")
	}
	b, err := json.Marshal(v)
	return string(b), err
}

// stored reads one back (nil: never set).
func stored[T any](raw string) *T {
	var v T
	if raw == "" || json.Unmarshal([]byte(raw), &v) != nil {
		return nil
	}
	return &v
}

// ---- The cover ----

const (
	maxCoverUpload = 12 << 20
	maxCoverPixels = 16_000_000
	coverSize      = 1600 // the longest side kept: more than any player shows
)

func coverURL(album int64, sha string) string {
	return fmt.Sprintf("/api/albums/%d/cover?v=%s", album, sha[:min(16, len(sha))])
}

// coverJPEG makes a picture into the one that's kept: a plain JPEG no bigger
// than coverSize. It's drawn again, so nothing else that was in the file
// (where a photo was taken, say) comes along. The size is read before the
// picture is, so a small file can't unpack into a huge one.
func coverJPEG(raw []byte) ([]byte, error) {
	c, kind, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || (kind != "jpeg" && kind != "png") {
		return nil, userError("that isn't a JPEG or PNG picture")
	}
	if c.Width < 1 || c.Height < 1 || int64(c.Width)*int64(c.Height) > maxCoverPixels {
		return nil, userError("that picture is too big: make it 4000 by 4000 or less")
	}
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, userError("that picture can't be read")
	}
	b := src.Bounds()
	// (On white: a JPEG has no see-through.)
	flat := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(flat, flat.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	draw.Draw(flat, flat.Bounds(), src, b.Min, draw.Over)
	var out bytes.Buffer
	if err := jpeg.Encode(&out, shrink(flat, coverSize), &jpeg.Options{Quality: 90}); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// shrink averages the pixels that fall on each new one.
func shrink(src *image.RGBA, most int) *image.RGBA {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	k := float64(max(w, h)) / float64(most)
	if k <= 1 {
		return src
	}
	nw, nh := max(1, int(math.Round(float64(w)/k))), max(1, int(math.Round(float64(h)/k)))
	out := image.NewRGBA(image.Rect(0, 0, nw, nh))
	for y := range nh {
		y0 := y * h / nh
		y1 := max(y0+1, (y+1)*h/nh)
		for x := range nw {
			x0 := x * w / nw
			x1 := max(x0+1, (x+1)*w/nw)
			var sum [3]int
			for j := y0; j < y1; j++ {
				row := src.Pix[j*src.Stride+x0*4 : j*src.Stride+x1*4]
				for i := 0; i < len(row); i += 4 {
					sum[0] += int(row[i])
					sum[1] += int(row[i+1])
					sum[2] += int(row[i+2])
				}
			}
			n := (y1 - y0) * (x1 - x0)
			out.SetRGBA(x, y, color.RGBA{uint8(sum[0] / n), uint8(sum[1] / n), uint8(sum[2] / n), 255})
		}
	}
	return out
}

// SetAlbumCover keeps a picture as the album's cover (nil: none any more).
func (s *Store) SetAlbumCover(user, album int64, raw []byte) error {
	var own bool
	if err := s.db.QueryRow("SELECT EXISTS (SELECT 1 FROM albums WHERE id = ? AND owner_id = ?)", album, user).Scan(&own); err != nil {
		return err
	}
	if !own {
		return ErrNotFound
	}
	if raw == nil {
		return s.onAlbum(user, album, func(tx *sql.Tx) error {
			_, err := tx.Exec("DELETE FROM album_covers WHERE album_id = ?", album)
			return err
		})
	}
	jpg, err := coverJPEG(raw)
	if err != nil {
		return err
	}
	use, err := s.clipUsage(user)
	if err != nil {
		return err
	}
	if use.Bytes+int64(len(jpg)) > use.Quota {
		return errQuota
	}
	sha := sha256Hex(jpg)
	if err := putBlob(s.filesDir(), sha, jpg); err != nil {
		return err
	}
	return s.onAlbum(user, album, func(tx *sql.Tx) error { return keepCover(tx, user, album, sha, len(jpg)) })
}

func keepCover(tx *sql.Tx, user, album int64, sha string, size int) error {
	_, err := tx.Exec(`INSERT INTO album_covers (album_id, owner_id, sha256, size, created_at) VALUES (?,?,?,?,?)
		ON CONFLICT (album_id) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size, created_at = excluded.created_at`, album, user, sha, size, now())
	return err
}

// albumCover is the hash of the cover of one of the user's own albums.
func (s *Store) albumCover(user, album int64) (string, error) {
	var sha string
	err := s.db.QueryRow("SELECT c.sha256 FROM album_covers c JOIN albums a ON a.id = c.album_id WHERE a.id = ? AND a.owner_id = ?", album, user).Scan(&sha)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return sha, err
}

func (a *API) registerAlbumFinish(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/albums/{id}/cover", func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		if !ok {
			return
		}
		sha, err := a.store.albumCover(uid(r), id)
		if err != nil {
			a.fail(w, err)
			return
		}
		fh, err := os.Open(blobPath(a.store.filesDir(), sha))
		if err != nil {
			writeErr(w, http.StatusNotFound, "the cover's file is missing on the server")
			return
		}
		defer fh.Close()
		h := w.Header()
		h.Set("Content-Type", "image/jpeg")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
		h.Set("ETag", `"`+sha+`"`)
		h.Set("Cache-Control", "private, no-cache")
		if v := r.URL.Query().Get("v"); v != "" && strings.HasPrefix(sha, v) {
			h.Set("Cache-Control", "private, max-age=31536000, immutable")
		}
		http.ServeContent(w, r, "", time.Time{}, fh)
	})
	mux.HandleFunc("PUT /api/albums/{id}/cover", func(w http.ResponseWriter, r *http.Request) {
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxCoverUpload))
		if err != nil || len(raw) == 0 {
			writeErr(w, http.StatusRequestEntityTooLarge, "that picture is too large ("+formatBytes(maxCoverUpload)+" at most), or it was cut off")
			return
		}
		a.onAlbum(func(r *http.Request, id int64) error { return a.store.SetAlbumCover(uid(r), id, raw) })(w, r)
	})
	mux.HandleFunc("DELETE /api/albums/{id}/cover", a.onAlbum(func(r *http.Request, id int64) error {
		return a.store.SetAlbumCover(uid(r), id, nil)
	}))
}
