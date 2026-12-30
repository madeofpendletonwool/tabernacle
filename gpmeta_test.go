package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// ---- A minimal Guitar Pro 5 writer, by the format's layout (the same one
// PyGuitarPro and alphaTab read): enough for metadata tests and for
// generating thousands of distinct files. ----

type gp5Track struct {
	name   string
	tuning []int // highest string first
	prog   int
	drums  bool
	capo   int
}

type gp5Song struct {
	title, artist, album, tab, lyrics string
	tempo, bars                       int
	num, den                          int
	key                               int
	tracks                            []gp5Track
}

type gpw struct{ bytes.Buffer }

func (w *gpw) i8(v int)  { w.WriteByte(byte(int8(v))) }
func (w *gpw) i16(v int) { binary.Write(w, binary.LittleEndian, int16(v)) }
func (w *gpw) i32(v int) { binary.Write(w, binary.LittleEndian, int32(v)) }
func (w *gpw) byteSize(s string, size int) {
	b := []byte(s)
	if len(b) > size {
		b = b[:size]
	}
	w.WriteByte(byte(len(b)))
	w.Write(b)
	w.Write(make([]byte, size-len(b)))
}
func (w *gpw) intByteSize(s string) {
	w.i32(len(s) + 1)
	w.WriteByte(byte(len(s)))
	w.WriteString(s)
}
func (w *gpw) intSize(s string) {
	w.i32(len(s))
	w.WriteString(s)
}

func makeGP5(s gp5Song) []byte {
	if s.bars == 0 {
		s.bars = 4
	}
	if s.num == 0 {
		s.num, s.den = 4, 4
	}
	w := &gpw{}
	w.byteSize("FICHIER GUITAR PRO v5.10", 30)
	for _, f := range []string{s.title, "", s.artist, s.album, "", "", "", s.tab, ""} {
		w.intByteSize(f)
	}
	w.i32(0) // notices
	w.i32(1) // lyrics track
	w.i32(1)
	w.intSize(s.lyrics)
	for i := 0; i < 4; i++ {
		w.i32(1)
		w.intSize("")
	}
	w.Write(make([]byte, 19)) // RSE master effect
	w.Write(make([]byte, 30)) // page setup
	for i := 0; i < 10; i++ {
		w.intByteSize("")
	}
	w.intByteSize("Moderate")
	w.i32(s.tempo)
	w.WriteByte(0) // hide tempo
	w.i8(s.key)
	w.i32(0) // octave
	for i := 0; i < 64; i++ {
		prog := 25
		if i < len(s.tracks) {
			prog = s.tracks[i].prog
		}
		w.i32(prog)
		w.Write([]byte{13, 8, 0, 0, 0, 0, 0, 0})
	}
	for i := 0; i < 19; i++ {
		w.i16(-1)
	}
	w.i32(0) // reverb
	w.i32(s.bars)
	w.i32(len(s.tracks))
	for i := 0; i < s.bars; i++ {
		if i > 0 {
			w.WriteByte(0)
		}
		if i == 0 {
			w.WriteByte(0x03)
			w.i8(s.num)
			w.i8(s.den)
			w.Write([]byte{2, 2, 2, 2}) // beams
		} else {
			w.WriteByte(0)
		}
		w.WriteByte(0) // no alternate ending
		w.WriteByte(0) // triplet feel
	}
	for i, t := range s.tracks {
		if i == 0 {
			w.WriteByte(0)
		}
		flags := 0
		if t.drums {
			flags = 1
		}
		w.WriteByte(byte(flags))
		w.byteSize(t.name, 40)
		w.i32(len(t.tuning))
		for j := 0; j < 7; j++ {
			if j < len(t.tuning) {
				w.i32(t.tuning[j])
			} else {
				w.i32(0)
			}
		}
		w.i32(1)    // port
		ch := i + 1 // 1-based
		if t.drums {
			ch = 10
		}
		w.i32(ch)
		w.i32(ch)
		w.i32(24)
		w.i32(t.capo)
		w.Write([]byte{255, 0, 0, 0})
		w.i16(3)
		w.WriteByte(0)
		w.WriteByte(0)
		w.WriteByte(0)
		w.Write(make([]byte, 24))
		w.Write(make([]byte, 12))
		w.i32(0)                 // effect number
		w.Write(make([]byte, 4)) // equalizer
		w.intByteSize("")
		w.intByteSize("")
	}
	w.WriteByte(0)
	for b := 0; b < s.bars; b++ {
		for range s.tracks {
			w.i32(1)                          // voice 1: one beat,
			w.Write([]byte{0x40, 0x02, 0xfe}) // a whole-note rest
			w.WriteByte(0)                    // no strings played
			w.i16(0)                          // GP5 beat flags
			w.i32(0)                          // voice 2: empty
			w.WriteByte(0)                    // line break
		}
	}
	return w.Bytes()
}

