package main

// The arranger (structure v2): the song as it's played, an ordered list of
// references to the draft's sections, each with what's different that time
// round: repeats, a label ("last"), a transposition, a tempo change (held
// from there on; optionally a gradual one over its last bars), a time
// signature change (held from there on), its energy (1..5, which the jam
// turns into what each part plays), jam changes, a held last chord
// (fermata), a stop on the last bar, and the coda mark.
//
// v1 had no arrangement (the sections were played in order) and one riff
// lane a section (riff); v2 keeps riff lanes in riffs. A v1 structure is
// read as is and moved to v2 in code (migrate): nothing changes in what it
// plays or how its text reads. web/src/lib/write/types.ts migrates the same
// way (offline copies), web/src/lib/write/arrange/ expands the arrangement
// for the jam, the timeline and the exports.

import (
	"encoding/json"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	draftStructureV = 2
	maxArrangeItems = 128
	// Bars as played, all told (a long song at 200 bars is 3 or 4 minutes).
	maxPlayedBars = 1024
	maxRampBars   = 64
)

// ArrangeItem is one time a section is played.
type ArrangeItem struct {
	ID      string `json:"id"`
	Section string `json:"section"`
	// Label tells it apart from other times ("last" → "Chorus (last)").
	Label string `json:"label,omitempty"`
	// Repeat: times in a row (0 = the section's own repeat).
	Repeat int `json:"repeat,omitempty"`
	// Transpose: semitones, this time only (a key change up for the last chorus).
	Transpose int `json:"transpose,omitempty"`
	// Tempo (BPM) from here on, and a gradual change over its last bars.
	Tempo float64    `json:"tempo,omitempty"`
	Ramp  *TempoRamp `json:"ramp,omitempty"`
	// TS: time signature from here on ("" = as before).
	TS string `json:"ts,omitempty"`
	// Energy 1..5 (0 = not set): the jam's parts follow it.
	Energy int         `json:"energy,omitempty"`
	Jam    *SectionJam `json:"jam,omitempty"`
	// Hold: the last bar's first chord is held (a fermata, the bar lasts twice as long).
	Hold bool `json:"hold,omitempty"`
	// Stop: the band hits the last bar's downbeat together and stops.
	Stop bool `json:"stop,omitempty"`
	// Coda: the ending starts here (a marker).
	Coda bool `json:"coda,omitempty"`
}

// TempoRamp: over the item's last Bars bars the tempo moves evenly (per
// beat) to To, and stays there (a ritardando, or an accelerando).
type TempoRamp struct {
	To   float64 `json:"to"`
	Bars int     `json:"bars"`
}

var (
	fillTypes = map[string]bool{"": true, "auto": true, "snare": true, "toms": true, "build": true, "kick": true, "none": true}
	riffTechs = map[string]bool{"h": true, "p": true, "/": true, "\\": true, "b": true, "r": true, "~": true, "x": true, "pm": true, "<>": true}
)

// migrate moves a v1 structure to v2: each section's riff into its riffs.
func (st *DraftStructure) migrate() {
	if st.V >= draftStructureV {
		return
	}
	for i := range st.Sections {
		sec := &st.Sections[i]
		if sec.Riff != nil {
			sec.Riffs = append([]DraftRiff{*sec.Riff}, sec.Riffs...)
			sec.Riff = nil
		}
	}
	st.V = draftStructureV
}

// readStoredStructure: a structure as stored (it was checked when saved),
// moved to v2 if it's older.
func readStoredStructure(raw string) (DraftStructure, error) {
	var st DraftStructure
	if err := json.Unmarshal([]byte(raw), &st); err != nil {
		return st, err
	}
	if st.V == 0 {
		st.V = 1
	}
	st.migrate()
	if st.Sections == nil {
		st.Sections = []DraftSection{}
	}
	return st, nil
}

