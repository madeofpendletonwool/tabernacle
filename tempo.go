package main

// Song tempo: validation of BPM / time signature / length, and the BPM in
// UG's strumming data.

import (
	"bytes"
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Sane tempo limits. Anything outside is a parsing accident, not a song.
const (
	minBPM         = 30
	maxBPM         = 300
	maxDurationSec = 60 * 60
	// maxStrummings caps the raw UG strumming JSON stored per song. The
	// bookmarklet trims to ~50 KB; this leaves headroom.
	maxStrummings = 64 << 10
)

// BPM sources, from most to least trusted. A background lookup only writes
// over a value from a source ranked at or below its own, so it never
// replaces what someone set by hand or what came with the UG tab.
var bpmSourceRank = map[string]int{"": 0, "deezer": 1, "getsongbpm": 2, "ug": 3, "manual": 4, "tap": 4, "file": 4}

// sourcesAtOrBelow lists the sources a lookup from src may overwrite, as SQL.
func sourcesAtOrBelow(src string) string {
	var out []string
	for s, r := range bpmSourceRank {
		if r <= bpmSourceRank[src] {
			out = append(out, "'"+s+"'")
		}
	}
	// Stable order keeps statements cacheable and tests readable.
	sort.Strings(out)
	return "(" + strings.Join(out, ", ") + ")"
}

var (
	errBadBPM       = errors.New("bpm must be between 30 and 300")
	errBadBPMSource = errors.New("bpm_source must be manual or tap")
	errBadTimeSig   = errors.New("time signature must look like 4/4, 3/4 or 6/8")
	errBadDuration  = errors.New("duration must be between 1 second and an hour")
	errBadScroll    = errors.New("scroll_mode must be auto, length, tempo, manual or recording")
)

var timeSigRE = regexp.MustCompile(`^([1-9]|1[0-9]|2[0-4])/(1|2|4|8|16|32)$`)

func validBPM(v float64) bool { return !math.IsNaN(v) && v >= minBPM && v <= maxBPM }

// roundBPM keeps one decimal: taps average to fractions, nobody needs more.
func roundBPM(v float64) float64 { return math.Round(v*10) / 10 }

// normTimeSig tidies "4 / 4" to "4/4"; "" stays "".
func normTimeSig(s string) (string, bool) {
	s = strings.ReplaceAll(strings.TrimSpace(s), " ", "")
	if s == "" {
		return "", true
	}
	return s, timeSigRE.MatchString(s)
}

// checkTempoPatch validates and tidies the tempo fields of a patch.
func checkTempoPatch(p *SongPatch) error {
	if p.BPM.Set && p.BPM.Val != nil {
		if !validBPM(*p.BPM.Val) {
			return errBadBPM
		}
		v := roundBPM(*p.BPM.Val)
		p.BPM.Val = &v
	}
	if p.BPMSource != nil {
		if *p.BPMSource != "manual" && *p.BPMSource != "tap" {
			return errBadBPMSource
		}
		if !p.BPM.Set {
			return errors.New("bpm_source needs a bpm")
		}
	}
	if p.TimeSignature != nil {
		ts, ok := normTimeSig(*p.TimeSignature)
		if !ok {
			return errBadTimeSig
		}
		p.TimeSignature = &ts
	}
	if p.DurationSec.Set && p.DurationSec.Val != nil && (*p.DurationSec.Val < 1 || *p.DurationSec.Val > maxDurationSec) {
		return errBadDuration
	}
	if p.ScrollMode != nil {
		switch *p.ScrollMode {
		case "auto":
			m := ""
			p.ScrollMode = &m
		case "", "length", "tempo", "manual", "recording":
		default:
			return errBadScroll
		}
	}
	if p.ScrollNudge != nil {
		v := max(-50, min(100, *p.ScrollNudge))
		p.ScrollNudge = &v
	}
	if p.BarsPerLine.Set && p.BarsPerLine.Val != nil {
		v := *p.BarsPerLine.Val
		if math.IsNaN(v) || v < 0.25 || v > 16 {
			return errors.New("bars_per_line must be between 0.25 and 16")
		}
	}
	return nil
}

// ---- UG strumming data ----
//
// UG's tab pages carry strumming patterns at page.data.tab_view.strummings:
// an array with one entry per song part, each with a numeric "bpm" (shape
// confirmed against a live page; see strum.go and
// testdata/ug-strummings-wonderwall.json). The pattern's BPM is whatever the
// pattern's author set, so it can be off by half or double like any detected
// tempo (a 6/8 song may count eighths).
//
// The parser below doesn't rely on the exact shape: it walks whatever JSON
// arrives and collects numbers (or numeric strings) under keys named bpm or
// tempo, then takes the most common sane one (the first one on a tie).

// strumBPMKeys are the keys a BPM may hide under, lowercased.
var strumBPMKeys = map[string]bool{"bpm": true, "tempo": true}

// bpmFromStrummings finds the song's BPM in UG strumming JSON, or 0.
func bpmFromStrummings(raw []byte) float64 {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || string(raw) == "null" {
		return 0
	}
	var v any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&v); err != nil {
		return 0
	}
	var found []float64
	collectBPMs(v, 0, &found)
	return mostCommonBPM(found)
}

func collectBPMs(v any, depth int, out *[]float64) {
	if depth > 6 || len(*out) > 500 {
		return
	}
	switch x := v.(type) {
	case []any:
		for _, e := range x {
			collectBPMs(e, depth+1, out)
		}
	case map[string]any:
		// Keys in a stable order: the first BPM seen wins ties.
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if strumBPMKeys[strings.ToLower(k)] {
				if f, ok := numberish(x[k]); ok && f > 0 {
					*out = append(*out, f)
				}
				continue
			}
			collectBPMs(x[k], depth+1, out)
		}
	}
}

func numberish(v any) (float64, bool) {
	switch x := v.(type) {
	case json.Number:
		f, err := x.Float64()
		return f, err == nil
	case float64:
		return x, true
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(x), 64)
		return f, err == nil
	}
	return 0, false
}

// mostCommonBPM: the most frequent sane value, the earliest on a tie; 0 if none.
func mostCommonBPM(vals []float64) float64 {
	count := map[float64]int{}
	var order []float64
	for _, v := range vals {
		if !validBPM(v) {
			continue
		}
		v = roundBPM(v)
		if count[v] == 0 {
			order = append(order, v)
		}
		count[v]++
	}
	best, n := 0.0, 0
	for _, v := range order {
		if count[v] > n {
			best, n = v, count[v]
		}
	}
	return best
}

// tidyStrummings keeps raw strumming JSON if it's valid, an array or object,
// and small enough; otherwise "".
func tidyStrummings(raw json.RawMessage) string {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || len(raw) > maxStrummings || (raw[0] != '[' && raw[0] != '{') || !json.Valid(raw) {
		return ""
	}
	var buf bytes.Buffer
	if err := json.Compact(&buf, raw); err != nil {
		return ""
	}
	return buf.String()
}

// importBPM is the BPM an imported tab brings: an explicit tempo field if the
// bookmarklet found a sane one, else the strumming data's.
func importBPM(explicit *float64, strummings json.RawMessage) float64 {
	if explicit != nil && validBPM(*explicit) {
		return roundBPM(*explicit)
	}
	return bpmFromStrummings(strummings)
}
