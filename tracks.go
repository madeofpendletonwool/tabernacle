package main

// Audio tracks in a draft's structure (the recorder, L3): up to 8 tracks,
// each with its mixer settings, effects, and regions on the timeline. A
// region sits at a musical position (an arrangement item, a bar within it,
// a tick, and a few milliseconds on top), so it moves with its section; it
// plays a piece of one of its takes (recordings, takes.go) for Dur seconds,
// never time-stretched. Everything here is an edit: no audio is touched, so
// undo, revisions and offline copies work as for the rest of the structure.
//
// Regions name takes by uid. A uid may be one the server hasn't seen: the
// recording is still on the way up from someone's device. A region whose
// item is no longer in the arrangement is kept but silent. The browser's
// side is web/src/lib/write/studio/ (types.ts has the same shape).

import (
	"math"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	maxTracks       = 8
	maxTrackRegions = 256
	maxDraftRegions = 1024
	maxRegionTakes  = 32
	maxRegionSec    = 60 * 60
	maxFadeSec      = 30
)

type DraftTrack struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Kind  string `json:"kind"` // what's on it (its icon): trackKinds
	Color string `json:"color,omitempty"`
	// Vol 0..1.5 (the fader, 1 = as recorded), Pan -1..1.
	Vol  float64 `json:"vol"`
	Pan  float64 `json:"pan"`
	Mute bool    `json:"mute,omitempty"`
	Solo bool    `json:"solo,omitempty"`
	// Unused: this song doesn't need the part (a template's track nobody
	// will record on). It means something only while nothing's heard on the
	// track: a take on it counts, whatever this says.
	Unused  bool          `json:"unused,omitempty"`
	FX      *TrackFX      `json:"fx,omitempty"`
	Regions []DraftRegion `json:"regions"`
}

// DraftRegion: Takes are lined up with the region's start (At: the second
// of the take heard there); Pick is the one playing. Group ties the pieces
// a region was cut into (their takes can be compared as one, and cuts
// between different takes crossfade).
type DraftRegion struct {
	ID      string       `json:"id"`
	Item    string       `json:"item"`
	Bar     int          `json:"bar"`
	Tick    int          `json:"tick"`
	Ms      float64      `json:"ms,omitempty"`
	Dur     float64      `json:"dur"`
	Takes   []RegionTake `json:"takes"`
	Pick    int          `json:"pick"`
	Gain    float64      `json:"gain,omitempty"` // dB
	FadeIn  float64      `json:"fade_in,omitempty"`
	FadeOut float64      `json:"fade_out,omitempty"`
	Group   string       `json:"group,omitempty"`
	Mute    bool         `json:"mute,omitempty"`
}

type RegionTake struct {
	Take string  `json:"take"`
	At   float64 `json:"at"`
}

// TrackFX: absent parts are off with their defaults; On turns one off
// without losing its settings.
type TrackFX struct {
	EQ     *FxEQ     `json:"eq,omitempty"`
	Comp   *FxComp   `json:"comp,omitempty"`
	Amp    *FxAmp    `json:"amp,omitempty"`
	Delay  *FxDelay  `json:"delay,omitempty"`
	Reverb *FxReverb `json:"reverb,omitempty"`
}

type FxEQ struct {
	On   bool    `json:"on"`
	Low  float64 `json:"low"` // dB
	Mid  float64 `json:"mid"`
	High float64 `json:"high"`
	Freq float64 `json:"freq"` // the middle band, Hz
	Cut  float64 `json:"cut"`  // low cut, Hz (0 = none)
}

type FxComp struct {
	On     bool    `json:"on"`
	Thresh float64 `json:"thresh"` // dB
	Ratio  float64 `json:"ratio"`
	Makeup float64 `json:"makeup"` // dB
}

type FxAmp struct {
	On     bool    `json:"on"`
	Model  string  `json:"model"`
	Drive  float64 `json:"drive"` // 0..1, and so are the rest
	Bass   float64 `json:"bass"`
	Mid    float64 `json:"mid"`
	Treble float64 `json:"treble"`
	Level  float64 `json:"level"`
	Cab    bool    `json:"cab"`
}