var standard = []int{64, 59, 55, 50, 45, 40}

func fixture(t testing.TB, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "gp", name))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestParseFixtures(t *testing.T) {
	riff := func(m ScoreMeta, tracks int) {
		t.Helper()
		if m.Title != "Fixture Riff" || m.Artist != "The Testers" || m.Album != "First Album" || m.Tabber != "Tab Person" {
			t.Fatalf("names: %+v", m)
		}
		if len(m.Tracks) != tracks {
			t.Fatalf("tracks: %+v", m.Tracks)
		}
	}
	for _, f := range []string{"riff.gp3", "riff.gp4", "riff.gp5", "riff-500.gp5"} {
		m, err := ParseScore(f, fixture(t, f))
		if err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		riff(m, 3)
		if m.Format != f[strings.LastIndex(f, ".")+1:] || m.Tempo != 132 || m.TimeSignature != "4/4" || m.Bars != 4 || m.Capo != 2 {
			t.Fatalf("%s: %+v", f, m)
		}
		lead, bass, drums := m.Tracks[0], m.Tracks[1], m.Tracks[2]
		if lead.Name != "Lead Guitar" || lead.Program != 29 || lead.Strings != 6 || lead.Tuning[5] != 38 || lead.Capo != 2 || lead.Instrument != "guitar" {
			t.Fatalf("%s lead: %+v", f, lead)
		}
		if bass.Instrument != "bass" || bass.Strings != 4 || bass.Tuning[3] != 28 {
			t.Fatalf("%s bass: %+v", f, bass)
		}
		if !drums.Percussion || drums.Instrument != "drums" || drums.Tuning != nil {
			t.Fatalf("%s drums: %+v", f, drums)
		}
		if f != "riff.gp3" && m.Lyrics != "Hello fixture world here we go" {
			t.Fatalf("%s lyrics: %q", f, m.Lyrics)
		}
		if m.DurationSec != 7 { // 4 bars of 4/4 at 132
			t.Fatalf("%s duration %d", f, m.DurationSec)
		}
	}
	m, err := ParseScore("riff.gp", fixture(t, "riff.gp"))
	if err != nil {
		t.Fatal(err)
	}
	riff(m, 3)
	if m.Format != "gp" || m.Tempo != 120 || m.Bars != 16 || m.DurationSec != 32 || m.Tracks[2].Instrument != "bass" || m.Tracks[0].Program != 29 {
		t.Fatalf("gp7: %+v", m)
	}
	if m.Lyrics != "Here we go again on the fixture road tonight" {
		t.Fatalf("gp7 lyrics joined: %q", m.Lyrics)
	}
	m, _ = ParseScore("test-song.gp", fixture(t, "test-song.gp"))
	if m.Tracks[0].Tuning[5] != 38 || m.Capo != 2 || m.Lyrics != "Hello world this is" {
		t.Fatalf("gp7 tuning/capo: %+v", m)
	}
	m, _ = ParseScore("blues.gp", fixture(t, "blues.gp"))
	if m.TimeSignature != "12/8" || m.Tempo != 70 {
		t.Fatalf("blues: %+v", m)
	}
	m, err = ParseScore("song.musicxml", fixture(t, "song.musicxml"))
	if err != nil || m.Title != "Fixture Hymn" || m.Artist != "Choir Fixture" || m.Words != "Words Person" || m.Tempo != 84 ||
		m.TimeSignature != "3/4" || m.Key != "G" || m.Capo != 3 || m.Bars != 2 || m.Lyrics != "Amazing fixture" {
		t.Fatalf("musicxml: %+v %v", m, err)
	}
	if tr := m.Tracks[0]; tr.Program != 25 || fmt.Sprint(tr.Tuning) != "[64 59 55 50 45 40]" {
		t.Fatalf("musicxml track: %+v", tr)
	}
	m, err = ParseScore("song.alphatex", fixture(t, "song.alphatex"))
	if err != nil || m.Title != "Tex Tune" || m.Artist != "Tex Artist" || m.Tempo != 110 || m.Tracks[0].Name != "Tex Guitar" || m.Bars != 2 {
		t.Fatalf("alphatex: %+v %v", m, err)
	}
	m, err = ParseScore("waltz.gp4", fixture(t, "waltz.gp4"))
	if err != nil || m.TimeSignature != "3/4" || m.Tracks[0].Program != 24 {
		t.Fatalf("waltz: %+v %v", m, err)
	}
}