func (j *SectionJam) check() error {
	if j == nil {
		return nil
	}
	for _, v := range []string{j.Drums, j.Strum, j.Bass, j.Perc, j.Keys, j.Riff} {
		if !jamValueRe.MatchString(v) {
			return badDraft("bad jam setting %q", v)
		}
	}
	if !fillTypes[j.FillType] {
		return badDraft("unknown fill %q", j.FillType)
	}
	if j.Density < 0 || j.Density > 5 {
		return badDraft("drum density is 1 to 5")
	}
	seen := map[string]bool{}
	for _, p := range j.Mute {
		if !jamPartNames[p] || seen[p] {
			return badDraft("bad part to leave out %q", p)
		}
		seen[p] = true
	}
	if len(j.Mute) == 0 {
		j.Mute = nil
	}
	return nil
}

// checkTech: known techniques, each once; a bend amount only with a bend.
func (n *RiffNote) checkTech(label string) error {
	if len(n.Tech) > 6 {
		return badDraft("a note of the riff in %s has too many techniques", label)
	}
	seen := map[string]bool{}
	for _, t := range n.Tech {
		if !riffTechs[t] || seen[t] {
			return badDraft("a note of the riff in %s has a bad technique %q", label, t)
		}
		seen[t] = true
	}
	if len(n.Tech) == 0 {
		n.Tech = nil
	}
	if n.Bend < 0 || n.Bend > 4 || (n.Bend > 0 && !seen["b"] && !seen["r"]) {
		return badDraft("a note of the riff in %s has a bad bend", label)
	}
	return nil
}

func (st *DraftStructure) checkArrangement(ids map[string]int) error {
	if st.Arrangement == nil {
		return nil
	}
	if len(st.Arrangement) > maxArrangeItems {
		return badDraft("an arrangement has at most %d parts", maxArrangeItems)
	}
	seen := map[string]bool{}
	for i := range st.Arrangement {
		it := &st.Arrangement[i]
		if !sectionIDRe.MatchString(it.ID) || seen[it.ID] {
			return badDraft("part %d of the arrangement has a bad id", i+1)
		}
		seen[it.ID] = true
		if _, ok := ids[it.Section]; !ok {
			return badDraft("part %d of the arrangement plays a section that isn't there", i+1)
		}
		it.Label = strings.TrimSpace(strings.NewReplacer("[", "", "]", "", "(", "", ")", "", "\n", " ", "\r", "").Replace(it.Label))
		if utf8.RuneCountInString(it.Label) > 40 {
			return badDraft("arrangement labels are at most 40 characters")
		}
		if it.Repeat < 0 || it.Repeat > 16 {
			return badDraft("a section repeats 1 to 16 times")
		}
		if it.Transpose < -11 || it.Transpose > 11 {
			return badDraft("transpose by -11 to 11 semitones")
		}
		if it.Tempo != 0 && (it.Tempo < 30 || it.Tempo > 300 || it.Tempo != it.Tempo) {
			return badDraft("tempo must be between 30 and 300 BPM")
		}
		if r := it.Ramp; r != nil && (r.To < 30 || r.To > 300 || r.To != r.To || r.Bars < 1 || r.Bars > maxRampBars) {
			return badDraft("a tempo change goes to 30–300 BPM over 1 to %d bars", maxRampBars)
		}
		it.TS = strings.TrimSpace(it.TS)
		if it.TS != "" && !validTimeSig(it.TS) {
			return badDraft("time signature must look like 4/4, 3/4 or 6/8")
		}
		if it.Energy < 0 || it.Energy > 5 {
			return badDraft("energy is 1 to 5")
		}
		if err := it.Jam.check(); err != nil {
			return err
		}
		if it.Hold && it.Stop {
			return badDraft("a part either holds its last chord or stops, not both")
		}
	}
	if len(st.Arrangement) == 0 {
		st.Arrangement = nil
	}
	if n := playedBars(st); n > maxPlayedBars {
		return badDraft("the arrangement is %d bars long (at most %d)", n, maxPlayedBars)
	}
	return nil
}

// playedItem is one arrangement item resolved: the section referred to,
// the one whose chords and words it plays (itself, or what it's "of"), and
// how many times.
type playedItem struct {
	item   ArrangeItem
	sec    *DraftSection
	src    *DraftSection
	repeat int
}

