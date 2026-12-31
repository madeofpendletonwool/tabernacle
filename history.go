package main

// A draft's history: snapshots of everything the editor edits, taken every
// few minutes of editing, when someone else takes over, and around merges,
// restores and names. Each says who changed what since the one before, in
// plain words. Named versions are kept for good (and so are the recordings
// they play); the others thin out with age (thinRevisions).

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxNamedRevs = 50
	// Automatic ones: the newest few always, and never more than this many
	// or this much in all.
	keepNewestRevs = 20
	maxAutoRevs    = 80
	maxAutoBytes   = 16 << 20
	// A version that lost out in a merge or a restore outlives the thinning for this long.
	keepLostRevs = 30 * 24 * time.Hour
)

var errNoRevision = userError("that version isn't there any more")

// snapshotDraft keeps the draft's current state in its history. If its
// newest entry is this very revision there's nothing new to keep.
func (s *Store) snapshotDraft(tx *sql.Tx, id int64, reason string) error {
	var snap draftSnapshot
	var structure, editors string
	var rev int64
	var by *int64
	if err := tx.QueryRow(`SELECT s.title, s.artist, s.song_key, s.capo, s.bpm, s.time_signature, d.feel, d.stage, d.structure, d.rev, d.editors, d.updated_by
		FROM songs s JOIN song_drafts d ON d.song_id = s.id WHERE s.id = ?`, id).
		Scan(&snap.Title, &snap.Artist, &snap.Key, &snap.Capo, &snap.BPM, &snap.TimeSignature, &snap.Feel, &snap.Stage, &structure, &rev, &editors, &by); err != nil {
		return err
	}
	if _, err := tx.Exec("UPDATE song_drafts SET snap_at = ? WHERE song_id = ?", now(), id); err != nil {
		return err
	}
	var last, lastRev int64
	err := tx.QueryRow("SELECT id, rev FROM draft_revisions WHERE song_id = ? ORDER BY id DESC LIMIT 1", id).Scan(&last, &lastRev)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err == nil && lastRev == rev {
		if reason == "conflict" {
			_, err = tx.Exec("UPDATE draft_revisions SET reason = ? WHERE id = ?", reason, last)
		}
		return err
	}
	snap.Structure = json.RawMessage(structure)
	b, err := json.Marshal(snap)
	if err != nil {
		return err
	}
	if editors == "[]" && by != nil {
		editors = fmt.Sprintf("[%d]", *by)
	}
	if _, err := tx.Exec(`INSERT INTO draft_revisions (song_id, rev, snapshot, reason, saved_at, saved_by, authors) VALUES (?,?,?,?,?,?,?)`,
		id, rev, string(b), reason, now(), by, editors); err != nil {
		return err
	}
	if _, err := tx.Exec("UPDATE song_drafts SET editors = '[]' WHERE song_id = ?", id); err != nil {
		return err
	}
	return thinRevisions(tx, id)
}

type revInfo struct {
	id      int64
	named   bool
	lost    bool // a merge's or restore's other version
	at      time.Time
	size    int
	authors []int64
}

