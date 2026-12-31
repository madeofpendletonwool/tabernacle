package main

// Albums: songs on their way to being one record. An album is a running
// order of tracks, each a song or a placeholder ("slow closer") with what's
// planned for it; a goal, a start date and a deadline; and a brief (theme,
// sound rules, references, words). It never owns its songs: taking a track
// off or deleting the album leaves them alone.
//
// Private: only its owner can open an album (404 for everyone else). A track
// or reference that points at someone else's song is checked again on every
// read (songVisible): once it isn't shared any more, nothing about it is
// sent, only that it's gone.
//
// The server sends what's in each song (SongFacts), not opinions about it:
// its stage, what's missing, the pace and what to say about the running
// order are worked out in web/src/lib/write/album/ (pure, tested).
//
// Sound templates (a draft's tracks, master and backing jam by name) are at
// the end.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxAlbums      = 200
	maxAlbumTracks = 60
	maxAlbumRules  = 40
	maxAlbumRefs   = 40
	maxDismissed   = 200
	maxTemplates   = 50
)

var (
	albumPresets = map[string]bool{"custom": true, "rpm-album": true, "rpm-ep": true, "rpm-single": true}
	dismissKeyRe = regexp.MustCompile(`^[a-z0-9:._-]{1,300}$`)
)

// ---- What's in a song ----

// SongFacts is what a draft contains, for its stage and what it's missing.
// web/src/lib/write/album/facts.ts works out the same from a draft open in
// the editor; both are tested on facts.fixture.json there.
type SongFacts struct {
	Sections int `json:"sections"` // written out (not repeats of another)
	// Sections with no chords (or riff), and ones that want words and have none, by name.
	NoChords []string `json:"no_chords"`
	NoWords  []string `json:"no_words"`
	Lines    int      `json:"lines"`
	Bars     int      `json:"bars"`     // as played
	Arranged bool     `json:"arranged"` // it has an order of its own
	// Energy 1..5: the arrangement's, weighted by bars; nil if none is set.
	Energy *float64    `json:"energy"`
	Tracks []FactTrack `json:"tracks"`
	// When the takes heard in the song were recorded (those that have
	// arrived), when the last of them arrived, and the attached mixdown
	// ("" = none).
	Takes []string `json:"takes"`
	Last  string   `json:"last"`
	Mix   string   `json:"mix"`
	// Rough: its levels have been set by a rough mix.
	Rough bool `json:"rough"`
	// Mixed: the song still plays what the mixdown was made from ("same"),
	// or doesn't ("changed"); "" when there's no telling (mixprint.go).
	Mixed string `json:"mixed,omitempty"`
}

// FactTrack is an audio track, and how many regions are heard on it. Unused:
// there are none, and the song doesn't need any. Direct: its amp is on, so
// it's an instrument plugged straight in, and makes no noise in the room.
type FactTrack struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Regions int    `json:"regions"`
	Unused  bool   `json:"unused,omitempty"`
	Direct  bool   `json:"direct,omitempty"`
}

// takeTimes: when a take was recorded (as the device had it; when it arrived,
// if it didn't say), and when it reached the server.
type takeTimes struct {
	Made string `json:"made"`
	Came string `json:"came"`
}

// takeDates: a song's recordings, by uid, and when its mixdown was made.
type takeDates struct {
	at  map[string]takeTimes
	mix string
	// print: what the mixdown was made from.
	print string
	// file is the mixdown itself.
	file *AlbumMix
}

// takeDates of every song the user has written or been shown.
func (s *Store) takeDates(user int64) (map[int64]takeDates, error) {
	rows, err := s.db.Query(`SELECT t.song_id, t.uid, t.kind, COALESCE(t.recorded_at, t.created_at), t.created_at, t.id, t.sha256, t.mime, t.size, t.duration_ms, t.print FROM draft_takes t JOIN songs s ON s.id = t.song_id
		WHERE t.deleted_at IS NULL AND (s.owner_id = @u OR s.id IN `+songsSharedMaybe+`) ORDER BY t.id`, sql.Named("u", user))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]takeDates{}
	for rows.Next() {
		var song int64
		var uid, kind, sha, print string
		var at takeTimes
		var id int64
		var m AlbumMix
		if err := rows.Scan(&song, &uid, &kind, &at.Made, &at.Came, &id, &sha, &m.Mime, &m.Size, &m.DurationMS, &print); err != nil {
			return nil, err
		}
		d, ok := out[song]
		if !ok {
			d.at = map[string]takeTimes{}
		}
		if kind == "mix" {
			d.mix, d.print = at.Came, print
			m.UID, m.CreatedAt, m.URL = uid, at.Came, takeURL(id, sha)
			d.file = &m
		} else {
			d.at[uid] = at
		}
		out[song] = d
	}
	return out, rows.Err()
}

var wordKinds = map[string]bool{"verse": true, "prechorus": true, "chorus": true, "bridge": true}

