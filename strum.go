package main

// Strumming patterns.
//
// Two sources, kept apart so a re-import never clobbers someone's work:
//   - songs.strummings: Ultimate Guitar's raw data, exactly as the bookmarklet
//     sent it (replaced on every re-import that brings some);
//   - songs.patterns: patterns people wrote or edited in Tabernacle, already in
//     the app's own shape. '' means "never edited": UG's are shown, parsed on
//     the fly. Anything else (even "[]", "no pattern") wins over UG's.
//
// UG's shape (confirmed against a live tab page, Dec 2026: the js-store JSON's
// page.data.tab_view.strummings, sample in testdata/ug-strummings-wonderwall.json):
//
//	[{"part": "Verse", "denuminator": 16, "bpm": 88, "is_triplet": 0,
//	  "measures": [{"measure": 1}, {"measure": 202}, ...]}, ...]
//
// "denuminator" (sic) is the note value of one slot (4, 8 or 16), and the
// measures are a flat list of slots, often spanning a few bars. The codes are
// UG's own (from the table in their page script):
//
//	1 down, 2 down muted, 3 down accented,
//	101 up, 102 up muted, 103 up accented,
//	201 palm mute, 202 pause (no strum), 203 rest.
//
// tab_view.encode_strummings carries the same data as a JSON string,
// {"patterns": [...]} with plain numbers for measures; both forms are read.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
)

// Strokes of a pattern slot.
const (
	StrokeDown  = "D"
	StrokeUp    = "U"
	StrokePause = "-"    // no strum: the hand keeps moving, the chord rings
	StrokeRest  = "rest" // stop the sound
	StrokePM    = "pm"   // palm-muted strum
)

type StrumBeat struct {
	Stroke string `json:"stroke"`
	Accent bool   `json:"accent,omitempty"`
	Mute   bool   `json:"mute,omitempty"` // a muted strum ("chuck"), D or U only
}

type StrumPattern struct {
	Name string `json:"name"` // the song part: Intro, Verse, Chorus...
	// The pattern's own tempo (UG's); nil = the song's.
	BPM *float64 `json:"bpm"`
	// Note value of one slot: 4, 8 or 16. Triplet: three slots in the time of two.
	Subdivision int  `json:"subdivision"`
	Triplet     bool `json:"triplet"`
	// "" = the song's time signature.
	TimeSig string      `json:"time_sig"`
	Beats   []StrumBeat `json:"beats"`
}

const (
	maxPatterns     = 16
	maxPatternBeats = 256
	maxPatternName  = 40
	maxPatternsJSON = 64 << 10
)

var errBadPatterns = errors.New("patterns: each needs a subdivision of 4, 8 or 16 and 1–256 strokes (D, U, -, rest, pm)")

var ugStrumCodes = map[int]StrumBeat{
	1:   {Stroke: StrokeDown},
	2:   {Stroke: StrokeDown, Mute: true},
	3:   {Stroke: StrokeDown, Accent: true},
	101: {Stroke: StrokeUp},
	102: {Stroke: StrokeUp, Mute: true},
	103: {Stroke: StrokeUp, Accent: true},
	201: {Stroke: StrokePM},
	202: {Stroke: StrokePause},
	203: {Stroke: StrokeRest},
}

// parseUGStrummings turns UG's raw strumming JSON into patterns. It's
// tolerant: a part it can't read is skipped, and anything else gives nil, so
// unknown data just shows no pattern (the raw stays stored).
func parseUGStrummings(raw string) []StrumPattern {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	var v any
	if dec.Decode(&v) != nil {
		return nil
	}
	parts := ugParts(v, 0)
	var out []StrumPattern
	for _, p := range parts {
		m, ok := p.(map[string]any)
		if !ok {
			continue
		}
		if pat, ok := ugPart(m); ok {
			out = append(out, pat)
			if len(out) == maxPatterns {
				break
			}
		}
	}
	return out
}

// ugParts finds the list of parts: the array itself, or inside a wrapper
// object ({"patterns": [...]}, {"strummings": [...]}), or a JSON string of
// either (encode_strummings).
func ugParts(v any, depth int) []any {
	if depth > 3 {
		return nil
	}
	switch x := v.(type) {
	case []any:
		return x
	case string:
		dec := json.NewDecoder(strings.NewReader(x))
		dec.UseNumber()
		var inner any
		if dec.Decode(&inner) != nil {
			return nil
		}
		return ugParts(inner, depth+1)
	case map[string]any:
		for _, k := range []string{"patterns", "strummings", "strumming"} {
			if p, ok := x[k]; ok {
				return ugParts(p, depth+1)
			}
		}
		if _, ok := x["measures"]; ok {
			return []any{x} // a single part
		}
	}
	return nil
}

