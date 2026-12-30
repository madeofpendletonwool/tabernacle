package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

var (
	ErrNotFound = errors.New("not found")
	// ErrForbidden: the user can see the item but may not do this to it.
	ErrForbidden = errors.New("you don't have permission to do that")
	// ErrForeignSong: a setlist was given a song that can't go in it.
	ErrBadInstrument = errors.New("instrument must be guitar, bass, ukulele or piano")
	ErrForeignSong   = errors.New("only songs from your library (or the setlist owner's) can be added; save a copy first")
)

// Access levels, from most to least.
const (
	AccessOwner = "owner"
	AccessEdit  = "edit"
	AccessView  = "view"
	// AccessSuggest (songs written here only): see it, comment, and record
	// parts for the owner to take or not; the song itself is view only.
	AccessSuggest = "suggest"
)

// Person is the public face of a user, as shown to other users.
type Person struct {
	ID          int64  `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
}

type Song struct {
	ID         int64    `json:"id"`
	OwnerID    int64    `json:"owner_id"`
	UGID       *int64   `json:"ug_id"`
	Title      string   `json:"title"`
	Artist     string   `json:"artist"`
	Type       string   `json:"type"`
	Key        string   `json:"key"`
	Capo       int      `json:"capo"` // the capo the tab is written for
	Tuning     string   `json:"tuning"`
	TuningName string   `json:"tuning_name"`
	Difficulty string   `json:"difficulty"`
	Rating     *float64 `json:"rating"`
	Votes      *int64   `json:"votes"`
	Content    string   `json:"content,omitempty"`
	Format     string   `json:"format"`
	SourceURL  string   `json:"source_url"`
	CreatedAt  string   `json:"created_at"`
	UpdatedAt  string   `json:"updated_at"`
	ArtistID   *int64   `json:"artist_id"`  // the artists row this song is linked to
	UGSongID   *int64   `json:"ug_song_id"` // UG's id for the song, shared by all its versions
	Version    *int     `json:"version"`    // UG's version number within song + type
	// The song's version group (libgroup.go): songs with the same key are
	// versions of one song.
	GroupKey string `json:"group_key"`

	// Tempo (shared, like the rest of the sheet). BPMSource says where the
	// BPM came from: ug, getsongbpm, deezer, manual or tap ("" = unknown).
	BPM           *float64 `json:"bpm"`
	TimeSignature string   `json:"time_signature"`
	DurationSec   *int     `json:"duration_sec"`
	BPMSource     string   `json:"bpm_source"`
	BPMCheckedAt  *string  `json:"bpm_checked_at"`
	// Raw UG strumming JSON (set on import) and the patterns people wrote
	// here (tidy JSON, '' = none); see strum.go. Clients get Patterns: what
	// the song shows, from PatternsSource "user", "ug" or "" (none). Only
	// filled in for a single song (GetSong), not in lists.
	Strummings     string         `json:"-"`
	patternsRaw    string         // songs.patterns
	Patterns       []StrumPattern `json:"patterns,omitempty"`
	PatternsSource string         `json:"patterns_source,omitempty"`
	PatternsUG     bool           `json:"patterns_ug,omitempty"` // UG's are there to go back to
	// Who set DurationSec (manual, deezer, getsongbpm); library import only.
	durationSource string

	// The signed-in user's own settings for this song.
	Favorite     bool    `json:"favorite"`
	Transpose    int     `json:"transpose"`
	ScrollSpeed  int     `json:"scroll_speed"`
	MyCapo       *int    `json:"my_capo"`    // where they put their capo; nil = as the tab says
	Instrument   *string `json:"instrument"` // guitar, bass, ukulele or piano diagrams; nil = their default
	Notes        string  `json:"notes"`
	LastOpenedAt *string `json:"last_opened_at"`
	// How this person auto-scrolls the song: "" (auto), length, tempo or
	// manual; a pace nudge in percent; and bars per line for tempo mode
	// (nil = the default).
	ScrollMode  string   `json:"scroll_mode"`
	ScrollNudge int      `json:"scroll_nudge"`
	BarsPerLine *float64 `json:"bars_per_line"`
	// How they read it: chord simplification and view mode ("" = their
	// default; see viewprefs.go).
	Simplify string `json:"simplify"`
	ViewMode string `json:"view_mode"`

	Access     string `json:"access"` // owner, edit or view
	Owner      Person `json:"owner"`
	ShareCount int    `json:"share_count"` // people + bands + public link; owner only
	// The bands (groups) this person sees the song through, if any.
	ViaGroups []GroupRef `json:"via_groups,omitempty"`
	// The owner is a friend who shares their library with friends.
	ViaFriend bool `json:"via_friend,omitempty"`
	// The song this one was copied from ("Add to my library"), if any.
	ForkedFrom *int64 `json:"forked_from"`
	// A score file song (Guitar Pro, MusicXML…): its original file. Its
	// metadata (tracks…) only for a single song (GetSong).
	File *SongFile `json:"file,omitempty"`
	// A song idea in someone's notebook (drafts.go): private unless shared
	// one by one. Written: it has notebook data (a song_drafts row), so its
	// text is made from that and it's edited at /write/{id}.
	Draft   bool `json:"draft"`
	Written bool `json:"written,omitempty"`
	// The mixdown attached to a written song, to press play on (takes.go).
	// Only for a single song (the API's GET).
	Mix *Take `json:"mix,omitempty"`
}

type Setlist struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
	SongCount int    `json:"song_count"`
	Songs     []Song `json:"songs,omitempty"`
	// An optional gig: when it's played (wall-clock "2026-12-18" or
	// "2026-12-18T20:30", no time zone), where, and notes for it.
	GigDate *string `json:"gig_date"`
	Venue   string  `json:"venue"`
	Notes   string  `json:"notes"`
	// How long the set should run, in seconds (nil = no target).
	TargetSec *int `json:"target_sec"`
	// Entries[i] is Songs[i] as this setlist plays it: the key and capo for
	// the set, cues and set breaks (see setbuilder.go). Single setlists only.
	Entries    []SetlistEntry `json:"entries,omitempty"`
	Access     string         `json:"access"`
	Owner      Person         `json:"owner"`
	ShareCount int            `json:"share_count"`
	// The bands (groups) this person sees the setlist through, if any.
	ViaGroups []GroupRef `json:"via_groups,omitempty"`
}

type Store struct {
	db   *sql.DB
	path string // the database file
	dir  string // the data directory (holds the database and cached artist images)

	// Recommendation and chord caches (recs.go), and when activity was last pruned (feed.go).
	cacheOnce sync.Once
	social    *socialCache
	pruneMu   sync.Mutex
	prunedAt  time.Time
	// Feed: each person's own songs by version group (feed.go).
	groupersMu sync.Mutex
	groupers   map[int64]cachedGrouper
	// The library index (libindex.go).
	libOnce sync.Once
	lib     *libCache
	// Who has which draft open (collab.go).
	here presence
}

func OpenStore(path string) (*Store, error) {
	// _txlock=immediate: a transaction takes the write lock when it starts,
	// waiting (busy_timeout) for another process's — import-files runs next
	// to the server. A deferred one that reads and then writes fails at
	// once with SQLITE_BUSY instead of waiting when another process wrote.
	dsn := fmt.Sprintf("file:%s?_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=mmap_size(268435456)&_pragma=cache_size(-32000)&_txlock=immediate", path)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if err := migrate(db); err != nil {
		db.Close()
		return nil, fmt.Errorf("migrate: %w", err)
	}
	return &Store{db: db, path: path, dir: filepath.Dir(path)}, nil
}

func (s *Store) Close() error { return s.db.Close() }

// clock is swapped out by tests.
var clock = time.Now

func now() string { return clock().UTC().Format(time.RFC3339) }

// nullIf: "" goes in the database as NULL.
func nullIf(s string) any {
	if s == "" {
		return nil
	}
	return s
}

type scanner interface{ Scan(...any) error }

// ---- Access rules ----
//
// All SQL below uses the named parameter @u for the signed-in user.
//
// A song is visible to @u when @u owns it, it is shared with @u directly, it
// is shared with a group (band) @u is in, its owner shares their library
// with a group @u is in, its owner is a friend of @u who shares their
// library with friends (social.go), or it sits in a setlist @u owns or has been shared
// (directly or through a group), and was put there by someone entitled to:
// the setlist's owner (their own song) or a current editor of the setlist
// (their own song; editing through a group counts). That last condition
// stops anyone from keeping a song visible after its owner unshares it by
// parking it in a setlist of their own.
//
// Group access is always through group_members: leaving a group (or the
// group being deleted) takes it away at once.

// songInSetlistOK says song s may be seen through setlist l.
const songInSetlistOK = `(s.owner_id = l.owner_id OR EXISTS (SELECT 1 FROM setlist_shares c
	WHERE c.setlist_id = l.id AND c.user_id = s.owner_id AND c.permission = 'edit')
	OR EXISTS (SELECT 1 FROM setlist_group_shares gc JOIN group_members gcm ON gcm.group_id = gc.group_id
	WHERE gc.setlist_id = l.id AND gcm.user_id = s.owner_id AND gc.permission = 'edit'))`

// setlistVisible says @u may open setlist l.
const setlistVisible = `(l.owner_id = @u OR EXISTS (SELECT 1 FROM setlist_shares x
	WHERE x.setlist_id = l.id AND x.user_id = @u)
	OR EXISTS (SELECT 1 FROM setlist_group_shares gx JOIN group_members gxm ON gxm.group_id = gx.group_id
	WHERE gx.setlist_id = l.id AND gxm.user_id = @u))`

// songViaGroup says the group of membership row gm gives song s: the song
// is shared with the group, or its owner shares their library with it.
const songViaGroup = `(EXISTS (SELECT 1 FROM song_group_shares gs WHERE gs.song_id = s.id AND gs.group_id = gm.group_id)
	OR (s.draft = 0 AND EXISTS (SELECT 1 FROM group_members glm WHERE glm.group_id = gm.group_id AND glm.user_id = s.owner_id AND glm.share_library = 1)))`

// songViaAnyGroup says @u sees song s through some group. Both subqueries
// are uncorrelated, so SQLite runs each once per query (not per song).
const songViaAnyGroup = `(s.id IN (SELECT gs.song_id FROM song_group_shares gs JOIN group_members gm ON gm.group_id = gs.group_id
		WHERE gm.user_id = @u)
	OR (s.draft = 0 AND s.owner_id IN (SELECT glm.user_id FROM group_members gm JOIN group_members glm ON glm.group_id = gm.group_id
		WHERE gm.user_id = @u AND glm.share_library = 1)))`

// friendLibraryOwners is the friends of @u who share their library with
// friends (social_prefs.share_library, view only). Uncorrelated: SQLite runs
// it once per query. Only accepted friendships count, so unfriending (or
// either side turning sharing off) takes the songs away at once.
const friendLibraryOwners = `(SELECT fr.user_b FROM friendships fr JOIN social_prefs sp ON sp.user_id = fr.user_b AND sp.share_library = 1
		WHERE fr.user_a = @u AND fr.status = 'accepted'
	UNION ALL SELECT fr.user_a FROM friendships fr JOIN social_prefs sp ON sp.user_id = fr.user_a AND sp.share_library = 1
		WHERE fr.user_b = @u AND fr.status = 'accepted')`

// songViaFriend says @u sees song s because its owner is a friend sharing
// their library with friends.
const songViaFriend = `(s.owner_id != @u AND s.draft = 0 AND s.owner_id IN ` + friendLibraryOwners + `)`

const songVisible = `(s.owner_id = @u
	OR EXISTS (SELECT 1 FROM song_shares x WHERE x.song_id = s.id AND x.user_id = @u)
	OR ` + songViaAnyGroup + `
	OR (s.draft = 0 AND s.owner_id IN ` + friendLibraryOwners + `)
	OR EXISTS (SELECT 1 FROM setlist_songs ls JOIN setlists l ON l.id = ls.setlist_id
		WHERE ls.song_id = s.id AND ` + setlistVisible + ` AND ` + songInSetlistOK + `))`

// songMaybeVisible narrows a search down to songs that could be visible to
// @u, through indexes, one way in songVisible at a time: songs whose owner
// shares their library with @u (as a friend or in a band) by owner, and the
// few shared one by one (with @u, a band, or in a setlist) by id. It never
// grants anything: every song it finds must still pass songVisible, which
// alone decides (recommendations use it).
const libraryOwnersMaybe = `(SELECT * FROM ` + friendLibraryOwners + `
	UNION SELECT glm.user_id FROM group_members gm JOIN group_members glm ON glm.group_id = gm.group_id
		WHERE gm.user_id = @u AND glm.share_library = 1)`

const songsSharedMaybe = `(SELECT x.song_id FROM song_shares x WHERE x.user_id = @u
	UNION SELECT gs.song_id FROM song_group_shares gs JOIN group_members gm ON gm.group_id = gs.group_id WHERE gm.user_id = @u
	UNION SELECT ls.song_id FROM setlist_songs ls JOIN setlists l ON l.id = ls.setlist_id WHERE ` + setlistVisible + `)`

// songViaGroups lists the groups @u sees song s through, as JSON (empty for
// their own songs), for the "via The Hounds" badge.
const songViaGroups = `CASE WHEN s.owner_id = @u THEN '' ELSE
	(SELECT json_group_array(json_object('id', g.id, 'name', g.name, 'emoji', g.emoji, 'color', g.color))
	FROM group_members gm JOIN groups g ON g.id = gm.group_id WHERE gm.user_id = @u AND ` + songViaGroup + `) END`

// songAccessCase is what @u may do with song s, which they can see: the most
// that any share with them or a band of theirs gives. Everything else that
// lets them see it (libraries, setlists) is view only.
const songAccessCase = `CASE WHEN s.owner_id = @u THEN 'owner'
		WHEN EXISTS (SELECT 1 FROM song_shares x WHERE x.song_id = s.id AND x.user_id = @u AND x.permission = 'edit') THEN 'edit'
		WHEN EXISTS (SELECT 1 FROM song_group_shares gs JOIN group_members gm ON gm.group_id = gs.group_id
			WHERE gs.song_id = s.id AND gm.user_id = @u AND gs.permission = 'edit') THEN 'edit'
		WHEN EXISTS (SELECT 1 FROM song_shares x WHERE x.song_id = s.id AND x.user_id = @u AND x.permission = 'suggest') THEN 'suggest'
		WHEN EXISTS (SELECT 1 FROM song_group_shares gs JOIN group_members gm ON gm.group_id = gs.group_id
			WHERE gs.song_id = s.id AND gm.user_id = @u AND gs.permission = 'suggest') THEN 'suggest'
		ELSE 'view' END`

const songSelect = `SELECT s.id, s.owner_id, s.ug_id, s.title, s.artist, s.type, s.song_key, s.capo, s.tuning,
	s.tuning_name, s.difficulty, s.rating, s.votes, s.format, s.source_url, s.created_at, s.updated_at,
	s.artist_id, s.ug_song_id, s.version,
	s.bpm, s.time_signature, s.duration_sec, s.bpm_source, s.bpm_checked_at,
	COALESCE(p.favorite, 0), COALESCE(p.transpose, 0), COALESCE(p.scroll_speed, 0), p.capo, p.instrument,
	COALESCE(p.notes, ''), p.last_opened_at, COALESCE(p.scroll_mode, ''), COALESCE(p.scroll_nudge, 0), p.bars_per_line,
	COALESCE(p.simplify, ''), COALESCE(p.view_mode, ''),
	o.id, o.username, o.display_name,
	` + songAccessCase + `,
	(SELECT COUNT(*) FROM song_shares x WHERE x.song_id = s.id) + (SELECT COUNT(*) FROM share_links k WHERE k.song_id = s.id)
		+ (SELECT COUNT(*) FROM song_group_shares gs WHERE gs.song_id = s.id),
	` + songViaGroups + `,
	CASE WHEN ` + songViaFriend + ` THEN 1 ELSE 0 END, s.forked_from,
	sf.sha256, COALESCE(sf.format, ''), COALESCE(sf.size, 0), COALESCE(sf.original_name, ''), s.group_key,
	s.draft, EXISTS (SELECT 1 FROM song_drafts sd WHERE sd.song_id = s.id)`

const songFrom = ` FROM songs s JOIN users o ON o.id = s.owner_id
	LEFT JOIN user_song_prefs p ON p.song_id = s.id AND p.user_id = @u
	LEFT JOIN song_files sf ON sf.song_id = s.id`

func scanSong(row scanner, withContent bool) (Song, error) {
	var s Song
	var fav int
	var via sql.NullString
	var f SongFile
	var sha sql.NullString
	dest := []any{&s.ID, &s.OwnerID, &s.UGID, &s.Title, &s.Artist, &s.Type, &s.Key, &s.Capo, &s.Tuning,
		&s.TuningName, &s.Difficulty, &s.Rating, &s.Votes, &s.Format, &s.SourceURL, &s.CreatedAt, &s.UpdatedAt,
		&s.ArtistID, &s.UGSongID, &s.Version,
		&s.BPM, &s.TimeSignature, &s.DurationSec, &s.BPMSource, &s.BPMCheckedAt,
		&fav, &s.Transpose, &s.ScrollSpeed, &s.MyCapo, &s.Instrument, &s.Notes, &s.LastOpenedAt,
		&s.ScrollMode, &s.ScrollNudge, &s.BarsPerLine, &s.Simplify, &s.ViewMode,
		&s.Owner.ID, &s.Owner.Username, &s.Owner.DisplayName, &s.Access, &s.ShareCount, &via, &s.ViaFriend, &s.ForkedFrom,
		&sha, &f.Format, &f.Size, &f.Name, &s.GroupKey, &s.Draft, &s.Written}
	if withContent {
		dest = append(dest, &s.Content, &s.Strummings, &s.patternsRaw)
	}
	err := row.Scan(dest...)
	if withContent && err == nil {
		s.Patterns, s.PatternsSource = resolvePatterns(s.Strummings, s.patternsRaw)
		s.PatternsUG = s.PatternsSource == "ug" || (s.PatternsSource == "user" && len(parseUGStrummings(s.Strummings)) > 0)
	}
	s.Favorite = fav != 0
	s.ViaGroups = parseGroupRefs(via.String)
	if sha.Valid {
		f.SHA256 = sha.String
		s.File = &f
	}
	if s.Access != AccessOwner {
		s.ShareCount = 0 // who else has it is the owner's business
	}
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return s, err
}

func scanSongs(rows *sql.Rows) ([]Song, error) {
	defer rows.Close()
	songs := []Song{}
	for rows.Next() {
		song, err := scanSong(rows, false)
		if err != nil {
			return nil, err
		}
		songs = append(songs, song)
	}
	return songs, rows.Err()
}

type SongQuery struct {
	Q        string
	Type     string
	Favorite bool
	Scope    string // "mine" (default), "shared" (shared with me directly), "groups" (through a band), "friends" (friends' shared libraries), "all" (everything I can see)
	Sort     string // "recent", "opened", "title", "artist"
	Limit    int    // at most this many (0 = all)
}

func (s *Store) ListSongs(user int64, q SongQuery) ([]Song, error) {
	var where []string
	args := []any{sql.Named("u", user)}
	switch q.Scope {
	case "shared":
		where = append(where, "EXISTS (SELECT 1 FROM song_shares x WHERE x.song_id = s.id AND x.user_id = @u)")
	case "groups":
		where = append(where, "s.owner_id != @u AND "+songViaAnyGroup)
	case "friends":
		where = append(where, songViaFriend)
	case "all":
		where = append(where, songVisible)
	default:
		where = append(where, "s.owner_id = @u")
	}
	for i, term := range strings.Fields(q.Q) {
		name := fmt.Sprintf("q%d", i)
		where = append(where, fmt.Sprintf("(s.title LIKE @%s OR s.artist LIKE @%s)", name, name))
		args = append(args, sql.Named(name, "%"+term+"%"))
	}
	if q.Type != "" {
		where = append(where, "s.type = @type")
		args = append(args, sql.Named("type", q.Type))
	}
	if q.Favorite {
		where = append(where, "p.favorite = 1")
	}
	order := "s.created_at DESC"
	switch q.Sort {
	case "title":
		order = "s.title COLLATE NOCASE, s.artist COLLATE NOCASE"
	case "artist":
		order = "s.artist COLLATE NOCASE, s.title COLLATE NOCASE"
	case "opened":
		order = "p.last_opened_at IS NULL, p.last_opened_at DESC"
	}
	limit := ""
	if q.Limit > 0 {
		limit = fmt.Sprintf(" LIMIT %d", q.Limit)
		if q.Sort == "opened" {
			// The few last opened (the setlist picker's "recent"): the
			// candidates from the person's settings by index, not by sorting
			// the whole library; all of it only if too few of them pass.
			where = append(where, "p.last_opened_at IS NOT NULL")
			order = "p.last_opened_at DESC"
			cand := fmt.Sprintf("s.id IN (SELECT song_id FROM user_song_prefs WHERE user_id = @u AND last_opened_at IS NOT NULL ORDER BY last_opened_at DESC LIMIT %d)", q.Limit*4)
			rows, err := s.db.Query(songSelect+songFrom+" WHERE "+strings.Join(append(where, cand), " AND ")+" ORDER BY "+order+limit, args...)
			if err != nil {
				return nil, err
			}
			list, err := scanSongs(rows)
			if err != nil || len(list) == q.Limit {
				return list, err
			}
		}
	}
	rows, err := s.db.Query(songSelect+songFrom+" WHERE "+strings.Join(where, " AND ")+" ORDER BY "+order+limit, args...)
	if err != nil {
		return nil, err
	}
	return scanSongs(rows)
}

// GetSong returns a song the user can see, with their settings; ErrNotFound otherwise.
func (s *Store) GetSong(user, id int64) (Song, error) {
	song, err := scanSong(s.db.QueryRow(songSelect+", s.content, s.strummings, s.patterns"+songFrom+" WHERE s.id = @id AND "+songVisible,
		sql.Named("u", user), sql.Named("id", id)), true)
	if err == nil && song.File != nil {
		song.File.Meta = s.songFileMeta(song.ID)
	}
	return song, err
}

// songAccess is the user's access level for a song, or ErrNotFound.
func (s *Store) songAccess(user, id int64) (string, error) {
	song, err := s.GetSong(user, id)
	return song.Access, err
}

// ensurePrefs makes sure the user has a settings row for the song.
func ensurePrefs(db interface {
	Exec(string, ...any) (sql.Result, error)
}, user, song int64) error {
	_, err := db.Exec("INSERT INTO user_song_prefs (user_id, song_id) VALUES (?, ?) ON CONFLICT DO NOTHING", user, song)
	return err
}

func (s *Store) TouchOpened(user, id int64) error {
	if _, err := s.songAccess(user, id); err != nil {
		return err
	}
	if err := ensurePrefs(s.db, user, id); err != nil {
		return err
	}
	if _, err := s.db.Exec("UPDATE user_song_prefs SET last_opened_at = ? WHERE user_id = ? AND song_id = ?", now(), user, id); err != nil {
		return err
	}
	// Practice, for the feed: once a day, shown only to friends who may see it.
	return recordOnceADay(s.db, user, id, ActPractice)
}

// UpsertSong inserts an imported song for owner. A re-import of the same tab
// by the same owner (by UG id, or by source URL when there is no id) refreshes
// the tab data; everyone's settings for it are kept. It never touches songs
// owned by anyone else, even ones shared with the importer.
func (s *Store) UpsertSong(owner int64, in Song) (id int64, updated bool, err error) {
	var existing int64
	switch {
	case in.UGID != nil:
		err = s.db.QueryRow("SELECT id FROM songs WHERE owner_id = ? AND ug_id = ?", owner, *in.UGID).Scan(&existing)
	case in.SourceURL != "":
		err = s.db.QueryRow("SELECT id FROM songs WHERE owner_id = ? AND source_url = ?", owner, in.SourceURL).Scan(&existing)
	default:
		err = sql.ErrNoRows
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, false, err
	}
	if in.ArtistID == nil {
		if in.ArtistID, err = s.artistForName(in.Artist); err != nil {
			return 0, false, err
		}
	}
	ts := now()
	if existing != 0 {
		_, err = s.db.Exec(`UPDATE songs SET ug_id=?, title=?, artist=?, type=?, song_key=?, capo=?, tuning=?,
			tuning_name=?, difficulty=?, rating=?, votes=?, content=?, format=?, source_url=?, artist_id=?,
			ug_song_id=COALESCE(?, ug_song_id), version=COALESCE(?, version),
			strummings=CASE WHEN ? != '' THEN ? ELSE strummings END, updated_at=?
			WHERE id=?`,
			in.UGID, in.Title, in.Artist, in.Type, in.Key, in.Capo, in.Tuning, in.TuningName, in.Difficulty,
			in.Rating, in.Votes, in.Content, in.Format, in.SourceURL, in.ArtistID, in.UGSongID, in.Version,
			in.Strummings, in.Strummings, ts, existing)
		id, updated = existing, true
	} else {
		var res sql.Result
		res, err = s.db.Exec(`INSERT INTO songs (owner_id, ug_id, title, artist, type, song_key, capo, tuning, tuning_name,
			difficulty, rating, votes, content, format, source_url, artist_id, ug_song_id, version, strummings, created_at, updated_at)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			owner, in.UGID, in.Title, in.Artist, in.Type, in.Key, in.Capo, in.Tuning, in.TuningName, in.Difficulty,
			in.Rating, in.Votes, in.Content, in.Format, in.SourceURL, in.ArtistID, in.UGSongID, in.Version, in.Strummings, ts, ts)
		if err != nil {
			return 0, false, err
		}
		id, err = res.LastInsertId()
		if err == nil {
			err = recordSongAdded(s.db, owner, id, in.ArtistID, "import")
			s.forgetRecs(owner)
		}
	}
	if err == nil && in.BPM != nil && in.BPMSource != "" {
		// A BPM that came with the tab (UG's): it replaces anything but a
		// person's own (manual or tapped) value.
		_, err = s.db.Exec(`UPDATE songs SET bpm = ?, bpm_source = ? WHERE id = ? AND bpm_source NOT IN ('manual', 'tap')`,
			*in.BPM, in.BPMSource, id)
	}
	if err == nil && in.UGID != nil {
		// It's in the library now: no longer a failed import.
		_, err = s.db.Exec("DELETE FROM import_failures WHERE owner_id = ? AND ug_id = ?", owner, *in.UGID)
	}
	return id, updated, err
}