func songFacts(st *DraftStructure, takes takeDates, as playedAs) SongFacts {
	f := SongFacts{NoChords: []string{}, NoWords: []string{}, Tracks: []FactTrack{}, Takes: []string{},
		Bars: totalBars(st), Arranged: len(st.Arrangement) > 0, Mix: takes.mix, Rough: st.Rough != nil, Mixed: mixedAs(takes.print, st, as)}
	for i := range st.Sections {
		sec := &st.Sections[i]
		if sec.Of != "" {
			continue
		}
		f.Sections++
		lines, chords := 0, gridHasChord(sec.Chords) || len(sec.Riffs) > 0
		for _, l := range sec.Lyrics {
			if strings.TrimSpace(l.Text) != "" {
				lines++
			}
			chords = chords || len(l.Chords) > 0
		}
		f.Lines += lines
		if !chords {
			f.NoChords = append(f.NoChords, sec.label())
		}
		if lines == 0 && wordKinds[sec.Kind] {
			f.NoWords = append(f.NoWords, sec.label())
		}
	}
	items := map[string]bool{}
	var sum, weight float64
	for _, p := range played(st) {
		items[p.item.ID] = true
		if p.item.Energy > 0 {
			w := float64(max(1, len(p.src.Chords)) * p.repeat)
			sum, weight = sum+w*float64(p.item.Energy), weight+w
		}
	}
	if weight > 0 {
		e := math.Round(sum/weight*10) / 10
		f.Energy = &e
	}
	seen := map[string]bool{}
	for _, t := range st.Tracks {
		x := FactTrack{ID: t.ID, Name: t.Name, Kind: t.Kind, Direct: t.FX != nil && t.FX.Amp != nil && t.FX.Amp.On}
		for _, r := range t.Regions {
			// (A region whose place in the song is gone is silent.)
			if r.Mute || !items[r.Item] || r.Pick < 0 || r.Pick >= len(r.Takes) {
				continue
			}
			x.Regions++
			uid := r.Takes[r.Pick].Take
			if at := takes.at[uid]; at.Made != "" && !seen[uid] {
				seen[uid] = true
				f.Takes = append(f.Takes, at.Made)
				f.Last = max(f.Last, at.Came)
			}
		}
		x.Unused = t.Unused && x.Regions == 0
		f.Tracks = append(f.Tracks, x)
	}
	slices.Sort(f.Takes)
	return f
}

// ---- Albums ----

// AlbumGoal is met by Min tracks or Sec seconds, whichever comes first
// (nil: doesn't count). Max is the most tracks this kind of release takes.
type AlbumGoal struct {
	Min *int `json:"min"`
	Max *int `json:"max"`
	Sec *int `json:"sec"`
}

type Album struct {
	ID     int64  `json:"id"`
	Title  string `json:"title"`
	Artist string `json:"artist"`
	Preset string `json:"preset"`
	// StartDate is a day (YYYY-MM-DD, wherever the person is); Deadline an
	// instant (UTC).
	StartDate  *string      `json:"start_date"`
	Deadline   *string      `json:"deadline"`
	Goal       AlbumGoal    `json:"goal"`
	Theme      string       `json:"theme"`
	Rules      []string     `json:"rules"`
	Refs       []AlbumRef   `json:"refs"`
	Words      []string     `json:"words"`
	Dismissed  []string     `json:"dismissed"` // observations not to show again
	TemplateID *int64       `json:"template_id"`
	Archived   bool         `json:"archived"`
	CreatedAt  string       `json:"created_at"`
	UpdatedAt  string       `json:"updated_at"`
	Tracks     []AlbumTrack `json:"tracks"`
	// Finishing it (albumfinish.go).
	Finish *AlbumFinish `json:"finish"`
	Cover  *AlbumCover  `json:"cover"`
}

// AlbumRef is something to listen to: words, or a song in the library.
// Gone: the song isn't shared with them any more.
type AlbumRef struct {
	Text string   `json:"text"`
	Song *RefSong `json:"song"`
	Gone bool     `json:"gone,omitempty"`
}

type RefSong struct {
	ID     int64  `json:"id"`
	Title  string `json:"title"`
	Artist string `json:"artist"`
}

// AlbumTrack is a song on the album, or (Song nil, not Gone) a placeholder:
// Title, Key and BPM are what's planned for it. Energy (1..5) and Mood
// belong to the track either way, and stay with it when it's started.
type AlbumTrack struct {
	ID     int64      `json:"id"`
	Song   *AlbumSong `json:"song"`
	Gone   bool       `json:"gone,omitempty"`
	Title  string     `json:"title"`
	Note   string     `json:"note"`
	Key    string     `json:"key"`
	BPM    *float64   `json:"bpm"`
	Energy *int       `json:"energy"`
	Mood   string     `json:"mood"`
	// Stage, for a song not written here (one that is has its own).
	Stage string `json:"stage"`
	// What's been set for its master, and the master (albumfinish.go).
	Finish *TrackFinish `json:"finish"`
	Master *TrackMaster `json:"master"`
}

type AlbumSong struct {
	ID            int64    `json:"id"`
	Title         string   `json:"title"`
	Artist        string   `json:"artist"`
	Key           string   `json:"key"`
	Capo          int      `json:"capo"`
	Tuning        string   `json:"tuning"`
	TuningName    string   `json:"tuning_name"`
	BPM           *float64 `json:"bpm"`
	TimeSignature string   `json:"time_signature"`
	DurationSec   *int     `json:"duration_sec"`
	Draft         bool     `json:"draft"`
	Access        string   `json:"access"`
	// Written here (it opens in the editor), its stage set by hand, and
	// what's in it (nil: it wasn't written here).
	Written bool       `json:"written"`
	Stage   string     `json:"stage"`
	Facts   *SongFacts `json:"facts"`
	// Mix is its latest mixdown.
	Mix *AlbumMix `json:"mix"`
}

const albumCols = `a.id, a.title, a.artist, a.preset, a.start_date, a.deadline, a.goal_min, a.goal_max, a.goal_sec,
	a.theme, a.rules, a.words, a.dismissed, a.template_id, a.archived, a.created_at, a.updated_at, a.finish,
	(SELECT sha256 FROM album_covers c WHERE c.album_id = a.id), (SELECT size FROM album_covers c WHERE c.album_id = a.id)`

// Albums: the person's own, the one they're on first (nearest deadline
// still ahead, or just past), then the last changed; put away ones last.
func (s *Store) Albums(user int64) ([]Album, error) { return s.albums(user, 0, 0) }

func (s *Store) GetAlbum(user, id int64) (Album, error) {
	list, err := s.albums(user, id, 0)
	if err != nil {
		return Album{}, err
	}
	if len(list) == 0 {
		return Album{}, ErrNotFound
	}
	return list[0], nil
}

