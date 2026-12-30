package main

// The setlist builder: each entry of a setlist can carry the key (transpose)
// and capo it's played with in that set, a cue, and a set break (migration
// 15). The app resolves what to show as: the setlist entry's setting, else
// the person's own setting for the song, else the sheet's.
//
// A setlist also tells the builder what it needs to plan a set without
// loading every song's text: each song's chords (distinct, in order, with how
// often they're played, and the last one) to guess a key when the sheet has
// none and to suggest capos, and its number of musical lines to estimate a
// length when the song has none (web/src/lib/setbuilder.ts).

import (
	"database/sql"
	"sort"
	"strings"
	"unicode/utf8"
)

// SetlistEntry is one song's place in a setlist, as the set plays it.
type SetlistEntry struct {
	EntryInput
	// What the builder needs to know about the song's text (read only).
	Chords      []string `json:"chords"`
	ChordCounts []int    `json:"chord_counts"`
	LastChord   string   `json:"last_chord"`
	Lines       int      `json:"lines"`
}

// EntryInput is what can be set on an entry.
type EntryInput struct {
	SongID int64 `json:"song_id"`
	// Semitones from the sheet's key, for this set; nil = each person's own.
	Transpose *int `json:"transpose"`
	// The capo for this set (guitar); nil = each person's own.
	Capo  *int   `json:"capo"`
	Notes string `json:"notes"`
	// Not nil: a new set starts here, with this label ("" = Set 2, Set 3…).
	SetBreak *string `json:"set_break"`
}

const (
	maxEntryNotes = 500
	maxSetLabel   = 40
	// The builder only needs a song's main chords.
	maxEntryChords = 48
)

func (e *EntryInput) clean() error {
	if e.Transpose != nil {
		t := *e.Transpose
		if t < -11 || t > 11 {
			return userError("a set key is at most 11 semitones up or down")
		}
	}
	if e.Capo != nil && (*e.Capo < 0 || *e.Capo > 12) {
		return userError("the capo goes from 0 to 12")
	}
	e.Notes = strings.TrimSpace(e.Notes)
	if utf8.RuneCountInString(e.Notes) > maxEntryNotes {
		return userError("a song's cue is at most 500 characters")
	}
	if e.SetBreak != nil {
		b := strings.TrimSpace(*e.SetBreak)
		if utf8.RuneCountInString(b) > maxSetLabel {
			return userError("a set's name is at most 40 characters")
		}
		e.SetBreak = &b
	}
	return nil
}

type storedEntry struct {
	EntryInput
	visible bool // shown in the setlist (see songInSetlistOK)
}

type queryer interface {
	Query(query string, args ...any) (*sql.Rows, error)
}

