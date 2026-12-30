package main

import (
	"database/sql"
	"fmt"
	"math/rand"
	"net/url"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

// ---- helpers ----

func newSearchStore(t testing.TB) *Store {
	t.Helper()
	s, err := OpenStore(filepath.Join(t.TempDir(), "search.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func mkUser(t testing.TB, s *Store, name string) int64 {
	t.Helper()
	u, err := s.CreateUser(NewUser{Username: name})
	if err != nil {
		t.Fatal(err)
	}
	return u.ID
}

func mkSong(t testing.TB, s *Store, owner int64, title, artist, content string) int64 {
	t.Helper()
	id, err := s.CreateSong(owner, Song{Title: title, Artist: artist, Type: "Chords", Content: content, Format: "ug"})
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func search(t testing.TB, s *Store, user int64, q string) SearchResult {
	t.Helper()
	res, err := s.Search(user, SearchOptions{Q: q})
	if err != nil {
		t.Fatalf("search %q: %v", q, err)
	}
	return res
}

// allIDs: every song version in the song sections.
func allIDs(r SearchResult) map[int64]string {
	out := map[int64]string{}
	for name, sec := range map[string][]SearchSongGroup{"songs": r.Songs, "lyrics": r.Lyrics, "chords": r.Chords} {
		for _, g := range sec {
			for _, v := range g.Versions {
				out[v.ID] = name
			}
		}
	}
	return out
}

func checkIndex(t testing.TB, s *Store) {
	t.Helper()
	for _, tbl := range []string{"song_fts", "song_tri"} {
		if _, err := s.db.Exec(fmt.Sprintf("INSERT INTO %s (%s, rank) VALUES ('integrity-check', 1)", tbl, tbl)); err != nil {
			t.Fatalf("%s integrity-check: %v", tbl, err)
		}
	}
}

const wonderwall = `[Intro]
[ch]Em7[/ch]  [ch]G[/ch]  [ch]Dsus4[/ch]  [ch]A7sus4[/ch]

[Verse 1]
[ch]Em7[/ch]            [ch]G[/ch]
Sunday is gonna be the one
           [ch]Dsus4[/ch]              [ch]A7sus4[/ch]
That they're gonna bring it home to you
e|-----0-----|
B|---3---3---|
G|-----------|`

// ---- text extraction ----

func TestSearchTextExtraction(t *testing.T) {
	lyr := strings.Split(songLyrics(wonderwall, "ug"), "\n")
	if lyr[0] != "" || lyr[1] != "" || lyr[3] != "" || lyr[5] != "Sunday is gonna be the one" ||
		lyr[7] != "That they're gonna bring it home to you" {
		t.Fatalf("lyrics: %q", lyr)
	}
	if len(lyr) > 8 && strings.TrimSpace(strings.Join(lyr[8:], "")) != "" {
		t.Fatalf("tab staff indexed as lyrics: %q", lyr[8:])
	}
	if got := songChords(wonderwall, "ug"); got != "em7 g dsus4 a7sus4 em7 g dsus4 a7sus4" {
		t.Fatalf("chords: %q", got)
	}
	// Plain text: chord lines are spotted, lyrics kept, line numbers the same.
	plain := "Verse\nG    D/F#   Em\nHello darkness my old friend\n\nCM7 F#m Bb"
	if got := songChords(plain, "text"); got != "g dslashfsharp em cmaj7 fsharpm bb" {
		t.Fatalf("plain chords: %q", got)
	}
	if got := strings.Split(songLyrics(plain, "text"), "\n"); got[2] != "Hello darkness my old friend" || got[1] != "" {
		t.Fatalf("plain lyrics: %q", got)
	}
	// Chords inline with the words leave the words.
	if got := songLyrics("[ch]Am[/ch]Hello [ch]G[/ch]there friend", "ug"); got != "Hello there friend" {
		t.Fatalf("inline: %q", got)
	}
	// Control characters (the highlight markers) never reach the index.
	if got := songLyrics("a\x01b\x02c words", "ug"); strings.ContainsAny(got, "\x01\x02") {
		t.Fatalf("markers kept: %q", got)
	}
	for in, want := range map[string]string{"F#m": "fsharpm", "G/B": "gslashb", "CM7": "cmaj7", "Cmaj7": "cmaj7", "Bb": "bb", "C♯m": "csharpm", "Cadd9": "cadd9"} {
		if got := chordToken(in); got != want {
			t.Errorf("chordToken(%q) = %q, want %q", in, got, want)
		}
	}
}

// ---- parsing ----

func TestSearchParse(t *testing.T) {
	q := parseSearch(`hey "let it be" artist:beatles -live type:bass key:Am in:band is:fav lyrics:"na na" chords:"G D Em C" foo:bar`)
	if len(q.Types) != 2 || q.Key != "Am" || q.In != "band" || !q.Fav {
		t.Fatalf("filters: %+v", q)
	}
	want := []searchTerm{
		{Text: "hey"}, {Text: "let it be", Phrase: true}, {Text: "beatles", Field: "artist"}, {Text: "live", Neg: true},
		{Text: "na na", Field: "lyrics", Phrase: true}, {Text: "G D Em C", Field: "chords", Phrase: true}, {Text: "foo:bar"},
	}
	if fmt.Sprint(q.Terms) != fmt.Sprint(want) {
		t.Fatalf("terms:\n got %+v\nwant %+v", q.Terms, want)
	}
	expr := q.ftsExpr(false)
	for _, part := range []string{`{title artist lyrics} : "hey"*`, `{title artist lyrics} : "let it be"`, `artist : "beatles"*`,
		`lyrics : "na na"`, `chords : "g d em c"`, `NOT (({title artist lyrics} : "live"*))`} {
		if !strings.Contains(expr, part) {
			t.Errorf("expr lacks %s:\n%s", part, expr)
		}
	}
	// A meta (title/artist) query can't answer a lyrics: term.
	if q.ftsExpr(true) != "" {
		t.Fatalf("meta expr: %s", q.ftsExpr(true))
	}
	if e := parseSearch("wonder wall").ftsExpr(true); e != `({title artist} : "wonder"*) AND ({title artist} : "wall"*)` {
		t.Fatalf("meta: %s", e)
	}
	// Chord names also search the chords; a lone progression is a phrase.
	if e := parseSearch("Cadd9").ftsExpr(false); !strings.Contains(e, `chords : "cadd9"`) {
		t.Fatalf("chord term: %s", e)
	}
	if p := parseSearch("G D Em C").progression(); len(p) != 4 {
		t.Fatalf("progression: %v", p)
	}
	if p := parseSearch("hello world").progression(); p != nil {
		t.Fatalf("not a progression: %v", p)
	}
	// Single letters aren't searched as prefixes (they'd match everything).
	if e := parseSearch("I").ftsExpr(false); strings.Contains(e, "*") {
		t.Fatalf("one-letter prefix: %s", e)
	}
	// Unclosed quote: the rest is the phrase.
	if q := parseSearch(`"hello wor`); len(q.Terms) != 1 || !q.Terms[0].Phrase || q.Terms[0].Text != "hello wor" {
		t.Fatalf("unclosed: %+v", q.Terms)
	}
	// Only punctuation: nothing to search.
	if q := parseSearch(`*** ( ) " - :`); len(q.Terms) != 0 || q.ftsExpr(false) != "" {
		t.Fatalf("punctuation: %+v", q.Terms)
	}
	// Quotes inside a word are escaped for FTS5.
	if e := parseSearch(`don"t`).ftsExpr(false); !strings.Contains(e, `"don""t"`) {
		t.Fatalf("escaping: %s", e)
	}
	// Unknown type matches nothing rather than everything.
	if q := parseSearch("type:banjo"); len(q.Types) == 0 {
		t.Fatal("unknown type ignored")
	}
}

func TestSearchGarbageInput(t *testing.T) {
	s := newSearchStore(t)
	u := mkUser(t, s, "alice")
	mkSong(t, s, u, "Wonderwall", "Oasis", wonderwall)
	for _, q := range []string{
		``, ` `, `"`, `""`, `"""`, `*`, `**`, `^`, `NEAR(a b)`, `AND`, `OR NOT`, `a AND OR b`, `(((`, `)))`, `-`, `--x`,
		`title:`, `title:"`, `chords:`, `chords:"x y`, `{title}:x`, `col:"x`, `'; DROP TABLE songs; --`, `%_\`, `🎸🎸`,
		`wonder*wall`, `"wonder" NOT wall`, `type:`, `key:`, `in:`, `-wonderwall`, `\x00`, strings.Repeat("a ", 400),
		strings.Repeat("é", 1000), `title:"" artist:""`, `chords:"G G G G G G G G G G G G G G G G G G G G G G G G"`,
	} {
		if _, err := s.Search(u, SearchOptions{Q: q}); err != nil {
			t.Errorf("%q: %v", q, err)
		}
	}
	// Through HTTP too: never a 500.
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	for _, q := range []string{`"`, `NEAR(`, `*`, `chords:"`, `type:bass`} {
		var res SearchResult
		alice.mustDo(200, "GET", "/api/search?q="+url.QueryEscape(q), nil, &res)
	}
}

// ---- migration and keeping the index in step ----

func TestSearchMigration11To12(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:11] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 11")
	db.Exec(`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z')`)
	if _, err := db.Exec(`INSERT INTO songs (id, owner_id, title, artist, content, format, created_at, updated_at)
		VALUES (1, 1, 'Wonderwall', 'Oasis', ?, 'ug', 'x', 'x'), (2, 1, 'Plain', 'Nobody', 'G  D\nhello darkness', 'text', 'x', 'x')`, wonderwall); err != nil {
		t.Fatal(err)
	}
	db.Close()

	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var v int
	s.db.QueryRow("PRAGMA user_version").Scan(&v)
	if v < 12 || v != len(migrations) {
		t.Fatalf("version %d", v)
	}
	res := search(t, s, 1, "gonna bring")
	if len(res.Lyrics) != 1 || res.Lyrics[0].Open != 1 || res.Lyrics[0].Line == nil || *res.Lyrics[0].Line != 7 {
		t.Fatalf("backfilled lyrics: %+v", res.Lyrics)
	}
	if ids := allIDs(search(t, s, 1, "darkness")); ids[2] != "lyrics" {
		t.Fatalf("backfilled plain text: %v", ids)
	}
	checkIndex(t, s)

	// Index built by other text rules: rebuilt at the next start.
	s.db.Exec("UPDATE search_meta SET text_version = 0")
	s.db.Exec("INSERT INTO song_fts (song_fts) VALUES ('delete-all')")
	s.Close()
	s, err = OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.db.QueryRow("SELECT text_version FROM search_meta").Scan(&v)
	if v != searchTextVersion || len(search(t, s, 1, "gonna").Lyrics) != 1 {
		t.Fatalf("not rebuilt: version %d", v)
	}
}

func TestSearchIndexFollowsChanges(t *testing.T) {
	s := newSearchStore(t)
	alice := mkUser(t, s, "alice")
	bob := mkUser(t, s, "bob")
	id := mkSong(t, s, alice, "Wonderwall", "Oasis", wonderwall)
	if ids := allIDs(search(t, s, alice, "gonna")); ids[id] != "lyrics" {
		t.Fatalf("created: %v", ids)
	}
	// Edit the text: the old words go, the new ones come.
	text := "[Verse]\n[ch]C[/ch]\nzebras in the moonlight"
	title := "Moon Song"
	if err := s.PatchSong(alice, id, SongPatch{Content: &text, Title: &title}); err != nil {
		t.Fatal(err)
	}
	if ids := allIDs(search(t, s, alice, "gonna")); len(ids) != 0 {
		t.Fatalf("old lyrics still found: %v", ids)
	}
	if ids := allIDs(search(t, s, alice, "zebras")); ids[id] != "lyrics" {
		t.Fatalf("new lyrics: %v", ids)
	}
	if ids := allIDs(search(t, s, alice, "moon song")); ids[id] != "songs" {
		t.Fatalf("new title: %v", ids)
	}
	if ids := allIDs(search(t, s, alice, "wonderwall")); len(ids) != 0 {
		t.Fatalf("old title: %v", ids)
	}
	// Settings-only changes don't touch the index (and don't break it).
	fav := true
	if err := s.PatchSong(alice, id, SongPatch{Favorite: &fav}); err != nil {
		t.Fatal(err)
	}
	s.db.Exec("UPDATE songs SET bpm = 120 WHERE id = ?", id)

	// Import (the bookmarklet's and the artist batch's path), then re-import.
	ug := int64(777)
	imp, _, err := s.UpsertSong(alice, Song{UGID: &ug, Title: "Imported", Artist: "Band", Type: "Chords", Content: "[ch]Cadd9[/ch]\nfirst words here", Format: "ug"})
	if err != nil {
		t.Fatal(err)
	}
	if ids := allIDs(search(t, s, alice, "first words")); ids[imp] != "lyrics" {
		t.Fatalf("import: %v", ids)
	}
	if _, upd, err := s.UpsertSong(alice, Song{UGID: &ug, Title: "Imported", Artist: "Band", Type: "Chords", Content: "[ch]Cadd9[/ch]\nsecond words here", Format: "ug"}); err != nil || !upd {
		t.Fatal(err)
	}
	if ids := allIDs(search(t, s, alice, "first words")); len(ids) != 0 {
		t.Fatalf("re-import kept old text: %v", ids)
	}
	if ids := allIDs(search(t, s, alice, "second")); ids[imp] != "lyrics" {
		t.Fatalf("re-import: %v", ids)
	}

	// Library export → import into Bob's account.
	m, files, err := s.ExportLibrary(alice)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ImportLibrary(bob, m, files); err != nil {
		t.Fatal(err)
	}
	ids := allIDs(search(t, s, bob, "zebras"))
	if len(ids) != 1 || ids[id] != "" {
		t.Fatalf("library import: %v", ids)
	}

	// Delete; then delete a whole account (cascade).
	if err := s.DeleteSong(alice, id); err != nil {
		t.Fatal(err)
	}
	if ids := allIDs(search(t, s, alice, "zebras")); len(ids) != 0 {
		t.Fatalf("deleted song found: %v", ids)
	}
	if err := s.DeleteUser(bob); err != nil {
		t.Fatal(err)
	}
	var n int
	s.db.QueryRow("SELECT COUNT(*) FROM song_fts WHERE song_fts MATCH 'zebras'").Scan(&n)
	if n != 0 {
		t.Fatalf("index keeps %d rows of a deleted account", n)
	}
	checkIndex(t, s)
}

func TestSearchAfterRestore(t *testing.T) {
	e, b := newBackupEnv(t, nil)
	alice, _ := e.adminAndUser()
	var song struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "Restored", "content": "[ch]G[/ch]\nbefore the backup words"}, &song)
	var snap BackupInfo
	alice.mustDo(201, "POST", "/api/backups", nil, &snap)
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", song.ID), map[string]any{"content": "[ch]G[/ch]\nafter the backup words"}, nil)
	var res SearchResult
	alice.mustDo(200, "GET", "/api/search?q=after", nil, &res)
	if len(res.Lyrics) != 1 {
		t.Fatalf("before restore: %+v", res)
	}
	alice.mustDo(200, "POST", "/api/backups/"+snap.Name+"/restore", map[string]string{"confirm": snap.Name}, nil)
	alice.mustDo(200, "GET", "/api/search?q=after", nil, &res)
	if len(res.Lyrics) != 0 {
		t.Fatalf("restored database still finds the newer text: %+v", res.Lyrics)
	}
	alice.mustDo(200, "GET", "/api/search?q=before+the+backup", nil, &res)
	if len(res.Lyrics) != 1 || res.Lyrics[0].Open != song.ID {
		t.Fatalf("restored text not found: %+v", res)
	}
	checkIndex(t, b.store)
}

// ---- who sees what ----

func TestSearchAccess(t *testing.T) {
	s := newSearchStore(t)
	alice := mkUser(t, s, "alice")
	bob := mkUser(t, s, "bob")
	carol := mkUser(t, s, "carol")
	dave := mkUser(t, s, "dave")

	mine := mkSong(t, s, alice, "Alpha Song", "Zed", "[ch]G[/ch]\nquokka quokka")
	private := mkSong(t, s, bob, "Bob Private", "Zed", "[ch]G[/ch]\nquokka secret")
	direct := mkSong(t, s, bob, "Bob Shared", "Yan", "[ch]G[/ch]\nquokka shared")
	carols := mkSong(t, s, carol, "Carol Lib", "Zed", "[ch]G[/ch]\nquokka band")
	daves := mkSong(t, s, dave, "Dave Group Song", "Xi", "[ch]G[/ch]\nquokka grouped")

	ids := allIDs(search(t, s, alice, "quokka"))
	if len(ids) != 1 || ids[mine] == "" {
		t.Fatalf("only my own: %v", ids)
	}
	// Direct share.
	if err := s.SetShare(kindSong, bob, direct, alice, "view"); err != nil {
		t.Fatal(err)
	}
	// A band: Carol shares her library, Dave shares one song with it.
	name := "The Hounds"
	gid, err := s.CreateGroup(carol, GroupInput{Name: &name})
	if err != nil {
		t.Fatal(err)
	}
	for _, u := range []int64{alice, dave} {
		if err := s.AddGroupMember(carol, gid, u); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.SetShareLibrary(carol, gid, true); err != nil {
		t.Fatal(err)
	}
	if err := s.SetGroupShare(kindSong, dave, daves, gid, "view"); err != nil {
		t.Fatal(err)
	}
	res := search(t, s, alice, "quokka")
	ids = allIDs(res)
	if len(ids) != 4 || ids[private] != "" || ids[direct] == "" || ids[carols] == "" || ids[daves] == "" {
		t.Fatalf("with shares: %v", ids)
	}
	for _, g := range res.Lyrics {
		for _, v := range g.Versions {
			if v.ID == carols && (len(v.ViaGroups) != 1 || v.ViaGroups[0].Name != name) {
				t.Fatalf("via badge: %+v", v.ViaGroups)
			}
		}
	}
	// Scopes.
	if ids := allIDs(search(t, s, alice, "quokka in:mine")); len(ids) != 1 || ids[mine] == "" {
		t.Fatalf("in:mine %v", ids)
	}
	if ids := allIDs(search(t, s, alice, "quokka in:shared")); len(ids) != 1 || ids[direct] == "" {
		t.Fatalf("in:shared %v", ids)
	}
	if ids := allIDs(search(t, s, alice, "quokka in:band")); len(ids) != 2 || ids[carols] == "" || ids[daves] == "" {
		t.Fatalf("in:band %v", ids)
	}
	if r, _ := s.Search(alice, SearchOptions{Q: "quokka", Scope: "band"}); len(allIDs(r)) != 2 {
		t.Fatalf("scope=band %v", allIDs(r))
	}
	// Fuzzy suggestions don't leak either.
	if r := search(t, s, alice, "bob privat secrat"); len(allIDs(r)) != 0 {
		t.Fatalf("fuzzy leak: %v", allIDs(r))
	}
	if r := search(t, s, alice, "bob privte"); allIDs(r)[private] != "" {
		t.Fatalf("fuzzy leak: %v", allIDs(r))
	}

	// Artists: only ones with a song Alice can see; scoping to an artist
	// still applies the rules.
	var zed int64
	s.db.QueryRow("SELECT id FROM artists WHERE name = 'Zed'").Scan(&zed)
	r, err := s.Search(alice, SearchOptions{Q: "quokka", ArtistID: zed})
	if err != nil {
		t.Fatal(err)
	}
	if ids := allIDs(r); len(ids) != 2 || ids[mine] == "" || ids[carols] == "" || ids[private] != "" {
		t.Fatalf("artist scope: %v", ids)
	}
	if len(r.Setlists)+len(r.Artists)+len(r.Bands)+len(r.Notes) != 0 {
		t.Fatalf("artist scope returns other things: %+v", r)
	}
	mkSong(t, s, bob, "Hidden", "Secretartist", "x")
	if r := search(t, s, alice, "secretartist"); len(r.Artists) != 0 || len(allIDs(r)) != 0 {
		t.Fatalf("private artist leaked: %+v", r.Artists)
	}
	if r := search(t, s, alice, "yan"); len(r.Artists) != 1 || r.Artists[0].SongCount != 1 {
		t.Fatalf("shared artist: %+v", r.Artists)
	}

	// Bands: only the ones she's in.
	other := "Hounds Of Bob"
	if _, err := s.CreateGroup(bob, GroupInput{Name: &other}); err != nil {
		t.Fatal(err)
	}
	if r := search(t, s, alice, "hounds"); len(r.Bands) != 1 || r.Bands[0].ID != gid || r.Bands[0].MemberCount != 3 {
		t.Fatalf("bands: %+v", r.Bands)
	}

	// Setlists: hers and shared ones, by name or by a song in them.
	bl, _ := s.CreateSetlist(bob, "Quokka Gig")
	if r := search(t, s, alice, "quokka gig"); len(r.Setlists) != 0 {
		t.Fatalf("bob's setlist leaked: %+v", r.Setlists)
	}
	if err := s.SetShare(kindSetlist, bob, bl, alice, "view"); err != nil {
		t.Fatal(err)
	}
	if r := search(t, s, alice, "quokka gig"); len(r.Setlists) != 1 {
		t.Fatalf("shared setlist: %+v", r.Setlists)
	}
	al, _ := s.CreateSetlist(alice, "Friday")
	if err := s.UpdateSetlist(alice, al, nil, []int64{mine}); err != nil {
		t.Fatal(err)
	}
	r = search(t, s, alice, "alpha song")
	if len(r.Setlists) != 1 || r.Setlists[0].ID != al || r.Setlists[0].Contains != "Alpha Song" {
		t.Fatalf("setlist by song: %+v", r.Setlists)
	}

	// Notes: only her own, even on a song others have notes on.
	note := "remember the capybara bridge"
	if err := s.PatchSong(bob, direct, SongPatch{Notes: &note}); err != nil {
		t.Fatal(err)
	}
	if r := search(t, s, alice, "capybara"); len(r.Notes) != 0 {
		t.Fatalf("bob's notes leaked: %+v", r.Notes)
	}
	mynote := "Watch the capybara bridge"
	if err := s.PatchSong(alice, direct, SongPatch{Notes: &mynote}); err != nil {
		t.Fatal(err)
	}
	r = search(t, s, alice, "capybara")
	if len(r.Notes) != 1 || r.Notes[0].SongID != direct || !strings.Contains(r.Notes[0].Snippet, markOpen+"capybara"+markClose) {
		t.Fatalf("my notes: %+v", r.Notes)
	}
	// Unshared: her notes on it stop showing too.
	if err := s.RemoveShare(kindSong, bob, direct, alice); err != nil {
		t.Fatal(err)
	}
	if r := search(t, s, alice, "capybara"); len(r.Notes) != 0 || allIDs(r)[direct] != "" {
		t.Fatalf("unshared song still found: %+v", r)
	}

	// Leaving the band takes its songs (and the band) out of her results.
	if err := s.RemoveGroupMember(alice, gid, alice); err != nil {
		t.Fatal(err)
	}
	r = search(t, s, alice, "quokka")
	if ids := allIDs(r); len(ids) != 1 || ids[mine] == "" {
		t.Fatalf("after leaving: %v", ids)
	}
	if r := search(t, s, alice, "hounds"); len(r.Bands) != 0 {
		t.Fatalf("band after leaving: %+v", r.Bands)
	}
}

// ---- ranking, sections, snippets ----

func TestSearchRankingAndSections(t *testing.T) {
	s := newSearchStore(t)
	u := mkUser(t, s, "alice")
	ww := mkSong(t, s, u, "Wonderwall", "Oasis", wonderwall)
	mkSong(t, s, u, "Wonderful Tonight", "Eric Clapton", "[ch]G[/ch]\nThe kettle's on the table")
	lyricOnly := mkSong(t, s, u, "Some Song", "Someone", "[ch]C[/ch]\nshe painted flowers on the wonderwall")
	tabID, _ := s.CreateSong(u, Song{Title: "Wonderwall", Artist: "Oasis", Type: "Tabs", Content: "e|--0--|", Format: "ug"})
	prog := mkSong(t, s, u, "Four Chords", "Axis", "[Verse]\n[ch]G[/ch] [ch]D[/ch] [ch]Em[/ch] [ch]C[/ch]\nall the songs\n[ch]G[/ch] [ch]D[/ch]")
	mkSong(t, s, u, "Not It", "Axis", "[ch]C[/ch] [ch]Em[/ch] [ch]D[/ch] [ch]G[/ch]\nother order")

	// Title beats lyrics; versions group; exact title first.
	r := search(t, s, u, "wonderwall")
	if len(r.Songs) != 1 || r.Songs[0].Title != "Wonderwall" || len(r.Songs[0].Versions) != 2 {
		t.Fatalf("songs: %+v", r.Songs)
	}
	if v := r.Songs[0].Versions; v[0].ID != ww || v[1].ID != tabID {
		t.Fatalf("version order: %+v", v)
	}
	if r.Songs[0].TitleHL != markOpen+"Wonderwall"+markClose {
		t.Fatalf("title marks: %q", r.Songs[0].TitleHL)
	}
	if len(r.Lyrics) != 1 || r.Lyrics[0].Open != lyricOnly || !strings.Contains(r.Lyrics[0].Snippet, markOpen+"wonderwall"+markClose) {
		t.Fatalf("lyrics: %+v", r.Lyrics)
	}
	// Prefix (type-ahead).
	r = search(t, s, u, "wonde")
	if len(r.Songs) != 2 {
		t.Fatalf("prefix: %+v", r.Songs)
	}
	// A favourite goes up among equals.
	r = search(t, s, u, "wonder")
	first := r.Songs[0].Title
	var other int64
	for _, g := range r.Songs {
		if g.Title != first {
			other = g.Open
		}
	}
	fav := true
	s.PatchSong(u, other, SongPatch{Favorite: &fav})
	if r = search(t, s, u, "wonder"); r.Songs[0].Open != other {
		t.Fatalf("favourite not boosted: %+v", r.Songs[0])
	}
	// Lyric phrase: the line the reader shows.
	r = search(t, s, u, `"bring it home"`)
	if len(r.Lyrics) != 1 || r.Lyrics[0].Open != ww || *r.Lyrics[0].Line != 7 ||
		r.Lyrics[0].Snippet != "That they're gonna "+markOpen+"bring it home"+markClose+" to you" {
		t.Fatalf("phrase: %+v", r.Lyrics)
	}
	// Chord progression, in order only.
	r = search(t, s, u, "G D Em C")
	if len(r.Chords) != 1 || r.Chords[0].Open != prog || *r.Chords[0].Line != 1 ||
		r.Chords[0].Snippet != markOpen+"G D Em C"+markClose+" G D" {
		t.Fatalf("progression: %+v", r.Chords)
	}
	if strings.ContainsRune(r.Chords[0].TitleHL, '\x01') {
		t.Fatalf("progression marks the title: %q", r.Chords[0].TitleHL)
	}
	// One chord name.
	if ids := allIDs(search(t, s, u, "Dsus4")); ids[ww] != "chords" {
		t.Fatalf("chord: %v", ids)
	}
	if ids := allIDs(search(t, s, u, "chords:a7sus4")); ids[ww] != "chords" {
		t.Fatalf("chords: field %v", ids)
	}
	// Fields and filters.
	if ids := allIDs(search(t, s, u, "artist:oasis")); len(ids) != 2 {
		t.Fatalf("artist: %v", ids)
	}
	if ids := allIDs(search(t, s, u, "wonderwall type:tab")); len(ids) != 1 || ids[tabID] == "" {
		t.Fatalf("type: %v", ids)
	}
	if ids := allIDs(search(t, s, u, "wonderwall -oasis")); ids[ww] != "" || ids[lyricOnly] == "" {
		t.Fatalf("negation: %v", ids)
	}
	if ids := allIDs(search(t, s, u, "type:tab")); len(ids) != 1 {
		t.Fatalf("filter only: %v", ids)
	}
	// Diacritics fold both ways.
	be := mkSong(t, s, u, "Halo", "Beyoncé", "[ch]A[/ch]\nRemember those walls we painted")
	if ids := allIDs(search(t, s, u, "beyonce")); ids[be] == "" {
		t.Fatalf("diacritics: %v", ids)
	}
}

func TestSearchFuzzy(t *testing.T) {
	s := newSearchStore(t)
	u := mkUser(t, s, "alice")
	ww := mkSong(t, s, u, "Wonderwall", "Oasis", wonderwall)
	creep := mkSong(t, s, u, "Creep", "Radiohead", "[ch]G[/ch]\nthe lamps are out again")
	for q, want := range map[string]int64{"wondervall": ww, "wonderwal oasis": ww, "radiohed": creep, "raidohead creep": creep, "wnderwall": ww} {
		r := search(t, s, u, q)
		ids := allIDs(r)
		if q == "wonderwal oasis" {
			// "wonderwal" is a prefix of Wonderwall: found as typed.
			if ids[want] == "" || r.Fuzzy {
				t.Errorf("%q: %+v", q, r)
			}
			continue
		}
		if !r.Fuzzy || ids[want] == "" || r.Suggestion == "" {
			t.Errorf("%q: fuzzy=%v suggestion=%q ids=%v", q, r.Fuzzy, r.Suggestion, ids)
		}
	}
	if r := search(t, s, u, "radiohed"); r.Suggestion != "radiohead" {
		t.Errorf("suggestion: %q", r.Suggestion)
	}
	// Way off: nothing, rather than noise.
	if r := search(t, s, u, "xylophone"); len(allIDs(r)) != 0 {
		t.Errorf("noise: %v", allIDs(r))
	}
}

func TestSearchHTTP(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	alice.mustDo(201, "POST", "/api/songs/new", map[string]any{"title": "Hello", "content": "[ch]G[/ch]\nhello from the test suite"}, nil)
	var res SearchResult
	bob.mustDo(200, "GET", "/api/search?q=hello", nil, &res)
	if len(allIDs(res)) != 0 {
		t.Fatalf("bob sees alice's song: %+v", res)
	}
	alice.mustDo(200, "GET", "/api/search?q=test+suite&limit=3", nil, &res)
	if len(res.Lyrics) != 1 || res.Lyrics[0].Versions[0].Access != "owner" {
		t.Fatalf("alice: %+v", res)
	}
	// No list is ever null, whatever matched.
	for _, q := range []string{"G D Em C", "test suite", "zzzz", "", "type:bass"} {
		var raw map[string]any
		alice.mustDo(200, "GET", "/api/search?q="+url.QueryEscape(q), nil, &raw)
		for _, k := range []string{"songs", "lyrics", "chords", "setlists", "artists", "bands", "notes"} {
			if _, ok := raw[k].([]any); !ok {
				t.Fatalf("%q: %s is %v", q, k, raw[k])
			}
		}
	}
	anon := e.client()
	if code := anon.do("GET", "/api/search?q=hello", nil, nil); code != 401 {
		t.Fatalf("anonymous: %d", code)
	}
}

// ---- 20k songs ----

// seedSearchCorpus fills a store with n songs over 40 users. The first user
// owns n/20 songs, is in a band with three others who share their
// libraries, and has a few songs shared with them; the rest is private.
func seedSearchCorpus(t testing.TB, s *Store, n int) int64 {
	rng := rand.New(rand.NewSource(1))
	var users []int64
	for i := range 40 {
		users = append(users, mkUser(t, s, fmt.Sprintf("u%02d", i)))
	}
	name := "Benchers"
	gid, _ := s.CreateGroup(users[0], GroupInput{Name: &name})
	for _, m := range users[1:4] {
		s.AddGroupMember(users[0], gid, m)
		s.SetShareLibrary(m, gid, true)
	}
	// A Zipf-ish vocabulary, so common words are really common.
	vocab := strings.Fields(`love you me the and a to in my heart baby night time girl world go down way know
		feel light day dream fire rain road home gone tonight away never again always ever little stars sky
		dance river morning wonder wall blue moon sun soul free run wild sweet hold hand eyes kiss cry tears
		golden shadow summer winter highway thunder angel devil money train lonely broken tomorrow yesterday`)
	for i := range 3000 {
		vocab = append(vocab, fmt.Sprintf("w%dx%s", i, string(rune('a'+i%26))))
	}
	zipf := rand.NewZipf(rng, 1.1, 2, uint64(len(vocab)-1))
	chords := []string{"G", "D", "Em", "C", "Am", "F", "A", "E", "Bm", "Dsus4", "Cadd9", "F#m", "G/B", "A7"}
	artists := make([]string, 1500)
	for i := range artists {
		artists[i] = fmt.Sprintf("%s %s", strings.Title(vocab[rng.Intn(80)]), strings.Title(vocab[80+rng.Intn(2000)]))
	}
	tx, err := s.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	stmt, err := tx.Prepare(`INSERT INTO songs (owner_id, title, artist, type, content, format, created_at, updated_at) VALUES (?,?,?,?,?,'ug',?,?)`)
	if err != nil {
		t.Fatal(err)
	}
	types := []string{"Chords", "Chords", "Tabs", "Bass Tabs", "Ukulele Chords"}
	ts := now()
	for i := range n {
		owner := users[1+rng.Intn(len(users)-1)]
		if i%20 == 0 {
			owner = users[0]
		}
		var b strings.Builder
		for sec := range 4 {
			fmt.Fprintf(&b, "[%s]\n", []string{"Verse 1", "Chorus", "Verse 2", "Bridge"}[sec])
			for range 5 {
				for range 4 {
					fmt.Fprintf(&b, "[ch]%s[/ch]    ", chords[rng.Intn(len(chords))])
				}
				b.WriteString("\n")
				for w := range 7 + rng.Intn(4) {
					if w > 0 {
						b.WriteByte(' ')
					}
					b.WriteString(vocab[zipf.Uint64()])
				}
				b.WriteString("\n")
			}
			if sec == 3 {
				b.WriteString("e|-----0---2---3---|\nB|---1-----3-------|\nG|-0---------------|\n")
			}
		}
		title := strings.Title(vocab[zipf.Uint64()] + " " + vocab[zipf.Uint64()])
		if _, err := stmt.Exec(owner, title, artists[rng.Intn(len(artists))], types[rng.Intn(len(types))], b.String(), ts, ts); err != nil {
			t.Fatal(err)
		}
	}
	stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	// A few direct shares to user 0.
	rows, _ := s.db.Query("SELECT id, owner_id FROM songs WHERE owner_id NOT IN (?,?,?,?) LIMIT 50", users[0], users[1], users[2], users[3])
	type pair struct{ id, owner int64 }
	var ps []pair
	for rows.Next() {
		var p pair
		rows.Scan(&p.id, &p.owner)
		ps = append(ps, p)
	}
	rows.Close()
	for _, p := range ps {
		s.SetShare(kindSong, p.owner, p.id, users[0], "view")
	}
	// Bulk inserts leave many small index segments; FTS5 merges them as it
	// goes in real use (and the migration builds the index in one go).
	if _, err := s.db.Exec("INSERT INTO song_fts (song_fts) VALUES ('optimize')"); err != nil {
		t.Fatal(err)
	}
	return users[0]
}

var benchQueries = []string{"love", "wonder wall", "lo", `"heart baby"`, "G D Em C", "Cadd9", "radiohed", "hihgway", "w123xt", "golden type:bass", "night in:band"}

func BenchmarkSearch20k(b *testing.B) {
	s := newSearchStore(b)
	start := time.Now()
	u := seedSearchCorpus(b, s, 20000)
	b.Logf("seeded 20k songs in %v", time.Since(start).Round(time.Millisecond))
	for _, q := range benchQueries {
		b.Run(q, func(b *testing.B) {
			for b.Loop() {
				if _, err := s.Search(u, SearchOptions{Q: q}); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

// TestSearchSpeed20k reports timings on 20k songs (go test -run Speed20k -v).
// Skipped in -short runs; it takes a few seconds to seed.
func TestSearchSpeed20k(t *testing.T) {
	if testing.Short() {
		t.Skip("slow")
	}
	s := newSearchStore(t)
	u := seedSearchCorpus(t, s, 20000)
	for _, q := range benchQueries {
		var times []time.Duration
		var res SearchResult
		for range 7 {
			start := time.Now()
			r, err := s.Search(u, SearchOptions{Q: q})
			if err != nil {
				t.Fatal(err)
			}
			times = append(times, time.Since(start))
			res = r
		}
		sort.Slice(times, func(a, b int) bool { return times[a] < times[b] })
		t.Logf("%-20q median %6.2fms  max %6.2fms  (songs %d, lyrics %d, chords %d, fuzzy %v)", q,
			float64(times[3].Microseconds())/1000, float64(times[6].Microseconds())/1000, len(res.Songs), len(res.Lyrics), len(res.Chords), res.Fuzzy)
	}
}