func ugPart(m map[string]any) (StrumPattern, bool) {
	ms, ok := m["measures"].([]any)
	if !ok || len(ms) == 0 || len(ms) > maxPatternBeats {
		return StrumPattern{}, false
	}
	p := StrumPattern{Subdivision: 16}
	for _, k := range []string{"denuminator", "denominator"} {
		if n, ok := numberish(m[k]); ok {
			p.Subdivision = int(n)
			break
		}
	}
	if !validSubdivision(p.Subdivision) {
		return StrumPattern{}, false
	}
	if t, ok := numberish(m["is_triplet"]); ok {
		p.Triplet = t != 0
	} else if b, ok := m["is_triplet"].(bool); ok {
		p.Triplet = b
	}
	if bpm, ok := numberish(m["bpm"]); ok && validBPM(bpm) {
		v := roundBPM(bpm)
		p.BPM = &v
	}
	if s, ok := m["part"].(string); ok {
		p.Name = clip(strings.TrimSpace(s), maxPatternName)
	}
	for _, e := range ms {
		var code any = e
		if o, ok := e.(map[string]any); ok {
			code = o["measure"]
		}
		n, ok := numberish(code)
		if !ok || n != math.Trunc(n) {
			return StrumPattern{}, false
		}
		b, ok := ugStrumCodes[int(n)]
		if !ok {
			return StrumPattern{}, false
		}
		p.Beats = append(p.Beats, b)
	}
	return p, true
}

func validSubdivision(n int) bool { return n == 4 || n == 8 || n == 16 }

// tidyPatterns validates patterns someone sent and returns them compacted for
// storage. A nil/absent list is not handled here (that means "use UG's").
func tidyPatterns(in []StrumPattern) (string, error) {
	if len(in) > maxPatterns {
		return "", fmt.Errorf("at most %d patterns", maxPatterns)
	}
	out := make([]StrumPattern, 0, len(in))
	for _, p := range in {
		if !validSubdivision(p.Subdivision) || len(p.Beats) == 0 || len(p.Beats) > maxPatternBeats {
			return "", errBadPatterns
		}
		q := StrumPattern{Name: clip(strings.TrimSpace(p.Name), maxPatternName), Subdivision: p.Subdivision, Triplet: p.Triplet}
		if p.BPM != nil {
			if !validBPM(*p.BPM) {
				return "", errBadBPM
			}
			v := roundBPM(*p.BPM)
			q.BPM = &v
		}
		ts, ok := normTimeSig(p.TimeSig)
		if !ok {
			return "", errBadTimeSig
		}
		q.TimeSig = ts
		q.Beats = make([]StrumBeat, len(p.Beats))
		for i, b := range p.Beats {
			switch b.Stroke {
			case StrokeDown, StrokeUp:
				q.Beats[i] = StrumBeat{Stroke: b.Stroke, Accent: b.Accent, Mute: b.Mute}
			case StrokePM:
				q.Beats[i] = StrumBeat{Stroke: b.Stroke, Accent: b.Accent}
			case StrokePause, StrokeRest:
				q.Beats[i] = StrumBeat{Stroke: b.Stroke}
			default:
				return "", errBadPatterns
			}
		}
		out = append(out, q)
	}
	b, err := json.Marshal(out)
	if err != nil {
		return "", err
	}
	if len(b) > maxPatternsJSON {
		return "", errors.New("patterns are too long")
	}
	return string(b), nil
}

// readPatterns reads stored patterns (already tidy); nil if unreadable.
func readPatterns(stored string) []StrumPattern {
	var out []StrumPattern
	if json.Unmarshal([]byte(stored), &out) != nil {
		return nil
	}
	return out
}

// resolvePatterns is what a song shows: its own patterns if anyone wrote
// some, else UG's. source is "user", "ug" or "" (none).
func resolvePatterns(ugRaw, user string) ([]StrumPattern, string) {
	if user != "" {
		if p := readPatterns(user); p != nil {
			return p, "user"
		}
	}
	if p := parseUGStrummings(ugRaw); len(p) > 0 {
		return p, "ug"
	}
	return []StrumPattern{}, ""
}

// OptPatterns distinguishes "not sent", "null" (go back to UG's) and a list.
type OptPatterns struct {
	Set bool
	Val []StrumPattern // nil when sent as null
}

func (o *OptPatterns) UnmarshalJSON(b []byte) error {
	o.Set = true
	if bytes.Equal(bytes.TrimSpace(b), []byte("null")) {
		o.Val = nil
		return nil
	}
	var v []StrumPattern
	if err := json.Unmarshal(b, &v); err != nil {
		return errBadPatterns
	}
	if v == nil {
		v = []StrumPattern{}
	}
	o.Val = v
	return nil
}

// patternsColumn is the stored value for a patch: "" for null, else tidy JSON.
func (o OptPatterns) column() (string, error) {
	if o.Val == nil {
		return "", nil
	}
	return tidyPatterns(o.Val)
}
