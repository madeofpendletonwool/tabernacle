package main

// Metadata from score files (Guitar Pro 3–8, MusicXML, alphaTex), read on
// the server in pure Go: title, artist, album, who transcribed it, tempo,
// time signature, key, the tracks (name, MIDI program, strings and tuning,
// drums), capo, lyrics, and a length estimate. The browser renders and
// plays the file itself (alphaTab); the server only needs enough to file it
// in the library and find it in search.
//
// Formats:
//
//   - .gp3 .gp4 .gp5: Guitar Pro's binary format. Only the header and the
//     track list are read (the notes are skipped): version string, score
//     information, lyrics (GP4+), page setup (GP5), tempo, key, the 64 MIDI
//     channels, measure headers (time signatures, repeats) and tracks. The
//     layout follows PyGuitarPro and alphaTab's Gp3To5Importer.
//   - .gpx (Guitar Pro 6): a "BCFZ" compressed container (a bit-level LZ77
//     variant) holding a "BCFS" sector file system; score.gpif inside is the
//     same XML as Guitar Pro 7's.
//   - .gp (Guitar Pro 7/8): a zip with Content/score.gpif.
//   - .musicxml .xml .mxl: MusicXML, plain or zipped (META-INF/container.xml).
//   - .alphatex .atex .tex: alphaTab's text format (its metadata tags only).
//
// Every reader is defensive: input is capped (maxScoreFile), anything
// decompressed is capped (maxScoreXML), loops are bounded by the input and by
// a deadline, and a malformed file is an error, never a panic.

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	maxScoreFile   = 10 << 20 // one uploaded or imported file
	maxScoreXML    = 32 << 20 // score.gpif / MusicXML after decompression
	maxScoreTracks = 128
	maxScoreBars   = 20000
	maxZipEntries  = 2000
	parseDeadline  = 3 * time.Second
)

// ErrBadScore: the file isn't a score we can read.
var ErrBadScore = errors.New("not a readable score file")

type badScore struct{ msg string }

func (e badScore) Error() string      { return e.msg }
func (badScore) Is(target error) bool { return target == ErrBadScore }

func scoreErr(format string, args ...any) error { return badScore{fmt.Sprintf(format, args...)} }

// ScoreTrack is one track (instrument) of a score.
type ScoreTrack struct {
	Name       string `json:"name"`
	Program    int    `json:"program"` // General MIDI program, 0–127
	Strings    int    `json:"strings"`
	Tuning     []int  `json:"tuning,omitempty"` // MIDI notes, highest string first
	Percussion bool   `json:"percussion"`
	Capo       int    `json:"capo,omitempty"`
	// guitar, bass, ukulele, drums, keys, vocals or other.
	Instrument string `json:"instrument"`
}

// ScoreMeta is what the server knows about a score file.
type ScoreMeta struct {
	Format        string       `json:"format"` // gp3, gp4, gp5, gpx, gp, musicxml, mxl, alphatex
	Version       string       `json:"version,omitempty"`
	Title         string       `json:"title"`
	Subtitle      string       `json:"subtitle,omitempty"`
	Artist        string       `json:"artist"`
	Album         string       `json:"album,omitempty"`
	Words         string       `json:"words,omitempty"`
	Music         string       `json:"music,omitempty"`
	Tabber        string       `json:"tabber,omitempty"`
	Copyright     string       `json:"copyright,omitempty"`
	Tempo         int          `json:"tempo,omitempty"`
	TimeSignature string       `json:"time_signature,omitempty"`
	Key           string       `json:"key,omitempty"`
	Capo          int          `json:"capo,omitempty"`
	Bars          int          `json:"bars"`
	DurationSec   int          `json:"duration_sec,omitempty"`
	Tracks        []ScoreTrack `json:"tracks"`
	Lyrics        string       `json:"lyrics,omitempty"`
}

// scoreExts maps a file extension to the format it suggests.
var scoreExts = map[string]string{
	".gp3": "gp3", ".gp4": "gp4", ".gp5": "gp5", ".gpx": "gpx", ".gp": "gp",
	".musicxml": "musicxml", ".xml": "musicxml", ".mxl": "mxl",
	".alphatex": "alphatex", ".atex": "alphatex", ".tex": "alphatex",
}

// isScoreName says a file name looks like a score we read.
func isScoreName(name string) bool {
	_, ok := scoreExts[strings.ToLower(path.Ext(name))]
	return ok
}

// ParseScore reads a score's metadata. The format comes from the content
// (magic bytes), the name only breaks ties (XML vs alphaTex).
func ParseScore(name string, data []byte) (ScoreMeta, error) {
	ctx, cancel := context.WithTimeout(context.Background(), parseDeadline)
	defer cancel()
	return parseScoreCtx(ctx, name, data)
}

func parseScoreCtx(ctx context.Context, name string, data []byte) (m ScoreMeta, err error) {
	defer func() {
		// Belt and braces: a reader bug on hostile input is a bad file, not a crash.
		if r := recover(); r != nil {
			m, err = ScoreMeta{}, scoreErr("damaged file (%v)", r)
		}
	}()
	if len(data) > maxScoreFile {
		return m, scoreErr("too large (%s, at most %s)", formatBytes(int64(len(data))), formatBytes(maxScoreFile))
	}
	if len(data) < 4 {
		return m, scoreErr("empty or truncated file")
	}
	ext := scoreExts[strings.ToLower(path.Ext(name))]
	switch {
	case bytes.HasPrefix(data, []byte("PK\x03\x04")):
		m, err = parseScoreZip(ctx, data, ext)
	case bytes.HasPrefix(data, []byte("BCFZ")), bytes.HasPrefix(data, []byte("BCFS")):
		m, err = parseGPX(ctx, data)
	case len(data) > 20 && int(data[0]) <= 30 && bytes.HasPrefix(data[1:], []byte("FICHIER GUITAR")):
		m, err = parseGP3to5(ctx, data)
	case looksXML(data):
		m, err = parseMusicXML(ctx, data)
		m.Format = "musicxml"
	case ext == "alphatex" || bytes.Contains(data[:min(len(data), 4096)], []byte(`\title`)) || bytes.Contains(data[:min(len(data), 4096)], []byte(`\track`)):
		m, err = parseAlphaTex(data)
	default:
		return m, scoreErr("not a Guitar Pro, MusicXML or alphaTex file")
	}
	if err != nil {
		return ScoreMeta{}, err
	}
	m.tidy()
	return m, nil
}

func looksXML(data []byte) bool {
	head := bytes.TrimLeft(data[:min(len(data), 512)], "\xef\xbb\xbf \t\r\n")
	return bytes.HasPrefix(head, []byte("<?xml")) || bytes.HasPrefix(head, []byte("<score-partwise")) ||
		bytes.HasPrefix(head, []byte("<score-timewise")) || bytes.HasPrefix(head, []byte("<!DOCTYPE"))
}