// ActiveAlbum is the one the home screen shows, or nil.
func (s *Store) ActiveAlbum(user int64) (*Album, error) {
	list, err := s.albums(user, 0, 1)
	if err != nil || len(list) == 0 || list[0].Archived {
		return nil, err
	}
	return &list[0], nil
}

func (s *Store) albums(user, only int64, limit int) ([]Album, error) {
	if limit == 0 {
		limit = maxAlbums
	}
	recent := clock().UTC().Add(-7 * 24 * time.Hour).Format(time.RFC3339)
	rows, err := s.db.Query(`SELECT `+albumCols+` FROM albums a WHERE a.owner_id = @u AND (@only = 0 OR a.id = @only)
		ORDER BY a.archived, COALESCE(a.deadline, '') < @recent, CASE WHEN a.deadline >= @recent THEN a.deadline END, a.updated_at DESC, a.id DESC
		LIMIT @n`, sql.Named("u", user), sql.Named("only", only), sql.Named("recent", recent), sql.Named("n", limit))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Album{}
	for rows.Next() {
		var a Album
		var rules, words, dismissed, finish string
		var cover *string
		var coverSize *int64
		if err := rows.Scan(&a.ID, &a.Title, &a.Artist, &a.Preset, &a.StartDate, &a.Deadline, &a.Goal.Min, &a.Goal.Max, &a.Goal.Sec,
			&a.Theme, &rules, &words, &dismissed, &a.TemplateID, &a.Archived, &a.CreatedAt, &a.UpdatedAt,
			&finish, &cover, &coverSize); err != nil {
			return nil, err
		}
		a.Rules, a.Words, a.Dismissed = []string{}, []string{}, []string{}
		json.Unmarshal([]byte(rules), &a.Rules)
		json.Unmarshal([]byte(words), &a.Words)
		json.Unmarshal([]byte(dismissed), &a.Dismissed)
		a.Refs, a.Tracks = []AlbumRef{}, []AlbumTrack{}
		a.Finish = stored[AlbumFinish](finish)
		if cover != nil {
			a.Cover = &AlbumCover{URL: coverURL(a.ID, *cover), Size: *coverSize}
		}
		out = append(out, a)
	}
	rows.Close()
	if err := rows.Err(); err != nil || len(out) == 0 {
		return out, err
	}
	takes, err := s.takeDates(user)
	if err != nil {
		return nil, err
	}
	for i := range out {
		if err := s.fillAlbum(user, &out[i], takes); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (s *Store) fillAlbum(user int64, a *Album, takes map[int64]takeDates) error {
	args := []any{sql.Named("u", user), sql.Named("a", a.ID)}
	rows, err := s.db.Query(`SELECT t.id, t.title, t.note, t.song_key, t.bpm, t.energy, t.mood, t.stage, t.finish, t.master, t.song_id,
		s.id, s.title, s.artist, s.song_key, s.capo, s.tuning, s.tuning_name, s.bpm, s.time_signature, s.duration_sec, s.draft,
		`+songAccessCase+`, d.stage, d.feel, d.structure
		FROM album_tracks t LEFT JOIN songs s ON s.id = t.song_id AND `+songVisible+`
		LEFT JOIN song_drafts d ON d.song_id = s.id WHERE t.album_id = @a ORDER BY t.position, t.id`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var t AlbumTrack
		var songID, seen sql.NullInt64
		var finish, master string
		var x struct {
			title, artist, key, tuning, tuningName, ts, access, stage, feel, structure sql.NullString
			capo                                                                       sql.NullInt64
			draft                                                                      sql.NullBool
			bpm                                                                        *float64
			dur                                                                        *int
		}
		if err := rows.Scan(&t.ID, &t.Title, &t.Note, &t.Key, &t.BPM, &t.Energy, &t.Mood, &t.Stage, &finish, &master, &songID,
			&seen, &x.title, &x.artist, &x.key, &x.capo, &x.tuning, &x.tuningName, &x.bpm, &x.ts, &x.dur, &x.draft,
			&x.access, &x.stage, &x.feel, &x.structure); err != nil {
			return err
		}
		t.Finish = stored[TrackFinish](finish)
		if seen.Valid {
			t.Master = stored[TrackMaster](master)
		}
		if songID.Valid {
			// What was planned for it is behind it.
			t.Title, t.Key, t.BPM = "", "", nil
			t.Gone = !seen.Valid
		}
		if seen.Valid {
			t.Song = &AlbumSong{ID: seen.Int64, Title: x.title.String, Artist: x.artist.String, Key: x.key.String, Capo: int(x.capo.Int64),
				Tuning: x.tuning.String, TuningName: x.tuningName.String, BPM: x.bpm, TimeSignature: x.ts.String, DurationSec: x.dur,
				Draft: x.draft.Bool, Access: x.access.String, Written: x.structure.Valid, Stage: x.stage.String}
			if x.structure.Valid {
				t.Stage = ""
				st, err := readStoredStructure(x.structure.String)
				if err != nil {
					return err
				}
				f := songFacts(&st, takes[seen.Int64], playedAs{BPM: x.bpm, TimeSignature: x.ts.String, Feel: x.feel.String, Capo: int(x.capo.Int64)})
				t.Song.Facts, t.Song.Mix = &f, takes[seen.Int64].file
			}
		}
		a.Tracks = append(a.Tracks, t)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	rows, err = s.db.Query(`SELECT r.text, r.song_id, s.id, s.title, s.artist FROM album_refs r
		LEFT JOIN songs s ON s.id = r.song_id AND `+songVisible+` WHERE r.album_id = @a ORDER BY r.position, r.id`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var r AlbumRef
		var songID, seen sql.NullInt64
		var title, artist sql.NullString
		if err := rows.Scan(&r.Text, &songID, &seen, &title, &artist); err != nil {
			return err
		}
		r.Gone = songID.Valid && !seen.Valid
		if seen.Valid {
			r.Song = &RefSong{ID: seen.Int64, Title: title.String, Artist: artist.String}
		}
		a.Refs = append(a.Refs, r)
	}
	return rows.Err()
}

// AlbumInput creates or changes an album: only what's there is changed.
type AlbumInput struct {
	Title     *string    `json:"title"`
	Artist    *string    `json:"artist"`
	Preset    *string    `json:"preset"`
	StartDate OptString  `json:"start_date"`
	Deadline  OptString  `json:"deadline"`
	Goal      *AlbumGoal `json:"goal"`
	Theme     *string    `json:"theme"`
	Rules     *[]string  `json:"rules"`
	Refs      *[]struct {
		Text   string `json:"text"`
		SongID *int64 `json:"song_id"`
		// Keep: a reference sent back as it came (Gone: its song can't be named).
		Keep *int `json:"keep"`
	} `json:"refs"`
	Words *[]string `json:"words"`
	// One by one, so two devices don't undo each other's.
	AddWords   []string `json:"add_words"`
	DropWords  []string `json:"drop_words"`
	Dismiss    []string `json:"dismiss"`
	Undismiss  bool     `json:"undismiss"` // show every observation again
	TemplateID OptInt64 `json:"template_id"`
	Archived   *bool    `json:"archived"`
	// Finish as in Album (null: as if never set).
	Finish json.RawMessage `json:"finish"`
}

// OptInt64 is a nullable id in a patch.
type OptInt64 struct {
	Set bool
	Val *int64
}

func (o *OptInt64) UnmarshalJSON(b []byte) error {
	o.Set = true
	return json.Unmarshal(b, &o.Val)
}

func albumText(v, what string, n int) (string, error) {
	v = strings.TrimSpace(strings.ReplaceAll(v, "\r\n", "\n"))
	if utf8.RuneCountInString(v) > n {
		return "", userError(fmt.Sprintf("%s: at most %d characters", what, n))
	}
	return v, nil
}

// cleanLines trims a list, drops blanks and repeats (in any case).
func cleanLines(in []string, what string, most, runes int) ([]string, error) {
	out := []string{}
	seen := map[string]bool{}
	for _, l := range in {
		l = strings.Join(strings.Fields(l), " ")
		if l == "" || seen[strings.ToLower(l)] {
			continue
		}
		if utf8.RuneCountInString(l) > runes {
			return nil, userError(fmt.Sprintf("%s: at most %d characters each", what, runes))
		}
		seen[strings.ToLower(l)] = true
		out = append(out, l)
	}
	if len(out) > most {
		return nil, userError(fmt.Sprintf("%s: at most %d", what, most))
	}
	return out, nil
}

func (g *AlbumGoal) check() error {
	for _, n := range []*int{g.Min, g.Max} {
		if n != nil && (*n < 1 || *n > maxAlbumTracks) {
			return userError(fmt.Sprintf("a goal is 1 to %d tracks", maxAlbumTracks))
		}
	}
	if g.Min != nil && g.Max != nil && *g.Max < *g.Min {
		return userError("the most tracks can't be fewer than the least")
	}
	if g.Sec != nil && (*g.Sec < 60 || *g.Sec > 24*3600) {
		return userError("a goal is 1 minute to 24 hours")
	}
	return nil
}

func jsonList(l []string) string {
	b, _ := json.Marshal(l)
	return string(b)
}

// set collects the changes to an album's own row.
func (in *AlbumInput) set(tx *sql.Tx, user int64, cur *Album, c *setter) error {
	if in.Title != nil {
		t, err := albumText(*in.Title, "title", 120)
		if err != nil {
			return err
		}
		if t == "" {
			t = "Untitled album"
		}
		c.add("title", t)
	}
	if in.Artist != nil {
		v, err := albumText(*in.Artist, "artist", 120)
		if err != nil {
			return err
		}
		c.add("artist", v)
	}
	if in.Preset != nil {
		if !albumPresets[*in.Preset] {
			return userError("unknown kind of album")
		}
		c.add("preset", *in.Preset)
	}
	if in.StartDate.Set {
		var v any
		if d := in.StartDate.Val; d != nil && *d != "" {
			if _, err := time.Parse("2006-01-02", *d); err != nil {
				return userError("the start date must look like 2027-02-01")
			}
			v = *d
		}
		c.add("start_date", v)
	}
	if in.Deadline.Set {
		var v any
		if d := in.Deadline.Val; d != nil && *d != "" {
			t := normTime(*d)
			if t == "" {
				return userError("the deadline must be a date and time")
			}
			v = t
		}
		c.add("deadline", v)
	}
	if g := in.Goal; g != nil {
		if err := g.check(); err != nil {
			return err
		}
		c.add("goal_min", g.Min)
		c.add("goal_max", g.Max)
		c.add("goal_sec", g.Sec)
	}
	if in.Theme != nil {
		v, err := albumText(*in.Theme, "theme", 4000)
		if err != nil {
			return err
		}
		c.add("theme", v)
	}
	if in.Rules != nil {
		v, err := cleanLines(*in.Rules, "sound rules", maxAlbumRules, 200)
		if err != nil {
			return err
		}
		c.add("rules", jsonList(v))
	}
	if in.Words != nil || len(in.AddWords) > 0 || len(in.DropWords) > 0 {
		words := cur.Words
		if in.Words != nil {
			words = *in.Words
		}
		drop := map[string]bool{}
		for _, w := range in.DropWords {
			drop[strings.ToLower(strings.TrimSpace(w))] = true
		}
		kept := []string{}
		for _, w := range words {
			if !drop[strings.ToLower(strings.TrimSpace(w))] {
				kept = append(kept, w)
			}
		}
		v, err := cleanLines(append(kept, in.AddWords...), "album words", maxBankWords, maxBankRunes)
		if err != nil {
			return err
		}
		c.add("words", jsonList(v))
	}
	if in.Undismiss {
		cur.Dismissed = []string{}
	}
	if in.Undismiss || len(in.Dismiss) > 0 {
		d := cur.Dismissed
		for _, k := range in.Dismiss {
			if !dismissKeyRe.MatchString(k) {
				return userError("unknown observation")
			}
			if !slices.Contains(d, k) {
				d = append(d, k)
			}
		}
		c.add("dismissed", jsonList(d[max(0, len(d)-maxDismissed):]))
	}
	if in.TemplateID.Set {
		if id := in.TemplateID.Val; id != nil {
			var ok bool
			if err := tx.QueryRow("SELECT EXISTS (SELECT 1 FROM sound_templates WHERE id = ? AND owner_id = ?)", *id, user).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				return userError("that template isn't there any more")
			}
		}
		c.add("template_id", in.TemplateID.Val)
	}
	if in.Archived != nil {
		c.add("archived", *in.Archived)
	}
	if in.Finish != nil {
		v, err := checked[AlbumFinish](in.Finish)
		if err != nil {
			return err
		}
		c.add("finish", v)
	}
	return nil
}

func (s *Store) setAlbumRefs(tx *sql.Tx, user, id int64, in *AlbumInput) error {
	if in.Refs == nil {
		return nil
	}
	if len(*in.Refs) > maxAlbumRefs {
		return userError(fmt.Sprintf("at most %d references", maxAlbumRefs))
	}
	var had []sql.NullInt64
	rows, err := tx.Query("SELECT song_id FROM album_refs WHERE album_id = ? ORDER BY position, id", id)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var n sql.NullInt64
		if err := rows.Scan(&n); err != nil {
			return err
		}
		had = append(had, n)
	}
	rows.Close()
	if _, err := tx.Exec("DELETE FROM album_refs WHERE album_id = ?", id); err != nil {
		return err
	}
	for i, r := range *in.Refs {
		text, err := albumText(r.Text, "references", 300)
		if err != nil {
			return err
		}
		song := r.SongID
		if r.Keep != nil && *r.Keep >= 0 && *r.Keep < len(had) && had[*r.Keep].Valid {
			song = &had[*r.Keep].Int64
		} else if song != nil {
			if err := songSeen(tx, user, *song); err != nil {
				return err
			}
		}
		if song == nil && text == "" {
			continue
		}
		if _, err := tx.Exec("INSERT INTO album_refs (album_id, song_id, position, text) VALUES (?,?,?,?)", id, song, i, text); err != nil {
			return err
		}
	}
	return nil
}

// songSeen: ErrNotFound unless the user can see the song.
func songSeen(tx *sql.Tx, user, song int64) error {
	var ok bool
	if err := tx.QueryRow("SELECT EXISTS (SELECT 1 FROM songs s WHERE s.id = @s AND "+songVisible+")", sql.Named("s", song), sql.Named("u", user)).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return ErrNotFound
	}
	return nil
}

