package main

// Song groups: every version of a song (chords, tab, bass…) is one row in
// the library. The rule is groupVersions's (artists.go, and the client's
// artists.ts): within one artist (the artists row a song links to, else its
// folded artist name), songs sharing a UG song id or a versionKey title are
// versions of one song, merged transitively.
//
// Each song stores the group it is in, songs.group_key, so the server can
// list a library by group without loading it all into the browser. A group
// key is
//
//	<bucket> "|" <the smallest versionKey among the group's songs>
//
// where bucket is lib_bucket(artist_id, artist): "a<artist id>", or "n" and
// the folded artist name for a song linked to no artist. The smallest
// versionKey makes the choice canonical: it doesn't depend on ids, the order
// songs arrived in, or which UG id bridged two titles. A merge takes the
// smaller of the two keys; a split (a retitled bridge) gives each part its
// own smallest key again.
//
// The key is worked out over every song on the server in that bucket, not
// only the ones a person can see: SQLite triggers (migration 19) record a
// song's bucket on every insert, delete and change of title, artist, artist
// link or UG song id, from any code path or process (import-files too), in
// group_dirty; fixGroups recomputes those buckets in Go before the library
// is read. A bucket is at most an artist's songs, so this stays cheap.
//
// Where this differs from the client's union-find over the songs it holds:
// two of my songs can be joined through a third song I can't see (another
// person's "Wonderwal" carrying the same UG song id as my "Wonderwall" and
// my "Wonderwal"), or that is outside the scope I'm looking at. The server
// then shows them as one song, the client's old union-find as two. The
// client now uses the server's key (the offline index carries it), so both
// agree; groupVersions remains for songs written offline that have no key
// yet.

import (
	"database/sql"
	"database/sql/driver"
	"sort"
	"strconv"
	"strings"

	"modernc.org/sqlite"
)

func init() {
	if err := sqlite.RegisterDeterministicScalarFunction("lib_bucket", 2, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		var aid *int64
		if v, ok := args[0].(int64); ok {
			aid = &v
		}
		return groupBucket(aid, sqlString(args[1])), nil
	}); err != nil {
		panic(err)
	}
}

// normArtist folds an artist name for matching songs not linked to the same
// artist row. Mirrors normArtist in web/src/lib/artists.ts.
func normArtist(a string) string { return strings.ToLower(strings.TrimSpace(a)) }

// groupBucket is the set of songs a song's versions are looked for in.
// Mirrors the per-artist split in web/src/lib/library.ts (groupLibrary).
func groupBucket(artistID *int64, artist string) string {
	if artistID != nil {
		return "a" + strconv.FormatInt(*artistID, 10)
	}
	return "n" + normArtist(artist)
}

// groupMember is what grouping needs of a song.
type groupMember struct {
	ID       int64
	Title    string
	UGSongID *int64
	Key      string // its stored key, to write only what changed
}

// groupKeys works out the group key of every song in one bucket: the same
// partition as groupVersions, the canonical key described above.
func groupKeys(bucket string, songs []groupMember) map[int64]string {
	parent := make([]int, len(songs))
	for i := range parent {
		parent[i] = i
	}
	find := func(i int) int {
		for parent[i] != i {
			parent[i] = parent[parent[i]]
			i = parent[i]
		}
		return i
	}
	first := map[string]int{}
	link := func(key string, i int) {
		if j, ok := first[key]; ok {
			if a, b := find(i), find(j); a != b {
				parent[a] = b
			}
		} else {
			first[key] = i
		}
	}
	vks := make([]string, len(songs))
	for i, s := range songs {
		if s.UGSongID != nil && *s.UGSongID > 0 {
			link("u"+strconv.FormatInt(*s.UGSongID, 10), i)
		}
		vks[i] = versionKey(s.Title)
		link("k"+vks[i], i)
	}
	least := map[int]string{}
	for i := range songs {
		r := find(i)
		if k, ok := least[r]; !ok || vks[i] < k {
			least[r] = vks[i]
		}
	}
	out := make(map[int64]string, len(songs))
	for i, s := range songs {
		out[s.ID] = bucket + "|" + least[find(i)]
	}
	return out
}