// played: the song as played. No arrangement: every section once, in order.
func played(st *DraftStructure) []playedItem {
	byID := map[string]*DraftSection{}
	for i := range st.Sections {
		byID[st.Sections[i].ID] = &st.Sections[i]
	}
	items := st.Arrangement
	if len(items) == 0 {
		items = make([]ArrangeItem, len(st.Sections))
		for i, s := range st.Sections {
			items[i] = ArrangeItem{ID: s.ID, Section: s.ID}
		}
	}
	out := make([]playedItem, 0, len(items))
	for _, it := range items {
		sec := byID[it.Section]
		if sec == nil {
			continue
		}
		src := sec
		if o := byID[sec.Of]; sec.Of != "" && o != nil {
			src = o
		}
		rep := it.Repeat
		if rep == 0 {
			rep = max(1, sec.Repeat)
		}
		out = append(out, playedItem{item: it, sec: sec, src: src, repeat: rep})
	}
	return out
}

func playedBars(st *DraftStructure) int {
	n := 0
	for _, p := range played(st) {
		n += max(1, len(p.src.Chords)) * p.repeat
	}
	return n
}

// ---- the song's text, as arranged (mirrors arrangedContent in content.ts) ----

// arrangedContent: sections in the order played. The first time a section
// is played (in a key) its chords, words and tab are written out; after
// that, only its heading and what's different (as UG chord sheets do).
func arrangedContent(st *DraftStructure) string {
	var lines []string
	written := map[string]bool{}
	for i, p := range played(st) {
		it := p.item
		label := p.sec.label()
		if it.Label != "" {
			label += " (" + it.Label + ")"
		}
		if p.repeat > 1 {
			label += " x" + strconv.Itoa(p.repeat)
		}
		if i > 0 {
			lines = append(lines, "")
		}
		lines = append(lines, "["+label+"]")
		cues := itemCues(it)
		lines = append(lines, cues...)
		key := p.src.ID + "@" + strconv.Itoa(it.Transpose)
		if written[key] {
			continue
		}
		written[key] = true
		lines = append(lines, sectionBody(p.sec, p.src, it.Transpose, len(cues) > 0)...)
	}
	return strings.TrimRight(strings.Join(lines, "\n"), "\n ")
}

// itemCues: what's different this time, a line each: "(Coda)", "(Up 2 semitones)", "(Tempo 140)"…
func itemCues(it ArrangeItem) []string {
	var out []string
	if it.Coda {
		out = append(out, "(Coda)")
	}
	if it.TS != "" {
		out = append(out, "(In "+it.TS+")")
	}
	if it.Tempo > 0 {
		out = append(out, "(Tempo "+fmtBPM(it.Tempo)+")")
	}
	if t := it.Transpose; t != 0 {
		dir, n := "Up", t
		if t < 0 {
			dir, n = "Down", -t
		}
		unit := " semitones"
		if n == 1 {
			unit = " semitone"
		}
		out = append(out, "("+dir+" "+strconv.Itoa(n)+unit+")")
	}
	if r := it.Ramp; r != nil {
		bars := " bars"
		if r.Bars == 1 {
			bars = " bar"
		}
		out = append(out, "(To "+fmtBPM(r.To)+" BPM over the last "+strconv.Itoa(r.Bars)+bars+")")
	}
	if it.Hold {
		out = append(out, "(Hold the last chord)")
	}
	if it.Stop {
		out = append(out, "(Stop on the last bar)")
	}
	return out
}

func fmtBPM(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }

