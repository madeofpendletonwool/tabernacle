package main

// What the search index sees of a song's text: its lyrics (chord markup, tab
// staffs and section labels taken out) and its chords, in order. These run
// inside SQLite as the functions tab_lyrics(content, format) and
// tab_chords(content, format), registered below, which the song_fts index's
// source view and triggers call (see migration 12 and search.go).
//
// The rules follow web/src/lib/tabparse.ts (isStaff, tagChordLine, the
// section label) and music.ts (looksLikeChord), so the server finds a lyric
// on the same line the reader shows it.
//
// Both must be deterministic: the index is "external content", and removing
// a song's old entry means recomputing exactly what was indexed. Any change
// to their output must bump searchTextVersion, which rebuilds the index at
// startup (ensureSearchIndex).

import (
	"database/sql/driver"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"modernc.org/sqlite"
)

// searchTextVersion names the current output of songLyrics/songChords.
const searchTextVersion = 1

func init() {
	text := func(f func(content, format string) string) func(*sqlite.FunctionContext, []driver.Value) (driver.Value, error) {
		return func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
			content, format := sqlString(args[0]), ""
			if len(args) > 1 {
				format = sqlString(args[1])
			}
			return f(content, format), nil
		}
	}
	for name, f := range map[string]func(string, string) string{"tab_lyrics": songLyrics, "tab_chords": songChords} {
		if err := sqlite.RegisterDeterministicScalarFunction(name, 2, text(f)); err != nil {
			panic(err)
		}
	}
}

func sqlString(v driver.Value) string {
	switch x := v.(type) {
	case string:
		return x
	case []byte:
		return string(x)
	}
	return ""
}

var (
	sectionRE  = regexp.MustCompile(`^\s*\[([^\]\[]{1,40})\]\s*$`)
	chTagRE    = regexp.MustCompile(`\[ch\](.*?)\[/ch\]`)
	tabTagRE   = regexp.MustCompile(`\[/?tab\]`)
	staffHead  = regexp.MustCompile(`^\s*(?:[A-Ga-g][#b]?|[A-Za-z][A-Za-z0-9]{0,2})?\s*[|:]`)
	chordRE    = regexp.MustCompile(`^([A-G](?:#|b)?)((?:6/9|[^/\s])*)(?:/([A-G](?:#|b)?))?$`)
	suffixRE   = regexp.MustCompile(`^(?:6/9|maj|min|mi|m|M|dim|aug|sus|add|no|omit|alt|[0-9]|[#b+\-°ºøΔ()^,])*$`)
	wordRE     = regexp.MustCompile(`\S+`)
	extraToken = regexp.MustCompile(`(?i)^(\||\|\||x\d+|\d+x|\(x?\d+\)|N\.?C\.?|\(|\)|-+|/|\.+|%|:\|\||\|\|:|\*+)$`)
)

const staffChars = "-|:0123456789xXoO*#@<>^~()/\\.=sSbBhHpPrRtTvVgGfFdDlLcCzZ "

// isStaff: a line of tab notation (a string or a drum). Mirrors tabparse.ts.
func isStaff(line string) bool {
	if strings.Contains(line, "[ch]") {
		return false
	}
	dashes := strings.Count(line, "-")
	loc := staffHead.FindStringIndex(line)
	if dashes < 4 || loc == nil {
		return false
	}
	body := line[loc[1]:]
	n := utf8.RuneCountInString(body)
	if bar := strings.LastIndex(body, "|"); bar >= 0 && utf8.RuneCountInString(body[:bar]) > n/2 {
		body = body[:bar+1]
		n = utf8.RuneCountInString(body)
	}
	if n == 0 {
		return false
	}
	ok := 0
	for _, r := range body {
		if strings.ContainsRune(staffChars, r) {
			ok++
		}
	}
	return float64(ok)/float64(n) >= 0.85 && float64(dashes)/float64(n) >= 0.25
}

// looksLikeChord: a chord name with a sensible suffix. Mirrors music.ts.
func looksLikeChord(tok string) bool {
	m := chordRE.FindStringSubmatch(strings.TrimSpace(tok))
	return m != nil && suffixRE.MatchString(m[2])
}

// tagChordLine marks the chords of a plain-text line made only of chords
// (and "x2", "|", "N.C." and the like). Mirrors tabparse.ts.
func tagChordLine(line string) string {
	words := strings.Fields(line)
	if len(words) == 0 {
		return line
	}
	chords := 0
	for _, w := range words {
		if looksLikeChord(w) {
			chords++
		} else if !extraToken.MatchString(w) {
			return line
		}
	}
	if chords == 0 {
		return line
	}
	return wordRE.ReplaceAllStringFunc(line, func(w string) string {
		if looksLikeChord(w) {
			return "[ch]" + w + "[/ch]"
		}
		return w
	})
}