type FxDelay struct {
	On   bool    `json:"on"`
	Note string  `json:"note"` // 16, 8, 8d, 4
	Fb   float64 `json:"fb"`
	Mix  float64 `json:"mix"`
}

type FxReverb struct {
	On   bool    `json:"on"`
	Kind string  `json:"kind"` // room, hall
	Mix  float64 `json:"mix"`
}

// MixSettings: the master strip.
type MixSettings struct {
	Vol     float64 `json:"vol"`
	Limiter bool    `json:"limiter"`
}

// RoughMark: what a rough mix set, by track and by part of the jam; only
// what it set. FX stands for the effects (a short hash the browser makes).
type RoughMark struct {
	Tracks map[string]RoughTrack `json:"tracks,omitempty"`
	Jam    map[string]float64    `json:"jam,omitempty"`
	Mix    *MixSettings          `json:"mix,omitempty"`
}

type RoughTrack struct {
	Vol *float64 `json:"vol,omitempty"`
	Pan *float64 `json:"pan,omitempty"`
	FX  string   `json:"fx,omitempty"`
}

var (
	roughFxRe    = regexp.MustCompile(`^[a-z0-9]{0,16}$`)
	trackKinds   = map[string]bool{"vocal": true, "acoustic": true, "electric": true, "bass": true, "keys": true, "drums": true, "other": true}
	ampModels    = map[string]bool{"clean": true, "crunch": true, "lead": true, "bass": true}
	delayNotes   = map[string]bool{"16": true, "8": true, "8d": true, "4": true}
	reverbKinds  = map[string]bool{"room": true, "hall": true}
	takeUIDRe    = regexp.MustCompile(`^[a-z0-9]{8,24}$`)
	trackColorRe = regexp.MustCompile(`^(?:#[0-9a-f]{6})?$`)
)

// within: a finite number in [lo, hi].
func within(v, lo, hi float64) bool { return !math.IsNaN(v) && v >= lo && v <= hi }

func (st *DraftStructure) checkTracks() error {
	if len(st.Tracks) > maxTracks {
		return badDraft("a song has at most %d audio tracks", maxTracks)
	}
	ids := map[string]bool{}
	regions := 0
	for i := range st.Tracks {
		t := &st.Tracks[i]
		if !sectionIDRe.MatchString(t.ID) || ids[t.ID] {
			return badDraft("audio track %d has a bad id", i+1)
		}
		ids[t.ID] = true
		t.Name = strings.Join(strings.Fields(t.Name), " ")
		if utf8.RuneCountInString(t.Name) > 40 {
			return badDraft("track names are at most 40 characters")
		}
		if !trackKinds[t.Kind] {
			return badDraft("unknown kind of track %q", t.Kind)
		}
		if !trackColorRe.MatchString(t.Color) {
			return badDraft("bad track colour %q", t.Color)
		}
		if !within(t.Vol, 0, 1.5) || !within(t.Pan, -1, 1) {
			return badDraft("track volumes are 0 to 1.5, and pan -1 to 1")
		}
		if err := t.FX.check(); err != nil {
			return err
		}
		if t.Regions == nil {
			t.Regions = []DraftRegion{}
		}
		if len(t.Regions) > maxTrackRegions {
			return badDraft("a track has at most %d regions", maxTrackRegions)
		}
		regions += len(t.Regions)
		for k := range t.Regions {
			r := &t.Regions[k]
			// Region ids are unique in the draft (they can move between tracks).
			if !sectionIDRe.MatchString(r.ID) || ids["r:"+r.ID] {
				return badDraft("a region on track %d has a bad id", i+1)
			}
			ids["r:"+r.ID] = true
			if err := r.check(); err != nil {
				return err
			}
		}
	}
	if regions > maxDraftRegions {
		return badDraft("a song has at most %d audio regions", maxDraftRegions)
	}
	if len(st.Tracks) == 0 {
		st.Tracks = nil
	}
	if m := st.Mix; m != nil && !within(m.Vol, 0, 1.5) {
		return badDraft("the master volume is 0 to 1.5")
	}
	return st.checkRough(ids)
}