// storedEntries is a setlist's entries in order, hidden ones included.
func storedEntries(q queryer, setlist int64) ([]storedEntry, error) {
	rows, err := q.Query(`SELECT ls.song_id, ls.transpose, ls.capo, ls.notes, ls.set_break, `+songInSetlistOK+`
		FROM setlist_songs ls JOIN songs s ON s.id = ls.song_id JOIN setlists l ON l.id = ls.setlist_id
		WHERE ls.setlist_id = ? ORDER BY ls.position`, setlist)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []storedEntry
	for rows.Next() {
		var e storedEntry
		if err := rows.Scan(&e.SongID, &e.Transpose, &e.Capo, &e.Notes, &e.SetBreak, &e.visible); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// carryEntries lays a new song order over the old entries: the k-th time a
// song appears keeps the settings of its k-th old entry (a song can be in a
// setlist twice). New songs start plain.
func carryEntries(old []EntryInput, songIDs []int64) []EntryInput {
	bySong := map[int64][]EntryInput{}
	for _, e := range old {
		bySong[e.SongID] = append(bySong[e.SongID], e)
	}
	out := make([]EntryInput, len(songIDs))
	for i, id := range songIDs {
		if q := bySong[id]; len(q) > 0 {
			out[i] = q[0]
			bySong[id] = q[1:]
		} else {
			out[i] = EntryInput{SongID: id}
		}
	}
	return out
}

func insertEntry(x execer, setlist int64, pos int, e EntryInput) error {
	_, err := x.Exec("INSERT INTO setlist_songs (setlist_id, song_id, position, transpose, capo, notes, set_break) VALUES (?,?,?,?,?,?,?)",
		setlist, e.SongID, pos, e.Transpose, e.Capo, e.Notes, e.SetBreak)
	return err
}

// setlistEntries is the shown entries of a setlist, each with what the
// builder needs about its song's text, lined up with songs.
func (s *Store) setlistEntries(setlist int64, songs []Song) ([]SetlistEntry, error) {
	rows, err := s.db.Query(`SELECT ls.song_id, ls.transpose, ls.capo, ls.notes, ls.set_break, s.content, s.format
		FROM setlist_songs ls JOIN songs s ON s.id = ls.song_id JOIN setlists l ON l.id = ls.setlist_id
		WHERE ls.setlist_id = ? AND `+songInSetlistOK+` ORDER BY ls.position`, setlist)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SetlistEntry, 0, len(songs))
	for rows.Next() {
		var e SetlistEntry
		var content, format string
		if err := rows.Scan(&e.SongID, &e.Transpose, &e.Capo, &e.Notes, &e.SetBreak, &content, &format); err != nil {
			return nil, err
		}
		e.Chords, e.ChordCounts, e.LastChord = chordSummary(content, format)
		e.Lines = musicalLines(content, format)
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// The two reads disagree only if the setlist changed in between: give
	// plain entries rather than mismatched ones.
	if len(out) != len(songs) {
		out = out[:0]
		for _, song := range songs {
			out = append(out, SetlistEntry{EntryInput: EntryInput{SongID: song.ID}, Chords: []string{}, ChordCounts: []int{}})
		}
	}
	for i := range out {
		if out[i].SongID != songs[i].ID {
			out[i] = SetlistEntry{EntryInput: EntryInput{SongID: songs[i].ID}, Chords: []string{}, ChordCounts: []int{}}
		}
	}
	return out, nil
}

// chordSummary is a song's distinct chords in order of first appearance
// (the most played ones when there are many), how often each is played, and
// the last chord played.
func chordSummary(content, format string) ([]string, []int, string) {
	list := songChordList(content, format)
	names := []string{}
	counts := []int{}
	at := map[string]int{}
	for _, c := range list {
		if i, ok := at[c.Name]; ok {
			counts[i]++
			continue
		}
		at[c.Name] = len(names)
		names = append(names, c.Name)
		counts = append(counts, 1)
	}
	if len(names) > maxEntryChords {
		// Keep the most played, still in order of appearance.
		idx := make([]int, len(names))
		for i := range idx {
			idx[i] = i
		}
		sort.SliceStable(idx, func(a, b int) bool { return counts[idx[a]] > counts[idx[b]] })
		keep := idx[:maxEntryChords]
		sort.Ints(keep)
		kn, kc := make([]string, len(keep)), make([]int, len(keep))
		for j, i := range keep {
			kn[j], kc[j] = names[i], counts[i]
		}
		names, counts = kn, kc
	}
	last := ""
	if len(list) > 0 {
		last = list[len(list)-1].Name
	}
	return names, counts, last
}

// musicalLines counts a song's lines the way the reader's tempo scroll does
// (web/src/lib/tempo.ts countLines): each chord or lyric line is one, a run
// of tab staff lines (a system) is one; blank lines and section labels take
// no time.
func musicalLines(content, format string) int {
	n := 0
	inSystem := false
	pendingChords := false
	for _, l := range songLines(content, format) {
		t := strings.TrimSpace(l)
		if t == "" {
			inSystem, pendingChords = false, false
			continue
		}
		if isStaff(l) {
			if !inSystem {
				n++
			}
			inSystem = true
			pendingChords = false
			continue
		}
		inSystem = false
		if !strings.Contains(l, "[ch]") && sectionRE.MatchString(l) {
			pendingChords = false
			continue
		}
		// A chord line followed by its lyric is one pair.
		isChordLine := strings.Contains(l, "[ch]") && strings.TrimSpace(chTagRE.ReplaceAllString(l, "")) == ""
		if isChordLine {
			n++
			pendingChords = true
			continue
		}
		if pendingChords {
			pendingChords = false
			continue
		}
		n++
	}
	return n
}