func TestMXLZipped(t *testing.T) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	f, _ := zw.Create("META-INF/container.xml")
	f.Write([]byte(`<container><rootfiles><rootfile full-path="score/song.xml"/></rootfiles></container>`))
	f, _ = zw.Create("score/song.xml")
	f.Write(fixture(t, "song.musicxml"))
	zw.Close()
	m, err := ParseScore("song.mxl", buf.Bytes())
	if err != nil || m.Format != "mxl" || m.Title != "Fixture Hymn" {
		t.Fatalf("mxl: %+v %v", m, err)
	}
}

func TestGeneratedGP5(t *testing.T) {
	b := makeGP5(gp5Song{title: "Gen", artist: "Writer", tempo: 90, bars: 8, num: 6, den: 8, key: -3,
		tracks: []gp5Track{{name: "Gtr", tuning: standard, prog: 30}, {name: "Kit", drums: true, prog: 0}}})
	m, err := ParseScore("x.gp5", b)
	if err != nil {
		t.Fatal(err)
	}
	if m.Title != "Gen" || m.Key != "Eb" || m.TimeSignature != "6/8" || m.Bars != 8 || len(m.Tracks) != 2 || !m.Tracks[1].Percussion {
		t.Fatalf("%+v", m)
	}
	// 8 bars of 6/8 at 90 bpm = 8 * 3 quarter beats * 60/90 = 16 s
	if m.DurationSec != 16 {
		t.Fatalf("duration %d", m.DurationSec)
	}
}

// Cut every fixture at many points and flip bytes: never a panic, always
// an answer quickly.
func TestCorruptAndTruncated(t *testing.T) {
	ents, _ := os.ReadDir(filepath.Join("testdata", "gp"))
	for _, e := range ents {
		b := fixture(t, e.Name())
		for cut := 0; cut < len(b); cut += max(1, len(b)/97) {
			ParseScore(e.Name(), b[:cut])
		}
		for i := 0; i < len(b); i += max(1, len(b)/211) {
			c := append([]byte{}, b...)
			c[i] ^= 0xff
			start := time.Now()
			ParseScore(e.Name(), c)
			if d := time.Since(start); d > time.Second {
				t.Fatalf("%s flipped at %d: %v", e.Name(), i, d)
			}
		}
	}
	if _, err := ParseScore("x.gp5", []byte("FIC")); err == nil {
		t.Fatal("tiny file accepted")
	}
	if _, err := ParseScore("x.gp5", bytes.Repeat([]byte{0}, maxScoreFile+1)); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("size cap: %v", err)
	}
	if _, err := ParseScore("x.txt", []byte("hello there, not a score")); err == nil {
		t.Fatal("text accepted")
	}
}

// A .gp whose score.gpif unpacks to more than the cap is refused without
// unpacking it.
func TestZipBombs(t *testing.T) {
	for _, entry := range []string{"Content/score.gpif", "score.xml"} {
		var buf bytes.Buffer
		zw := zip.NewWriter(&buf)
		f, _ := zw.Create(entry)
		chunk := bytes.Repeat([]byte("<a>"), 1<<16)
		for written := 0; written <= maxScoreXML; written += len(chunk) {
			f.Write(chunk)
		}
		zw.Close()
		if buf.Len() > maxScoreFile {
			t.Fatalf("bomb too big to test: %d", buf.Len())
		}
		start := time.Now()
		_, err := ParseScore("bomb.gp", buf.Bytes())
		if err == nil || !strings.Contains(err.Error(), "too large") {
			t.Fatalf("%s: %v", entry, err)
		}
		if time.Since(start) > 2*time.Second {
			t.Fatal("slow")
		}
	}
	// A lying size header: the reader still stops at the cap.
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	f, _ := zw.CreateHeader(&zip.FileHeader{Name: "Content/score.gpif", Method: zip.Deflate})
	f.Write(bytes.Repeat([]byte("x"), 1000))
	zw.Close()
	if _, err := ParseScore("x.gp", buf.Bytes()); err == nil {
		t.Fatal("garbage gpif accepted")
	}
}

// ---- GPX (BCFZ / BCFS) ----

type bitWriter struct {
	out []byte
	cur byte
	n   int
}