// CreateSong adds a song written by hand: always a new row, never an upsert.
func (s *Store) CreateSong(owner int64, in Song) (int64, error) {
	artistID, err := s.artistForName(in.Artist)
	if err != nil {
		return 0, err
	}
	ts := now()
	durSource := ""
	if in.DurationSec != nil {
		durSource = "manual"
	}
	res, err := s.db.Exec(`INSERT INTO songs (owner_id, title, artist, type, song_key, capo, tuning, tuning_name,
		difficulty, content, format, source_url, artist_id, bpm, bpm_source, time_signature, duration_sec, duration_source,
		patterns, created_at, updated_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,'',?,?,?,?,?,?,?,?,?)`,
		owner, in.Title, in.Artist, in.Type, in.Key, in.Capo, in.Tuning, in.TuningName, in.Difficulty,
		in.Content, in.Format, artistID, in.BPM, in.BPMSource, in.TimeSignature, in.DurationSec, durSource, in.patternsRaw, ts, ts)
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}
	s.forgetRecs(owner)
	return id, recordSongAdded(s.db, owner, id, artistID, "new")
}

// OptInt distinguishes "not sent" from "sent as null" in a JSON patch.
type OptInt struct {
	Set bool
	Val *int
}

func (o *OptInt) UnmarshalJSON(b []byte) error {
	o.Set = true
	if string(b) == "null" {
		o.Val = nil
		return nil
	}
	var v int
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	o.Val = &v
	return nil
}