func (s *Store) CreateAlbum(user int64, in AlbumInput) (int64, error) {
	var id int64
	err := s.inTx(func(tx *sql.Tx) error {
		var n int
		if err := tx.QueryRow("SELECT COUNT(*) FROM albums WHERE owner_id = ?", user).Scan(&n); err != nil {
			return err
		}
		if n >= maxAlbums {
			return userError(fmt.Sprintf("at most %d albums", maxAlbums))
		}
		ts := now()
		res, err := tx.Exec("INSERT INTO albums (owner_id, title, created_at, updated_at) VALUES (?, 'Untitled album', ?, ?)", user, ts, ts)
		if err != nil {
			return err
		}
		id, _ = res.LastInsertId()
		return s.changeAlbum(tx, user, id, &Album{}, &in)
	})
	return id, err
}

func (s *Store) changeAlbum(tx *sql.Tx, user, id int64, cur *Album, in *AlbumInput) error {
	var c setter
	if err := in.set(tx, user, cur, &c); err != nil {
		return err
	}
	c.add("updated_at", now())
	if _, err := tx.Exec("UPDATE albums SET "+strings.Join(c.sets, ", ")+" WHERE id = ?", append(c.args, id)...); err != nil {
		return err
	}
	return s.setAlbumRefs(tx, user, id, in)
}