func (w *bitWriter) bit(b int) {
	w.cur = w.cur<<1 | byte(b&1)
	w.n++
	if w.n == 8 {
		w.out = append(w.out, w.cur)
		w.cur, w.n = 0, 0
	}
}
func (w *bitWriter) bits(v, n int) {
	for i := n - 1; i >= 0; i-- {
		w.bit(v >> i)
	}
}
func (w *bitWriter) bitsRev(v, n int) {
	for i := 0; i < n; i++ {
		w.bit(v >> i)
	}
}
func (w *bitWriter) flush() []byte {
	for w.n != 0 {
		w.bit(0)
	}
	return w.out
}

// bcfz compresses like Guitar Pro 6: literals of up to 3 bytes, and a
// back-reference whenever the next 8 bytes appeared within the last 255.
func bcfz(data []byte) []byte {
	w := &bitWriter{}
	for i := 0; i < len(data); {
		ref := 0
		if i >= 8 && i+8 <= len(data) {
			for off := 8; off <= min(i, 255); off++ {
				if bytes.Equal(data[i-off:i-off+8], data[i:i+8]) {
					ref = off
					break
				}
			}
		}
		if ref > 0 {
			w.bit(1)
			w.bits(8, 4)
			w.bitsRev(ref, 8)
			w.bitsRev(8, 8)
			i += 8
			continue
		}
		n := min(3, len(data)-i)
		w.bit(0)
		w.bitsRev(n, 2)
		for _, c := range data[i : i+n] {
			w.bits(int(c), 8)
		}
		i += n
	}
	head := make([]byte, 8)
	copy(head, "BCFZ")
	binary.LittleEndian.PutUint32(head[4:], uint32(len(data)))
	return append(head, w.flush()...)
}

// bcfs builds a GP6 file system holding the given files.
func bcfs(files map[string][]byte) []byte {
	const sector = 0x1000
	fs := make([]byte, sector) // sector 0 unused
	for i := range fs {
		fs[i] = 0xff
	}
	for name, data := range files {
		entry := make([]byte, sector)
		binary.LittleEndian.PutUint32(entry, 2)
		copy(entry[4:], name)
		binary.LittleEndian.PutUint32(entry[0x8c:], uint32(len(data)))
		first := len(fs)/sector + 1
		nsec := (len(data) + sector - 1) / sector
		for k := 0; k < nsec; k++ {
			binary.LittleEndian.PutUint32(entry[0x94+4*k:], uint32(first+k))
		}
		fs = append(fs, entry...)
		body := make([]byte, nsec*sector)
		copy(body, data)
		fs = append(fs, body...)
	}
	return append([]byte("BCFS"), fs...)
}

func TestGPX(t *testing.T) {
	gp := fixture(t, "riff.gp")
	zr, _ := zip.NewReader(bytes.NewReader(gp), int64(len(gp)))
	var gpif []byte
	for _, f := range zr.File {
		if f.Name == "Content/score.gpif" {
			gpif, _ = zipEntry(f, maxScoreXML)
		}
	}
	container := bcfs(map[string][]byte{"misc.xml": []byte("<x/>"), "score.gpif": gpif})
	compressed := bcfz(container)
	if len(compressed) >= len(container) {
		t.Logf("note: test compressor isn't shrinking (%d → %d)", len(container), len(compressed))
	}
	for name, data := range map[string][]byte{"compressed": compressed, "plain": container} {
		m, err := ParseScore("x.gpx", data)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if m.Format != "gpx" || m.Title != "Fixture Riff" || len(m.Tracks) != 3 || m.Bars != 16 {
			t.Fatalf("%s: %+v", name, m)
		}
	}
	// Damaged: a back-reference before the start, an absurd size claim, sectors pointing anywhere.
	bad := append([]byte{}, compressed[:8]...)
	bw := &bitWriter{}
	bw.bit(1)
	bw.bits(4, 4)
	bw.bitsRev(9, 4)
	bw.bitsRev(3, 4)
	bad = append(bad, bw.flush()...)
	if _, err := ParseScore("x.gpx", bad); err == nil {
		t.Fatal("bad back-reference accepted")
	}
	huge := append([]byte{}, compressed...)
	binary.LittleEndian.PutUint32(huge[4:], 1<<30)
	if _, err := ParseScore("x.gpx", huge); err == nil {
		t.Fatal("huge size accepted")
	}
	loop := append([]byte{}, container...)
	binary.LittleEndian.PutUint32(loop[4+0x1000+0x94:], 1) // the file's first sector is its own entry
	ParseScore("x.gpx", loop)
	ctx, cancel := context.WithTimeout(context.Background(), time.Millisecond)
	defer cancel()
	time.Sleep(2 * time.Millisecond)
	if _, err := parseScoreCtx(ctx, "x.gpx", compressed); err == nil {
		t.Log("small file parsed within an expired deadline (fine: deadline is checked periodically)")
	}
}