// tidy trims every text field, fills in derived values and caps sizes.
func (m *ScoreMeta) tidy() {
	for _, p := range []*string{&m.Title, &m.Subtitle, &m.Artist, &m.Album, &m.Words, &m.Music, &m.Tabber, &m.Copyright} {
		*p = clip(cleanText(strings.Join(strings.Fields(*p), " ")), 300)
	}
	if m.Tempo < 0 || m.Tempo > 1000 {
		m.Tempo = 0
	}
	if len(m.Tracks) > maxScoreTracks {
		m.Tracks = m.Tracks[:maxScoreTracks]
	}
	if m.Tracks == nil {
		m.Tracks = []ScoreTrack{}
	}
	for i := range m.Tracks {
		t := &m.Tracks[i]
		t.Name = clip(cleanText(strings.TrimSpace(t.Name)), 100)
		if t.Program < 0 || t.Program > 127 {
			t.Program = 0
		}
		if t.Capo < 0 || t.Capo > 24 {
			t.Capo = 0
		}
		if t.Percussion {
			t.Tuning = nil
			t.Strings = 0
		}
		if t.Strings == 0 && len(t.Tuning) > 0 {
			t.Strings = len(t.Tuning)
		}
		t.Instrument = trackInstrument(*t)
	}
	if m.Capo == 0 {
		for _, t := range m.Tracks {
			if !t.Percussion && t.Capo > 0 {
				m.Capo = t.Capo
				break
			}
		}
	}
	lyr := strings.ReplaceAll(cleanLyrics(m.Lyrics), "\r", "")
	if len(lyr) > 64<<10 {
		lyr = lyr[:64<<10]
		for !utf8.ValidString(lyr) {
			lyr = lyr[:len(lyr)-1]
		}
	}
	m.Lyrics = strings.TrimSpace(lyr)
}

// cleanLyrics turns GP-style lyrics into words: syllables split by hyphens
// ("Hel-lo", "Hel- lo") are joined, '+' (a GP syllable tie) becomes a
// space, control characters go.
func cleanLyrics(s string) string {
	s = strings.ReplaceAll(s, "+", " ")
	s = syllableRE.ReplaceAllString(s, "$1$2")
	lines := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	out := lines[:0]
	for _, l := range lines {
		l = strings.Join(strings.Fields(cleanText(l)), " ")
		out = append(out, l)
	}
	return strings.Join(out, "\n")
}

// trackInstrument guesses what a track is played on, from its name, MIDI
// program and strings.
func trackInstrument(t ScoreTrack) string {
	name := strings.ToLower(t.Name)
	switch {
	case t.Percussion || strings.Contains(name, "drum") || strings.Contains(name, "percussion"):
		return "drums"
	case strings.Contains(name, "bass") && !strings.Contains(name, "bassoon"):
		return "bass"
	case strings.Contains(name, "ukulele") || strings.Contains(name, "uke"):
		return "ukulele"
	case strings.Contains(name, "vocal") || strings.Contains(name, "voice") || strings.Contains(name, "voz") || strings.Contains(name, "singer"):
		return "vocals"
	case t.Program >= 32 && t.Program <= 39:
		return "bass"
	case t.Program >= 24 && t.Program <= 31:
		if t.Strings == 4 && len(t.Tuning) == 4 && t.Tuning[0] >= 60 {
			return "ukulele"
		}
		if t.Strings >= 4 && len(t.Tuning) > 0 && t.Tuning[len(t.Tuning)-1] < 36 {
			return "bass"
		}
		return "guitar"
	case t.Program <= 7 || (t.Program >= 16 && t.Program <= 23) || strings.Contains(name, "piano") || strings.Contains(name, "keys") || strings.Contains(name, "organ"):
		return "keys"
	case t.Program >= 52 && t.Program <= 54:
		return "vocals"
	case strings.Contains(name, "guitar") || strings.Contains(name, "gtr") || strings.Contains(name, "lead") || strings.Contains(name, "rhythm"):
		return "guitar"
	case t.Strings >= 4:
		// Stringed with frets but an odd program (old files often leave it 0).
		if len(t.Tuning) > 0 && t.Tuning[len(t.Tuning)-1] < 36 {
			return "bass"
		}
		return "guitar"
	}
	return "other"
}

// keyName spells a key signature from its accidental count (−7…7, flats
// negative) and mode.
// gpKey is keyName for Guitar Pro files, where C major is what every file
// says when nobody set a key: it's left blank rather than guessed.
func gpKey(accidentals int, minor bool) string {
	if accidentals == 0 && !minor {
		return ""
	}
	return keyName(accidentals, minor)
}

func keyName(accidentals int, minor bool) string {
	if accidentals < -7 || accidentals > 7 {
		return ""
	}
	major := []string{"Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#"}
	minors := []string{"Abm", "Ebm", "Bbm", "Fm", "Cm", "Gm", "Dm", "Am", "Em", "Bm", "F#m", "C#m", "G#m", "D#m", "A#m"}
	if minor {
		return minors[accidentals+7]
	}
	return major[accidentals+7]
}

// barTiming is one bar for the length estimate.
type barTiming struct {
	num, den    int
	repeatStart bool
	repeatPlays int // >0 on a bar that closes a repeat: how many times the section plays
	tempo       float64
}

// estimateDuration adds up the bars (repeats played as many times as they
// say, capped) at the score's tempo.
func estimateDuration(bars []barTiming, tempo float64) int {
	if tempo <= 0 {
		tempo = 120
	}
	total := 0.0
	sectionStart := 0
	cur := tempo
	secs := make([]float64, len(bars))
	for i, b := range bars {
		if b.tempo > 0 {
			cur = b.tempo
		}
		if b.repeatStart {
			sectionStart = i
		}
		num, den := b.num, b.den
		if num <= 0 || num > 64 {
			num = 4
		}
		if den <= 0 || den > 64 {
			den = 4
		}
		secs[i] = float64(num) * 4 / float64(den) * 60 / cur
		total += secs[i]
		if b.repeatPlays > 1 {
			plays := min(b.repeatPlays, 8)
			section := 0.0
			for j := sectionStart; j <= i; j++ {
				section += secs[j]
			}
			total += section * float64(plays-1)
			sectionStart = i + 1
		}
	}
	if total > maxDurationSec {
		return 0
	}
	return int(math.Round(total))
}

// ---- Guitar Pro 3, 4, 5 (binary) ----

// gpReader reads little-endian values; the first read past the end sets err
// and every later read returns zero values.
type gpReader struct {
	b   []byte
	pos int
	err error
	ctx context.Context
	n   int
}

func (r *gpReader) need(n int) bool {
	if r.err != nil {
		return false
	}
	if n < 0 || r.pos+n > len(r.b) {
		r.err = scoreErr("truncated file")
		return false
	}
	r.n++
	if r.n%4096 == 0 && r.ctx != nil && r.ctx.Err() != nil {
		r.err = scoreErr("took too long to read")
		return false
	}
	return true
}

func (r *gpReader) skip(n int) {
	if r.need(n) {
		r.pos += n
	}
}

func (r *gpReader) u8() int {
	if !r.need(1) {
		return 0
	}
	v := r.b[r.pos]
	r.pos++
	return int(v)
}

func (r *gpReader) i8() int { return int(int8(r.u8())) }

func (r *gpReader) i16() int {
	if !r.need(2) {
		return 0
	}
	v := int16(binary.LittleEndian.Uint16(r.b[r.pos:]))
	r.pos += 2
	return int(v)
}