// onAlbum runs a change to one of the user's own albums, and marks it changed.
func (s *Store) onAlbum(user, id int64, f func(tx *sql.Tx) error) error {
	return s.inTx(func(tx *sql.Tx) error {
		res, err := tx.Exec("UPDATE albums SET updated_at = ? WHERE id = ? AND owner_id = ?", now(), id, user)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		return f(tx)
	})
}

func (s *Store) PatchAlbum(user, id int64, in AlbumInput) error {
	return s.onAlbum(user, id, func(tx *sql.Tx) error {
		var cur Album
		var words, dismissed string
		if err := tx.QueryRow("SELECT words, dismissed FROM albums WHERE id = ?", id).Scan(&words, &dismissed); err != nil {
			return err
		}
		json.Unmarshal([]byte(words), &cur.Words)
		json.Unmarshal([]byte(dismissed), &cur.Dismissed)
		return s.changeAlbum(tx, user, id, &cur, &in)
	})
}

// DeleteAlbum deletes the album and its placeholders. Its songs stay.
func (s *Store) DeleteAlbum(user, id int64) error {
	return s.onAlbum(user, id, func(tx *sql.Tx) error {
		_, err := tx.Exec("DELETE FROM albums WHERE id = ?", id)
		return err
	})
}

// AlbumTrackInput adds or changes a track: only what's there is changed.
type AlbumTrackInput struct {
	SongID   *int64   `json:"song_id"`
	Title    *string  `json:"title"`
	Note     *string  `json:"note"`
	Key      *string  `json:"key"`
	BPM      OptFloat `json:"bpm"`
	Energy   OptInt   `json:"energy"`
	Mood     *string  `json:"mood"`
	Stage    *string  `json:"stage"`
	Position *int     `json:"position"` // adding: where (default: last)
	// As in AlbumTrack (null: gone).
	Finish json.RawMessage `json:"finish"`
	Master json.RawMessage `json:"master"`
}

