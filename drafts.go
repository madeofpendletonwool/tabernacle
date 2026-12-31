package main

// The songwriter's notebook: drafts (song ideas in progress), their
// revisions, and the ideas inbox. Audio memos are in clips.go.
//
// A draft is a songs row with draft = 1 plus a song_drafts row (migration
// 20). Being a song, it works everywhere songs do (the reader, stage mode,
// print, setlists, sharing, bands, search for its owner), but while it's a
// draft it stays private: songVisible lets friends and bandmates see a
// person's library only for songs that aren't drafts, so a draft reaches
// someone only when it's shared with them (or a band) one by one, or sits in
// a setlist shared with them. The feed shows nothing about a draft
// (adds, favourites, practice) except one "shared a song idea" item for the
// people it was shared with; recommendations and Home's "recently added"
// leave drafts out. Promoting a draft (draft = 0) makes it an ordinary song.
//
// The songwriting data is the structure: sections, each with a chord grid
// (bars × beats, a chord where it changes) and lyric lines with chords on
// syllables (character positions). The song's text (content) is made from
// the structure on every save, in the same markup as any song ([Verse],
// [ch]G[/ch]), so the reader and everything after it need nothing new.
// web/src/lib/write/content.ts makes the same text in the browser (offline
// edits); web/src/lib/testdata/draft-content.json keeps the two in step.

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// ---- The structure ----

type DraftStructure struct {
	V        int            `json:"v"`
	Sections []DraftSection `json:"sections"`
	// Arrangement (v2) is the song as played: section references in order,
	// each with its own repeats, transposition, tempo and time-signature
	// changes, energy and jam changes (arrange.go). Absent: the sections in
	// order, each once (with its own repeats), as in v1.
	Arrangement []ArrangeItem `json:"arrangement,omitempty"`
	Jam         *JamSettings  `json:"jam,omitempty"`
	// Words is the draft's word bank: words and phrases kept for later
	// (the lyric tools). Not part of the song's text.
	Words []string `json:"words,omitempty"`
	// Tracks are the recorded audio tracks, and Mix the master strip (tracks.go).
	Tracks []DraftTrack `json:"tracks,omitempty"`
	Mix    *MixSettings `json:"mix,omitempty"`
	// Rough is what the last rough mix set, so the next one knows what's
	// been changed by hand since (tracks.go).
	Rough *RoughMark `json:"rough,omitempty"`
}

type DraftSection struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	// Chords[bar][beat]: the chord that starts on that beat, "" = the one
	// before keeps ringing. len(Chords) is the section's length in bars.
	Chords [][]string   `json:"chords"`
	Lyrics []DraftLyric `json:"lyrics"`
	Repeat int          `json:"repeat"`
	Of     string       `json:"of,omitempty"` // plays another section's chords and lyrics (a chorus again)
	Notes  string       `json:"notes,omitempty"`
	Jam    *SectionJam  `json:"jam,omitempty"`
	// Riffs (v2): riff lanes, e.g. a lead guitar line and a bass line.
	Riffs []DraftRiff `json:"riffs,omitempty"`
	// Riff is v1's single riff lane: read, then moved into Riffs (v2).
	Riff *DraftRiff `json:"riff,omitempty"`
}

// DraftRiff is a riff lane (from Listen, or written): notes on the jam's
// tick grid (12 ticks to a grid cell), with the instrument they're fingered
// for. Cells and Den are the grid the ticks count in (the time signature it
// was made in); it loops over a section longer than Bars.
type DraftRiff struct {
	Name   string     `json:"name,omitempty"` // "Lead", "Bass line" (v2)
	Inst   string     `json:"inst"`
	Tuning []int      `json:"tuning"` // open strings, lowest first (MIDI)
	Capo   int        `json:"capo"`
	Cells  int        `json:"cells"`
	Den    int        `json:"den"`
	Bars   int        `json:"bars"`
	Notes  []RiffNote `json:"notes"`
}

// RiffNote: Start and Dur in ticks from the riff's first downbeat, the
// sounding pitch, velocity 1..127, and where it's played: String (1 = the
// highest) and Fret (from the capo), both or neither. v2 adds Tie (this
// note carries on the one before it on its string: no new attack), Tech
// (techniques, riffTechs) and Bend (half steps, for "b" and "r"). Rests
// are the gaps between notes.
type RiffNote struct {
	Start  int      `json:"start"`
	Dur    int      `json:"dur"`
	Midi   int      `json:"midi"`
	Vel    int      `json:"vel"`
	String *int     `json:"string,omitempty"`
	Fret   *int     `json:"fret,omitempty"`
	Tie    bool     `json:"tie,omitempty"`
	Tech   []string `json:"tech,omitempty"`
	Bend   int      `json:"bend,omitempty"`
}

type DraftLyric struct {
	Text   string            `json:"text"`
	Chords []DraftLyricChord `json:"chords"`
}

// DraftLyricChord sits over the character at At (0-based, in runes; at or past
// the end of the text for a chord after the words).
type DraftLyricChord struct {
	At    int    `json:"at"`
	Chord string `json:"chord"`
}

// SectionJam overrides the backing jam for one section, or (in the
// arrangement) one time it's played ("" = the song's). v2 adds the riff
// part's voice, the drums' fill type, crash and density (1..5), and parts
// left out (Mute).
type SectionJam struct {
	Drums    string   `json:"drums,omitempty"`
	Strum    string   `json:"strum,omitempty"`
	Bass     string   `json:"bass,omitempty"`
	Perc     string   `json:"perc,omitempty"`
	Keys     string   `json:"keys,omitempty"`
	Riff     string   `json:"riff,omitempty"`
	Fill     *bool    `json:"fill,omitempty"`
	FillType string   `json:"filltype,omitempty"`
	Crash    *bool    `json:"crash,omitempty"`
	Density  int      `json:"density,omitempty"`
	Mute     []string `json:"mute,omitempty"`
}

// JamSettings: the song's backing jam, its mixer.
type JamSettings struct {
	Parts   map[string]JamPart `json:"parts,omitempty"`
	CountIn int                `json:"count_in"`
	Click   bool               `json:"click"`
	Fills   bool               `json:"fills"`
}

type JamPart struct {
	Pattern string  `json:"pattern,omitempty"`
	Vol     float64 `json:"vol"`
	Mute    bool    `json:"mute,omitempty"`
	Solo    bool    `json:"solo,omitempty"`
}

const (
	// A riff lane takes room (a full one is a few hundred KB of JSON).
	maxDraftJSON     = 1 << 20
	maxDraftSections = 48
	maxSectionBars   = 64
	maxBarSlots      = 16
	maxLyricLines    = 64
	maxLyricRunes    = 200
	maxLineChords    = 24
	maxChordAt       = 300
	maxIdeas         = 500
	maxBankWords     = 200
	maxBankRunes     = 80
	maxRiffNotes     = 4096 // a section's riff
	maxDraftRiffs    = 8192 // notes in all of a draft's riffs
	maxSectionRiffs  = 4
	maxRiffFret      = 24
	riffTPC          = 12 // ticks in a grid cell (the jam's)
)

// draftSnapEvery: an automatic revision at most this often while editing.
var draftSnapEvery = 5 * time.Minute

// ...and at least this far apart when people take turns.
var draftSnapTurn = time.Minute