func (r *gpReader) i32() int {
	if !r.need(4) {
		return 0
	}
	v := int32(binary.LittleEndian.Uint32(r.b[r.pos:]))
	r.pos += 4
	return int(v)
}

// raw reads n bytes as text (UTF-8 when valid, else Windows-1252, which is
// what Guitar Pro writes).
func (r *gpReader) raw(n int) string { return r.rawUsed(n, n) }

// rawUsed reads n bytes, of which the first used are the text.
func (r *gpReader) rawUsed(n, used int) string {
	if !r.need(n) {
		return ""
	}
	s := r.b[r.pos : r.pos+n]
	r.pos += n
	if used >= 0 && used < len(s) {
		s = s[:used]
	}
	if i := bytes.IndexByte(s, 0); i >= 0 {
		s = s[:i]
	}
	return decodeLegacy(s)
}

// byteSizeString: a length byte, then size bytes (length of them used).
func (r *gpReader) byteSizeString(size int) string {
	n := r.u8()
	return r.rawUsed(size, n)
}

// intByteSizeString: an int32 (length+1), a length byte, the text.
func (r *gpReader) intByteSizeString() string {
	d := r.i32() - 1
	if r.err != nil {
		return ""
	}
	if d <= 0 {
		// Size 0 (or 1): the length byte alone says how much follows.
		return r.raw(r.u8())
	}
	if d > len(r.b)-r.pos-1 {
		r.err = scoreErr("damaged text field")
		return ""
	}
	n := r.u8()
	return r.rawUsed(d, n)
}

// intSizeString: an int32 length, then the text.
func (r *gpReader) intSizeString() string {
	n := r.i32()
	if r.err != nil {
		return ""
	}
	if n < 0 || n > len(r.b)-r.pos {
		r.err = scoreErr("damaged text field")
		return ""
	}
	return r.raw(n)
}

func truncateRunes(s string, n int) string {
	if n >= len(s) {
		return s
	}
	s = s[:n]
	for !utf8.ValidString(s) && len(s) > 0 {
		s = s[:len(s)-1]
	}
	return s
}

var cp1252 = [32]rune{'€', 0x81, '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', 0x8d, 'Ž', 0x8f,
	0x90, '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', 0x9d, 'ž', 'Ÿ'}

func decodeLegacy(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	var sb strings.Builder
	for _, c := range b {
		switch {
		case c < 0x80:
			sb.WriteByte(c)
		case c < 0xa0:
			sb.WriteRune(cp1252[c-0x80])
		default:
			sb.WriteRune(rune(c))
		}
	}
	return sb.String()
}

func parseGP3to5(ctx context.Context, data []byte) (ScoreMeta, error) {
	r := &gpReader{b: data, ctx: ctx}
	m := ScoreMeta{}
	version := r.byteSizeString(30)
	ver := 0
	switch {
	case strings.Contains(version, "v3.0"):
		ver, m.Format = 300, "gp3"
	case strings.Contains(version, "v4.0"):
		ver, m.Format = 400, "gp4"
		if strings.Contains(version, "4.06") {
			ver = 406
		}
	case strings.Contains(version, "v5.00"):
		ver, m.Format = 500, "gp5"
	case strings.Contains(version, "v5.1"):
		ver, m.Format = 510, "gp5"
	default:
		return m, scoreErr("unsupported Guitar Pro version %q", strings.TrimSpace(version))
	}
	m.Version = strings.TrimSpace(strings.TrimPrefix(version, "FICHIER GUITAR PRO "))

	m.Title = r.intByteSizeString()
	m.Subtitle = r.intByteSizeString()
	m.Artist = r.intByteSizeString()
	m.Album = r.intByteSizeString()
	m.Words = r.intByteSizeString()
	if ver >= 500 {
		m.Music = r.intByteSizeString()
	}
	m.Copyright = r.intByteSizeString()
	m.Tabber = r.intByteSizeString()
	r.intByteSizeString() // instructions
	notices := r.i32()
	if notices < 0 || notices > 1000 {
		return m, scoreErr("damaged header (notice lines)")
	}
	for i := 0; i < notices && r.err == nil; i++ {
		r.intByteSizeString()
	}
	if ver < 500 {
		r.u8() // triplet feel
	}
	lyricTrack := 0
	if ver >= 400 {
		lyricTrack = r.i32()
		var lines []string
		for i := 0; i < 5; i++ {
			r.i32() // starting bar
			if l := strings.TrimSpace(r.intSizeString()); l != "" {
				lines = append(lines, l)
			}
		}
		m.Lyrics = strings.Join(lines, "\n")
	}
	_ = lyricTrack
	if ver >= 510 {
		r.skip(19) // RSE master effect: volume, reserved, 11-band equalizer
	}
	if ver >= 500 {
		r.skip(30) // page size, margins, proportion, header/footer flags
		for i := 0; i < 10; i++ {
			r.intByteSizeString() // header/footer templates (copyright is two)
		}
		r.intByteSizeString() // tempo name
	}
	m.Tempo = r.i32()
	if ver >= 510 {
		r.u8() // hide tempo
	}
	key := r.i8()
	if ver >= 500 {
		r.i32() // octave
	} else {
		r.skip(3)
		if ver >= 400 {
			r.u8() // octave
		}
	}
	m.Key = gpKey(key, false)

	// 64 MIDI channels: program, volume, balance, chorus, reverb, phaser, tremolo, 2 blank.
	var programs [64]int
	for i := 0; i < 64; i++ {
		programs[i] = r.i32()
		r.skip(8)
	}
	if ver >= 500 {
		r.skip(19 * 2) // directions (coda, segno…)
		r.i32()        // master reverb
	}
	barCount := r.i32()
	trackCount := r.i32()
	if r.err != nil {
		return m, r.err
	}
	if barCount < 0 || barCount > maxScoreBars || trackCount < 0 || trackCount > maxScoreTracks {
		return m, scoreErr("damaged header (%d bars, %d tracks)", barCount, trackCount)
	}
	if trackCount == 0 {
		return m, scoreErr("no tracks")
	}
	m.Bars = barCount

	bars := make([]barTiming, 0, barCount)
	num, den := 4, 4
	firstSig := ""
	for i := 0; i < barCount && r.err == nil; i++ {
		if ver >= 500 && i > 0 {
			r.skip(1)
		}
		flags := r.u8()
		b := barTiming{}
		if flags&0x01 != 0 {
			num = r.i8()
		}
		if flags&0x02 != 0 {
			den = r.i8()
		}
		b.num, b.den = num, den
		b.repeatStart = flags&0x04 != 0
		if flags&0x08 != 0 {
			plays := r.i8()
			if ver >= 500 {
				b.repeatPlays = plays
			} else {
				b.repeatPlays = plays + 1
			}
		}
		if ver < 500 {
			if flags&0x10 != 0 {
				r.u8() // alternate ending
			}
			if flags&0x20 != 0 {
				r.intByteSizeString() // marker
				r.skip(4)
			}
			if flags&0x40 != 0 {
				k, mode := r.i8(), r.i8()
				if i == 0 {
					m.Key = gpKey(k, mode == 1)
				}
			}
		} else {
			if flags&0x20 != 0 {
				r.intByteSizeString()
				r.skip(4)
			}
			if flags&0x40 != 0 {
				k, mode := r.i8(), r.i8()
				if i == 0 {
					m.Key = gpKey(k, mode == 1)
				}
			}
			if flags&0x10 != 0 {
				r.u8()
			}
			if flags&0x03 != 0 {
				r.skip(4) // beam groups
			}
			if flags&0x10 == 0 {
				r.skip(1)
			}
			r.u8() // triplet feel
		}
		if i == 0 {
			firstSig = fmt.Sprintf("%d/%d", num, den)
		}
		bars = append(bars, b)
	}

	for i := 0; i < trackCount && r.err == nil; i++ {
		if ver >= 500 && (i == 0 || ver == 500) {
			r.skip(1)
		}
		flags := r.u8()
		t := ScoreTrack{Percussion: flags&0x01 != 0}
		t.Name = r.byteSizeString(40)
		strs := r.i32()
		if strs < 0 || strs > 12 {
			if r.err == nil {
				r.err = scoreErr("damaged track %d (%d strings)", i+1, strs)
			}
			break
		}
		t.Strings = strs
		for j := 0; j < 7; j++ {
			v := r.i32()
			if j < strs && v >= 0 && v < 128 {
				t.Tuning = append(t.Tuning, v)
			}
		}
		r.i32() // port
		ch := r.i32() - 1
		r.i32() // effect channel
		if ch >= 0 && ch < 64 {
			t.Program = programs[ch]
			if ch%16 == 9 {
				t.Percussion = true
			}
		}
		r.i32() // fret count
		t.Capo = r.i32()
		r.skip(4) // colour
		if ver >= 500 {
			r.i16()    // display flags
			r.u8()     // auto accentuation
			r.u8()     // MIDI bank
			r.u8()     // humanize
			r.skip(12) // clef transposes, unknown
			r.skip(12) // unknown
			r.skip(12) // RSE instrument, unknown, sound bank
			if ver == 500 {
				r.skip(3) // effect number (short) + blank
			} else {
				r.skip(4) // effect number
				r.skip(4) // equalizer
				r.intByteSizeString()
				r.intByteSizeString()
			}
		}
		if t.Program < 0 {
			t.Program = 0
		}
		m.Tracks = append(m.Tracks, t)
	}
	if r.err != nil {
		// Header and tracks are what we need; a damaged track list past
		// the first track still leaves something useful.
		if len(m.Tracks) == 0 {
			return m, r.err
		}
	}
	m.TimeSignature = firstSig
	m.DurationSec = estimateDuration(bars, float64(m.Tempo))
	return m, nil
}