func (in *AlbumTrackInput) set(c *setter) error {
	for _, f := range []struct {
		v    *string
		col  string
		name string
		n    int
	}{{in.Title, "title", "title", 120}, {in.Note, "note", "note", 1000}, {in.Mood, "mood", "mood", 60}} {
		if f.v == nil {
			continue
		}
		v, err := albumText(*f.v, f.name, f.n)
		if err != nil {
			return err
		}
		c.add(f.col, v)
	}
	if in.Key != nil {
		k := strings.TrimSpace(*in.Key)
		if k != "" && !validDraftChord(k) {
			return userError("that isn't a key")
		}
		c.add("song_key", k)
	}
	if in.BPM.Set {
		if v := in.BPM.Val; v != nil && !(*v >= 30 && *v <= 300) {
			return userError("tempo must be between 30 and 300 BPM")
		}
		c.add("bpm", in.BPM.Val)
	}
	if in.Energy.Set {
		if v := in.Energy.Val; v != nil && (*v < 1 || *v > 5) {
			return userError("energy is 1 to 5")
		}
		c.add("energy", in.Energy.Val)
	}
	if in.Stage != nil {
		if !draftStages[*in.Stage] {
			return userError("stage must be idea, written, arranged, tracked, mixed or done")
		}
		c.add("stage", *in.Stage)
	}
	if in.Finish != nil {
		v, err := checked[TrackFinish](in.Finish)
		if err != nil {
			return err
		}
		c.add("finish", v)
	}
	if in.Master != nil {
		v, err := checked[TrackMaster](in.Master)
		if err != nil {
			return err
		}
		c.add("master", v)
	}
	return nil
}