// songLines splits a song's text into its source lines (the reader's line
// numbers), with plain-text chord lines tagged.
func songLines(content, format string) []string {
	content = strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(content)
	content = tabTagRE.ReplaceAllString(content, "")
	lines := strings.Split(content, "\n")
	if format == "text" || !strings.Contains(content, "[ch]") {
		for i, l := range lines {
			lines[i] = tagChordLine(l)
		}
	}
	return lines
}

// lyricOf is a source line's lyric text, or "" when it has none (blank,
// section label, tab staff, chord line).
func lyricOf(line string) string {
	line = strings.TrimRightFunc(line, unicode.IsSpace)
	if line == "" || isStaff(line) {
		return ""
	}
	if !strings.Contains(line, "[ch]") && sectionRE.MatchString(line) {
		return ""
	}
	if strings.Contains(line, "[ch]") {
		// Chords written inline with the words ("[ch]Am[/ch]Hello [ch]G[/ch]world")
		// leave words behind; a chord line leaves at most "x2" or "|".
		rest := strings.TrimSpace(chTagRE.ReplaceAllString(line, ""))
		words := 0
		for _, w := range strings.Fields(rest) {
			if strings.IndexFunc(w, unicode.IsLetter) >= 0 && !extraToken.MatchString(w) {
				words++
			}
		}
		if words < 2 {
			return ""
		}
		line = rest
	}
	return cleanText(line)
}

// cleanText drops control characters (the index's highlight markers are
// \x01 and \x02, so they must never be in the text).
func cleanText(s string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 && r != '\t' || r == 0x7f {
			return ' '
		}
		return r
	}, s)
}

// songLyrics is the song's lyrics, one line per source line (lines without
// words left empty), so a match's line number is the reader's.
func songLyrics(content, format string) string {
	if format == "file" {
		// A score file's summary (see fileSongContent): every line is words.
		lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
		for i, l := range lines {
			lines[i] = cleanText(strings.TrimRight(l, " \t"))
		}
		return strings.TrimRight(strings.Join(lines, "\n"), "\n")
	}
	lines := songLines(content, format)
	out := make([]string, len(lines))
	for i, l := range lines {
		out[i] = lyricOf(l)
	}
	return strings.TrimRight(strings.Join(out, "\n"), "\n")
}

// chordAt is one chord in a song: its name as written and its source line.
type chordAt struct {
	Name string
	Line int
}

// songChordList is every chord in the song, in order.
func songChordList(content, format string) []chordAt {
	var out []chordAt
	if format == "file" {
		return nil
	}
	for i, l := range songLines(content, format) {
		for _, m := range chTagRE.FindAllStringSubmatch(l, -1) {
			name := strings.TrimSpace(m[1])
			if name != "" && chordToken(name) != "" {
				out = append(out, chordAt{name, i})
			}
		}
	}
	return out
}

// songChords is the index's chords column: each chord as one token, in order,
// so a progression is a phrase ("G D Em C").
func songChords(content, format string) string {
	list := songChordList(content, format)
	toks := make([]string, 0, len(list))
	for _, c := range list {
		toks = append(toks, chordToken(c.Name))
	}
	return strings.Join(toks, " ")
}

// chordToken spells a chord name as one index token (the tokenizer would
// split "F#m" or "G/B"): lower case, ♯/# → "sharp", ♭ → b, / → "slash",
// a capital-M major ("CM7") → "maj". "" for something that isn't a chord.
func chordToken(name string) string {
	name = strings.NewReplacer("♯", "#", "♭", "b").Replace(strings.TrimSpace(name))
	if m := chordRE.FindStringSubmatch(name); m != nil {
		suf := m[2]
		if strings.HasPrefix(suf, "M") && !strings.HasPrefix(suf, "Maj") {
			suf = "maj" + suf[1:]
		}
		name = m[1] + suf
		if m[3] != "" {
			name += "/" + m[3]
		}
	}
	var b strings.Builder
	for _, r := range strings.ToLower(name) {
		switch {
		case r >= 'a' && r <= 'z' || r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '#':
			b.WriteString("sharp")
		case r == '/':
			b.WriteString("slash")
		case r == '+':
			b.WriteString("aug")
		case r == '°' || r == 'º':
			b.WriteString("dim")
		case r == 'ø':
			b.WriteString("hdim")
		case r == 'Δ' || r == 'δ':
			b.WriteString("maj")
		case r == '-':
			b.WriteString("minus")
		}
	}
	return b.String()
}