// ---- Guitar Pro 6 (.gpx): BCFZ / BCFS ----

type bitReader struct {
	b   []byte
	pos int // byte
	bit int // 0..8; 8 = load the next byte
	cur byte
}

var errBitsEOF = errors.New("eof")

func (r *bitReader) readBit() (int, error) {
	if r.bit >= 8 {
		if r.pos >= len(r.b) {
			return 0, errBitsEOF
		}
		r.cur = r.b[r.pos]
		r.pos++
		r.bit = 0
	}
	v := int(r.cur>>(7-r.bit)) & 1
	r.bit++
	return v, nil
}

func (r *bitReader) readBits(n int) (int, error) {
	v := 0
	for i := n - 1; i >= 0; i-- {
		b, err := r.readBit()
		if err != nil {
			return 0, err
		}
		v |= b << i
	}
	return v, nil
}

func (r *bitReader) readBitsReversed(n int) (int, error) {
	v := 0
	for i := 0; i < n; i++ {
		b, err := r.readBit()
		if err != nil {
			return 0, err
		}
		v |= b << i
	}
	return v, nil
}

// bcfzDecompress undoes Guitar Pro 6's compression: after "BCFZ" and the
// int32 expected length, a bit stream of chunks: flag 1 = copy (4-bit word
// size, then offset back from the end and length, both that many bits, low
// bit first); flag 0 = literal (2-bit count, low bit first, then that many
// bytes). Output is capped at maxScoreXML.
func bcfzDecompress(ctx context.Context, data []byte) ([]byte, error) {
	if len(data) < 8 || string(data[:4]) != "BCFZ" {
		return nil, scoreErr("not a Guitar Pro 6 file")
	}
	expected := int(int32(binary.LittleEndian.Uint32(data[4:8])))
	if expected <= 0 || expected > maxScoreXML {
		return nil, scoreErr("Guitar Pro 6 file claims %d bytes uncompressed", expected)
	}
	r := &bitReader{b: data[8:], bit: 8}
	out := make([]byte, 0, min(expected, 4*len(data)+1024))
	steps := 0
	for len(out) < expected {
		steps++
		if steps%65536 == 0 && ctx.Err() != nil {
			return nil, scoreErr("took too long to decompress")
		}
		flag, err := r.readBit()
		if err != nil {
			break
		}
		if flag == 1 {
			ws, err := r.readBits(4)
			if err != nil {
				break
			}
			off, err := r.readBitsReversed(ws)
			if err != nil {
				break
			}
			size, err := r.readBitsReversed(ws)
			if err != nil {
				break
			}
			src := len(out) - off
			n := min(off, size)
			if src < 0 || off == 0 {
				return nil, scoreErr("damaged Guitar Pro 6 data")
			}
			out = append(out, out[src:src+n]...)
		} else {
			n, err := r.readBitsReversed(2)
			if err != nil {
				break
			}
			for i := 0; i < n; i++ {
				c, err := r.readBits(8)
				if err != nil {
					break
				}
				out = append(out, byte(c))
			}
		}
		if len(out) > maxScoreXML {
			return nil, scoreErr("Guitar Pro 6 data is too large")
		}
	}
	return out, nil
}

// bcfsFiles lists the files of a BCFS container (data after "BCFS"): 4 KB
// sectors; an entry of type 2 is a file with its name at +4 (127 bytes),
// its size at +0x8c and its sector numbers from +0x94 (0-terminated).
func bcfsFiles(ctx context.Context, data []byte, want func(string) bool) (map[string][]byte, error) {
	const sector = 0x1000
	files := map[string][]byte{}
	get := func(off int) int {
		if off < 0 || off+4 > len(data) {
			return 0
		}
		return int(int32(binary.LittleEndian.Uint32(data[off:])))
	}
	total := 0
	for off := sector; off+3 < len(data); off += sector {
		if ctx.Err() != nil {
			return nil, scoreErr("took too long to read")
		}
		if get(off) != 2 {
			continue
		}
		if off+0x94 > len(data) {
			break
		}
		nameB := data[off+4 : off+4+127]
		if i := bytes.IndexByte(nameB, 0); i >= 0 {
			nameB = nameB[:i]
		}
		name := string(nameB)
		size := get(off + 0x8c)
		keep := want(name) && size >= 0 && size <= maxScoreXML
		var buf []byte
		last := off
		for i := 0; ; i++ {
			p := off + 0x94 + 4*i
			if p+4 > len(data) || i > maxScoreXML/sector {
				break
			}
			sec := get(p)
			if sec <= 0 {
				break
			}
			start := sec * sector
			if start+sector > len(data)+sector || start >= len(data) {
				break
			}
			if start > last {
				last = start
			}
			if keep && len(buf) < size {
				buf = append(buf, data[start:min(start+sector, len(data))]...)
			}
		}
		if keep {
			if len(buf) > size {
				buf = buf[:size]
			}
			total += len(buf)
			if total > maxScoreXML {
				return nil, scoreErr("Guitar Pro 6 data is too large")
			}
			files[name] = buf
		}
		// The next entry starts after this file's last sector.
		if last > off {
			off = last
		}
	}
	return files, nil
}