func trackOrder(tx *sql.Tx, album int64) ([]int64, error) {
	rows, err := tx.Query("SELECT id FROM album_tracks WHERE album_id = ? ORDER BY position, id", album)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func setTrackOrder(tx *sql.Tx, album int64, ids []int64) error {
	for i, id := range ids {
		if _, err := tx.Exec("UPDATE album_tracks SET position = ? WHERE id = ? AND album_id = ?", i, id, album); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) AddAlbumTrack(user, album int64, in AlbumTrackInput) (int64, error) {
	var id int64
	err := s.onAlbum(user, album, func(tx *sql.Tx) error {
		ids, err := trackOrder(tx, album)
		if err != nil {
			return err
		}
		if len(ids) >= maxAlbumTracks {
			return userError(fmt.Sprintf("an album has at most %d tracks", maxAlbumTracks))
		}
		if in.SongID != nil {
			if err := songSeen(tx, user, *in.SongID); err != nil {
				return err
			}
			var on bool
			if err := tx.QueryRow("SELECT EXISTS (SELECT 1 FROM album_tracks WHERE album_id = ? AND song_id = ?)", album, *in.SongID).Scan(&on); err != nil {
				return err
			}
			if on {
				return userError("that song is already on this album")
			}
		}
		res, err := tx.Exec("INSERT INTO album_tracks (album_id, song_id, position) VALUES (?,?,?)", album, in.SongID, len(ids))
		if err != nil {
			return err
		}
		id, _ = res.LastInsertId()
		var c setter
		if err := in.set(&c); err != nil {
			return err
		}
		if len(c.sets) > 0 {
			if _, err := tx.Exec("UPDATE album_tracks SET "+strings.Join(c.sets, ", ")+" WHERE id = ?", append(c.args, id)...); err != nil {
				return err
			}
		}
		at := len(ids)
		if in.Position != nil {
			at = clampInt(*in.Position, 0, len(ids))
		}
		return setTrackOrder(tx, album, slices.Insert(ids, at, id))
	})
	return id, err
}

// PatchAlbumTrack changes what's kept on the album about a track. The song
// itself (title, key, tempo, stage) is changed as a draft, not here.
func (s *Store) PatchAlbumTrack(user, album, id int64, in AlbumTrackInput) error {
	return s.onAlbum(user, album, func(tx *sql.Tx) error {
		var song sql.NullInt64
		var written bool
		if err := tx.QueryRow(`SELECT song_id, EXISTS (SELECT 1 FROM song_drafts d WHERE d.song_id = t.song_id)
			FROM album_tracks t WHERE id = ? AND album_id = ?`, id, album).Scan(&song, &written); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		if in.Stage != nil && *in.Stage != "" && (!song.Valid || written) {
			return userError("a song's stage is set on the song")
		}
		if in.SongID != nil {
			return userError("add the song as a track of its own")
		}
		var c setter
		if err := in.set(&c); err != nil || len(c.sets) == 0 {
			return err
		}
		_, err := tx.Exec("UPDATE album_tracks SET "+strings.Join(c.sets, ", ")+" WHERE id = ?", append(c.args, id)...)
		return err
	})
}

// DropAlbumTrack takes a track off the album. A song on it stays in the notebook.
func (s *Store) DropAlbumTrack(user, album, id int64) error {
	return s.onAlbum(user, album, func(tx *sql.Tx) error {
		res, err := tx.Exec("DELETE FROM album_tracks WHERE id = ? AND album_id = ?", id, album)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		ids, err := trackOrder(tx, album)
		if err != nil {
			return err
		}
		return setTrackOrder(tx, album, ids)
	})
}

// OrderAlbum puts the tracks in this order. Tracks added elsewhere meanwhile
// (not in the list) keep to the end, ones since removed are skipped.
func (s *Store) OrderAlbum(user, album int64, want []int64) error {
	return s.onAlbum(user, album, func(tx *sql.Tx) error {
		have, err := trackOrder(tx, album)
		if err != nil {
			return err
		}
		out := []int64{}
		for _, id := range append(want, have...) {
			if slices.Contains(have, id) && !slices.Contains(out, id) {
				out = append(out, id)
			}
		}
		return setTrackOrder(tx, album, out)
	})
}

// StartAlbumTrack turns a placeholder into a draft with its title, key and
// tempo, the album's artist, and the album's sound template.
func (s *Store) StartAlbumTrack(user, album, id int64) (int64, error) {
	var song int64
	err := s.onAlbum(user, album, func(tx *sql.Tx) error {
		var has sql.NullInt64
		var title, key, artist string
		var bpm *float64
		var setup sql.NullString
		err := tx.QueryRow(`SELECT t.song_id, t.title, t.song_key, t.bpm, a.artist, p.setup FROM album_tracks t JOIN albums a ON a.id = t.album_id
			LEFT JOIN sound_templates p ON p.id = a.template_id AND p.owner_id = a.owner_id WHERE t.id = ? AND t.album_id = ?`, id, album).
			Scan(&has, &title, &key, &bpm, &artist, &setup)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if has.Valid {
			return userError("that track already has a song")
		}
		st := DraftStructure{V: draftStructureV, Sections: []DraftSection{}}
		if setup.Valid {
			var t SoundSetup
			if err := json.Unmarshal([]byte(setup.String), &t); err != nil {
				return err
			}
			t.into(&st)
		}
		raw, _ := json.Marshal(st)
		in := DraftInput{Title: &title, Artist: &artist, Key: &key, BPM: OptFloat{Set: true, Val: bpm}, Structure: raw}
		if song, err = s.createDraft(tx, user, in); err != nil {
			return err
		}
		_, err = tx.Exec("UPDATE album_tracks SET song_id = ?, title = '', song_key = '', bpm = NULL WHERE id = ?", song, id)
		return err
	})
	return song, err
}

// ---- Sound templates ----

// SoundTemplate is a draft's setup by name.
type SoundTemplate struct {
	ID        int64      `json:"id"`
	Name      string     `json:"name"`
	Setup     SoundSetup `json:"setup"`
	CreatedAt string     `json:"created_at"`
	UpdatedAt string     `json:"updated_at"`
}

// SoundSetup: the tracks (no regions), the master, and the backing jam.
// Applying one to a song that has tracks already is the editor's job
// (web/src/lib/write/album/template.ts); here it only starts new ones.
type SoundSetup struct {
	Tracks []SetupTrack `json:"tracks"`
	Mix    *MixSettings `json:"mix,omitempty"`
	Jam    *JamSettings `json:"jam,omitempty"`
}

type SetupTrack struct {
	Name  string   `json:"name"`
	Kind  string   `json:"kind"`
	Color string   `json:"color,omitempty"`
	Vol   float64  `json:"vol"`
	Pan   float64  `json:"pan"`
	FX    *TrackFX `json:"fx,omitempty"`
}

func (t *SoundSetup) into(st *DraftStructure) {
	for i, x := range t.Tracks {
		st.Tracks = append(st.Tracks, DraftTrack{ID: "t" + strconv.Itoa(i+1), Name: x.Name, Kind: x.Kind, Color: x.Color,
			Vol: x.Vol, Pan: x.Pan, FX: x.FX, Regions: []DraftRegion{}})
	}
	st.Mix, st.Jam = t.Mix, t.Jam
}

// parseSetup checks a setup by the rules for a draft's own tracks, master and jam.
func parseSetup(raw []byte) (SoundSetup, error) {
	var t SoundSetup
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&t); err != nil {
		return t, badDraft("the template isn't valid: %v", err)
	}
	var st DraftStructure
	t.into(&st)
	if err := st.check(); err != nil {
		return t, err
	}
	t.Tracks = []SetupTrack{}
	for _, x := range st.Tracks {
		t.Tracks = append(t.Tracks, SetupTrack{Name: x.Name, Kind: x.Kind, Color: x.Color, Vol: x.Vol, Pan: x.Pan, FX: x.FX})
	}
	t.Mix, t.Jam = st.Mix, st.Jam
	if len(t.Tracks) == 0 && t.Mix == nil && t.Jam == nil {
		return t, userError("there's nothing to keep yet: add tracks or set up the jam first")
	}
	return t, nil
}

type TemplateInput struct {
	Name  *string         `json:"name"`
	Setup json.RawMessage `json:"setup"`
}

func (in *TemplateInput) set(c *setter) error {
	if in.Name != nil {
		n, err := albumText(strings.Join(strings.Fields(*in.Name), " "), "name", 60)
		if err != nil {
			return err
		}
		if n == "" {
			return userError("give the template a name")
		}
		c.add("name", n)
	}
	if len(in.Setup) > 0 {
		t, err := parseSetup(in.Setup)
		if err != nil {
			return err
		}
		b, _ := json.Marshal(t)
		c.add("setup", string(b))
	}
	return nil
}

func (s *Store) Templates(user int64) ([]SoundTemplate, error) {
	rows, err := s.db.Query("SELECT id, name, setup, created_at, updated_at FROM sound_templates WHERE owner_id = ? ORDER BY name COLLATE NOCASE, id", user)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SoundTemplate{}
	for rows.Next() {
		var t SoundTemplate
		var raw string
		if err := rows.Scan(&t.ID, &t.Name, &raw, &t.CreatedAt, &t.UpdatedAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(raw), &t.Setup); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *Store) CreateTemplate(user int64, in TemplateInput) (int64, error) {
	if in.Name == nil || len(in.Setup) == 0 {
		return 0, userError("a template needs a name and a setup")
	}
	var c setter
	if err := in.set(&c); err != nil {
		return 0, err
	}
	var id int64
	err := s.inTx(func(tx *sql.Tx) error {
		var n int
		if err := tx.QueryRow("SELECT COUNT(*) FROM sound_templates WHERE owner_id = ?", user).Scan(&n); err != nil {
			return err
		}
		if n >= maxTemplates {
			return userError(fmt.Sprintf("at most %d templates", maxTemplates))
		}
		res, err := tx.Exec("INSERT INTO sound_templates (owner_id, name, setup, created_at, updated_at) VALUES (?,?,?,?,?)", user, c.args[0], c.args[1], now(), now())
		if err != nil {
			return err
		}
		id, _ = res.LastInsertId()
		return nil
	})
	return id, err
}

func (s *Store) PatchTemplate(user, id int64, in TemplateInput) error {
	var c setter
	if err := in.set(&c); err != nil {
		return err
	}
	c.add("updated_at", now())
	return one(s.db.Exec("UPDATE sound_templates SET "+strings.Join(c.sets, ", ")+" WHERE id = ? AND owner_id = ?", append(c.args, id, user)...))
}

func (s *Store) DeleteTemplate(user, id int64) error {
	return one(s.db.Exec("DELETE FROM sound_templates WHERE id = ? AND owner_id = ?", id, user))
}

// one: a statement that must have changed a row.
func one(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// ---- HTTP ----

func (a *API) registerAlbums(mux *http.ServeMux) {
	a.registerAlbumFinish(mux)
	mux.HandleFunc("GET /api/albums", func(w http.ResponseWriter, r *http.Request) {
		list, err := a.store.Albums(uid(r))
		if err != nil {
			a.fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, list)
	})
	mux.HandleFunc("POST /api/albums", func(w http.ResponseWriter, r *http.Request) {
		var in AlbumInput
		if !decode(w, r, &in) {
			return
		}
		id, err := a.store.CreateAlbum(uid(r), in)
		a.sendAlbum(w, r, http.StatusCreated, id, err)
	})
	mux.HandleFunc("GET /api/albums/{id}", a.onAlbum(func(*http.Request, int64) error { return nil }))
	mux.HandleFunc("PATCH /api/albums/{id}", func(w http.ResponseWriter, r *http.Request) {
		var in AlbumInput
		if !decode(w, r, &in) {
			return
		}
		a.onAlbum(func(r *http.Request, id int64) error { return a.store.PatchAlbum(uid(r), id, in) })(w, r)
	})
	mux.HandleFunc("DELETE /api/albums/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		if !ok {
			return
		}
		a.done(w, a.store.DeleteAlbum(uid(r), id))
	})
	mux.HandleFunc("PUT /api/albums/{id}/order", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Tracks []int64 `json:"tracks"`
		}
		if !decode(w, r, &in) {
			return
		}
		a.onAlbum(func(r *http.Request, id int64) error { return a.store.OrderAlbum(uid(r), id, in.Tracks) })(w, r)
	})
	mux.HandleFunc("POST /api/albums/{id}/tracks", func(w http.ResponseWriter, r *http.Request) {
		var in AlbumTrackInput
		if !decode(w, r, &in) {
			return
		}
		a.onAlbum(func(r *http.Request, id int64) error {
			_, err := a.store.AddAlbumTrack(uid(r), id, in)
			return err
		})(w, r)
	})
	mux.HandleFunc("PATCH /api/albums/{id}/tracks/{track}", func(w http.ResponseWriter, r *http.Request) {
		var in AlbumTrackInput
		if !decode(w, r, &in) {
			return
		}
		a.onAlbum(func(r *http.Request, id int64) error { return a.store.PatchAlbumTrack(uid(r), id, trackID(r), in) })(w, r)
	})
	mux.HandleFunc("DELETE /api/albums/{id}/tracks/{track}", a.onAlbum(func(r *http.Request, id int64) error {
		return a.store.DropAlbumTrack(uid(r), id, trackID(r))
	}))
	mux.HandleFunc("POST /api/albums/{id}/tracks/{track}/start", a.onAlbum(func(r *http.Request, id int64) error {
		_, err := a.store.StartAlbumTrack(uid(r), id, trackID(r))
		return err
	}))

	mux.HandleFunc("GET /api/templates", func(w http.ResponseWriter, r *http.Request) { a.sendTemplates(w, r, nil) })
	mux.HandleFunc("POST /api/templates", func(w http.ResponseWriter, r *http.Request) {
		var in TemplateInput
		if !decode(w, r, &in) {
			return
		}
		_, err := a.store.CreateTemplate(uid(r), in)
		a.sendTemplates(w, r, err)
	})
	mux.HandleFunc("PATCH /api/templates/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		var in TemplateInput
		if !ok || !decode(w, r, &in) {
			return
		}
		a.sendTemplates(w, r, a.store.PatchTemplate(uid(r), id, in))
	})
	mux.HandleFunc("DELETE /api/templates/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		if !ok {
			return
		}
		a.sendTemplates(w, r, a.store.DeleteTemplate(uid(r), id))
	})
}

// trackID is 0 (no such track) for anything that isn't an id.
func trackID(r *http.Request) int64 {
	id, _ := strconv.ParseInt(r.PathValue("track"), 10, 64)
	return id
}

func (a *API) done(w http.ResponseWriter, err error) {
	if err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// onAlbum answers with the album as it is after a change.
func (a *API) onAlbum(f func(r *http.Request, id int64) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		if !ok {
			return
		}
		a.sendAlbum(w, r, http.StatusOK, id, f(r, id))
	}
}

func (a *API) sendAlbum(w http.ResponseWriter, r *http.Request, status int, id int64, err error) {
	var al Album
	if err == nil {
		al, err = a.store.GetAlbum(uid(r), id)
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, status, al)
}

func (a *API) sendTemplates(w http.ResponseWriter, r *http.Request, err error) {
	var list []SoundTemplate
	if err == nil {
		list, err = a.store.Templates(uid(r))
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}
