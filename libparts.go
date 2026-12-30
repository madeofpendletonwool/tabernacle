package main

// Instruments and the version a library row opens, as web/src/lib/parts.ts
// works them out (typeKind, canonicalType, partOf, sortBest, partGroups,
// bestForPart): the server now picks a row's version, and the offline
// library still does it in the browser, so both must agree (parity tests
// in libindex_test.go and library.test.ts share a fixture).

import (
	"math"
	"regexp"
	"strings"
)

// Kinds of sheet (parts.ts Kind).
const (
	kindChords = iota
	kindTab
	kindScore
	kindBass
	kindUkulele
	kindDrums
	kindLyrics
	kindOther
)

// Parts (instruments), in the song page's order.
const (
	partGuitar = iota
	partBass
	partUkulele
	partDrums
)

var partNames = []string{"guitar", "bass", "ukulele", "drums"}

func partByName(s string) int {
	for i, n := range partNames {
		if n == s {
			return i
		}
	}
	return -1
}

var (
	ukeRe   = regexp.MustCompile(`^(ukulele|uke)\b`)
	bassRe  = regexp.MustCompile(`^bass\b`)
	drumsRe = regexp.MustCompile(`^drums?\b`)
)

// typeKindOf mirrors typeKind in parts.ts.
func typeKindOf(typ string) int {
	t := strings.ToLower(strings.TrimSpace(typ))
	switch {
	case t == "":
		return kindOther
	case ukeRe.MatchString(t):
		return kindUkulele
	case bassRe.MatchString(t):
		return kindBass
	case drumsRe.MatchString(t):
		return kindDrums
	case t == "chords" || t == "chord":
		return kindChords
	case t == "tab" || t == "tabs" || t == "guitar tab" || t == "guitar tabs":
		return kindTab
	case t == "lyrics":
		return kindLyrics
	case t == "guitar pro" || t == "musicxml" || t == "alphatex":
		return kindScore
	}
	return kindOther
}

// canonicalTypeOf mirrors canonicalType in parts.ts: the UG spelling.
func canonicalTypeOf(typ string) string {
	switch typeKindOf(typ) {
	case kindChords:
		return "Chords"
	case kindTab:
		return "Tabs"
	case kindBass:
		return "Bass Tabs"
	case kindUkulele:
		return "Ukulele Chords"
	case kindDrums:
		return "Drum Tabs"
	case kindLyrics:
		return "Lyrics"
	}
	return typ
}

func partOfKind(k int) int {
	switch k {
	case kindBass:
		return partBass
	case kindUkulele:
		return partUkulele
	case kindDrums:
		return partDrums
	}
	return partGuitar
}

// versionScoreOf mirrors versionScore: a Bayesian average rating.
func versionScoreOf(rating float64, votes int64) float64 {
	if votes == 0 || math.IsNaN(rating) {
		return 4.0 - 0.001
	}
	v := float64(votes)
	return (v*rating + 5*4.0) / (v + 5)
}

// betterVersion is sortBest's order: best-rated first, then votes, UG
// version number, id.
func betterVersion(a, b *idxSong) bool {
	sa, sb := versionScoreOf(a.Rating, int64(a.Votes)), versionScoreOf(b.Rating, int64(b.Votes))
	if sa != sb {
		return sa > sb
	}
	if a.Votes != b.Votes {
		return a.Votes > b.Votes
	}
	if a.Version != b.Version { // noVersion when UG gave none
		return a.Version < b.Version
	}
	return a.ID < b.ID
}

// bestOf is sortBest(list)[0].
func bestOf(list []*idxSong) *idxSong {
	var best *idxSong
	for _, s := range list {
		if best == nil || betterVersion(s, best) {
			best = s
		}
	}
	return best
}

// bestForPartOf is bestForPart(partGroups(versions) for part p): guitar
// prefers chords, then tab, then a score; otherwise the best. nil when the
// versions have nothing for p.
func bestForPartOf(versions []*idxSong, p int) *idxSong {
	var list []*idxSong
	for _, s := range versions {
		if int(s.part) == p {
			list = append(list, s)
		}
	}
	if len(list) == 0 {
		return nil
	}
	if p == partGuitar {
		for _, k := range []int{kindChords, kindTab, kindScore} {
			var of []*idxSong
			for _, s := range list {
				if int(s.kind) == k {
					of = append(of, s)
				}
			}
			if len(of) > 0 {
				return bestOf(of)
			}
		}
	}
	return bestOf(list)
}

// openVersion is the version a library row opens: the person's instrument
// (pref, -1 = none) when the song has it, else the first instrument it has,
// in the order Guitar · Bass · Ukulele · Drums. Mirrors libraryRows.
func openVersion(versions []*idxSong, pref int) *idxSong {
	if pref >= 0 {
		if v := bestForPartOf(versions, pref); v != nil {
			return v
		}
	}
	for p := partGuitar; p <= partDrums; p++ {
		if v := bestForPartOf(versions, p); v != nil {
			return v
		}
	}
	return nil
}

// ---- Sorting and searching titles ----

// foldDiacritics maps accented Latin letters to their plain ones, for
// sorting and searching ("Beyoncé" = "beyonce"). Mirrors FOLD in
// web/src/lib/libindex.ts.
var foldDiacritics = func() map[rune]string {
	m := map[rune]string{}
	add := func(to string, from string) {
		for _, r := range from {
			m[r] = to
		}
	}
	add("a", "àáâãäåāăą")
	add("c", "çćĉċč")
	add("d", "ďđ")
	add("e", "èéêëēĕėęě")
	add("g", "ĝğġģ")
	add("h", "ĥħ")
	add("i", "ìíîïĩīĭįı")
	add("j", "ĵ")
	add("k", "ķ")
	add("l", "ĺļľŀł")
	add("n", "ñńņňŉ")
	add("o", "òóôõöøōŏő")
	add("r", "ŕŗř")
	add("s", "śŝşš")
	add("t", "ţťŧ")
	add("u", "ùúûüũūŭůűų")
	add("w", "ŵ")
	add("y", "ýÿŷ")
	add("z", "źżž")
	add("ss", "ß")
	add("ae", "æ")
	add("oe", "œ")
	add("th", "þ")
	return m
}()

// libFold lowercases and drops accents: how titles and artists are
// searched and sorted.
func libFold(s string) string {
	lower := strings.ToLower(s)
	plain := true
	for i := 0; i < len(lower); i++ {
		if lower[i] >= 0x80 {
			plain = false
			break
		}
	}
	if plain {
		return lower
	}
	var b strings.Builder
	b.Grow(len(lower))
	for _, r := range lower {
		if to, ok := foldDiacritics[r]; ok {
			b.WriteString(to)
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// sortSection is the A–Z scrubber's letter for a folded title or artist:
// 'a'…'z', or '#' for anything else (digits, punctuation, other scripts),
// which sorts after z.
func sortSection(fold string) byte {
	if fold != "" && fold[0] >= 'a' && fold[0] <= 'z' {
		return fold[0]
	}
	return '#'
}

// sortCompare orders folded strings for the library: letters first (a–z),
// then everything else, then by bytes.
func sortCompare(a, b string) int {
	ca, cb := sortSection(a) == '#', sortSection(b) == '#'
	if ca != cb {
		if ca {
			return 1
		}
		return -1
	}
	return strings.Compare(a, b)
}