func parseGPX(ctx context.Context, data []byte) (ScoreMeta, error) {
	var fsys []byte
	if string(data[:4]) == "BCFZ" {
		out, err := bcfzDecompress(ctx, data)
		if err != nil {
			return ScoreMeta{}, err
		}
		fsys = out
	} else {
		fsys = data
	}
	if len(fsys) < 4 || string(fsys[:4]) != "BCFS" {
		return ScoreMeta{}, scoreErr("damaged Guitar Pro 6 file")
	}
	files, err := bcfsFiles(ctx, fsys[4:], func(n string) bool { return n == "score.gpif" })
	if err != nil {
		return ScoreMeta{}, err
	}
	gpif, ok := files["score.gpif"]
	if !ok {
		return ScoreMeta{}, scoreErr("no score inside the Guitar Pro 6 file")
	}
	m, err := parseGPIF(gpif)
	m.Format, m.Version = "gpx", "6"
	return m, err
}

// ---- Guitar Pro 7/8 (.gp) and zipped MusicXML (.mxl) ----

// zipEntry reads one entry of a zip, refusing anything that would
// decompress past limit (a zip bomb).
func zipEntry(f *zip.File, limit int64) ([]byte, error) {
	if f.UncompressedSize64 > uint64(limit) {
		return nil, scoreErr("%s is too large inside the zip", f.Name)
	}
	rc, err := f.Open()
	if err != nil {
		return nil, scoreErr("can't open %s inside the zip: %v", f.Name, err)
	}
	defer rc.Close()
	b, err := io.ReadAll(io.LimitReader(rc, limit+1))
	if err != nil {
		return nil, scoreErr("damaged zip: %v", err)
	}
	if int64(len(b)) > limit {
		return nil, scoreErr("%s is too large inside the zip", f.Name)
	}
	return b, nil
}

func parseScoreZip(ctx context.Context, data []byte, ext string) (ScoreMeta, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return ScoreMeta{}, scoreErr("damaged zip")
	}
	if len(zr.File) > maxZipEntries {
		return ScoreMeta{}, scoreErr("too many files inside")
	}
	byName := map[string]*zip.File{}
	for _, f := range zr.File {
		byName[f.Name] = f
	}
	if f := byName["Content/score.gpif"]; f != nil {
		b, err := zipEntry(f, maxScoreXML)
		if err != nil {
			return ScoreMeta{}, err
		}
		m, err := parseGPIF(b)
		m.Format = "gp"
		m.Version = "7"
		if v := byName["VERSION"]; v != nil {
			if vb, err := zipEntry(v, 64); err == nil {
				m.Version = strings.TrimSpace(string(vb))
			}
		}
		return m, err
	}
	// MusicXML: the root file named by META-INF/container.xml, else the first score.
	root := ""
	if f := byName["META-INF/container.xml"]; f != nil {
		if b, err := zipEntry(f, 1<<20); err == nil {
			var c struct {
				Rootfiles []struct {
					Path string `xml:"full-path,attr"`
				} `xml:"rootfiles>rootfile"`
			}
			if xml.Unmarshal(b, &c) == nil && len(c.Rootfiles) > 0 {
				root = c.Rootfiles[0].Path
			}
		}
	}
	if byName[root] == nil {
		root = ""
		for _, f := range zr.File {
			e := strings.ToLower(path.Ext(f.Name))
			if (e == ".xml" || e == ".musicxml") && !strings.HasPrefix(f.Name, "META-INF/") {
				root = f.Name
				break
			}
		}
	}
	if root == "" {
		return ScoreMeta{}, scoreErr("a zip without a Guitar Pro or MusicXML score in it")
	}
	b, err := zipEntry(byName[root], maxScoreXML)
	if err != nil {
		return ScoreMeta{}, err
	}
	m, err := parseMusicXML(ctx, b)
	m.Format = "mxl"
	return m, err
}

// ---- GPIF (score.gpif, Guitar Pro 6–8) ----

type gpifProperty struct {
	Name    string `xml:"name,attr"`
	Pitches string `xml:"Pitches"`
	Fret    string `xml:"Fret"`
}

type gpifDoc struct {
	Score struct {
		Title     string `xml:"Title"`
		SubTitle  string `xml:"SubTitle"`
		Artist    string `xml:"Artist"`
		Album     string `xml:"Album"`
		Words     string `xml:"Words"`
		Music     string `xml:"Music"`
		Copyright string `xml:"Copyright"`
		Tabber    string `xml:"Tabber"`
	} `xml:"Score"`
	MasterTrack struct {
		Automations []struct {
			Type  string `xml:"Type"`
			Bar   int    `xml:"Bar"`
			Value string `xml:"Value"`
		} `xml:"Automations>Automation"`
	} `xml:"MasterTrack"`
	Tracks []struct {
		Name          string `xml:"Name"`
		InstrumentSet struct {
			Type string `xml:"Type"`
		} `xml:"InstrumentSet"`
		Instrument struct {
			Ref string `xml:"ref,attr"`
		} `xml:"Instrument"`
		GeneralMidi struct {
			Table   string `xml:"table,attr"`
			Program string `xml:"Program"`
			Channel string `xml:"PrimaryChannel"`
		} `xml:"GeneralMidi"`
		MidiConnection struct {
			Channel string `xml:"PrimaryChannel"`
		} `xml:"MidiConnection"`
		Sounds []struct {
			Program string `xml:"MIDI>Program"`
		} `xml:"Sounds>Sound"`
		Properties []gpifProperty `xml:"Properties>Property"`
		Staves     []struct {
			Properties []gpifProperty `xml:"Properties>Property"`
		} `xml:"Staves>Staff"`
		Lyrics []struct {
			Text string `xml:"Text"`
		} `xml:"Lyrics>Line"`
	} `xml:"Tracks>Track"`
	MasterBars []struct {
		Time string `xml:"Time"`
		Key  struct {
			Count string `xml:"AccidentalCount"`
			Mode  string `xml:"Mode"`
		} `xml:"Key"`
		Repeat *struct {
			Start string `xml:"start,attr"`
			End   string `xml:"end,attr"`
			Count string `xml:"count,attr"`
		} `xml:"Repeat"`
	} `xml:"MasterBars>MasterBar"`
}

func atoi(s string) int {
	v, _ := strconv.Atoi(strings.TrimSpace(s))
	return v
}