// thinRevisions drops automatic entries as they age: past the newest few,
// one an hour is kept for two days, one a day for two months, then one a
// week. The entry after a dropped one takes on its authors (its "what
// changed" now covers both).
func thinRevisions(tx *sql.Tx, song int64) error {
	rows, err := tx.Query("SELECT id, name != '', reason, saved_at, LENGTH(snapshot), authors FROM draft_revisions WHERE song_id = ? ORDER BY id DESC", song)
	if err != nil {
		return err
	}
	var list []revInfo
	for rows.Next() {
		var r revInfo
		var reason, at, authors string
		if err := rows.Scan(&r.id, &r.named, &reason, &at, &r.size, &authors); err != nil {
			rows.Close()
			return err
		}
		r.lost = reason == "conflict" || reason == "before-restore"
		r.at, _ = time.Parse(time.RFC3339, at)
		json.Unmarshal([]byte(authors), &r.authors)
		list = append(list, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	drop := thinPlan(list, clock())
	for i := range list {
		if !drop[list[i].id] {
			continue
		}
		// The next one kept (newer), if any.
		for k := i - 1; k >= 0; k-- {
			if drop[list[k].id] {
				continue
			}
			merged := list[k].authors
			for _, a := range list[i].authors {
				if !slices.Contains(merged, a) {
					merged = append(merged, a)
				}
			}
			if len(merged) != len(list[k].authors) {
				list[k].authors = merged
				b, _ := json.Marshal(merged)
				if _, err := tx.Exec("UPDATE draft_revisions SET authors = ? WHERE id = ?", string(b), list[k].id); err != nil {
					return err
				}
			}
			break
		}
		if _, err := tx.Exec("DELETE FROM draft_revisions WHERE id = ?", list[i].id); err != nil {
			return err
		}
	}
	return nil
}

// thinPlan says which entries (newest first) go.
func thinPlan(list []revInfo, now time.Time) map[int64]bool {
	drop := map[int64]bool{}
	seen := map[string]bool{}
	n, bytes := 0, 0
	for _, r := range list {
		if r.named {
			continue
		}
		age := now.Sub(r.at)
		at := r.at.UTC()
		var slot string
		switch {
		case age < 48*time.Hour:
			slot = at.Format("2006-01-02T15")
		case age < 60*24*time.Hour:
			slot = at.Format("2006-01-02")
		default:
			y, w := at.ISOWeek()
			slot = fmt.Sprintf("%d-w%d", y, w)
		}
		keep := n < keepNewestRevs || !seen[slot] || (r.lost && age < keepLostRevs)
		if n > 0 && (n >= maxAutoRevs || bytes+r.size > maxAutoBytes) {
			keep = false
		}
		if !keep {
			drop[r.id] = true
			continue
		}
		seen[slot] = true
		n++
		bytes += r.size
	}
	return drop
}

// DraftRevision is one entry in a draft's history.
type DraftRevision struct {
	ID       int64   `json:"id"` // 0: the song as it is now
	Rev      int64   `json:"rev"`
	Reason   string  `json:"reason"` // now, created, auto, named, conflict, before-restore, restore, promoted
	Name     string  `json:"name"`
	SavedAt  string  `json:"saved_at"`
	SavedBy  *Person `json:"saved_by"`
	Title    string  `json:"title"`
	Key      string  `json:"key"`
	Sections int     `json:"sections"`
	Bars     int     `json:"bars"`
	Preview  string  `json:"preview"` // the structure strip: "I V C V C B C"
	// Who made it out of the entry before, and what they changed ("changed
	// the chorus chords"). People whose account is gone aren't listed.
	Authors []Person `json:"authors"`
	Changes []string `json:"changes"`
}

type revRow struct {
	DraftRevision
	by      *int64
	authors []int64
	snap    draftSnapshot
	st      DraftStructure
}

// revisionRows: a draft's history, newest first, starting with how it is now.
func (s *Store) revisionRows(id int64) ([]revRow, error) {
	rows, err := s.db.Query(`SELECT 0, d.rev, 'now', '', d.updated_at, d.updated_by, d.editors,
			json_object('title', s.title, 'artist', s.artist, 'key', s.song_key, 'capo', s.capo, 'bpm', s.bpm,
				'time_signature', s.time_signature, 'feel', d.feel, 'stage', d.stage, 'structure', json(d.structure)), 1 AS cur
		FROM song_drafts d JOIN songs s ON s.id = d.song_id WHERE d.song_id = @id
		UNION ALL SELECT id, rev, reason, name, saved_at, saved_by, authors, snapshot, 0 FROM draft_revisions WHERE song_id = @id
		ORDER BY 9 DESC, 1 DESC`, sql.Named("id", id))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []revRow{}
	for rows.Next() {
		var r revRow
		var authors, raw string
		var cur int
		if err := rows.Scan(&r.ID, &r.Rev, &r.Reason, &r.Name, &r.SavedAt, &r.by, &authors, &raw, &cur); err != nil {
			return nil, err
		}
		json.Unmarshal([]byte(authors), &r.authors)
		r.Changes, r.Authors = []string{}, []Person{}
		if snap, err := readSnapshot(raw); err == nil {
			r.snap = snap
			if st, err := readStoredStructure(string(r.snap.Structure)); err == nil {
				r.st = st
			}
			r.Title, r.Key = r.snap.Title, r.snap.Key
			r.Sections, r.Bars, r.Preview = len(r.st.Sections), totalBars(&r.st), structureStrip(&r.st)
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		if i+1 < len(out) {
			out[i].Changes = describeChanges(&out[i+1], &out[i])
		}
	}
	return out, nil
}

// DraftRevisions: the history, for the people a draft is shared with.
func (s *Store) DraftRevisions(user, id int64) ([]DraftRevision, error) {
	if _, err := s.collabAccess(user, id); err != nil {
		return nil, err
	}
	rows, err := s.revisionRows(id)
	if err != nil {
		return nil, err
	}
	if err := s.nameRevisions(rows); err != nil {
		return nil, err
	}
	out := []DraftRevision{}
	for _, r := range rows {
		out = append(out, r.DraftRevision)
	}
	return out, nil
}

// nameRevisions fills in who saved each version and who had a hand in it.
func (s *Store) nameRevisions(rows []revRow) error {
	var who []int64
	for _, r := range rows {
		who = append(who, r.authors...)
		if r.by != nil {
			who = append(who, *r.by)
		}
	}
	ps, err := s.persons(who)
	if err != nil {
		return err
	}
	for i := range rows {
		r := &rows[i]
		if r.by != nil {
			if p, ok := ps[*r.by]; ok {
				r.SavedBy = &p
			}
		}
		for _, a := range r.authors {
			if p, ok := ps[a]; ok {
				r.Authors = append(r.Authors, p)
			}
		}
	}
	return nil
}

// RevisionDetail is a version to look at: the song as it was, what putting
// it back would change, and recordings it played that are gone for good.
type RevisionDetail struct {
	DraftRevision
	Fields draftSnapshot `json:"fields"`
	// From the song now to this version.
	Back    []string `json:"back"`
	Missing int      `json:"missing_takes"`
}

func (s *Store) DraftRevisionDetail(user, id, revID int64) (RevisionDetail, error) {
	var d RevisionDetail
	if _, err := s.collabAccess(user, id); err != nil {
		return d, err
	}
	rows, err := s.revisionRows(id)
	if err != nil {
		return d, err
	}
	for i := range rows {
		if r := &rows[i]; r.ID == revID && revID != 0 {
			if err := s.nameRevisions(rows[i : i+1]); err != nil {
				return d, err
			}
			d.DraftRevision, d.Fields = r.DraftRevision, r.snap
			d.Fields.Structure, _ = json.Marshal(r.st)
			d.Back = describeChanges(&rows[0], r)
			d.Missing, err = s.missingTakes(id, &r.st)
			return d, err
		}
	}
	return d, ErrNotFound
}

func (s *Store) missingTakes(song int64, st *DraftStructure) (int, error) {
	n := 0
	for uid := range st.takeRefs() {
		var have bool
		if err := s.db.QueryRow("SELECT EXISTS (SELECT 1 FROM draft_takes WHERE song_id = ? AND uid = ?)", song, uid).Scan(&have); err != nil {
			return n, err
		}
		if !have {
			n++
		}
	}
	return n, nil
}

func cleanRevName(name string) (string, error) {
	name = strings.Join(strings.Fields(name), " ")
	if utf8.RuneCountInString(name) > 60 {
		return "", userError("version names are at most 60 characters")
	}
	return name, nil
}

func (s *Store) needEdit(user, id int64) error {
	access, err := s.collabAccess(user, id)
	if err == nil && !canEditAccess(access) {
		err = ErrForbidden
	}
	return err
}

func namedRoom(tx *sql.Tx, id int64) error {
	var n int
	if err := tx.QueryRow("SELECT COUNT(*) FROM draft_revisions WHERE song_id = ? AND name != ''", id).Scan(&n); err != nil {
		return err
	}
	if n >= maxNamedRevs {
		return userError(fmt.Sprintf("a song keeps at most %d named versions: take the name off one you don't need", maxNamedRevs))
	}
	return nil
}

// NameVersion keeps the song as it is now under a name.
func (s *Store) NameVersion(user, id int64, name string) error {
	if err := s.needEdit(user, id); err != nil {
		return err
	}
	name, err := cleanRevName(name)
	if err != nil {
		return err
	}
	if name == "" {
		return userError("give the version a name")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := namedRoom(tx, id); err != nil {
		return err
	}
	if err := s.snapshotDraft(tx, id, "named"); err != nil {
		return err
	}
	var had string
	if err := tx.QueryRow("SELECT name FROM draft_revisions WHERE song_id = ? ORDER BY id DESC LIMIT 1", id).Scan(&had); err != nil {
		return err
	}
	if had != "" {
		return userError(fmt.Sprintf("the song hasn't changed since you named it “%s”", had))
	}
	if _, err := tx.Exec("UPDATE draft_revisions SET name = ? WHERE id = (SELECT MAX(id) FROM draft_revisions WHERE song_id = ?)", name, id); err != nil {
		return err
	}
	return tx.Commit()
}

// RenameVersion names an entry, or ("") takes its name off: it's then an
// automatic one like the others.
func (s *Store) RenameVersion(user, id, revID int64, name string) error {
	name, err := cleanRevName(name)
	if err != nil {
		return err
	}
	if err := s.needEdit(user, id); err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var old string
	if err := tx.QueryRow("SELECT name FROM draft_revisions WHERE id = ? AND song_id = ?", revID, id).Scan(&old); errors.Is(err, sql.ErrNoRows) {
		return errNoRevision
	} else if err != nil {
		return err
	}
	if old == "" && name != "" {
		if err := namedRoom(tx, id); err != nil {
			return err
		}
	}
	if _, err := tx.Exec("UPDATE draft_revisions SET name = ? WHERE id = ?", name, revID); err != nil {
		return err
	}
	return tx.Commit()
}

// RestoreDraft puts a version back. How the song was before goes into the
// history first, so that can be put back too.
func (s *Store) RestoreDraft(user, id, revID int64) (Draft, error) {
	song, err := s.GetSong(user, id)
	if err != nil {
		return Draft{}, err
	}
	if !canEditAccess(song.Access) {
		return Draft{}, ErrForbidden
	}
	var raw string
	if err := s.db.QueryRow("SELECT snapshot FROM draft_revisions WHERE id = ? AND song_id = ?", revID, id).Scan(&raw); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Draft{}, ErrNotFound
		}
		return Draft{}, err
	}
	snap, err := readSnapshot(raw)
	if err != nil {
		return Draft{}, err
	}
	st, err := parseDraftStructure(snap.Structure)
	if err != nil {
		return Draft{}, err
	}
	in := DraftInput{Title: &snap.Title, Artist: &snap.Artist, Key: &snap.Key, Capo: &snap.Capo,
		BPM: OptFloat{Set: true, Val: snap.BPM}, TimeSignature: &snap.TimeSignature, Feel: &snap.Feel, Stage: &snap.Stage}
	if err := in.clean(); err != nil {
		return Draft{}, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return Draft{}, err
	}
	defer tx.Rollback()
	if err := s.snapshotDraft(tx, id, "before-restore"); err != nil {
		return Draft{}, err
	}
	if err := s.applyDraft(tx, user, id, in, &st, song); err != nil {
		return Draft{}, err
	}
	if err := s.snapshotDraft(tx, id, "restore"); err != nil {
		return Draft{}, err
	}
	if err := tx.Commit(); err != nil {
		return Draft{}, err
	}
	return s.GetDraft(user, id)
}

// takeInVersion: a named version plays this take (its name).
func (s *Store) takeInVersion(song int64, uid string) (string, error) {
	var name string
	err := s.db.QueryRow(`SELECT r.name FROM draft_revisions r, json_each(r.snapshot, '$.structure.tracks') t, json_each(t.value, '$.regions') g, json_each(g.value, '$.takes') k
		WHERE r.song_id = ? AND r.name != '' AND json_extract(k.value, '$.take') = ? LIMIT 1`, song, uid).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return name, err
}

// ---- What changed, in words ----

const maxChanges = 8

// describeChanges says what turned a into b: "changed the chords in
// Chorus", "added a bass track". Each follows on from "Sam …".
func describeChanges(a, b *revRow) []string {
	out := []string{}
	add := func(f string, args ...any) { out = append(out, fmt.Sprintf(f, args...)) }
	x, y := a.snap, b.snap
	if x.Title != y.Title {
		add("renamed it “%s”", y.Title)
	}
	if x.Artist != y.Artist {
		add("changed the artist")
	}
	if x.Key != y.Key {
		if y.Key == "" {
			add("cleared the key")
		} else {
			add("set the key to %s", y.Key)
		}
	}
	if x.Capo != y.Capo {
		add("moved the capo to %d", y.Capo)
	}
	if !reflect.DeepEqual(x.BPM, y.BPM) {
		if y.BPM == nil {
			add("cleared the tempo")
		} else {
			add("set the tempo to %s BPM", strconv.FormatFloat(*y.BPM, 'f', -1, 64))
		}
	}
	if x.TimeSignature != y.TimeSignature {
		add("set the time signature to %s", y.TimeSignature)
	}
	if x.Feel != y.Feel {
		add("set the feel to %s", y.Feel)
	}
	if x.Stage != y.Stage {
		if y.Stage == "" {
			add("let the stage follow what's in the song")
		} else {
			add("marked it as %s", strings.Replace(y.Stage, "idea", "an idea", 1))
		}
	}
	describeSections(&a.st, &b.st, add)
	describeArrangement(&a.st, &b.st, add)
	describeTracks(&a.st, &b.st, add)
	if !reflect.DeepEqual(a.st.Jam, b.st.Jam) {
		add("changed the backing jam")
	}
	if !reflect.DeepEqual(a.st.Words, b.st.Words) {
		add("changed the word bank")
	}
	if len(out) > maxChanges {
		more := len(out) - maxChanges + 1
		out = append(out[:maxChanges-1], fmt.Sprintf("made %d more changes", more))
	}
	return out
}

func count(n int, one, many string) string {
	if n == 1 {
		return "a " + one
	}
	return fmt.Sprintf("%d %s", n, many)
}

func describeSections(a, b *DraftStructure, add func(string, ...any)) {
	old := map[string]*DraftSection{}
	for i := range a.Sections {
		old[a.Sections[i].ID] = &a.Sections[i]
	}
	now := map[string]bool{}
	for i := range b.Sections {
		now[b.Sections[i].ID] = true
	}
	for i := range a.Sections {
		if !now[a.Sections[i].ID] {
			add("deleted %s", a.Sections[i].label())
		}
	}
	for i := range b.Sections {
		n := &b.Sections[i]
		o := old[n.ID]
		if o == nil {
			add("added %s", n.label())
			continue
		}
		if o.label() != n.label() {
			add("renamed %s to %s", o.label(), n.label())
		}
		if len(o.Chords) != len(n.Chords) {
			if d := len(n.Chords) - len(o.Chords); d > 0 {
				add("added %s to %s", count(d, "bar", "bars"), n.label())
			} else {
				add("took %s out of %s", count(-d, "bar", "bars"), n.label())
			}
		} else if !reflect.DeepEqual(o.Chords, n.Chords) {
			add("changed the chords in %s", n.label())
		}
		if k, chords := lyricChanges(o.Lyrics, n.Lyrics); k > 0 {
			add("changed %s of words in %s", count(k, "line", "lines"), n.label())
		} else if chords {
			add("moved chords over the words in %s", n.label())
		}
		if !reflect.DeepEqual(o.Riffs, n.Riffs) && len(o.Riffs)+len(n.Riffs) > 0 {
			switch d := len(n.Riffs) - len(o.Riffs); {
			case d > 0:
				add("added %s to %s", count(d, "riff", "riffs"), n.label())
			case d < 0:
				add("took %s out of %s", count(-d, "riff", "riffs"), n.label())
			default:
				add("changed the tab in %s", n.label())
			}
		}
		if o.Repeat != n.Repeat {
			add("made %s play ×%d", n.label(), n.Repeat)
		}
		if o.Of != n.Of || o.Kind != n.Kind && o.label() == n.label() {
			add("changed what %s plays", n.label())
		}
		if o.Notes != n.Notes {
			add("changed the notes on %s", n.label())
		}
		if !reflect.DeepEqual(o.Jam, n.Jam) {
			add("changed the backing in %s", n.label())
		}
	}
}

// lyricChanges: lines that aren't in both (a changed line counts once), and
// whether only chords over them moved.
func lyricChanges(a, b []DraftLyric) (lines int, chords bool) {
	text := func(ls []DraftLyric) map[string]int {
		m := map[string]int{}
		for _, l := range ls {
			if t := strings.TrimSpace(l.Text); t != "" {
				m[t]++
			}
		}
		return m
	}
	diff := func(x, y map[string]int) int {
		n := 0
		for k, v := range x {
			n += max(0, v-y[k])
		}
		return n
	}
	x, y := text(a), text(b)
	lines = max(diff(x, y), diff(y, x))
	return lines, lines == 0 && !reflect.DeepEqual(trimLyrics(a), trimLyrics(b))
}

func describeArrangement(a, b *DraftStructure, add func(string, ...any)) {
	pa, pb := played(a), played(b)
	old := map[string]playedItem{}
	for _, p := range pa {
		old[p.item.ID] = p
	}
	kept := map[string]bool{}
	var order []string
	added := 0
	details := 0
	hadSection := map[string]bool{}
	for _, s := range a.Sections {
		hadSection[s.ID] = true
	}
	for _, p := range pb {
		o, ok := old[p.item.ID]
		if !ok {
			if hadSection[p.sec.ID] {
				added++
			}
			continue
		}
		kept[p.item.ID] = true
		order = append(order, p.item.ID)
		x, y := o.item, p.item
		if len(a.Arrangement) == 0 {
			x.Energy = y.Energy // written down when the arranger is first used
		}
		if !reflect.DeepEqual(x, y) {
			details++
		}
	}
	removed := 0
	stillSection := map[string]bool{}
	for _, s := range b.Sections {
		stillSection[s.ID] = true
	}
	var was []string
	for _, p := range pa {
		if kept[p.item.ID] {
			was = append(was, p.item.ID)
		} else if stillSection[p.sec.ID] {
			removed++
		}
	}
	if !slices.Equal(was, order) {
		add("moved sections around")
	}
	if added+removed > 0 {
		add("changed how often sections play")
	}
	if details > 0 {
		add("changed the arrangement")
	}
}

var trackNouns = map[string]string{"vocal": "a vocal", "acoustic": "an acoustic guitar", "electric": "an electric guitar", "bass": "a bass",
	"keys": "a keys", "drums": "a drums", "other": "an audio"}

func (t *DraftTrack) label() string {
	if t.Name != "" {
		return t.Name
	}
	return "the " + strings.SplitN(trackNouns[t.Kind], " ", 2)[1] + " track"
}

func describeTracks(a, b *DraftStructure, add func(string, ...any)) {
	old := map[string]*DraftTrack{}
	for i := range a.Tracks {
		old[a.Tracks[i].ID] = &a.Tracks[i]
	}
	had := a.takeRefs()
	mix := !reflect.DeepEqual(a.Mix, b.Mix)
	now := map[string]bool{}
	for i := range b.Tracks {
		n := &b.Tracks[i]
		now[n.ID] = true
		o := old[n.ID]
		if o == nil {
			add("added %s track", trackNouns[n.Kind])
			continue
		}
		fresh := map[string]bool{}
		for _, r := range n.Regions {
			for _, k := range r.Takes {
				if !had[k.Take] {
					fresh[k.Take] = true
				}
			}
		}
		if len(fresh) > 0 {
			add("recorded %s on %s", count(len(fresh), "take", "takes"), n.label())
		} else if !reflect.DeepEqual(o.Regions, n.Regions) {
			add("edited the audio on %s", n.label())
		}
		if o.label() != n.label() {
			add("renamed %s to %s", o.label(), n.label())
		}
		if n.Unused && !o.Unused {
			add("marked %s as not needed", n.label())
		} else if o.Unused && !n.Unused && len(fresh) == 0 {
			add("marked %s as needed", n.label())
		}
		x, y := *o, *n
		x.Regions, y.Regions, x.Name, y.Name, x.Unused, y.Unused = nil, nil, "", "", false, false
		mix = mix || !reflect.DeepEqual(x, y)
	}
	for i := range a.Tracks {
		if !now[a.Tracks[i].ID] {
			add("deleted %s", a.Tracks[i].label())
		}
	}
	if b.Rough != nil && !reflect.DeepEqual(a.Rough, b.Rough) {
		add("made a rough mix")
	} else if mix {
		add("changed the mix")
	}
}

// ---- HTTP ----

func (a *API) registerHistory(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/drafts/{id}/revisions", a.draftRevisions)
	mux.HandleFunc("POST /api/drafts/{id}/revisions", a.nameVersion)
	mux.HandleFunc("GET /api/drafts/{id}/revisions/{rev}", a.draftRevision)
	mux.HandleFunc("PATCH /api/drafts/{id}/revisions/{rev}", a.renameVersion)
	mux.HandleFunc("POST /api/drafts/{id}/revisions/{rev}/restore", a.restoreDraft)
}

func (a *API) sendRevisions(w http.ResponseWriter, user, id int64) {
	revs, err := a.store.DraftRevisions(user, id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, revs)
}

func (a *API) draftRevisions(w http.ResponseWriter, r *http.Request) {
	if id, ok := pathID(w, r); ok {
		a.sendRevisions(w, uid(r), id)
	}
}

func pathRev(w http.ResponseWriter, r *http.Request) (id, rev int64, ok bool) {
	if id, ok = pathID(w, r); !ok {
		return
	}
	rev, err := strconv.ParseInt(r.PathValue("rev"), 10, 64)
	if err != nil || rev <= 0 {
		writeErr(w, http.StatusBadRequest, "bad revision")
		return 0, 0, false
	}
	return id, rev, true
}

func (a *API) nameVersion(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in struct {
		Name string `json:"name"`
	}
	if !decode(w, r, &in) {
		return
	}
	if err := a.store.NameVersion(uid(r), id, in.Name); err != nil {
		a.fail(w, err)
		return
	}
	a.sendRevisions(w, uid(r), id)
}

func (a *API) draftRevision(w http.ResponseWriter, r *http.Request) {
	id, rev, ok := pathRev(w, r)
	if !ok {
		return
	}
	d, err := a.store.DraftRevisionDetail(uid(r), id, rev)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}

func (a *API) renameVersion(w http.ResponseWriter, r *http.Request) {
	id, rev, ok := pathRev(w, r)
	if !ok {
		return
	}
	var in struct {
		Name string `json:"name"`
	}
	if !decode(w, r, &in) {
		return
	}
	if err := a.store.RenameVersion(uid(r), id, rev, in.Name); err != nil {
		a.fail(w, err)
		return
	}
	a.sendRevisions(w, uid(r), id)
}

func (a *API) restoreDraft(w http.ResponseWriter, r *http.Request) {
	id, rev, ok := pathRev(w, r)
	if !ok {
		return
	}
	d, err := a.store.RestoreDraft(uid(r), id, rev)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}