// OptFloat distinguishes "not sent" from "sent as null" in a JSON patch.
type OptFloat struct {
	Set bool
	Val *float64
}

func (o *OptFloat) UnmarshalJSON(b []byte) error {
	o.Set = true
	if string(b) == "null" {
		o.Val = nil
		return nil
	}
	var v float64
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	o.Val = &v
	return nil
}

// OptString distinguishes "not sent" from "sent as null" in a JSON patch.
type OptString struct {
	Set bool
	Val *string
}

func (o *OptString) UnmarshalJSON(b []byte) error {
	o.Set = true
	if string(b) == "null" {
		o.Val = nil
		return nil
	}
	var v string
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	o.Val = &v
	return nil
}

// Instruments that chord diagrams can be drawn for.
var Instruments = []string{"guitar", "bass", "ukulele", "piano"}

func validInstrument(s string) bool {
	for _, i := range Instruments {
		if s == i {
			return true
		}
	}
	return false
}

// SongPatch holds what a user may change. Nil means "leave alone". The
// content fields need owner or edit access; the personal ones only need the
// song to be visible.
type SongPatch struct {
	// Content (shared by everyone who can see the song)
	Title      *string `json:"title"`
	Artist     *string `json:"artist"`
	Type       *string `json:"type"`
	Key        *string `json:"key"`
	Capo       *int    `json:"capo"`
	Tuning     *string `json:"tuning"`
	TuningName *string `json:"tuning_name"`
	Difficulty *string `json:"difficulty"`
	Content    *string `json:"content"`

	// Tempo. Setting bpm without bpm_source counts as "manual"; clients may
	// only claim manual or tap (see validTempoPatch).
	BPM           OptFloat `json:"bpm"`
	BPMSource     *string  `json:"bpm_source"`
	TimeSignature *string  `json:"time_signature"`
	DurationSec   OptInt   `json:"duration_sec"`

	// Strumming patterns: a list replaces the song's own patterns ([] = none,
	// hiding UG's too); null drops them, so UG's show again.
	Patterns OptPatterns `json:"patterns"`

	// Personal
	Favorite    *bool     `json:"favorite"`
	Transpose   *int      `json:"transpose"`
	ScrollSpeed *int      `json:"scroll_speed"`
	MyCapo      OptInt    `json:"my_capo"`
	Instrument  OptString `json:"instrument"`
	Notes       *string   `json:"notes"`
	ScrollMode  *string   `json:"scroll_mode"`
	ScrollNudge *int      `json:"scroll_nudge"`
	BarsPerLine OptFloat  `json:"bars_per_line"`
	Simplify    *string   `json:"simplify"`
	ViewMode    *string   `json:"view_mode"`
}