// sectionBody: a section's notes, chords, words and tab (as v1 writes them),
// transposed. above: there are lines under the heading already (a tab
// block gets a blank line before it when anything is above it).
func sectionBody(sec, src *DraftSection, semis int, above bool) []string {
	var lines []string
	if n := strings.Join(strings.Fields(sec.Notes), " "); n != "" {
		lines = append(lines, "("+n+")")
	}
	lyrics := trimLyrics(src.Lyrics)
	chords := src.Chords
	if semis != 0 {
		chords = transposeGrid(chords, semis)
		lyrics = transposeLyricLines(lyrics, semis)
	}
	lyricChords, lyricText := false, false
	for _, l := range lyrics {
		lyricChords = lyricChords || len(l.Chords) > 0
		lyricText = lyricText || strings.TrimSpace(l.Text) != ""
	}
	if !lyricChords && gridHasChord(chords) {
		lines = append(lines, chartLines(chords)...)
		if lyricText {
			lines = append(lines, "")
		}
	}
	for _, l := range lyrics {
		if len(l.Chords) > 0 {
			lines = append(lines, chordLine(l.Chords))
		}
		if strings.TrimSpace(l.Text) != "" || len(l.Chords) == 0 {
			lines = append(lines, strings.TrimRight(l.Text, " "))
		}
	}
	for k := range src.Riffs {
		r := &src.Riffs[k]
		if semis != 0 {
			t := transposeRiffForText(r, semis)
			r = &t
		}
		tab := riffLines(r)
		if len(tab) == 0 {
			continue
		}
		if len(lines) > 0 || above {
			lines = append(lines, "")
		}
		if r.Name != "" {
			lines = append(lines, "("+r.Name+")")
		}
		lines = append(lines, "[tab]")
		lines = append(lines, tab...)
		lines = append(lines, "[/tab]")
	}
	return lines
}

// ---- transposing for the text ----

var (
	namesSharp = []string{"C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"}
	namesFlat  = []string{"C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"}
	notePCs    = map[byte]int{'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
)

// transposeNote: a note name moved by semis, spelt with the accidental it
// had (♯ or ♭), or as tabNames spells it when it had none.
func transposeNote(n string, semis int) string {
	if n == "" {
		return n
	}
	pc, ok := notePCs[n[0]]
	if !ok {
		return n
	}
	names := tabNames
	if len(n) > 1 && n[1] == '#' {
		pc++
		names = namesSharp
	} else if len(n) > 1 && n[1] == 'b' {
		pc--
		names = namesFlat
	}
	return names[((pc+semis)%12+12)%12]
}

// transposeChordName: "F#m7/C#" up 2 → "G#m7/D#". N.C. stays.
func transposeChordName(c string, semis int) string {
	if semis == 0 || c == "" || c == "N.C." {
		return c
	}
	rootLen := 1
	if len(c) > 1 && (c[1] == '#' || c[1] == 'b') {
		rootLen = 2
	}
	root, rest := c[:rootLen], c[rootLen:]
	bass := ""
	if i := strings.LastIndex(rest, "/"); i >= 0 && i+1 < len(rest) && strings.IndexByte("ABCDEFG", rest[i+1]) >= 0 {
		bass, rest = rest[i+1:], rest[:i]
	}
	out := transposeNote(root, semis) + rest
	if bass != "" {
		out += "/" + transposeNote(bass, semis)
	}
	return out
}

func transposeGrid(bars [][]string, semis int) [][]string {
	out := make([][]string, len(bars))
	for i, b := range bars {
		out[i] = make([]string, len(b))
		for k, c := range b {
			out[i][k] = transposeChordName(c, semis)
		}
	}
	return out
}

func transposeLyricLines(ls []DraftLyric, semis int) []DraftLyric {
	out := make([]DraftLyric, len(ls))
	for i, l := range ls {
		cs := make([]DraftLyricChord, len(l.Chords))
		for k, c := range l.Chords {
			cs[k] = DraftLyricChord{At: c.At, Chord: transposeChordName(c.Chord, semis)}
		}
		out[i] = DraftLyric{Text: l.Text, Chords: cs}
	}
	return out
}

// transposeRiffForText: the riff's notes moved; each stays on its string
// where the fret allows, else it's placed again (riffPlace).
func transposeRiffForText(r *DraftRiff, semis int) DraftRiff {
	t := *r
	t.Notes = make([]RiffNote, len(r.Notes))
	for i, n := range r.Notes {
		n.Midi += semis
		if n.Fret != nil {
			f := *n.Fret + semis
			if f >= 0 && f <= maxRiffFret {
				n.Fret = &f
			} else {
				n.String, n.Fret = nil, nil
			}
		}
		t.Notes[i] = n
	}
	return t
}