// checkRough: tracks that are gone are let go of.
func (st *DraftStructure) checkRough(tracks map[string]bool) error {
	m := st.Rough
	if m == nil {
		return nil
	}
	for id, t := range m.Tracks {
		if !sectionIDRe.MatchString(id) || !tracks[id] {
			delete(m.Tracks, id)
			continue
		}
		if t.Vol != nil && !within(*t.Vol, 0, 1.5) || t.Pan != nil && !within(*t.Pan, -1, 1) || !roughFxRe.MatchString(t.FX) {
			return badDraft("the rough mix's notes are wrong")
		}
	}
	for p, v := range m.Jam {
		if !jamPartNames[p] || !within(v, 0, 1) {
			return badDraft("the rough mix's notes are wrong")
		}
	}
	if m.Mix != nil && !within(m.Mix.Vol, 0, 1.5) {
		return badDraft("the rough mix's notes are wrong")
	}
	return nil
}

func (r *DraftRegion) check() error {
	switch {
	case !sectionIDRe.MatchString(r.Item):
		return badDraft("a region is placed nowhere")
	case r.Group != "" && !sectionIDRe.MatchString(r.Group):
		return badDraft("a region has a bad group")
	case r.Bar < 0 || r.Bar > maxPlayedBars || r.Tick < 0 || r.Tick >= maxBarSlots*riffTPC || !within(r.Ms, -1000, 1000):
		return badDraft("a region is placed outside the song")
	case !within(r.Dur, 0.01, maxRegionSec):
		return badDraft("a region lasts up to an hour")
	case len(r.Takes) < 1 || len(r.Takes) > maxRegionTakes:
		return badDraft("a region has 1 to %d takes", maxRegionTakes)
	case r.Pick < 0 || r.Pick >= len(r.Takes):
		return badDraft("a region plays a take it doesn't have")
	case !within(r.Gain, -60, 24):
		return badDraft("a region's gain is -60 to 24 dB")
	case !within(r.FadeIn, 0, maxFadeSec) || !within(r.FadeOut, 0, maxFadeSec):
		return badDraft("fades last up to %d seconds", maxFadeSec)
	}
	for _, t := range r.Takes {
		if !takeUIDRe.MatchString(t.Take) || !within(t.At, -maxRegionSec, maxRegionSec) {
			return badDraft("a region has a bad take")
		}
	}
	return nil
}

func (f *TrackFX) check() error {
	if f == nil {
		return nil
	}
	if e := f.EQ; e != nil && !(within(e.Low, -18, 18) && within(e.Mid, -18, 18) && within(e.High, -18, 18) &&
		within(e.Freq, 100, 8000) && within(e.Cut, 0, 500)) {
		return badDraft("bad EQ settings")
	}
	if c := f.Comp; c != nil && !(within(c.Thresh, -60, 0) && within(c.Ratio, 1, 20) && within(c.Makeup, 0, 24)) {
		return badDraft("bad compressor settings")
	}
	if a := f.Amp; a != nil && !(ampModels[a.Model] && within(a.Drive, 0, 1) && within(a.Bass, 0, 1) && within(a.Mid, 0, 1) &&
		within(a.Treble, 0, 1) && within(a.Level, 0, 1)) {
		return badDraft("bad amp settings")
	}
	if d := f.Delay; d != nil && !(delayNotes[d.Note] && within(d.Fb, 0, 0.9) && within(d.Mix, 0, 1)) {
		return badDraft("bad delay settings")
	}
	if r := f.Reverb; r != nil && !(reverbKinds[r.Kind] && within(r.Mix, 0, 1)) {
		return badDraft("bad reverb settings")
	}
	return nil
}

// takeRefs: the takes a structure's regions use.
func (st *DraftStructure) takeRefs() map[string]bool {
	out := map[string]bool{}
	for _, t := range st.Tracks {
		for _, r := range t.Regions {
			for _, k := range r.Takes {
				out[k.Take] = true
			}
		}
	}
	return out
}