func (p SongPatch) touchesContent() bool {
	return p.Title != nil || p.Artist != nil || p.Type != nil || p.Key != nil || p.Capo != nil ||
		p.Tuning != nil || p.TuningName != nil || p.Difficulty != nil || p.Content != nil ||
		p.BPM.Set || p.BPMSource != nil || p.TimeSignature != nil || p.DurationSec.Set || p.Patterns.Set
}

type setter struct {
	sets []string
	args []any
}

func (st *setter) add(col string, v any) {
	st.sets = append(st.sets, col+" = ?")
	st.args = append(st.args, v)
}

func (s *Store) PatchSong(user, id int64, p SongPatch) error {
	access, err := s.songAccess(user, id)
	if err != nil {
		return err
	}
	if p.touchesContent() && !canEditAccess(access) {
		return ErrForbidden
	}
	if p.Content != nil {
		// A score file song's text is made from its file (search reads it):
		// it isn't edited by hand.
		// A notebook song's text is made from its structure (drafts.go).
		var format string
		var written bool
		s.db.QueryRow("SELECT format, EXISTS (SELECT 1 FROM song_drafts WHERE song_id = songs.id) FROM songs WHERE id = ?", id).Scan(&format, &written)
		if format == "file" || written {
			p.Content = nil
		}
	}
	wasFav := false
	if p.Favorite != nil && *p.Favorite {
		s.db.QueryRow("SELECT favorite FROM user_song_prefs WHERE user_id = ? AND song_id = ?", user, id).Scan(&wasFav)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var c setter
	if p.Title != nil {
		c.add("title", *p.Title)
	}
	if p.Artist != nil {
		c.add("artist", *p.Artist)
		// Keep the song linked to the artist its new name belongs to; a change
		// in case or spacing only keeps the current link (which may be a UG artist).
		var cur sql.NullString
		if err := tx.QueryRow("SELECT a.name FROM songs s JOIN artists a ON a.id = s.artist_id WHERE s.id = ?", id).Scan(&cur); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if !cur.Valid || !strings.EqualFold(strings.TrimSpace(cur.String), strings.TrimSpace(*p.Artist)) {
			aid, err := artistForName(tx, *p.Artist)
			if err != nil {
				return err
			}
			c.add("artist_id", aid)
		}
	}
	if p.Type != nil {
		c.add("type", *p.Type)
	}
	if p.Key != nil {
		c.add("song_key", *p.Key)
	}
	if p.Capo != nil {
		c.add("capo", *p.Capo)
	}
	if p.Tuning != nil {
		c.add("tuning", *p.Tuning)
	}
	if p.TuningName != nil {
		c.add("tuning_name", *p.TuningName)
	}
	if p.Difficulty != nil {
		c.add("difficulty", *p.Difficulty)
	}
	if p.Content != nil {
		c.add("content", *p.Content)
	}
	if p.BPM.Set {
		c.add("bpm", p.BPM.Val)
		src := ""
		if p.BPM.Val != nil {
			src = "manual"
			if p.BPMSource != nil {
				src = *p.BPMSource
			}
		}
		c.add("bpm_source", src)
	}
	if p.TimeSignature != nil {
		c.add("time_signature", *p.TimeSignature)
	}
	if p.DurationSec.Set {
		c.add("duration_sec", p.DurationSec.Val)
		src := ""
		if p.DurationSec.Val != nil {
			src = "manual"
		}
		c.add("duration_source", src)
	}
	if p.Patterns.Set {
		col, err := p.Patterns.column()
		if err != nil {
			return err
		}
		c.add("patterns", col)
	}
	if len(c.sets) > 0 {
		c.add("updated_at", now())
		if _, err := tx.Exec("UPDATE songs SET "+strings.Join(c.sets, ", ")+" WHERE id = ?", append(c.args, id)...); err != nil {
			return err
		}
	}

	var pr setter
	if p.Favorite != nil {
		pr.add("favorite", *p.Favorite)
	}
	if p.Transpose != nil {
		pr.add("transpose", *p.Transpose)
	}
	if p.ScrollSpeed != nil {
		pr.add("scroll_speed", *p.ScrollSpeed)
	}
	if p.MyCapo.Set {
		pr.add("capo", p.MyCapo.Val)
	}
	if p.Instrument.Set {
		if p.Instrument.Val != nil && !validInstrument(*p.Instrument.Val) {
			return ErrBadInstrument
		}
		pr.add("instrument", p.Instrument.Val)
	}
	if p.Notes != nil {
		pr.add("notes", *p.Notes)
	}
	if p.ScrollMode != nil {
		pr.add("scroll_mode", *p.ScrollMode)
	}
	if p.ScrollNudge != nil {
		pr.add("scroll_nudge", *p.ScrollNudge)
	}
	if p.BarsPerLine.Set {
		pr.add("bars_per_line", p.BarsPerLine.Val)
	}
	if p.Simplify != nil {
		pr.add("simplify", *p.Simplify)
	}
	if p.ViewMode != nil {
		pr.add("view_mode", *p.ViewMode)
	}
	if len(pr.sets) > 0 {
		if err := ensurePrefs(tx, user, id); err != nil {
			return err
		}
		if _, err := tx.Exec("UPDATE user_song_prefs SET "+strings.Join(pr.sets, ", ")+" WHERE user_id = ? AND song_id = ?",
			append(pr.args, user, id)...); err != nil {
			return err
		}
		if p.Favorite != nil && *p.Favorite && !wasFav {
			if err := recordOnceADay(tx, user, id, ActFavorite); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

func (s *Store) DeleteSong(user, id int64) error {
	access, err := s.songAccess(user, id)
	if err != nil {
		return err
	}
	if access != AccessOwner {
		return ErrForbidden
	}
	_, err = s.db.Exec("DELETE FROM songs WHERE id = ?", id)
	return err
}

// CopySong saves a song the user can see into their own library, along with
// their settings for it. If they already have the same UG tab, that song's id
// is returned with existed = true and nothing is copied.
func (s *Store) CopySong(user, id int64) (newID int64, existed bool, err error) {
	src, err := s.GetSong(user, id)
	if err != nil {
		return 0, false, err
	}
	if src.Access == AccessOwner {
		return src.ID, true, nil
	}
	if src.File != nil {
		// The same file is in their library already.
		err := s.db.QueryRow("SELECT song_id FROM song_files WHERE owner_id = ? AND sha256 = ?", user, src.File.SHA256).Scan(&newID)
		if err == nil {
			return newID, true, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return 0, false, err
		}
	}
	if src.UGID != nil {
		err := s.db.QueryRow("SELECT id FROM songs WHERE owner_id = ? AND ug_id = ?", user, *src.UGID).Scan(&newID)
		if err == nil {
			return newID, true, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return 0, false, err
		}
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback()
	ts := now()
	res, err := tx.Exec(`INSERT INTO songs (owner_id, ug_id, title, artist, type, song_key, capo, tuning, tuning_name,
		difficulty, rating, votes, content, format, source_url, artist_id, ug_song_id, version,
		bpm, time_signature, duration_sec, duration_source, bpm_source, bpm_checked_at, tempo_next_at, tempo_note, strummings,
		patterns, forked_from, draft, created_at, updated_at)
		SELECT ?, ug_id, title, artist, type, song_key, capo, tuning, tuning_name, difficulty, rating, votes,
			content, format, source_url, artist_id, ug_song_id, version,
			bpm, time_signature, duration_sec, duration_source, bpm_source, bpm_checked_at, tempo_next_at, tempo_note, strummings,
			patterns, id, draft, ?, ? FROM songs WHERE id = ?`, user, ts, ts, id)
	if err != nil {
		return 0, false, err
	}
	newID, _ = res.LastInsertId()
	if _, err := tx.Exec(`INSERT INTO user_song_prefs (user_id, song_id, favorite, transpose, scroll_speed, capo, instrument, notes, last_opened_at,
		scroll_mode, scroll_nudge, bars_per_line, simplify, view_mode)
		SELECT user_id, ?, favorite, transpose, scroll_speed, capo, instrument, notes, last_opened_at, scroll_mode, scroll_nudge, bars_per_line,
			simplify, view_mode
		FROM user_song_prefs WHERE user_id = ? AND song_id = ?`, newID, user, id); err != nil {
		return 0, false, err
	}
	// The recording and its section marks come along.
	if _, err := tx.Exec(`INSERT INTO song_tracks (song_id, provider, track_id, title, artist, album, duration, cover_id, score,
		chosen_by, has_candidates, sections, checked_at)
		SELECT ?, provider, track_id, title, artist, album, duration, cover_id, score, chosen_by, has_candidates, sections, checked_at
		FROM song_tracks WHERE song_id = ?`, newID, id); err != nil {
		return 0, false, err
	}
	if _, err := tx.Exec(`INSERT INTO song_videos (`+videoCols+`)
		SELECT ?, `+strings.TrimPrefix(videoCols, "song_id, ")+` FROM song_videos WHERE song_id = ?`, newID, id); err != nil {
		return 0, false, err
	}
	if err := copySongFile(tx, user, id, newID); err != nil {
		return 0, false, err
	}
	// A song idea comes into their own notebook, still private.
	if _, err := tx.Exec(`INSERT INTO song_drafts (song_id, stage, feel, structure, rev, created_at, updated_at, updated_by)
		SELECT ?, stage, feel, structure, 1, ?, ?, ? FROM song_drafts WHERE song_id = ?`, newID, ts, ts, user, id); err != nil {
		return 0, false, err
	}
	if err := copyTakes(tx, user, id, newID); err != nil {
		return 0, false, err
	}
	if !src.Draft {
		if err := recordSongAdded(tx, user, newID, src.ArtistID, "copy"); err != nil {
			return 0, false, err
		}
	}
	s.forgetRecs(user)
	return newID, false, tx.Commit()
}

// ---- Setlists ----

const setlistSelect = `SELECT l.id, l.name, l.created_at, l.updated_at, l.gig_date, l.venue, l.gig_notes, l.target_sec, o.id, o.username, o.display_name,
	CASE WHEN l.owner_id = @u THEN 'owner'
		WHEN EXISTS (SELECT 1 FROM setlist_shares x WHERE x.setlist_id = l.id AND x.user_id = @u AND x.permission = 'edit') THEN 'edit'
		WHEN EXISTS (SELECT 1 FROM setlist_group_shares gx JOIN group_members gxm ON gxm.group_id = gx.group_id
			WHERE gx.setlist_id = l.id AND gxm.user_id = @u AND gx.permission = 'edit') THEN 'edit'
		ELSE 'view' END,
	(SELECT COUNT(*) FROM setlist_songs ls JOIN songs s ON s.id = ls.song_id WHERE ls.setlist_id = l.id AND ` + songInSetlistOK + `),
	(SELECT COUNT(*) FROM setlist_shares x WHERE x.setlist_id = l.id) + (SELECT COUNT(*) FROM share_links k WHERE k.setlist_id = l.id)
		+ (SELECT COUNT(*) FROM setlist_group_shares gx WHERE gx.setlist_id = l.id),
	CASE WHEN l.owner_id = @u THEN '' ELSE
		(SELECT json_group_array(json_object('id', g.id, 'name', g.name, 'emoji', g.emoji, 'color', g.color))
		FROM setlist_group_shares gx JOIN group_members gxm ON gxm.group_id = gx.group_id JOIN groups g ON g.id = gx.group_id
		WHERE gx.setlist_id = l.id AND gxm.user_id = @u) END
	FROM setlists l JOIN users o ON o.id = l.owner_id`

func scanSetlist(row scanner) (Setlist, error) {
	var l Setlist
	var via sql.NullString
	err := row.Scan(&l.ID, &l.Name, &l.CreatedAt, &l.UpdatedAt, &l.GigDate, &l.Venue, &l.Notes, &l.TargetSec, &l.Owner.ID, &l.Owner.Username, &l.Owner.DisplayName,
		&l.Access, &l.SongCount, &l.ShareCount, &via)
	l.ViaGroups = parseGroupRefs(via.String)
	if l.Access != AccessOwner {
		l.ShareCount = 0
	}
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return l, err
}

// ListSetlists returns the user's own setlists and those shared with them.
func (s *Store) ListSetlists(user int64) ([]Setlist, error) {
	rows, err := s.db.Query(setlistSelect+" WHERE "+setlistVisible+" ORDER BY l.name COLLATE NOCASE", sql.Named("u", user))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	lists := []Setlist{}
	for rows.Next() {
		l, err := scanSetlist(rows)
		if err != nil {
			return nil, err
		}
		lists = append(lists, l)
	}
	return lists, rows.Err()
}

func (s *Store) setlistAccess(user, id int64) (string, error) {
	l, err := scanSetlist(s.db.QueryRow(setlistSelect+" WHERE l.id = @id AND "+setlistVisible, sql.Named("u", user), sql.Named("id", id)))
	return l.Access, err
}

func (s *Store) GetSetlist(user, id int64) (Setlist, error) {
	l, err := scanSetlist(s.db.QueryRow(setlistSelect+" WHERE l.id = @id AND "+setlistVisible, sql.Named("u", user), sql.Named("id", id)))
	if err != nil {
		return l, err
	}
	rows, err := s.db.Query(songSelect+songFrom+`
		JOIN setlist_songs ls ON ls.song_id = s.id
		JOIN setlists l ON l.id = ls.setlist_id
		WHERE l.id = @id AND `+songInSetlistOK+` ORDER BY ls.position`, sql.Named("u", user), sql.Named("id", id))
	if err != nil {
		return l, err
	}
	l.Songs, err = scanSongs(rows)
	if err != nil {
		return l, err
	}
	l.SongCount = len(l.Songs)
	l.Entries, err = s.setlistEntries(id, l.Songs)
	return l, err
}

func (s *Store) CreateSetlist(owner int64, name string) (int64, error) {
	ts := now()
	res, err := s.db.Exec("INSERT INTO setlists (owner_id, name, created_at, updated_at) VALUES (?,?,?,?)", owner, name, ts, ts)
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}
	return id, addActivity(s.db, activityRow{actor: owner, kind: ActSetlist, setlist: &id})
}

// SetlistPatch is a change to a setlist; nil / unset fields stay as they are.
type SetlistPatch struct {
	Name    *string   `json:"name"`
	SongIDs []int64   `json:"song_ids"`
	GigDate OptString `json:"gig_date"` // null or "" = no date
	Venue   *string   `json:"venue"`
	Notes   *string   `json:"notes"`
	// The whole ordered list with each entry's key, capo, cue and set break.
	// Replaces song_ids when both are sent. With song_ids alone, entries keep
	// their settings (matched by song, in order).
	Entries   []EntryInput `json:"entries"`
	TargetSec OptInt       `json:"target_sec"` // null or 0 = no target
}

var gigDateRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$`)

// cleanGigDate checks a gig date: "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" (a
// trailing ":SS" or zone is dropped), a real day. "" means none.
func cleanGigDate(v string) (string, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return "", nil
	}
	if len(v) > 16 && v[10] == 'T' {
		v = v[:16]
	}
	bad := userError("the gig date should look like 2026-12-18 or 2026-12-18T20:30")
	if !gigDateRe.MatchString(v) {
		return "", bad
	}
	layout := "2006-01-02"
	if len(v) == 16 {
		layout = "2006-01-02T15:04"
	}
	if _, err := time.Parse(layout, v); err != nil {
		return "", bad
	}
	return v, nil
}

// clean validates a patch in place (trimming, limits).
func (p *SetlistPatch) clean() error {
	if p.Name != nil {
		n := strings.TrimSpace(*p.Name)
		if n == "" {
			return userError("name cannot be empty")
		}
		p.Name = &n
	}
	if p.Entries != nil {
		p.SongIDs = make([]int64, len(p.Entries))
		for i := range p.Entries {
			if err := p.Entries[i].clean(); err != nil {
				return err
			}
			p.SongIDs[i] = p.Entries[i].SongID
		}
	}
	if p.TargetSec.Set && p.TargetSec.Val != nil {
		if v := *p.TargetSec.Val; v <= 0 {
			p.TargetSec.Val = nil
		} else if v > 24*3600 {
			return userError("the target length should be under a day")
		}
	}
	if p.GigDate.Set && p.GigDate.Val != nil {
		d, err := cleanGigDate(*p.GigDate.Val)
		if err != nil {
			return err
		}
		if d == "" {
			p.GigDate.Val = nil
		} else {
			p.GigDate.Val = &d
		}
	}
	for _, f := range []struct {
		v   **string
		max int
	}{{&p.Venue, 200}, {&p.Notes, 4000}} {
		if *f.v != nil {
			t := strings.TrimSpace(**f.v)
			if len(t) > f.max {
				return userError(fmt.Sprintf("that's too long (at most %d characters)", f.max))
			}
			*f.v = &t
		}
	}
	return nil
}

// UpdateSetlist renames the setlist and/or replaces its ordered song list.
func (s *Store) UpdateSetlist(user, id int64, name *string, songIDs []int64) error {
	return s.PatchSetlist(user, id, SetlistPatch{Name: name, SongIDs: songIDs})
}

// PatchSetlist changes a setlist: its name, gig details and/or its ordered
// song list. Needs owner or edit access. Each song must already be in the
// setlist (and shown in it), or be the caller's own, or be one of the
// setlist owner's songs the caller can already see.
func (s *Store) PatchSetlist(user, id int64, p SetlistPatch) error {
	if err := p.clean(); err != nil {
		return err
	}
	name, songIDs := p.Name, p.SongIDs
	access, err := s.setlistAccess(user, id)
	if err != nil {
		return err
	}
	if access == AccessView {
		return ErrForbidden
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec("UPDATE setlists SET updated_at = ? WHERE id = ?", now(), id); err != nil {
		return err
	}
	if name != nil {
		if _, err := tx.Exec("UPDATE setlists SET name = ? WHERE id = ?", *name, id); err != nil {
			return err
		}
	}
	if p.GigDate.Set {
		var old *string
		if err := tx.QueryRow("SELECT gig_date FROM setlists WHERE id = ?", id).Scan(&old); err != nil {
			return err
		}
		if _, err := tx.Exec("UPDATE setlists SET gig_date = ? WHERE id = ?", p.GigDate.Val, id); err != nil {
			return err
		}
		if v := p.GigDate.Val; v != nil && (old == nil || *old != *v) {
			if err := recordGig(tx, user, id, *v); err != nil {
				return err
			}
		}
	}
	if p.Venue != nil {
		if _, err := tx.Exec("UPDATE setlists SET venue = ? WHERE id = ?", *p.Venue, id); err != nil {
			return err
		}
	}
	if p.Notes != nil {
		if _, err := tx.Exec("UPDATE setlists SET gig_notes = ? WHERE id = ?", *p.Notes, id); err != nil {
			return err
		}
	}
	if p.TargetSec.Set {
		if _, err := tx.Exec("UPDATE setlists SET target_sec = ? WHERE id = ?", p.TargetSec.Val, id); err != nil {
			return err
		}
	}
	if songIDs != nil {
		// Songs nobody can currently see through this setlist (an editor who
		// added them lost edit access) aren't shown, so a reorder can't
		// mention them. Keep them at the end rather than silently dropping
		// them; they reappear if that person gets edit access back.
		old, err := storedEntries(tx, id)
		if err != nil {
			return err
		}
		var hidden, shown []EntryInput
		for _, e := range old {
			if e.visible {
				shown = append(shown, e.EntryInput)
			} else {
				hidden = append(hidden, e.EntryInput)
			}
		}
		entries := p.Entries
		if entries == nil {
			entries = carryEntries(shown, songIDs)
		}

		// Check every song against the setlist as it is now (songs already in
		// it are visible through it), before rewriting it.
		for _, sid := range songIDs {
			var ok int
			err := tx.QueryRow(`SELECT COUNT(*) FROM songs s, setlists l WHERE s.id = @sid AND l.id = @id AND
				(s.owner_id = @u
				OR (s.owner_id = l.owner_id AND `+songVisible+`)
				OR (EXISTS (SELECT 1 FROM setlist_songs k WHERE k.setlist_id = l.id AND k.song_id = s.id) AND `+songInSetlistOK+`))`,
				sql.Named("sid", sid), sql.Named("id", id), sql.Named("u", user)).Scan(&ok)
			if err != nil {
				return err
			}
			if ok == 0 {
				return ErrForeignSong
			}
		}
		if _, err := tx.Exec("DELETE FROM setlist_songs WHERE setlist_id = ?", id); err != nil {
			return err
		}
		for i, e := range append(entries, hidden...) {
			if err := insertEntry(tx, id, i, e); err != nil {
				return fmt.Errorf("add song %d: %w", e.SongID, err)
			}
		}
	}
	return tx.Commit()
}

func (s *Store) DeleteSetlist(user, id int64) error {
	access, err := s.setlistAccess(user, id)
	if err != nil {
		return err
	}
	if access != AccessOwner {
		return ErrForbidden
	}
	_, err = s.db.Exec("DELETE FROM setlists WHERE id = ?", id)
	return err
}
