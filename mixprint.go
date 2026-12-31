package main

// A mixdown's fingerprint: a short code for everything that decides how a
// song sounds. The browser that made the mixdown takes it from exactly what
// it rendered and sends it along; compared with the draft as it is now, it
// says whether the mix has changed since. web/src/lib/write/album/print.ts
// works out the same (it explains what counts), and both are tested on
// print.fixture.json there: change them together, and mixPrintV with them.

import (
	"cmp"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const mixPrintV = "1"

var (
	mixPrintRe   = regexp.MustCompile(`^[0-9]{1,3}-[0-9a-f]{16}$`)
	playTimeSig  = regexp.MustCompile(`^\s*(\d{1,2})\s*/\s*(1|2|4|8|16)\s*$`)
	jamPartOrder = []string{"guitar", "bass", "drums", "perc", "keys", "riff"}
	jamPartVol   = map[string]float64{"guitar": 0.8, "bass": 0.75, "drums": 0.7, "perc": 0.55, "keys": 0.5, "riff": 0.8}
)

// playedAs: what decides how a draft sounds besides its structure.
type playedAs struct {
	BPM           *float64 `json:"bpm"`
	TimeSignature string   `json:"time_signature"`
	Feel          string   `json:"feel"`
	Capo          int      `json:"capo"`
}

// pn: thousandths, as the browser rounds them. (The conversion keeps the
// compiler from fusing the sum, which would round differently.)
func pn(v float64) string {
	return strconv.FormatInt(int64(math.Floor(float64(v*1000)+0.5)), 10)
}

func pb(v bool) string {
	if v {
		return "1"
	}
	return "0"
}

func hashText(s string) string {
	h1, h2 := uint32(0xdeadbeef), uint32(0x41c6ce57)
	for i := range len(s) {
		h1 = (h1 ^ uint32(s[i])) * 2654435761
		h2 = (h2 ^ uint32(s[i])) * 1597334677
	}
	h1 = (h1^h1>>16)*2246822507 ^ (h2^h2>>13)*3266489909
	h2 = (h2^h2>>16)*2246822507 ^ (h1^h1>>13)*3266489909
	return fmt.Sprintf("%08x%08x", h2, h1)
}

func riffText(r *DraftRiff) string {
	ints := func(l []int) string {
		out := make([]string, len(l))
		for i, v := range l {
			out[i] = strconv.Itoa(v)
		}
		return strings.Join(out, ",")
	}
	opt := func(p *int) string {
		if p == nil {
			return "-"
		}
		return strconv.Itoa(*p)
	}
	out := []string{r.Inst, ints(r.Tuning), strconv.Itoa(r.Capo), strconv.Itoa(r.Cells), strconv.Itoa(r.Bars)}
	for _, x := range r.Notes {
		out = append(out, strings.Join([]string{ints([]int{x.Start, x.Dur, x.Midi, x.Vel}), opt(x.String), opt(x.Fret), pb(x.Tie), strings.Join(x.Tech, "+"), strconv.Itoa(x.Bend)}, ","))
	}
	return strings.Join(out, " ")
}

type printItem struct {
	id               string
	later            bool
	own, sec         SectionJam
	num, den         int
	bars             [][]string
	text             string
	hold, stop       bool
	transpose, energ int
	riffs            []*DraftRiff
}

func playTS(s string) (int, int) {
	if m := playTimeSig.FindStringSubmatch(s); m != nil {
		n, _ := strconv.Atoi(m[1])
		d, _ := strconv.Atoi(m[2])
		if n >= 1 && n <= 16 {
			return n, d
		}
	}
	return 4, 4
}

func playTempo(v float64) float64 {
	if v == 0 {
		v = 90
	}
	return max(20, min(400, v))
}

func anyChord(bars [][]string) bool {
	return slices.ContainsFunc(bars, func(b []string) bool { return slices.ContainsFunc(b, func(c string) bool { return c != "" }) })
}

func printItems(st *DraftStructure, as playedAs) []printItem {
	var out []printItem
	num, den := playTS(as.TimeSignature)
	tempo := 90.0
	if as.BPM != nil {
		tempo = playTempo(*as.BPM)
	}
	for i, p := range played(st) {
		it := p.item
		if it.TS != "" {
			num, den = playTS(it.TS)
		}
		if it.Tempo != 0 {
			tempo = playTempo(it.Tempo)
		}
		var riffs []*DraftRiff
		longest := 0
		for k := range p.src.Riffs {
			if r := &p.src.Riffs[k]; len(r.Notes) > 0 {
				riffs, longest = append(riffs, r), max(longest, r.Bars)
			}
		}
		var bars [][]string
		for _, b := range p.src.Chords {
			if len(b) > 0 {
				bars = append(bars, b)
			}
		}
		if !anyChord(bars) {
			var over [][]string
			for _, l := range p.src.Lyrics {
				for _, c := range l.Chords {
					if c.Chord != "" && (len(over) == 0 || over[len(over)-1][0] != c.Chord) {
						over = append(over, []string{c.Chord})
					}
				}
			}
			switch {
			case len(over) > 0:
				bars = over
			case len(riffs) == 0:
				bars = nil
			case len(bars) == 0:
				for range longest {
					bars = append(bars, []string{""})
				}
			}
		}
		to := tempo
		if it.Ramp != nil {
			to = playTempo(it.Ramp.To)
		}
		if len(bars) > 0 {
			reps, over := max(1, min(16, p.repeat)), 0
			if it.Ramp != nil && to != tempo {
				over = max(1, min(reps*len(bars), it.Ramp.Bars))
			}
			x := printItem{id: it.ID, later: i > 0, num: num, den: den, bars: bars, hold: it.Hold, stop: it.Stop, transpose: it.Transpose, energ: it.Energy, riffs: riffs,
				text: fmt.Sprintf("%d/%d %d %d %s %s %d %s", num, den, reps, len(bars), pn(tempo), pn(to), over, pb(it.Hold))}
			if it.Jam != nil {
				x.own = *it.Jam
			}
			if p.sec.Jam != nil {
				x.sec = *p.sec.Jam
			}
			out = append(out, x)
		}
		tempo = to
	}
	return out
}

func fittedBar(bar []string, beats int) string {
	out := make([]string, beats)
	for i := range out {
		out[i] = "-"
	}
	for k, c := range bar {
		if c != "" {
			out[min(beats-1, k*beats/len(bar))] = c
		}
	}
	return strings.Join(out, " ")
}

func (j *SectionJam) pattern(part string) string {
	switch part {
	case "guitar":
		return j.Strum
	case "bass":
		return j.Bass
	case "drums":
		return j.Drums
	case "perc":
		return j.Perc
	case "keys":
		return j.Keys
	}
	return j.Riff
}

// defaultJamPattern: what a part plays when nobody has picked (defaultPattern in jam/plan.ts).
func defaultJamPattern(part string, num, den int, feel string) string {
	switch part {
	case "guitar", "drums":
		switch {
		case den == 8 && num%3 == 0 && num > 3:
			return "six8"
		case num == 3:
			return "waltz"
		case feel != "straight":
			return "shuffle"
		case part == "guitar":
			return "ddu"
		}
		return "rock"
	case "bass":
		return "rootfifth"
	case "riff":
		return "inst"
	}
	return "off"
}

func printJam(items []printItem, st *DraftStructure, as playedAs, trackSolo, partSolo bool) []string {
	if trackSolo && !partSolo {
		return nil
	}
	parts := map[string]JamPart{}
	fills := true
	if st.Jam != nil {
		parts, fills = st.Jam.Parts, st.Jam.Fills
	}
	pattern := func(it *printItem, p string) string {
		own := cmp.Or(it.own.pattern(p), it.sec.pattern(p))
		if slices.Contains(it.own.Mute, p) || slices.Contains(it.sec.Mute, p) || (p == "riff" && len(it.riffs) == 0) {
			return "off"
		}
		if p == "bass" && own == "" && slices.ContainsFunc(it.riffs, func(r *DraftRiff) bool { return r.Inst == "bass" }) {
			return "custom"
		}
		id := cmp.Or(own, parts[p].Pattern, defaultJamPattern(p, it.num, it.den, as.Feel))
		if id == "off" && own == "" && (p == "perc" || p == "keys") && it.energ != 0 {
			return "by-energy"
		}
		return id
	}
	var on, vols []string
	for _, p := range jamPartOrder {
		x, ok := parts[p]
		if !ok {
			x.Vol = jamPartVol[p]
		}
		if (partSolo && !x.Solo) || (!partSolo && x.Mute) || x.Vol <= 0 {
			continue
		}
		if slices.ContainsFunc(items, func(it printItem) bool { return pattern(&it, p) != "off" }) {
			on, vols = append(on, p), append(vols, p+"="+pn(min(1, x.Vol)))
		}
	}
	if len(on) == 0 {
		return nil
	}
	has := func(l ...string) bool {
		return slices.ContainsFunc(on, func(p string) bool { return slices.Contains(l, p) })
	}
	chords, riffs, drums := has("guitar", "bass", "keys"), has("riff", "bass"), has("drums")
	capo := 0
	if chords {
		capo = as.Capo
	}
	known := map[*DraftRiff]string{}
	out := []string{fmt.Sprintf("jam %s %d %s", as.Feel, capo, strings.Join(vols, " "))}
	for i := range items {
		it := &items[i]
		stop := ""
		if it.stop && !it.hold {
			stop = "stop"
		}
		pats := make([]string, len(on))
		for k, p := range on {
			pats[k] = pattern(it, p)
		}
		l := []string{stop, strconv.Itoa(it.energ), strings.Join(pats, " ")}
		if chords || has("riff") {
			l = append(l, "t"+strconv.Itoa(it.transpose))
		}
		if chords {
			bars := make([]string, len(it.bars))
			for k, b := range it.bars {
				bars[k] = fittedBar(b, it.num)
			}
			l = append(l, strings.Join(bars, "|"))
		}
		if riffs {
			hs := make([]string, len(it.riffs))
			for k, r := range it.riffs {
				if known[r] == "" {
					known[r] = hashText(riffText(r))
				}
				hs[k] = known[r]
			}
			l = append(l, strings.Join(hs, " "))
		}
		if drums {
			crash, fill := "-", fills
			if c := cmp.Or(it.own.Crash, it.sec.Crash); c != nil {
				crash = pb(*c)
			}
			if f := cmp.Or(it.own.Fill, it.sec.Fill); f != nil && !*f {
				fill = false
			}
			l = append(l, fmt.Sprintf("%d %s %s %s %s", cmp.Or(it.own.Density, it.sec.Density), pb(fill), cmp.Or(it.own.FillType, it.sec.FillType), crash, pb(it.later)))
		}
		out = append(out, strings.Join(l, ";"))
	}
	return out
}

func printTrack(t *DraftTrack, at map[string]int) string {
	nums := func(l ...float64) string {
		out := make([]string, len(l))
		for i, v := range l {
			out[i] = pn(v)
		}
		return strings.Join(out, " ")
	}
	var regions []string
	for _, r := range t.Regions {
		i, ok := at[r.Item]
		if r.Mute || !ok || r.Pick < 0 || r.Pick >= len(r.Takes) {
			continue
		}
		k := r.Takes[r.Pick]
		regions = append(regions, fmt.Sprintf("%d %d %d %s %s %s", i, r.Bar, r.Tick, pn(r.Ms), k.Take, nums(k.At, r.Dur, r.Gain, r.FadeIn, r.FadeOut)))
	}
	if len(regions) == 0 {
		return ""
	}
	fx := make([]string, 5)
	if t.FX != nil {
		if a := t.FX.Amp; a != nil && a.On {
			fx[0] = "amp " + a.Model + " " + nums(a.Drive, a.Bass, a.Mid, a.Treble, a.Level) + " " + pb(a.Cab)
		}
		if e := t.FX.EQ; e != nil && e.On {
			fx[1] = "eq " + nums(e.Low, e.Mid, e.High, e.Freq, e.Cut)
		}
		if c := t.FX.Comp; c != nil && c.On {
			fx[2] = "comp " + nums(c.Thresh, c.Ratio, c.Makeup)
		}
		if d := t.FX.Delay; d != nil && d.On {
			fx[3] = "delay " + d.Note + " " + nums(d.Fb, d.Mix)
		}
		if r := t.FX.Reverb; r != nil && r.On {
			fx[4] = "reverb " + r.Kind + " " + nums(r.Mix)
		}
	}
	return "track " + nums(t.Vol, t.Pan) + ";" + strings.Join(fx, ";") + ";" + strings.Join(regions, "|")
}

func printText(st *DraftStructure, as playedAs) string {
	st.migrate()
	items := printItems(st, as)
	at := map[string]int{}
	for i, it := range items {
		at[it.id] = i
	}
	partSolo, trackSolo := false, false
	if st.Jam != nil {
		for _, p := range st.Jam.Parts {
			partSolo = partSolo || p.Solo
		}
	}
	for _, t := range st.Tracks {
		trackSolo = trackSolo || t.Solo
	}
	mix := MixSettings{Vol: 1, Limiter: true}
	if st.Mix != nil {
		mix = *st.Mix
	}
	out := []string{"mix " + pn(mix.Vol) + " " + pb(mix.Limiter)}
	for _, it := range items {
		out = append(out, it.text)
	}
	out = append(out, printJam(items, st, as, trackSolo, partSolo)...)
	var tracks []string
	for i := range st.Tracks {
		t := &st.Tracks[i]
		if solo := partSolo || trackSolo; (solo && !t.Solo) || (!solo && t.Mute) {
			continue
		}
		if s := printTrack(t, at); s != "" {
			tracks = append(tracks, s)
		}
	}
	slices.Sort(tracks)
	return strings.Join(append(out, tracks...), "\n")
}

func mixPrint(st *DraftStructure, as playedAs) string {
	return mixPrintV + "-" + hashText(printText(st, as))
}

// mixedAs: "same" while the draft still plays what the mixdown with this
// code was made from, "changed" when it doesn't, "" when there's no telling
// (made before there were codes, or by another version).
func mixedAs(print string, st *DraftStructure, as playedAs) string {
	switch {
	case !strings.HasPrefix(print, mixPrintV+"-"):
		return ""
	case print == mixPrint(st, as):
		return "same"
	}
	return "changed"
}