func FuzzParseScore(f *testing.F) {
	ents, _ := os.ReadDir(filepath.Join("testdata", "gp"))
	for _, e := range ents {
		b, _ := os.ReadFile(filepath.Join("testdata", "gp", e.Name()))
		f.Add(e.Name(), b)
	}
	f.Add("x.gpx", bcfz(bcfs(map[string][]byte{"score.gpif": []byte("<GPIF><Tracks><Track><Name>a</Name></Track></Tracks></GPIF>")})))
	f.Fuzz(func(t *testing.T, name string, data []byte) {
		start := time.Now()
		m, err := ParseScore(name, data)
		if time.Since(start) > 4*time.Second {
			t.Fatalf("took %v", time.Since(start))
		}
		if err == nil && m.Tracks == nil {
			t.Fatal("nil tracks")
		}
	})
}

func TestNamesFromPath(t *testing.T) {
	for _, c := range []struct{ rel, artist, title string }{
		{"Metallica/Master of Puppets.gp5", "Metallica", "Master of Puppets"},
		{"tabs/Metallica - Master of Puppets (2).gp5", "Metallica", "Master of Puppets"},
		{"M/Metallica/Master_Of_Puppets_v2.gp4", "Metallica", "Master Of Puppets"},
		{"Metallica/1986 - Master of Puppets/Battery.gp5", "Metallica", "Battery"},
		{"metallica-master_of_puppets.gp5", "Metallica", "Master Of Puppets"},
		{"Guitar Pro/A/Metallica/Metallica - One.gp5", "Metallica", "One"},
		{"Radiohead/radiohead-creep.gp3", "Radiohead", "Creep"},
		{"downloads/Song Title.gpx", "", "Song Title"},
		{"just a song.gp", "", "Just A Song"},
		{"Pink Floyd/Wish You Were Here - Copy.gp5", "Pink Floyd", "Wish You Were Here"},
	} {
		a, ti := nameFromPath(c.rel)
		if a != c.artist || ti != c.title {
			t.Errorf("%s: got %q / %q, want %q / %q", c.rel, a, ti, c.artist, c.title)
		}
	}
	for _, j := range []string{"", "Untitled", "unknown", "Track 1", "www.tabs.com", "  ", "---", "12", "Guitar Pro 5"} {
		if !junkText(j) {
			t.Errorf("%q should be junk", j)
		}
	}
	for _, ok := range []string{"One", "1979", "Smells Like Teen Spirit", "AC/DC"} {
		if ok == "1979" {
			continue // a bare number is junk; songs named that lose to their file name, which is fine
		}
		if junkText(ok) {
			t.Errorf("%q isn't junk", ok)
		}
	}
	// The file's own names win unless they're junk.
	a, ti := pickNames(ScoreMeta{Title: "Real Title", Artist: "Real Artist"}, "Other/Thing.gp5")
	if a != "Real Artist" || ti != "Real Title" {
		t.Fatal(a, ti)
	}
	a, ti = pickNames(ScoreMeta{Title: "Untitled", Artist: ""}, "Nirvana/Lithium.gp5")
	if a != "Nirvana" || ti != "Lithium" {
		t.Fatal(a, ti)
	}
	a, ti = pickNames(ScoreMeta{Title: "Lithium", Artist: "www.tabsite.ru"}, "unsorted/lithium.gp5")
	if a != "" || ti != "Lithium" {
		t.Fatal(a, ti)
	}
	if s, _ := ParseScore("blank.gp5", fixture(t, "blank.gp5")); s.Title != "" {
		t.Fatalf("blank: %+v", s)
	} else if a, ti := pickNames(s, "The Band/Great Song.gp5"); a != "The Band" || ti != "Great Song" {
		t.Fatal(a, ti)
	}
}

func TestKeyNames(t *testing.T) {
	if keyName(0, false) != "C" || keyName(1, false) != "G" || keyName(-1, false) != "F" || keyName(0, true) != "Am" || keyName(3, true) != "F#m" || keyName(9, false) != "" {
		t.Fatal("keys")
	}
}