func parseGPIF(b []byte) (ScoreMeta, error) {
	var d gpifDoc
	dec := xml.NewDecoder(bytes.NewReader(b))
	dec.Strict = false
	if err := dec.Decode(&d); err != nil {
		return ScoreMeta{}, scoreErr("damaged score.gpif: %v", err)
	}
	m := ScoreMeta{Title: d.Score.Title, Subtitle: d.Score.SubTitle, Artist: d.Score.Artist, Album: d.Score.Album,
		Words: d.Score.Words, Music: d.Score.Music, Copyright: d.Score.Copyright, Tabber: d.Score.Tabber}
	tempos := map[int]float64{}
	for _, a := range d.MasterTrack.Automations {
		if a.Type != "Tempo" {
			continue
		}
		f := strings.Fields(a.Value)
		if len(f) == 0 {
			continue
		}
		v, err := strconv.ParseFloat(f[0], 64)
		if err != nil || v <= 0 || v > 1000 {
			continue
		}
		if _, ok := tempos[a.Bar]; !ok {
			tempos[a.Bar] = v
		}
		if a.Bar == 0 && m.Tempo == 0 {
			m.Tempo = int(math.Round(v))
		}
	}
	var lyrics []string
	for _, t := range d.Tracks {
		st := ScoreTrack{Name: t.Name}
		typ := strings.ToLower(t.InstrumentSet.Type + " " + t.Instrument.Ref)
		st.Percussion = strings.Contains(typ, "drum") || strings.Contains(typ, "percussion") ||
			strings.EqualFold(t.GeneralMidi.Table, "Percussion")
		prog := -1
		for _, s := range t.Sounds {
			if s.Program != "" {
				prog = atoi(s.Program)
				break
			}
		}
		if prog < 0 && t.GeneralMidi.Program != "" {
			prog = atoi(t.GeneralMidi.Program)
		}
		st.Program = max(prog, 0)
		ch := t.MidiConnection.Channel
		if ch == "" {
			ch = t.GeneralMidi.Channel
		}
		if ch != "" && atoi(ch) == 9 {
			st.Percussion = true
		}
		props := t.Properties
		if len(t.Staves) > 0 {
			props = append(append([]gpifProperty{}, t.Staves[0].Properties...), props...)
		}
		for _, p := range props {
			switch p.Name {
			case "Tuning":
				if st.Tuning == nil {
					for _, f := range strings.Fields(p.Pitches) {
						if v := atoi(f); v >= 0 && v < 128 && len(st.Tuning) < 12 {
							st.Tuning = append(st.Tuning, v)
						}
					}
					// GPIF lists the lowest string first.
					for i, j := 0, len(st.Tuning)-1; i < j; i, j = i+1, j-1 {
						st.Tuning[i], st.Tuning[j] = st.Tuning[j], st.Tuning[i]
					}
				}
			case "CapoFret":
				if st.Capo == 0 {
					st.Capo = atoi(p.Fret)
				}
			}
		}
		if m.Lyrics == "" {
			for _, l := range t.Lyrics {
				if s := strings.TrimSpace(l.Text); s != "" {
					lyrics = append(lyrics, s)
				}
			}
		}
		m.Tracks = append(m.Tracks, st)
		if len(m.Tracks) >= maxScoreTracks {
			break
		}
	}
	m.Lyrics = strings.Join(lyrics, "\n")
	if len(m.Tracks) == 0 {
		return m, scoreErr("no tracks")
	}
	m.Bars = len(d.MasterBars)
	bars := make([]barTiming, 0, len(d.MasterBars))
	for i, mb := range d.MasterBars {
		b := barTiming{num: 4, den: 4, tempo: tempos[i]}
		if n, dn, ok := strings.Cut(strings.TrimSpace(mb.Time), "/"); ok {
			b.num, b.den = atoi(n), atoi(dn)
		}
		if i == 0 {
			m.TimeSignature = fmt.Sprintf("%d/%d", b.num, b.den)
			if mb.Key.Count != "" {
				m.Key = gpKey(atoi(mb.Key.Count), strings.EqualFold(mb.Key.Mode, "minor"))
			}
		}
		if mb.Repeat != nil {
			b.repeatStart = mb.Repeat.Start == "true"
			if mb.Repeat.End == "true" {
				b.repeatPlays = max(atoi(mb.Repeat.Count), 2)
			}
		}
		bars = append(bars, b)
		if len(bars) > maxScoreBars {
			break
		}
	}
	m.DurationSec = estimateDuration(bars, float64(m.Tempo))
	return m, nil
}

// ---- MusicXML ----

type mxmlAttributes struct {
	Key struct {
		Fifths string `xml:"fifths"`
		Mode   string `xml:"mode"`
	} `xml:"key"`
	Time struct {
		Beats    string `xml:"beats"`
		BeatType string `xml:"beat-type"`
	} `xml:"time"`
	StaffDetails struct {
		Lines   string `xml:"staff-lines"`
		Capo    string `xml:"capo"`
		Tunings []struct {
			Line   string `xml:"line,attr"`
			Step   string `xml:"tuning-step"`
			Alter  string `xml:"tuning-alter"`
			Octave string `xml:"tuning-octave"`
		} `xml:"staff-tuning"`
	} `xml:"staff-details"`
	Clef []struct {
		Sign string `xml:"sign"`
	} `xml:"clef"`
}

type mxmlDoc struct {
	XMLName       xml.Name
	WorkTitle     string `xml:"work>work-title"`
	MovementTitle string `xml:"movement-title"`
	Creators      []struct {
		Type string `xml:"type,attr"`
		Name string `xml:",chardata"`
	} `xml:"identification>creator"`
	Rights   string `xml:"identification>rights"`
	PartList []struct {
		ID         string `xml:"id,attr"`
		Name       string `xml:"part-name"`
		Instrument string `xml:"score-instrument>instrument-name"`
		Program    string `xml:"midi-instrument>midi-program"`
		Channel    string `xml:"midi-instrument>midi-channel"`
		Unpitched  string `xml:"midi-instrument>midi-unpitched"`
	} `xml:"part-list>score-part"`
	Parts []struct {
		ID       string `xml:"id,attr"`
		Measures []struct {
			Attributes []mxmlAttributes `xml:"attributes"`
			Sounds     []struct {
				Tempo string `xml:"tempo,attr"`
			} `xml:"direction>sound"`
			Sound []struct {
				Tempo string `xml:"tempo,attr"`
			} `xml:"sound"`
			Notes []struct {
				Lyrics []struct {
					Number   string `xml:"number,attr"`
					Syllabic string `xml:"syllabic"`
					Text     string `xml:"text"`
				} `xml:"lyric"`
			} `xml:"note"`
		} `xml:"measure"`
	} `xml:"part"`
}

