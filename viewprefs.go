package main

import "errors"

// How each person reads a song: chord simplification and the view mode.
// Both are personal (user_song_prefs). "" means "my default", which the
// client keeps (it is a device preference, like font size).

var (
	errBadSimplify = errors.New("simplify must be off, easy or easiest")
	errBadViewMode = errors.New("view_mode must be full, chords, chart or lyrics")
)

func validSimplify(v string) bool {
	switch v {
	case "", "off", "easy", "easiest":
		return true
	}
	return false
}

func validViewMode(v string) bool {
	switch v {
	case "", "full", "chords", "chart", "lyrics":
		return true
	}
	return false
}

// checkViewPatch validates the reading-preference fields of a patch.
func checkViewPatch(p *SongPatch) error {
	if p.Simplify != nil && !validSimplify(*p.Simplify) {
		return errBadSimplify
	}
	if p.ViewMode != nil && !validViewMode(*p.ViewMode) {
		return errBadViewMode
	}
	return nil
}