type execQuerier interface {
	Exec(string, ...any) (sql.Result, error)
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
}

// fixGroupsIn recomputes the group keys of every bucket marked dirty, in the
// caller's transaction. Returns how many songs changed group.
func fixGroupsIn(q execQuerier) (int, error) {
	changed := 0
	// Drafts (migration 20) group alone; migration 19's backfill runs before
	// the column exists.
	var hasDraft bool
	if err := q.QueryRow("SELECT COUNT(*) > 0 FROM pragma_table_info('songs') WHERE name = 'draft'").Scan(&hasDraft); err != nil {
		return 0, err
	}
	for {
		rows, err := q.Query("SELECT bucket FROM group_dirty LIMIT 500")
		if err != nil {
			return changed, err
		}
		var buckets []string
		for rows.Next() {
			var b string
			if err := rows.Scan(&b); err != nil {
				rows.Close()
				return changed, err
			}
			buckets = append(buckets, b)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return changed, err
		}
		if len(buckets) == 0 {
			return changed, nil
		}
		for _, b := range buckets {
			n, err := fixBucket(q, b, hasDraft)
			if err != nil {
				return changed, err
			}
			changed += n
			if _, err := q.Exec("DELETE FROM group_dirty WHERE bucket = ?", b); err != nil {
				return changed, err
			}
		}
	}
}

func fixBucket(q execQuerier, bucket string, hasDraft bool) (int, error) {
	draftCol := "0"
	if hasDraft {
		draftCol = "draft"
	}
	rows, err := q.Query("SELECT id, title, ug_song_id, group_key, "+draftCol+" FROM songs WHERE group_bucket = ?", bucket)
	if err != nil {
		return 0, err
	}
	var songs, drafts []groupMember
	for rows.Next() {
		var m groupMember
		var draft bool
		if err := rows.Scan(&m.ID, &m.Title, &m.UGSongID, &m.Key, &draft); err != nil {
			rows.Close()
			return 0, err
		}
		if draft {
			drafts = append(drafts, m)
		} else {
			songs = append(songs, m)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	keys := groupKeys(bucket, songs)
	// A song idea (drafts.go) is a group of its own: "Untitled idea" isn't
	// a version of anyone else's "Untitled idea", nor of the real song it
	// may share a working title with. Promoted, it groups like any song.
	for _, m := range drafts {
		keys[m.ID] = draftGroupKey(bucket, m.ID)
	}
	songs = append(songs, drafts...)
	// In id order, so the writes (and their revs) come out the same each time.
	sort.Slice(songs, func(a, b int) bool { return songs[a].ID < songs[b].ID })
	// One change number for the bucket's regrouped songs.
	n := 0
	for _, m := range songs {
		if k := keys[m.ID]; k != m.Key {
			if n == 0 {
				if _, err := q.Exec("UPDATE lib_rev SET n = n + 1 WHERE id = 1"); err != nil {
					return 0, err
				}
			}
			if _, err := q.Exec("UPDATE songs SET group_key = ?, rev = (SELECT n FROM lib_rev WHERE id = 1) WHERE id = ?", k, m.ID); err != nil {
				return n, err
			}
			n++
		}
	}
	return n, nil
}

// draftGroupKey is a draft's own group: never a versionKey (those are
// letters and digits only).
func draftGroupKey(bucket string, id int64) string {
	return bucket + "|~draft" + strconv.FormatInt(id, 10)
}

// FixGroups brings group keys up to date after songs changed (any process
// may have changed them). Cheap when nothing is waiting.
func (s *Store) FixGroups() (int, error) {
	var waiting bool
	if err := s.db.QueryRow("SELECT EXISTS (SELECT 1 FROM group_dirty)").Scan(&waiting); err != nil || !waiting {
		return 0, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	n, err := fixGroupsIn(tx)
	if err != nil {
		return n, err
	}
	return n, tx.Commit()
}

// backfillGroups is migration 19's Go half: every bucket was marked dirty
// by the SQL half; work them all out.
func backfillGroups(tx *sql.Tx) error {
	_, err := fixGroupsIn(tx)
	return err
}