var stepSemis = map[string]int{"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}

func parseMusicXML(ctx context.Context, b []byte) (ScoreMeta, error) {
	var d mxmlDoc
	dec := xml.NewDecoder(bytes.NewReader(b))
	dec.Strict = false
	dec.CharsetReader = func(label string, in io.Reader) (io.Reader, error) {
		switch strings.ToLower(label) {
		case "utf-8", "us-ascii", "ascii", "iso-8859-1", "latin1", "windows-1252":
			return in, nil
		}
		return nil, fmt.Errorf("unsupported encoding %s", label)
	}
	if err := dec.Decode(&d); err != nil {
		return ScoreMeta{}, scoreErr("damaged MusicXML: %v", err)
	}
	if d.XMLName.Local != "score-partwise" && d.XMLName.Local != "score-timewise" {
		return ScoreMeta{}, scoreErr("not a MusicXML score")
	}
	if ctx.Err() != nil {
		return ScoreMeta{}, scoreErr("took too long to read")
	}
	m := ScoreMeta{Title: d.WorkTitle, Copyright: d.Rights}
	if m.Title == "" {
		m.Title = d.MovementTitle
	} else if d.MovementTitle != "" && d.MovementTitle != d.WorkTitle {
		m.Subtitle = d.MovementTitle
	}
	for _, c := range d.Creators {
		switch strings.ToLower(c.Type) {
		case "composer", "artist", "":
			if m.Artist == "" {
				m.Artist = c.Name
			}
		case "lyricist", "poet":
			m.Words = c.Name
		case "arranger", "transcriber":
			if m.Tabber == "" {
				m.Tabber = c.Name
			}
		}
	}
	partIdx := map[string]int{}
	for _, p := range d.PartList {
		name := p.Name
		if name == "" {
			name = p.Instrument
		}
		t := ScoreTrack{Name: name, Program: max(atoi(p.Program)-1, 0), Percussion: atoi(p.Channel) == 10 || p.Unpitched != ""}
		partIdx[p.ID] = len(m.Tracks)
		m.Tracks = append(m.Tracks, t)
	}
	var lyrics []string
	for pi, p := range d.Parts {
		ti, ok := partIdx[p.ID]
		if !ok {
			continue
		}
		t := &m.Tracks[ti]
		var line []string
		var bars []barTiming
		num, den := 4, 4
		for mi, ms := range p.Measures {
			var tempo float64
			for _, a := range ms.Attributes {
				if a.Time.Beats != "" {
					num, den = atoi(a.Time.Beats), atoi(a.Time.BeatType)
				}
				if mi == 0 && pi == 0 && a.Key.Fifths != "" {
					m.Key = keyName(atoi(a.Key.Fifths), strings.EqualFold(a.Key.Mode, "minor"))
				}
				for _, c := range a.Clef {
					if strings.EqualFold(c.Sign, "percussion") {
						t.Percussion = true
					}
				}
				if len(a.StaffDetails.Tunings) > 0 && t.Tuning == nil {
					type lt struct{ line, midi int }
					var ts []lt
					for _, x := range a.StaffDetails.Tunings {
						s, ok := stepSemis[strings.ToUpper(strings.TrimSpace(x.Step))]
						if !ok {
							continue
						}
						ts = append(ts, lt{atoi(x.Line), (atoi(x.Octave)+1)*12 + s + atoi(x.Alter)})
					}
					// Line 1 is the lowest string; we list the highest first.
					for i := len(ts) - 1; i >= 0; i-- {
						if ts[i].midi >= 0 && ts[i].midi < 128 && len(t.Tuning) < 12 {
							t.Tuning = append(t.Tuning, ts[i].midi)
						}
					}
				}
				if a.StaffDetails.Capo != "" {
					t.Capo = atoi(a.StaffDetails.Capo)
				}
			}
			for _, s := range append(ms.Sounds, ms.Sound...) {
				if v, err := strconv.ParseFloat(s.Tempo, 64); err == nil && v > 0 && v < 1000 {
					if m.Tempo == 0 {
						m.Tempo = int(math.Round(v))
					}
					if tempo == 0 {
						tempo = v
					}
				}
			}
			if pi == 0 {
				if mi == 0 {
					m.TimeSignature = fmt.Sprintf("%d/%d", num, den)
				}
				bars = append(bars, barTiming{num: num, den: den, tempo: tempo})
			}
			for _, n := range ms.Notes {
				for _, l := range n.Lyrics {
					if l.Number != "" && l.Number != "1" {
						continue
					}
					w := strings.TrimSpace(l.Text)
					if w == "" {
						continue
					}
					if l.Syllabic == "begin" || l.Syllabic == "middle" {
						w += "-"
					}
					line = append(line, w)
				}
			}
		}
		if pi == 0 {
			m.Bars = len(bars)
			m.DurationSec = estimateDuration(bars, float64(m.Tempo))
		}
		if len(line) > 0 && len(lyrics) == 0 {
			lyrics = append(lyrics, strings.ReplaceAll(strings.Join(line, " "), "- ", "-"))
		}
	}
	m.Lyrics = strings.Join(lyrics, "\n")
	if len(m.Tracks) == 0 {
		return m, scoreErr("no parts")
	}
	return m, nil
}

// ---- alphaTex ----

var (
	texTag    = regexp.MustCompile(`\\(title|subtitle|artist|album|words|music|copyright|tab|tempo|capo|track|lyrics|ts|instrument|tuning)\b\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(\([^)]*\))|(-?\d+(?:\s+\d+)?)|(\S+))?`)
	texNoteRE = regexp.MustCompile(`(?i)^([A-G])(#|b)?(-?\d)$`)
)

func parseAlphaTex(data []byte) (ScoreMeta, error) {
	if !utf8.Valid(data) {
		return ScoreMeta{}, scoreErr("not a text file")
	}
	s := string(data)
	m := ScoreMeta{Format: "alphatex"}
	var cur *ScoreTrack
	bars := 0
	for _, x := range texTag.FindAllStringSubmatch(s, 5000) {
		val := x[2] + x[3] + x[5] + x[6]
		val = strings.ReplaceAll(val, `\"`, `"`)
		switch x[1] {
		case "title":
			m.Title = val
		case "subtitle":
			m.Subtitle = val
		case "artist":
			m.Artist = val
		case "album":
			m.Album = val
		case "words":
			m.Words = val
		case "music":
			m.Music = val
		case "copyright":
			m.Copyright = val
		case "tab":
			m.Tabber = val
		case "tempo":
			if cur == nil {
				m.Tempo = atoi(strings.Fields(val + " 0")[0])
			}
		case "ts":
			if f := strings.Fields(val); len(f) == 2 && m.TimeSignature == "" {
				m.TimeSignature = f[0] + "/" + f[1]
			}
		case "track":
			m.Tracks = append(m.Tracks, ScoreTrack{Name: val, Program: 25})
			cur = &m.Tracks[len(m.Tracks)-1]
		case "instrument":
			if cur != nil {
				if v, err := strconv.Atoi(strings.TrimSpace(val)); err == nil {
					cur.Program = v
				} else if strings.Contains(strings.ToLower(val), "drum") || strings.Contains(strings.ToLower(val), "percussion") {
					cur.Percussion = true
				}
			}
		case "capo":
			if cur != nil {
				cur.Capo = atoi(val)
			} else {
				m.Capo = atoi(val)
			}
		case "lyrics":
			if m.Lyrics == "" {
				m.Lyrics = val
			}
		case "tuning":
			if cur == nil {
				cur = &ScoreTrack{Program: 25}
				m.Tracks = append(m.Tracks, *cur)
				cur = &m.Tracks[len(m.Tracks)-1]
			}
			for _, n := range strings.Fields(strings.Trim(x[4], "()")) {
				if mm := texNoteRE.FindStringSubmatch(n); mm != nil {
					v := (atoi(mm[3])+1)*12 + stepSemis[strings.ToUpper(mm[1])]
					switch mm[2] {
					case "#":
						v++
					case "b":
						v--
					}
					cur.Tuning = append(cur.Tuning, v)
				} else if strings.EqualFold(n, "piano") || strings.EqualFold(n, "none") {
					cur.Tuning = nil
					break
				}
			}
		}
	}
	if len(m.Tracks) == 0 {
		m.Tracks = []ScoreTrack{{Name: "", Program: 25, Tuning: []int{64, 59, 55, 50, 45, 40}}}
	}
	for i := range m.Tracks {
		if m.Tracks[i].Tuning == nil && !m.Tracks[i].Percussion {
			m.Tracks[i].Tuning = []int{64, 59, 55, 50, 45, 40}
		}
	}
	// Bars: the body after the metadata dot, split on '|' (first track's).
	if i := strings.Index(s, "\n."); i >= 0 {
		body := s[i+2:]
		if j := strings.Index(body, `\track`); j >= 0 {
			if k := strings.Index(body[j+6:], `\track`); k >= 0 {
				body = body[:j+6+k]
			}
		}
		bars = strings.Count(body, "|")
		if strings.TrimSpace(body[strings.LastIndex(body, "|")+1:]) != "" {
			bars++
		}
	}
	m.Bars = bars
	num, den := 4, 4
	if n, d, ok := strings.Cut(m.TimeSignature, "/"); ok {
		num, den = atoi(n), atoi(d)
	} else {
		m.TimeSignature = "4/4"
	}
	tb := make([]barTiming, bars)
	for i := range tb {
		tb[i] = barTiming{num: num, den: den}
	}
	tempo := m.Tempo
	if tempo == 0 {
		tempo = 120
	}
	m.DurationSec = estimateDuration(tb, float64(tempo))
	return m, nil
}

// ---- Names from the file system ----

var (
	copySuffixRE  = regexp.MustCompile(`(?i)\s*(?:[\(\[]\s*(?:\d{1,3}|v\s*\d{1,3}|ver(?:sion)?\.?\s*\d{1,3}|copy|guitar pro\s*\d?|gp\d?)\s*[\)\]]|[ _-]+v\d{1,3}|[ _-]+ver\d{1,3}|\s+-\s+copy|_\d{1,2})$`)
	junkTextRE    = regexp.MustCompile(`(?i)^(?:untitled|unknown|unknown artist|unknown title|new song|new score|no title|title|artist|song|score|track\s*\d*|various|various artists|va|n/?a|none|-|\?+|tab|tabs|guitar pro.*|www\..*|.*\.(?:com|net|org|ru)\b.*|\d+)$`)
	junkFolderRE  = regexp.MustCompile(`(?i)^(?:[a-z0-9]|[a-z]-[a-z]|0-9|#|gp\d?|gpx|guitar ?pro.*|tabs?|guitar tabs?|songs?|scores?|music|misc|other|others|new folder.*|downloads?|import|imports|unsorted|various|various artists|collection|library|files|data|\.|\d{1,4})$`)
	underscoresRE = regexp.MustCompile(`[_]+`)
	albumFolderRE = regexp.MustCompile(`^\d{4}\b`)
	// A syllable break inside a word ("Hel-lo", "Hel- lo"): words are indexed whole.
	syllableRE = regexp.MustCompile(`(\p{L})-[ \t]*(\p{L})`)
)

// junkText says an embedded title or artist is useless: empty, a
// placeholder ("Untitled", "Track 1"), a web address, or just a number.
func junkText(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" || utf8.RuneCountInString(s) > 200 {
		return true
	}
	if !strings.ContainsFunc(s, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) {
		return true
	}
	return junkTextRE.MatchString(s)
}