var (
	sectionKinds = map[string]string{"intro": "Intro", "verse": "Verse", "prechorus": "Pre-Chorus", "chorus": "Chorus",
		"bridge": "Bridge", "solo": "Solo", "interlude": "Interlude", "outro": "Outro", "tag": "Tag", "other": "Section"}
	draftStages  = map[string]bool{"": true, "idea": true, "written": true, "arranged": true, "tracked": true, "mixed": true, "done": true}
	draftFeels   = map[string]bool{"straight": true, "swing": true, "shuffle": true}
	jamPartNames = map[string]bool{"guitar": true, "bass": true, "drums": true, "perc": true, "keys": true, "riff": true}
	riffInsts    = map[string]int{"guitar": 7, "bass": 6} // most strings
	sectionIDRe  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,16}$`)
	jamValueRe   = regexp.MustCompile(`^[a-z0-9_+-]{0,24}$`)
	// A chord name, as the client's parseChord reads one (music.ts), or N.C.
	draftChordRe = regexp.MustCompile(`^(?:N\.C\.|[A-G](?:#|b)?(?:6/9|[^/\s\[\]])*(?:/[A-G](?:#|b)?)?)$`)
)

func validDraftChord(c string) bool { return len(c) <= 16 && draftChordRe.MatchString(c) }

func badDraft(format string, a ...any) error { return userError(fmt.Sprintf(format, a...)) }

// parseDraftStructure reads and checks a structure, and tidies it (trims,
// defaults). Unknown fields are refused: the shape is a schema.
func parseDraftStructure(raw []byte) (DraftStructure, error) {
	var st DraftStructure
	if len(raw) > maxDraftJSON {
		return st, badDraft("this song is too big to save (over %d KB)", maxDraftJSON>>10)
	}
	if len(bytes.TrimSpace(raw)) == 0 || string(bytes.TrimSpace(raw)) == "null" {
		return DraftStructure{V: 1, Sections: []DraftSection{}}, nil
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&st); err != nil {
		return st, badDraft("the song's structure isn't valid: %v", err)
	}
	return st, st.check()
}

func (st *DraftStructure) check() error {
	if st.V == 0 {
		st.V = 1
	}
	if st.V != 1 && st.V != draftStructureV {
		return badDraft("structure version %d isn't supported", st.V)
	}
	if st.V == 1 && st.Arrangement != nil {
		return badDraft("a version 1 structure has no arrangement")
	}
	for i := range st.Sections {
		if st.V != 1 && st.Sections[i].Riff != nil {
			return badDraft("version %d keeps riffs in riffs", st.V)
		}
	}
	st.migrate()
	if st.Sections == nil {
		st.Sections = []DraftSection{}
	}
	if len(st.Sections) > maxDraftSections {
		return badDraft("a song can have at most %d sections", maxDraftSections)
	}
	ids := map[string]int{}
	riffNotes := 0
	for i := range st.Sections {
		sec := &st.Sections[i]
		if !sectionIDRe.MatchString(sec.ID) {
			return badDraft("section %d has a bad id", i+1)
		}
		if _, dup := ids[sec.ID]; dup {
			return badDraft("two sections have the id %q", sec.ID)
		}
		ids[sec.ID] = i
		sec.Name = strings.TrimSpace(strings.NewReplacer("[", "", "]", "", "\n", " ", "\r", "").Replace(sec.Name))
		if utf8.RuneCountInString(sec.Name) > 40 {
			return badDraft("section names are at most 40 characters")
		}
		if sec.Kind == "" {
			sec.Kind = "other"
		}
		if _, ok := sectionKinds[sec.Kind]; !ok {
			return badDraft("unknown section kind %q", sec.Kind)
		}
		if sec.Repeat == 0 {
			sec.Repeat = 1
		}
		if sec.Repeat < 1 || sec.Repeat > 16 {
			return badDraft("a section repeats 1 to 16 times")
		}
		if sec.Chords == nil {
			sec.Chords = [][]string{}
		}
		if len(sec.Chords) > maxSectionBars {
			return badDraft("a section has at most %d bars", maxSectionBars)
		}
		for b, bar := range sec.Chords {
			if len(bar) < 1 || len(bar) > maxBarSlots {
				return badDraft("bar %d of %s has %d beats (1 to %d)", b+1, sec.label(), len(bar), maxBarSlots)
			}
			for k, c := range bar {
				c = strings.TrimSpace(c)
				bar[k] = c
				if c != "" && !validDraftChord(c) {
					return badDraft("%q isn't a chord name", c)
				}
			}
		}
		if sec.Lyrics == nil {
			sec.Lyrics = []DraftLyric{}
		}
		if len(sec.Lyrics) > maxLyricLines {
			return badDraft("a section has at most %d lyric lines", maxLyricLines)
		}
		for j := range sec.Lyrics {
			l := &sec.Lyrics[j]
			l.Text = strings.TrimRight(strings.NewReplacer("\r", "", "\n", " ", "\t", " ").Replace(l.Text), " ")
			if utf8.RuneCountInString(l.Text) > maxLyricRunes {
				return badDraft("lyric lines are at most %d characters", maxLyricRunes)
			}
			if l.Chords == nil {
				l.Chords = []DraftLyricChord{}
			}
			if len(l.Chords) > maxLineChords {
				return badDraft("a lyric line has at most %d chords", maxLineChords)
			}
			for _, c := range l.Chords {
				if c.At < 0 || c.At > maxChordAt {
					return badDraft("a chord sits outside its lyric line")
				}
				if !validDraftChord(strings.TrimSpace(c.Chord)) {
					return badDraft("%q isn't a chord name", c.Chord)
				}
			}
			for k := range l.Chords {
				l.Chords[k].Chord = strings.TrimSpace(l.Chords[k].Chord)
			}
			sort.SliceStable(l.Chords, func(a, b int) bool { return l.Chords[a].At < l.Chords[b].At })
		}
		if utf8.RuneCountInString(sec.Notes) > 1000 {
			return badDraft("section notes are at most 1000 characters")
		}
		if err := sec.Jam.check(); err != nil {
			return err
		}
		if len(sec.Riffs) > maxSectionRiffs {
			return badDraft("%s has more than %d riffs", sec.label(), maxSectionRiffs)
		}
		for k := range sec.Riffs {
			if err := sec.Riffs[k].check(sec.label()); err != nil {
				return err
			}
			riffNotes += len(sec.Riffs[k].Notes)
		}
		if len(sec.Riffs) == 0 {
			sec.Riffs = nil
		}
	}
	if riffNotes > maxDraftRiffs {
		return badDraft("a song's riffs have at most %d notes in all", maxDraftRiffs)
	}
	for _, sec := range st.Sections {
		if sec.Of == "" {
			continue
		}
		j, ok := ids[sec.Of]
		if !ok || sec.Of == sec.ID {
			return badDraft("%s repeats a section that isn't there", sec.label())
		}
		if st.Sections[j].Of != "" {
			return badDraft("%s repeats a section that is itself a repeat", sec.label())
		}
	}
	if err := st.checkArrangement(ids); err != nil {
		return err
	}
	if err := st.checkTracks(); err != nil {
		return err
	}
	if j := st.Jam; j != nil {
		if j.CountIn < 0 || j.CountIn > 2 {
			return badDraft("count-in is 0 to 2 bars")
		}
		for name, p := range j.Parts {
			if !jamPartNames[name] {
				return badDraft("unknown jam part %q", name)
			}
			if p.Vol < 0 || p.Vol > 1.5 || p.Vol != p.Vol {
				return badDraft("jam volumes are 0 to 1.5")
			}
			if !jamValueRe.MatchString(p.Pattern) {
				return badDraft("bad jam pattern %q", p.Pattern)
			}
		}
	}
	if st.Words != nil {
		// Tidied: one line each, trimmed, no blanks or repeats.
		seen := map[string]bool{}
		words := []string{}
		for _, w := range st.Words {
			w = strings.Join(strings.Fields(w), " ")
			if w == "" || seen[strings.ToLower(w)] {
				continue
			}
			if utf8.RuneCountInString(w) > maxBankRunes {
				return badDraft("word bank entries are at most %d characters", maxBankRunes)
			}
			seen[strings.ToLower(w)] = true
			words = append(words, w)
		}
		if len(words) > maxBankWords {
			return badDraft("the word bank holds at most %d entries", maxBankWords)
		}
		st.Words = words
		if len(words) == 0 {
			st.Words = nil
		}
	}
	b, _ := json.Marshal(st)
	if len(b) > maxDraftJSON {
		return badDraft("this song is too big to save (over %d KB)", maxDraftJSON>>10)
	}
	return nil
}

// check: an instrument, a tuning it can have, a grid, and notes inside it,
// each on a real string at a fret that plays its pitch.
func (r *DraftRiff) check(label string) error {
	r.Name = strings.TrimSpace(strings.NewReplacer("[", "", "]", "", "(", "", ")", "", "\n", " ", "\r", "").Replace(r.Name))
	if utf8.RuneCountInString(r.Name) > 40 {
		return badDraft("riff names are at most 40 characters")
	}
	most, ok := riffInsts[r.Inst]
	if !ok {
		return badDraft("the riff in %s is for an unknown instrument %q", label, r.Inst)
	}
	if len(r.Tuning) < 4 || len(r.Tuning) > most {
		return badDraft("the riff in %s has %d strings", label, len(r.Tuning))
	}
	for _, m := range r.Tuning {
		if m < 16 || m > 72 {
			return badDraft("the riff in %s has a string tuned out of range", label)
		}
	}
	if r.Capo < 0 || r.Capo > 12 {
		return badDraft("the riff's capo must be between 0 and 12")
	}
	if r.Cells < 1 || r.Cells > maxBarSlots {
		return badDraft("the riff in %s has %d beats a bar (1 to %d)", label, r.Cells, maxBarSlots)
	}
	if r.Den != 2 && r.Den != 4 && r.Den != 8 && r.Den != 16 {
		return badDraft("the riff in %s has a bad time signature", label)
	}
	if r.Bars < 1 || r.Bars > maxSectionBars {
		return badDraft("a riff is 1 to %d bars long", maxSectionBars)
	}
	if r.Notes == nil {
		r.Notes = []RiffNote{}
	}
	if len(r.Notes) > maxRiffNotes {
		return badDraft("a riff has at most %d notes", maxRiffNotes)
	}
	end := r.Bars * r.Cells * riffTPC
	for k := range r.Notes {
		n := &r.Notes[k]
		if n.Start < 0 || n.Start >= end {
			return badDraft("a note of the riff in %s is outside its %d bars", label, r.Bars)
		}
		if n.Dur < 1 || n.Dur > end {
			return badDraft("a note of the riff in %s has a bad length", label)
		}
		if n.Midi < 0 || n.Midi > 127 {
			return badDraft("a note of the riff in %s has a bad pitch", label)
		}
		if n.Vel < 1 || n.Vel > 127 {
			return badDraft("a note of the riff in %s has a bad velocity", label)
		}
		if (n.String == nil) != (n.Fret == nil) {
			return badDraft("a note of the riff in %s has a string without a fret", label)
		}
		if n.String != nil {
			s, f := *n.String, *n.Fret
			if s < 1 || s > len(r.Tuning) {
				return badDraft("a note of the riff in %s is on string %d of %d", label, s, len(r.Tuning))
			}
			if f < 0 || f > maxRiffFret {
				return badDraft("a note of the riff in %s is at fret %d", label, f)
			}
			if r.Tuning[len(r.Tuning)-s]+r.Capo+f != n.Midi {
				return badDraft("a note of the riff in %s doesn't sound where it's fretted", label)
			}
		}
		if err := n.checkTech(label); err != nil {
			return err
		}
	}
	return nil
}

func (sec *DraftSection) label() string {
	if sec.Name != "" {
		return sec.Name
	}
	return sectionKinds[sec.Kind]
}

// ---- The song's text, made from the structure ----

// draftContent is the song's text in UG markup. Mirrors content.ts. With an
// arrangement it follows that (arrangedContent); without one, the sections
// in order, each written out in full (v1's text, unchanged).
func draftContent(st *DraftStructure) string {
	if len(st.Arrangement) > 0 {
		return arrangedContent(st)
	}
	var lines []string
	for i, p := range played(st) {
		label := p.sec.label()
		if p.repeat > 1 {
			label += " x" + strconv.Itoa(p.repeat)
		}
		if i > 0 {
			lines = append(lines, "")
		}
		lines = append(lines, "["+label+"]")
		lines = append(lines, sectionBody(p.sec, p.src, 0, false)...)
	}
	return strings.TrimRight(strings.Join(lines, "\n"), "\n ")
}

// ---- a riff as ASCII tab (mirrors riffLines in content.ts) ----

var tabNames = []string{"C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"}

// riffTicksPerChar: ticks one tab column stands for, a sixteenth (an eighth in x/2).
func riffTicksPerChar(den int) int {
	switch den {
	case 8:
		return 6
	case 16:
		return 12
	}
	return 3
}

// riffPlace: the note's own string and fret, else the lowest fret anywhere
// (the higher string on a tie).
func riffPlace(r *DraftRiff, n RiffNote) (string_, fret int, ok bool) {
	k := len(r.Tuning)
	if n.String != nil && n.Fret != nil && *n.String >= 1 && *n.String <= k {
		return *n.String, *n.Fret, true
	}
	for s := 1; s <= k; s++ {
		f := n.Midi - r.Tuning[k-s] - r.Capo
		if f >= 0 && f <= 24 && (!ok || f < fret) {
			string_, fret, ok = s, f, true
		}
	}
	return
}

// riffLines: tab staff lines, four bars to a system, a column a sixteenth.
// A two-digit fret takes the next column too; a note that won't fit is left
// out, and so is a tied note (it carries on the one before). Techniques go
// in the column after the fret when it's free (after every note has its
// place): h p / \ b r ~; a dead note is "x"; a harmonic "<12>".
func riffLines(r *DraftRiff) []string {
	k := len(r.Tuning)
	if k == 0 || len(r.Notes) == 0 {
		return nil
	}
	tpc := riffTicksPerChar(r.Den)
	per := max(1, r.Cells*12/tpc)
	bars := max(1, r.Bars)
	total := per * bars
	rows := make([][]byte, k)
	for i := range rows {
		rows[i] = bytes.Repeat([]byte{'-'}, total)
	}
	type placed struct {
		n             RiffNote
		string_, fret int
		col, width    int
	}
	var ps []placed
	for _, n := range r.Notes {
		if n.Tie {
			continue
		}
		if s, f, ok := riffPlace(r, n); ok {
			ps = append(ps, placed{n: n, string_: s, fret: f})
		}
	}
	sort.SliceStable(ps, func(a, b int) bool {
		if ps[a].n.Start != ps[b].n.Start {
			return ps[a].n.Start < ps[b].n.Start
		}
		if ps[a].string_ != ps[b].string_ {
			return ps[a].string_ < ps[b].string_
		}
		return ps[a].n.Midi < ps[b].n.Midi
	})
	free := func(row []byte, from, n int) bool {
		for j := from; j < from+n; j++ {
			if j < 0 || j >= len(row) || row[j] != '-' {
				return false
			}
		}
		return true
	}
	for i := range ps {
		p := &ps[i]
		p.width = -1
		col := floorDiv(2*p.n.Start+tpc, 2*tpc)
		if col < 0 || col >= total {
			continue
		}
		txt := strconv.Itoa(p.fret)
		if hasTech(p.n, "x") {
			txt = "x"
		}
		bar := col / per
		if col+len(txt) > (bar+1)*per {
			col = (bar+1)*per - len(txt)
		}
		if col < bar*per {
			continue
		}
		row := rows[p.string_-1]
		if !free(row, col, len(txt)) {
			continue
		}
		copy(row[col:], txt)
		p.col, p.width = col, len(txt)
	}
	for _, p := range ps {
		if p.width < 0 || len(p.n.Tech) == 0 {
			continue
		}
		row := rows[p.string_-1]
		end := (p.col/per + 1) * per // the bar's end
		after := p.col + p.width
		if hasTech(p.n, "<>") && p.col > (p.col/per)*per && after < end && free(row, p.col-1, 1) && free(row, after, 1) {
			row[p.col-1], row[after] = '<', '>'
			after++
		}
		if c := techChar(p.n); c != 0 && after < end && free(row, after, 1) {
			row[after] = c
		}
	}
	names := make([]string, k)
	w := 0
	for i := range names {
		names[i] = tabNames[((r.Tuning[k-1-i]%12)+12)%12]
	}
	if k > 1 && names[0] == names[k-1] {
		names[0] = strings.ToLower(names[0])
	}
	for _, n := range names {
		w = max(w, len(n))
	}
	var out []string
	for b0 := 0; b0 < bars; b0 += 4 {
		if b0 > 0 {
			out = append(out, "")
		}
		b1 := min(bars, b0+4)
		for i, row := range rows {
			parts := make([]string, 0, b1-b0)
			for b := b0; b < b1; b++ {
				parts = append(parts, string(row[b*per:(b+1)*per]))
			}
			out = append(out, names[i]+strings.Repeat(" ", w-len(names[i]))+"|"+strings.Join(parts, "|")+"|")
		}
	}
	return out
}

func hasTech(n RiffNote, t string) bool {
	for _, x := range n.Tech {
		if x == t {
			return true
		}
	}
	return false
}

// techChar: the letter a note's technique is written with after its fret
// (the first of h p / \ b r ~ it has), or 0.
func techChar(n RiffNote) byte {
	for _, t := range []string{"h", "p", "/", "\\", "b", "r", "~"} {
		if hasTech(n, t) {
			return t[0]
		}
	}
	return 0
}

func floorDiv(a, b int) int {
	q := a / b
	if (a%b != 0) && ((a < 0) != (b < 0)) {
		q--
	}
	return q
}

// trimLyrics drops blank lines at the start and end.
func trimLyrics(ls []DraftLyric) []DraftLyric {
	blank := func(l DraftLyric) bool { return strings.TrimSpace(l.Text) == "" && len(l.Chords) == 0 }
	for len(ls) > 0 && blank(ls[0]) {
		ls = ls[1:]
	}
	for len(ls) > 0 && blank(ls[len(ls)-1]) {
		ls = ls[:len(ls)-1]
	}
	return ls
}

func gridHasChord(bars [][]string) bool {
	for _, b := range bars {
		for _, c := range b {
			if c != "" {
				return true
			}
		}
	}
	return false
}

// chartLines: the grid as bar lines, four bars a line:
// "| [ch]G[/ch] | [ch]D[/ch] [ch]Em[/ch] | % |" (% = the chord rings on).
func chartLines(bars [][]string) []string {
	var out []string
	for i := 0; i < len(bars); i += 4 {
		var parts []string
		for _, bar := range bars[i:min(i+4, len(bars))] {
			var cs []string
			for _, c := range bar {
				if c != "" {
					cs = append(cs, "[ch]"+c+"[/ch]")
				}
			}
			if len(cs) == 0 {
				cs = []string{"%"}
			}
			parts = append(parts, strings.Join(cs, " "))
		}
		out = append(out, "| "+strings.Join(parts, " | ")+" |")
	}
	return out
}

// chordLine puts each chord over its character; a chord that would run
// into the one before moves right to leave a space.
func chordLine(cs []DraftLyricChord) string {
	var b strings.Builder
	col, end := 0, -1
	for _, c := range cs {
		pos := c.At
		if end >= 0 && pos < end+1 {
			pos = end + 1
		}
		b.WriteString(strings.Repeat(" ", pos-col))
		b.WriteString("[ch]" + c.Chord + "[/ch]")
		col = pos + utf8.RuneCountInString(c.Chord)
		end = col
	}
	return b.String()
}

// ---- Drafts ----

type Draft struct {
	ID            int64          `json:"id"`
	Title         string         `json:"title"`
	Artist        string         `json:"artist"`
	Key           string         `json:"key"`
	Capo          int            `json:"capo"`
	BPM           *float64       `json:"bpm"`
	TimeSignature string         `json:"time_signature"`
	Feel          string         `json:"feel"`
	Stage         string         `json:"stage"` // set by hand; "": worked out from what's in it (SongFacts)
	Draft         bool           `json:"draft"` // still a private notebook draft (not promoted)
	Structure     DraftStructure `json:"structure"`
	Rev           int64          `json:"rev"`
	CreatedAt     string         `json:"created_at"`
	UpdatedAt     string         `json:"updated_at"`
	UpdatedBy     *Person        `json:"updated_by"`
	Access        string         `json:"access"`
	Owner         Person         `json:"owner"`
	ShareCount    int            `json:"share_count"`
	Clips         []Clip         `json:"clips"`
	// Recordings on the audio tracks (takes.go), and the attached mixdown.
	Takes []Take `json:"takes"`
	Mix   *Take  `json:"mix"`
}

// DraftInput is what the editor saves.
type DraftInput struct {
	// BaseRev is the revision these edits were made on (or merged into):
	// a save based on anything but the latest is turned away (errStale).
	BaseRev int64 `json:"base_rev"`
	// KeepOther: merging this meant choosing between two versions of
	// something; the one being replaced goes into the history.
	KeepOther     bool            `json:"keep_other"`
	Title         *string         `json:"title"`
	Artist        *string         `json:"artist"`
	Key           *string         `json:"key"`
	Capo          *int            `json:"capo"`
	BPM           OptFloat        `json:"bpm"`
	TimeSignature *string         `json:"time_signature"`
	Feel          *string         `json:"feel"`
	Stage         *string         `json:"stage"`
	Structure     json.RawMessage `json:"structure"`
	// DurationSec: how long the arrangement plays at its tempo map (the
	// editor works it out); the song's length for setlists. 0 = unknown.
	DurationSec *int `json:"duration_sec"`
	// Status is what an app from before the stages sends (idea, writing,
	// demo, done): only "done" means anything now.
	Status string `json:"status"`
}

const maxDraftSeconds = 2 * 60 * 60

func (in *DraftInput) clean() error {
	if in.Title != nil {
		t := strings.TrimSpace(*in.Title)
		if t == "" {
			t = "Untitled idea"
		}
		if utf8.RuneCountInString(t) > 120 {
			return userError("titles are at most 120 characters")
		}
		in.Title = &t
	}
	if in.Artist != nil {
		a := strings.TrimSpace(*in.Artist)
		if utf8.RuneCountInString(a) > 120 {
			return userError("names are at most 120 characters")
		}
		in.Artist = &a
	}
	if in.Key != nil {
		k := strings.TrimSpace(*in.Key)
		if k != "" && !validDraftChord(k) {
			return userError("that isn't a key")
		}
		in.Key = &k
	}
	if in.Capo != nil && (*in.Capo < 0 || *in.Capo > 12) {
		return userError("capo must be between 0 and 12")
	}
	if in.BPM.Set && in.BPM.Val != nil && (*in.BPM.Val < 30 || *in.BPM.Val > 300) {
		return userError("tempo must be between 30 and 300 BPM")
	}
	if in.TimeSignature != nil {
		ts := strings.TrimSpace(*in.TimeSignature)
		if ts != "" && !validTimeSig(ts) {
			return userError("time signature must look like 4/4, 3/4 or 6/8")
		}
		in.TimeSignature = &ts
	}
	if in.Feel != nil && !draftFeels[*in.Feel] {
		return userError("feel must be straight, swing or shuffle")
	}
	if in.Stage == nil && in.Status == "done" {
		in.Stage = &in.Status
	}
	if in.Stage != nil && !draftStages[*in.Stage] {
		return userError("stage must be idea, written, arranged, tracked, mixed or done")
	}
	if in.DurationSec != nil && (*in.DurationSec < 0 || *in.DurationSec > maxDraftSeconds) {
		return userError("a song plays for at most two hours")
	}
	return nil
}

var timeSigRe = regexp.MustCompile(`^(\d{1,2})/(2|4|8|16)$`)

func validTimeSig(s string) bool {
	m := timeSigRe.FindStringSubmatch(s)
	if m == nil {
		return false
	}
	n, _ := strconv.Atoi(m[1])
	return n >= 1 && n <= 16
}

// draftRow is a song's notebook row.
type draftRow struct {
	stage, feel, structure string
	rev                    int64
	updatedAt              string
	updatedBy              *int64
	snapAt                 sql.NullString
}

func (s *Store) draftRowOf(q querier, id int64) (draftRow, error) {
	var r draftRow
	err := q.QueryRow(`SELECT stage, feel, structure, rev, updated_at, updated_by, snap_at FROM song_drafts WHERE song_id = ?`, id).
		Scan(&r.stage, &r.feel, &r.structure, &r.rev, &r.updatedAt, &r.updatedBy, &r.snapAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return r, err
}

// CreateDraft starts a new song idea in owner's notebook.
func (s *Store) CreateDraft(owner int64, in DraftInput) (int64, error) {
	var id int64
	err := s.inTx(func(tx *sql.Tx) (err error) {
		id, err = s.createDraft(tx, owner, in)
		return err
	})
	return id, err
}

func (s *Store) createDraft(tx *sql.Tx, owner int64, in DraftInput) (int64, error) {
	if err := in.clean(); err != nil {
		return 0, err
	}
	st, err := parseDraftStructure(in.Structure)
	if err != nil {
		return 0, err
	}
	title := "Untitled idea"
	if in.Title != nil {
		title = *in.Title
	}
	str := func(p *string, def string) string {
		if p != nil {
			return *p
		}
		return def
	}
	feel, stage := str(in.Feel, "straight"), str(in.Stage, "")
	capo := 0
	if in.Capo != nil {
		capo = *in.Capo
	}
	var artistID *int64
	if a := str(in.Artist, ""); a != "" {
		if artistID, err = artistForName(tx, a); err != nil {
			return 0, err
		}
	}
	bpmSource := ""
	if in.BPM.Val != nil {
		bpmSource = "manual"
	}
	ts := now()
	res, err := tx.Exec(`INSERT INTO songs (owner_id, title, artist, type, song_key, capo, content, format, artist_id, bpm, bpm_source,
		time_signature, draft, created_at, updated_at) VALUES (?,?,?,'Chords',?,?,?,'ug',?,?,?,?,1,?,?)`,
		owner, title, str(in.Artist, ""), str(in.Key, ""), capo, draftContent(&st), artistID, in.BPM.Val, bpmSource,
		str(in.TimeSignature, "4/4"), ts, ts)
	if err != nil {
		return 0, err
	}
	id, _ := res.LastInsertId()
	sj, _ := json.Marshal(st)
	if _, err := tx.Exec(`INSERT INTO song_drafts (song_id, stage, feel, structure, rev, created_at, updated_at, updated_by, snap_at)
		VALUES (?,?,?,?,1,?,?,?,?)`, id, stage, feel, string(sj), ts, ts, owner, ts); err != nil {
		return 0, err
	}
	return id, s.snapshotDraft(tx, id, "created")
}

// GetDraft: a song's notebook data, for anyone who can see the song.
func (s *Store) GetDraft(user, id int64) (Draft, error) {
	song, err := s.GetSong(user, id)
	if err != nil {
		return Draft{}, err
	}
	r, err := s.draftRowOf(s.db, id)
	if err != nil {
		return Draft{}, err
	}
	d := Draft{ID: song.ID, Title: song.Title, Artist: song.Artist, Key: song.Key, Capo: song.Capo, BPM: song.BPM,
		TimeSignature: song.TimeSignature, Feel: r.feel, Stage: r.stage, Draft: song.Draft, Rev: r.rev,
		CreatedAt: song.CreatedAt, UpdatedAt: r.updatedAt, Access: song.Access, Owner: song.Owner, ShareCount: song.ShareCount}
	if d.Structure, err = readStoredStructure(r.structure); err != nil {
		return d, err
	}
	if r.updatedBy != nil {
		if ps, err := s.persons([]int64{*r.updatedBy}); err == nil {
			if p, ok := ps[*r.updatedBy]; ok {
				d.UpdatedBy = &p
			}
		}
	}
	if d.Clips, err = s.songClips(user, id); err != nil {
		return d, err
	}
	d.Takes, d.Mix, err = s.songTakes(user, id)
	return d, err
}

// SaveResult: the saved draft.
type SaveResult struct {
	Draft Draft `json:"draft"`
}

// errStale: the draft moved on since the revision a save was based on (or
// the save doesn't say what it was based on). HTTP 409 with the draft as it
// is now: the editor merges its edits into that (web/src/lib/write/merge.ts)
// and saves again. Nothing is ever overwritten unseen; an old app that can't
// merge keeps its edits on the device until it's been updated.
type errStale struct{ draft Draft }

func (e errStale) Error() string {
	return "this song was changed somewhere else since you opened it: your changes are kept on this device (reload the page to bring them together)"
}

// SaveDraft saves the editor's state on top of the revision it's based on.
// Owner or editors.
func (s *Store) SaveDraft(user, id int64, in DraftInput) (SaveResult, error) {
	var out SaveResult
	if err := in.clean(); err != nil {
		return out, err
	}
	song, err := s.GetSong(user, id)
	if err != nil {
		return out, err
	}
	if !canEditAccess(song.Access) {
		return out, ErrForbidden
	}
	var st *DraftStructure
	if len(in.Structure) > 0 {
		p, err := parseDraftStructure(in.Structure)
		if err != nil {
			return out, err
		}
		st = &p
	}
	stale, err := s.saveDraft(user, id, in, st, song)
	if err != nil {
		return out, err
	}
	out.Draft, err = s.GetDraft(user, id)
	if err == nil && stale {
		err = errStale{out.Draft}
	}
	return out, err
}

func (s *Store) saveDraft(user, id int64, in DraftInput, st *DraftStructure, song Song) (stale bool, err error) {
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	cur, err := s.draftRowOf(tx, id)
	if err != nil {
		return false, err
	}
	if in.BaseRev != cur.rev {
		return true, nil
	}
	since := draftSnapEvery
	if t, err := time.Parse(time.RFC3339, cur.snapAt.String); err == nil {
		since = clock().Sub(t)
	}
	switch {
	case in.KeepOther:
		// The merge had to pick one of two versions of something: what's
		// about to be replaced stays in the history.
		if err := s.snapshotDraft(tx, id, "conflict"); err != nil {
			return false, err
		}
	case cur.updatedBy != nil && *cur.updatedBy != user && since >= draftSnapTurn:
		// Someone else's turn: what the last one did is an entry of its own.
		if err := s.snapshotDraft(tx, id, "auto"); err != nil {
			return false, err
		}
		since = 0
	}
	if err := s.applyDraft(tx, user, id, in, st, song); err != nil {
		return false, err
	}
	// A revision every few minutes of editing.
	if since >= draftSnapEvery {
		if err := s.snapshotDraft(tx, id, "auto"); err != nil {
			return false, err
		}
	}
	return false, tx.Commit()
}

// applyDraft writes the editor's fields to the song and its notebook row,
// and makes the song's text again. rev goes up by one.
func (s *Store) applyDraft(tx *sql.Tx, user, id int64, in DraftInput, st *DraftStructure, song Song) error {
	var c setter
	if in.Title != nil {
		c.add("title", *in.Title)
	}
	if in.Artist != nil && *in.Artist != song.Artist {
		c.add("artist", *in.Artist)
		aid, err := artistForName(tx, *in.Artist)
		if err != nil {
			return err
		}
		c.add("artist_id", aid)
	}
	if in.Key != nil {
		c.add("song_key", *in.Key)
	}
	if in.Capo != nil {
		c.add("capo", *in.Capo)
	}
	if in.BPM.Set {
		c.add("bpm", in.BPM.Val)
		src := ""
		if in.BPM.Val != nil {
			src = "manual"
		}
		c.add("bpm_source", src)
	}
	if in.TimeSignature != nil {
		c.add("time_signature", *in.TimeSignature)
	}
	if in.DurationSec != nil {
		var v *int
		src := ""
		if *in.DurationSec > 0 {
			v, src = in.DurationSec, "draft"
		}
		c.add("duration_sec", v)
		c.add("duration_source", src)
	}
	if st != nil {
		c.add("content", draftContent(st))
	}
	ts := now()
	c.add("updated_at", ts)
	if _, err := tx.Exec("UPDATE songs SET "+strings.Join(c.sets, ", ")+" WHERE id = ?", append(c.args, id)...); err != nil {
		return err
	}
	var d setter
	if in.Feel != nil {
		d.add("feel", *in.Feel)
	}
	if in.Stage != nil {
		d.add("stage", *in.Stage)
	}
	if st != nil {
		b, _ := json.Marshal(st)
		d.add("structure", string(b))
	}
	d.add("updated_at", ts)
	d.add("updated_by", user)
	// Who has changed it since the last entry in its history.
	editors := "editors = CASE WHEN EXISTS (SELECT 1 FROM json_each(editors) WHERE value = " + strconv.FormatInt(user, 10) +
		") THEN editors ELSE json_insert(editors, '$[#]', " + strconv.FormatInt(user, 10) + ") END, "
	if _, err := tx.Exec("UPDATE song_drafts SET rev = rev + 1, "+editors+strings.Join(d.sets, ", ")+" WHERE song_id = ?", append(d.args, id)...); err != nil {
		return err
	}
	if st != nil {
		return untrashTakes(tx, id, st)
	}
	return nil
}

// draftSnapshot is one revision: everything the editor edits.
type draftSnapshot struct {
	Title         string          `json:"title"`
	Artist        string          `json:"artist"`
	Key           string          `json:"key"`
	Capo          int             `json:"capo"`
	BPM           *float64        `json:"bpm"`
	TimeSignature string          `json:"time_signature"`
	Feel          string          `json:"feel"`
	Stage         string          `json:"stage"`
	Structure     json.RawMessage `json:"structure"`
	// Status is the stage's older sibling, in versions from before it.
	Status string `json:"status,omitempty"`
}

func readSnapshot(raw string) (draftSnapshot, error) {
	var x draftSnapshot
	err := json.Unmarshal([]byte(raw), &x)
	if x.Status == "done" && x.Stage == "" {
		x.Stage = "done"
	}
	x.Status = ""
	return x, err
}

// PromoteDraft makes a draft an ordinary song (draft = false), or puts a
// song back in the notebook as a draft (draft = true). Owner only.
func (s *Store) PromoteDraft(user, id int64, draft bool) (Draft, error) {
	song, err := s.GetSong(user, id)
	if err != nil {
		return Draft{}, err
	}
	if song.Access != AccessOwner {
		return Draft{}, ErrForbidden
	}
	if !song.Written {
		return Draft{}, ErrNotFound
	}
	tx, err := s.db.Begin()
	if err != nil {
		return Draft{}, err
	}
	defer tx.Rollback()
	if _, err := tx.Exec("UPDATE songs SET draft = ? WHERE id = ?", draft, id); err != nil {
		return Draft{}, err
	}
	if !draft && song.Draft {
		if _, err := tx.Exec("UPDATE song_drafts SET stage = 'done', rev = rev + 1, updated_at = ?, updated_by = ? WHERE song_id = ?", now(), user, id); err != nil {
			return Draft{}, err
		}
		if err := s.snapshotDraft(tx, id, "promoted"); err != nil {
			return Draft{}, err
		}
		// Friends hear about it now: a new song (once).
		var n int
		tx.QueryRow("SELECT COUNT(*) FROM activity WHERE song_id = ? AND kind = ?", id, ActSongAdded).Scan(&n)
		if n == 0 {
			if err := recordSongAdded(tx, user, id, song.ArtistID, "written"); err != nil {
				return Draft{}, err
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return Draft{}, err
	}
	s.forgetRecs()
	return s.GetDraft(user, id)
}

// recordIdeaShared: the owner shared a draft; one feed item per idea.
func (s *Store) recordIdeaShared(user, song int64) error {
	var draft bool
	var owner int64
	if err := s.db.QueryRow("SELECT draft, owner_id FROM songs WHERE id = ?", song).Scan(&draft, &owner); err != nil || !draft || owner != user {
		return nil
	}
	var n int
	if err := s.db.QueryRow("SELECT COUNT(*) FROM activity WHERE song_id = ? AND kind = ?", song, ActIdeaShared).Scan(&n); err != nil || n > 0 {
		return err
	}
	return addActivity(s.db, activityRow{actor: user, kind: ActIdeaShared, song: &song})
}

// ---- The notebook page ----

// DraftSummary is a draft as the notebook lists it.
type DraftSummary struct {
	ID            int64    `json:"id"`
	Title         string   `json:"title"`
	Artist        string   `json:"artist"`
	Key           string   `json:"key"`
	BPM           *float64 `json:"bpm"`
	TimeSignature string   `json:"time_signature"`
	Feel          string   `json:"feel"`
	Stage         string   `json:"stage"` // set by hand ("": see Facts)
	Draft         bool     `json:"draft"`
	UpdatedAt     string   `json:"updated_at"`
	CreatedAt     string   `json:"created_at"`
	// The first few chords, and the structure strip ("V C V C B C").
	Preview []string `json:"preview"`
	Strip   string   `json:"strip"`
	Bars    int      `json:"bars"`
	Lines   int      `json:"lines"` // lyric lines written
	Clips   int      `json:"clips"`
	Shared  bool     `json:"shared"`
	Owner   Person   `json:"owner"`
	Mine    bool     `json:"mine"`
	Access  string   `json:"access"`
	// What's in it, for its stage and what's missing (albums.go).
	Facts SongFacts `json:"facts"`
	// What's happened since the person last looked (nil: nothing).
	News *DraftNews `json:"news,omitempty"`
}

type Notebook struct {
	Drafts []DraftSummary `json:"drafts"`
	Shared []DraftSummary `json:"shared"` // other people's ideas shared with me
	Ideas  []Idea         `json:"ideas"`
	Usage  ClipUsage      `json:"usage"`
}

func totalBars(st *DraftStructure) int {
	n := 0
	for _, p := range played(st) {
		n += len(p.src.Chords) * p.repeat
	}
	return n
}

var stripLetters = map[string]string{"intro": "I", "verse": "V", "prechorus": "P", "chorus": "C", "bridge": "B", "solo": "S",
	"interlude": "N", "outro": "O", "tag": "T", "other": "X"}

// structureStrip: a letter per section as played ("I V C V C B C C").
func structureStrip(st *DraftStructure) string {
	var parts []string
	for _, p := range played(st) {
		parts = append(parts, stripLetters[p.sec.Kind])
	}
	return strings.Join(parts, " ")
}

func previewChords(st *DraftStructure, n int) []string {
	out := []string{}
	for _, sec := range st.Sections {
		if sec.Of != "" {
			continue
		}
		for _, bar := range sec.Chords {
			for _, c := range bar {
				if c != "" && (len(out) == 0 || out[len(out)-1] != c) {
					out = append(out, c)
					if len(out) >= n {
						return out
					}
				}
			}
		}
		if len(out) > 0 {
			return out // the grid says it; the words' chords are the same song
		}
		for _, l := range sec.Lyrics {
			for _, c := range l.Chords {
				if len(out) == 0 || out[len(out)-1] != c.Chord {
					out = append(out, c.Chord)
					if len(out) >= n {
						return out
					}
				}
			}
		}
		if len(out) > 0 {
			return out
		}
	}
	return out
}

func (s *Store) Notebook(user int64) (Notebook, error) {
	nb := Notebook{Drafts: []DraftSummary{}, Shared: []DraftSummary{}}
	u := sql.Named("u", user)
	q := `SELECT s.id, s.title, s.artist, s.song_key, s.bpm, s.time_signature, s.capo, d.feel, d.stage, s.draft, d.updated_at, s.created_at,
		d.structure, (SELECT COUNT(*) FROM draft_clips c WHERE c.song_id = s.id),
		(SELECT COUNT(*) FROM song_shares x WHERE x.song_id = s.id) + (SELECT COUNT(*) FROM share_links k WHERE k.song_id = s.id)
			+ (SELECT COUNT(*) FROM song_group_shares gs WHERE gs.song_id = s.id),
		o.id, o.username, o.display_name,
		` + songAccessCase + `
		FROM songs s JOIN song_drafts d ON d.song_id = s.id JOIN users o ON o.id = s.owner_id WHERE `
	takes, err := s.takeDates(user)
	if err != nil {
		return nb, err
	}
	scan := func(where string) ([]DraftSummary, error) {
		rows, err := s.db.Query(q+where+" ORDER BY d.updated_at DESC, s.id DESC LIMIT 1000", u)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := []DraftSummary{}
		for rows.Next() {
			var d DraftSummary
			var raw string
			var shares, capo int
			if err := rows.Scan(&d.ID, &d.Title, &d.Artist, &d.Key, &d.BPM, &d.TimeSignature, &capo, &d.Feel, &d.Stage, &d.Draft, &d.UpdatedAt,
				&d.CreatedAt, &raw, &d.Clips, &shares, &d.Owner.ID, &d.Owner.Username, &d.Owner.DisplayName, &d.Access); err != nil {
				return nil, err
			}
			var st DraftStructure
			json.Unmarshal([]byte(raw), &st)
			d.Preview, d.Strip, d.Bars = previewChords(&st, 8), structureStrip(&st), totalBars(&st)
			d.Facts = songFacts(&st, takes[d.ID], playedAs{BPM: d.BPM, TimeSignature: d.TimeSignature, Feel: d.Feel, Capo: capo})
			for _, sec := range st.Sections {
				if sec.Of == "" {
					for _, l := range sec.Lyrics {
						if strings.TrimSpace(l.Text) != "" {
							d.Lines++
						}
					}
				}
			}
			d.Mine = d.Owner.ID == user
			d.Shared = d.Mine && shares > 0
			out = append(out, d)
		}
		return out, rows.Err()
	}
	if nb.Drafts, err = scan("s.owner_id = @u"); err != nil {
		return nb, err
	}
	if nb.Shared, err = scan("s.owner_id != @u AND s.id IN " + songsSharedMaybe + " AND " + songVisible); err != nil {
		return nb, err
	}
	if err := s.addDraftNews(user, nb.Drafts, nb.Shared); err != nil {
		return nb, err
	}
	if nb.Ideas, err = s.Ideas(user); err != nil {
		return nb, err
	}
	nb.Usage, err = s.clipUsage(user)
	return nb, err
}

// ---- The ideas inbox ----

// Idea is a quick capture not yet in a draft: words, a progression, or a
// recording (its clips).
type Idea struct {
	ID        int64  `json:"id"`
	Kind      string `json:"kind"` // text, progression, audio
	Title     string `json:"title"`
	Body      string `json:"body"`
	Key       string `json:"key"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
	Clips     []Clip `json:"clips"`
}

type IdeaInput struct {
	Kind  *string `json:"kind"`
	Title *string `json:"title"`
	Body  *string `json:"body"`
	Key   *string `json:"key"`
}

func (in *IdeaInput) clean() error {
	if in.Kind != nil && *in.Kind != "text" && *in.Kind != "progression" && *in.Kind != "audio" {
		return userError("an idea is text, a progression or audio")
	}
	if in.Title != nil {
		t := strings.TrimSpace(*in.Title)
		if utf8.RuneCountInString(t) > 120 {
			return userError("titles are at most 120 characters")
		}
		in.Title = &t
	}
	if in.Body != nil && utf8.RuneCountInString(*in.Body) > 4000 {
		return userError("an idea is at most 4000 characters")
	}
	if in.Key != nil {
		k := strings.TrimSpace(*in.Key)
		if k != "" && !validDraftChord(k) {
			return userError("that isn't a key")
		}
		in.Key = &k
	}
	return nil
}

func (s *Store) Ideas(user int64) ([]Idea, error) {
	rows, err := s.db.Query(`SELECT id, kind, title, body, song_key, created_at, updated_at FROM draft_ideas WHERE owner_id = ?
		ORDER BY created_at DESC, id DESC`, user)
	if err != nil {
		return nil, err
	}
	out := []Idea{}
	for rows.Next() {
		var i Idea
		if err := rows.Scan(&i.ID, &i.Kind, &i.Title, &i.Body, &i.Key, &i.CreatedAt, &i.UpdatedAt); err != nil {
			rows.Close()
			return nil, err
		}
		i.Clips = []Clip{}
		out = append(out, i)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	clips, err := s.ideaClips(user)
	if err != nil {
		return nil, err
	}
	for k := range out {
		if c := clips[out[k].ID]; c != nil {
			out[k].Clips = c
		}
	}
	return out, nil
}

func (s *Store) getIdea(user, id int64) (Idea, error) {
	list, err := s.Ideas(user)
	if err != nil {
		return Idea{}, err
	}
	for _, i := range list {
		if i.ID == id {
			return i, nil
		}
	}
	return Idea{}, ErrNotFound
}

func (s *Store) CreateIdea(user int64, in IdeaInput) (Idea, error) {
	if err := in.clean(); err != nil {
		return Idea{}, err
	}
	if in.Kind == nil {
		return Idea{}, userError("say what kind of idea it is")
	}
	var n int
	s.db.QueryRow("SELECT COUNT(*) FROM draft_ideas WHERE owner_id = ?", user).Scan(&n)
	if n >= maxIdeas {
		return Idea{}, userError("the inbox is full: use or delete a few ideas first")
	}
	str := func(p *string) string {
		if p == nil {
			return ""
		}
		return *p
	}
	ts := now()
	res, err := s.db.Exec(`INSERT INTO draft_ideas (owner_id, kind, title, body, song_key, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`,
		user, *in.Kind, str(in.Title), str(in.Body), str(in.Key), ts, ts)
	if err != nil {
		return Idea{}, err
	}
	id, _ := res.LastInsertId()
	return s.getIdea(user, id)
}

func (s *Store) PatchIdea(user, id int64, in IdeaInput) (Idea, error) {
	if err := in.clean(); err != nil {
		return Idea{}, err
	}
	var c setter
	if in.Kind != nil {
		c.add("kind", *in.Kind)
	}
	if in.Title != nil {
		c.add("title", *in.Title)
	}
	if in.Body != nil {
		c.add("body", *in.Body)
	}
	if in.Key != nil {
		c.add("song_key", *in.Key)
	}
	c.add("updated_at", now())
	res, err := s.db.Exec("UPDATE draft_ideas SET "+strings.Join(c.sets, ", ")+" WHERE id = ? AND owner_id = ?", append(c.args, id, user)...)
	if err != nil {
		return Idea{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Idea{}, ErrNotFound
	}
	return s.getIdea(user, id)
}

func (s *Store) DeleteIdea(user, id int64) error {
	res, err := s.db.Exec("DELETE FROM draft_ideas WHERE id = ? AND owner_id = ?", id, user)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// UseIdea moves an idea into a draft: its recordings go with it (to a
// section, if given) and it leaves the inbox. The editor puts its words or
// chords into the structure itself.
func (s *Store) UseIdea(user, id, songID int64, section string) error {
	song, err := s.GetSong(user, songID)
	if err != nil {
		return err
	}
	if !canEditAccess(song.Access) || !song.Written {
		return ErrForbidden
	}
	if section != "" && !sectionIDRe.MatchString(section) {
		return userError("bad section")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var n int
	if err := tx.QueryRow("SELECT COUNT(*) FROM draft_ideas WHERE id = ? AND owner_id = ?", id, user).Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	if _, err := tx.Exec("UPDATE draft_clips SET song_id = ?, idea_id = NULL, section_id = ? WHERE idea_id = ? AND owner_id = ?",
		songID, section, id, user); err != nil {
		return err
	}
	if _, err := tx.Exec("DELETE FROM draft_ideas WHERE id = ?", id); err != nil {
		return err
	}
	return tx.Commit()
}

// ---- HTTP ----

func (a *API) registerDrafts(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/drafts", a.notebook)
	mux.HandleFunc("POST /api/drafts", a.createDraft)
	mux.HandleFunc("GET /api/drafts/{id}", a.getDraft)
	mux.HandleFunc("PUT /api/drafts/{id}", a.saveDraft)
	mux.HandleFunc("POST /api/drafts/{id}/promote", a.promoteDraft)
	mux.HandleFunc("GET /api/ideas", a.listIdeas)
	mux.HandleFunc("POST /api/ideas", a.createIdea)
	mux.HandleFunc("PATCH /api/ideas/{id}", a.patchIdea)
	mux.HandleFunc("DELETE /api/ideas/{id}", a.deleteIdea)
	mux.HandleFunc("POST /api/ideas/{id}/use", a.useIdea)
	a.registerClips(mux)
	a.registerTakes(mux)
	a.registerHistory(mux)
	a.registerCollab(mux)
}

func (a *API) notebook(w http.ResponseWriter, r *http.Request) {
	nb, err := a.store.Notebook(uid(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, nb)
}

func (a *API) createDraft(w http.ResponseWriter, r *http.Request) {
	var in DraftInput
	if !decode(w, r, &in) {
		return
	}
	id, err := a.store.CreateDraft(uid(r), in)
	if err != nil {
		a.fail(w, err)
		return
	}
	d, err := a.store.GetDraft(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, d)
}

func (a *API) getDraft(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	d, err := a.store.GetDraft(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}

func (a *API) saveDraft(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in DraftInput
	if !decode(w, r, &in) {
		return
	}
	res, err := a.store.SaveDraft(uid(r), id, in)
	if err != nil {
		var stale errStale
		if errors.As(err, &stale) {
			writeJSON(w, http.StatusConflict, map[string]any{"error": stale.Error(), "draft": stale.draft})
			return
		}
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (a *API) promoteDraft(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in struct {
		Draft bool `json:"draft"`
	}
	if r.ContentLength != 0 && !decode(w, r, &in) {
		return
	}
	d, err := a.store.PromoteDraft(uid(r), id, in.Draft)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}

func (a *API) listIdeas(w http.ResponseWriter, r *http.Request) {
	ideas, err := a.store.Ideas(uid(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, ideas)
}

func (a *API) createIdea(w http.ResponseWriter, r *http.Request) {
	var in IdeaInput
	if !decode(w, r, &in) {
		return
	}
	i, err := a.store.CreateIdea(uid(r), in)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, i)
}

func (a *API) patchIdea(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in IdeaInput
	if !decode(w, r, &in) {
		return
	}
	i, err := a.store.PatchIdea(uid(r), id, in)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, i)
}

func (a *API) deleteIdea(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if err := a.store.DeleteIdea(uid(r), id); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) useIdea(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in struct {
		SongID    int64  `json:"song_id"`
		SectionID string `json:"section_id"`
	}
	if !decode(w, r, &in) {
		return
	}
	if err := a.store.UseIdea(uid(r), id, in.SongID, in.SectionID); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