// tidyFileName turns a file or folder name into words: underscores to
// spaces, copy markers ("(2)", "_v2", " - Copy") dropped, and all-lower or
// all-upper names title-cased.
func tidyFileName(s string) string {
	s = underscoresRE.ReplaceAllString(s, " ")
	for i := 0; i < 3; i++ {
		t := copySuffixRE.ReplaceAllString(s, "")
		if t == s {
			break
		}
		s = t
	}
	s = strings.Join(strings.Fields(s), " ")
	if s == strings.ToLower(s) || s == strings.ToUpper(s) {
		s = titleCase(s)
	}
	return s
}

func titleCase(s string) string {
	words := strings.Fields(strings.ToLower(s))
	for i, w := range words {
		r, n := utf8.DecodeRuneInString(w)
		words[i] = string(unicode.ToUpper(r)) + w[n:]
	}
	return strings.Join(words, " ")
}

// nameFromPath guesses artist and title from where a file sits:
// "Artist - Title.gp5", "Artist/Title.gp5", "Artist/Album/Title.gp5",
// "A/Artist/Title (2).gp5" or "artist-title.gp5". rel is the path relative
// to what was imported, with forward slashes.
func nameFromPath(rel string) (artist, title string) {
	rel = strings.ReplaceAll(rel, `\`, "/")
	dir, file := path.Split(rel)
	rawBase := strings.TrimSuffix(file, path.Ext(file))
	base := tidyFileName(rawBase)
	var folders []string
	for _, f := range strings.Split(strings.Trim(dir, "/"), "/") {
		if f = strings.TrimSpace(f); f != "" && f != "." && f != ".." {
			folders = append(folders, f)
		}
	}
	if a, t, ok := strings.Cut(base, " - "); ok && strings.TrimSpace(a) != "" && strings.TrimSpace(t) != "" {
		return strings.TrimSpace(a), strings.TrimSpace(t)
	}
	// The nearest folder that names an artist: Artist/Title or Artist/Album/Title
	// (an album folder looks like "2001 - Album" or sits under another name).
	for i := len(folders) - 1; i >= 0 && i >= len(folders)-2; i-- {
		f := tidyFileName(folders[i])
		if junkFolderRE.MatchString(f) || junkText(f) {
			continue
		}
		if i == len(folders)-1 && len(folders) >= 2 {
			// Artist/Album/Title: a parent that isn't junk wins over an album-ish folder.
			p := tidyFileName(folders[i-1])
			if !junkFolderRE.MatchString(p) && !junkText(p) && (albumFolderRE.MatchString(f) || strings.Contains(f, " - ")) {
				f = p
			}
		}
		t := base
		// "Metallica/Metallica - One" or "Metallica/metallica-one".
		low := strings.ToLower(t)
		for _, sep := range []string{" - ", "-", " "} {
			if p := strings.ToLower(f) + sep; strings.HasPrefix(low, p) && len(t) > len(p) {
				t = tidyFileName(strings.TrimSpace(t[len(p):]))
				break
			}
		}
		return f, t
	}
	if a, t, ok := strings.Cut(rawBase, "-"); ok && strings.TrimSpace(a) != "" && strings.TrimSpace(t) != "" && !strings.Contains(rawBase, " ") {
		return tidyFileName(a), tidyFileName(t)
	}
	return "", base
}

// pickNames decides a file song's title and artist: what the file says,
// unless it's empty or junk, then what its name and folders say.
func pickNames(m ScoreMeta, rel string) (artist, title string) {
	fa, ft := nameFromPath(rel)
	title, artist = m.Title, m.Artist
	if junkText(title) {
		title = ft
	}
	if junkText(artist) {
		artist = fa
		if junkText(artist) {
			artist = ""
		}
	}
	if junkText(title) {
		title = "Untitled"
	}
	return artist, title
}
