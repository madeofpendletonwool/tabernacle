package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestMigration21To22(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	for i, m := range migrations[:21] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
		if f := migrationsGo[i]; f != nil {
			tx, _ := db.Begin()
			if err := f(tx); err != nil {
				t.Fatal(err)
			}
			tx.Commit()
		}
	}
	for _, q := range []string{
		"PRAGMA user_version = 21",
		`INSERT INTO users (id, username, created_at) VALUES (1, 'old', 'x'), (2, 'viewer', 'x'), (3, 'editor', 'x'), (4, 'bandmate', 'x')`,
		`INSERT INTO groups (id, name, created_at, updated_at) VALUES (7, 'Band', 'x', 'x')`,
		`INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (7, 1, 'owner', 'x'), (7, 4, 'member', 'x')`,
		`INSERT INTO songs (id, owner_id, title, artist, content, draft, created_at, updated_at) VALUES (5, 1, 'Idea', '', '', 1, 'x', 'x')`,
		`INSERT INTO song_drafts (song_id, structure, rev, created_at, updated_at, updated_by) VALUES (5, '{"v":2,"sections":[]}', 3, 'x', 'x', 1)`,
		`INSERT INTO draft_revisions (song_id, rev, snapshot, reason, saved_at, saved_by) VALUES (5, 1, '{"title":"First","structure":{"v":2,"sections":[]}}', 'created', '2026-01-01T00:00:00Z', 1), (5, 2, '{"title":"Second","structure":{"v":1,"sections":[]}}', 'auto', '2026-01-02T00:00:00Z', NULL)`,
		`INSERT INTO song_shares (song_id, user_id, permission, created_at) VALUES (5, 2, 'view', 'then'), (5, 3, 'edit', 'then')`,
		`INSERT INTO song_group_shares (song_id, group_id, permission, created_at) VALUES (5, 7, 'view', 'then')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	objects := func(db *sql.DB, table string) []string {
		rows, err := db.Query("SELECT type || ' ' || name || ' ' || CASE type WHEN 'table' THEN '' ELSE COALESCE(sql, '') END FROM sqlite_master WHERE tbl_name = ? ORDER BY 1", table)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var out []string
		for rows.Next() {
			var x string
			rows.Scan(&x)
			out = append(out, x)
		}
		return out
	}
	before := append(objects(db, "song_shares"), objects(db, "song_group_shares")...)
	db.Close()
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Indexes and triggers as they were.
	if after := append(objects(s.db, "song_shares"), objects(s.db, "song_group_shares")...); !slices.Equal(before, after) || len(after) < 12 {
		t.Fatalf("before:\n%s\nafter:\n%s", strings.Join(before, "\n"), strings.Join(after, "\n"))
	}
	// Nobody's access is wider (or narrower) than it was.
	for u, want := range map[int64]string{1: AccessOwner, 2: AccessView, 3: AccessEdit, 4: AccessView} {
		if got, err := s.collabAccess(u, 5); err != nil || got != want {
			t.Errorf("user %d: %q %v, want %q", u, got, err, want)
		}
		// What was there already isn't news.
		if n, err := s.draftNews(u, ""); err != nil || len(n) != 0 {
			t.Errorf("user %d: news %v %v", u, n, err)
		}
	}
	var at string
	s.db.QueryRow("SELECT created_at FROM song_shares WHERE user_id = 2").Scan(&at)
	if at != "then" {
		t.Fatal("share dates lost")
	}
	revs, err := s.DraftRevisions(1, 5)
	if err != nil || len(revs) != 3 || revs[2].Title != "First" || len(revs[2].Authors) != 1 || len(revs[1].Authors) != 0 {
		t.Fatalf("history: %+v %v", revs, err)
	}
	if _, err := s.db.Exec("INSERT INTO song_shares VALUES (5, 4, 'admin', 'x')"); err == nil {
		t.Fatal("any permission goes")
	}
}

func (c *client) addPart(want int, draft int64, uid string, data []byte, ask *int64) {
	c.env.t.Helper()
	m := takeMeta(uid, data)
	m["part"] = map[string]any{"note": "bit of low end", "ask": ask, "track": json.RawMessage(`{"id":"t1","name":"","kind":"bass","vol":1,"pan":0,"regions":[` + regionJSON("r1", uid) + `]}`)}
	var u TakeUpload
	if code := c.do("POST", fmt.Sprintf("/api/drafts/%d/takes", draft), m, &u); code != want {
		c.env.t.Fatalf("suggest a part: %d, want %d", code, want)
	}
	if want != 200 {
		return
	}
	if code, out := c.putChunk(u.ID, 0, data); code != 200 {
		c.env.t.Fatalf("part's audio: %d %v", code, out)
	}
}

func (c *client) collab(draft int64) DraftCollab {
	c.env.t.Helper()
	var d DraftCollab
	c.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d/collab", draft), nil, &d)
	return d
}

var commentSeq int

func fresh(c *DraftCollab) *DraftCollab { *c = DraftCollab{}; return c }

func (c *client) comment(want int, draft int64, p map[string]any) DraftCollab {
	c.env.t.Helper()
	commentSeq++
	p["uid"] = fmt.Sprintf("comment%05d", commentSeq)
	var d DraftCollab
	if want == 200 {
		c.mustDo(200, "POST", fmt.Sprintf("/api/drafts/%d/comments", draft), p, &d)
	} else {
		c.mustDo(want, "POST", fmt.Sprintf("/api/drafts/%d/comments", draft), p, nil)
	}
	return d
}

// Every route, for everyone.
func TestCollabPermissions(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	owner, _ := e.adminAndUser()
	add := func(name string) (*client, int64) { return e.addUser(owner, name) }
	editor, editorID := add("editor")
	suggester, suggesterID := add("suggester")
	viewer, viewerID := add("viewer")
	friend, friendID := add("friend")
	exmate, exID := add("exmate")
	bandmate, bandID := add("bandmate")
	setlister, setID := add("setlister")
	stranger, _ := add("stranger")
	anon := e.client()

	d := owner.newDraft("Shared idea")
	share := func(u int64, p string) {
		owner.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, u), map[string]string{"permission": p}, nil)
	}
	share(editorID, "edit")
	share(suggesterID, "suggest")
	share(viewerID, "view")
	share(exID, "suggest")
	gid := owner.newGroup("Band")
	if _, err := e.store.db.Exec("INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, 'member', 'x')", gid, bandID); err != nil {
		t.Fatal(err)
	}
	owner.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/groups/%d", d.ID, gid), map[string]string{"permission": "suggest"}, nil)
	// A friend sees the library (finished songs only); a setlist shows its songs.
	sl := owner.newSetlist("Gig", d.ID)
	owner.mustDo(200, "PUT", fmt.Sprintf("/api/setlists/%d/shares/%d", sl, setID), map[string]string{"permission": "edit"}, nil)
	owner.prefs(map[string]any{"share_library": true})
	a, b := min(e.userID("alice"), friendID), max(e.userID("alice"), friendID)
	if _, err := e.store.db.Exec("INSERT INTO friendships (user_a, user_b, requested_by, status, created_at) VALUES (?,?,?, 'accepted', 'x')", a, b, a); err != nil {
		t.Fatal(err)
	}
	// Only songs written here; setlists have no such level; no made-up levels.
	plain := owner.newSong("Plain")
	owner.mustDo(400, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", plain, viewerID), map[string]string{"permission": "suggest"}, nil)
	owner.mustDo(400, "PUT", fmt.Sprintf("/api/songs/%d/groups/%d", plain, gid), map[string]string{"permission": "suggest"}, nil)
	owner.mustDo(400, "PUT", fmt.Sprintf("/api/setlists/%d/shares/%d", sl, viewerID), map[string]string{"permission": "suggest"}, nil)
	owner.mustDo(400, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, viewerID), map[string]string{"permission": "admin"}, nil)

	// Something of everything.
	flac := fakeFlac(2, 1, 300)
	owner.addTake(d.ID, "spare0001", flac)
	owner.addTake(d.ID, "used00001", fakeFlac(2, 2, 300))
	owner.saveStructure(200, d.ID, trackStructure(regionJSON("r1", "used00001")))
	root := owner.comment(200, d.ID, map[string]any{"body": "Slower here?", "pin": map[string]any{"item": "a", "bar": 1, "to": 2, "where": "Verse, bars 2–3"}}).Comments[0]
	owner.mustDo(200, "POST", fmt.Sprintf("/api/drafts/%d/revisions", d.ID), map[string]string{"name": "First go"}, nil)
	exmate.addPart(200, d.ID, "expart001", fakeFlac(2, 3, 300), nil)
	exmate.comment(200, d.ID, map[string]any{"body": "On my way out"})
	owner.mustDo(204, "DELETE", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, exID), nil, nil)
	var full Draft
	owner.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &full)
	takeID := map[string]int64{}
	for _, k := range full.Takes {
		takeID[k.UID] = k.ID
	}
	if takeID["expart001"] != 0 || len(full.Takes) != 2 {
		t.Fatalf("a suggested part is on the draft's own list: %+v", full.Takes)
	}
	exPart := owner.collab(d.ID).Parts[0]
	revID := func() int64 {
		var revs []DraftRevision
		owner.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d/revisions", d.ID), nil, &revs)
		return revs[1].ID
	}()

	// see: what's shared. talk: comment, suggest. edit: the song. 0 = nothing at all.
	const none, song, see, talk, edit, own = 0, 1, 2, 3, 4, 5
	for _, x := range []struct {
		name  string
		c     *client
		level int
		deny  int // when there's nothing to see
	}{
		{"owner", owner, own, 0}, {"editor", editor, edit, 0}, {"suggester", suggester, talk, 0}, {"band member", bandmate, talk, 0},
		{"viewer", viewer, see, 0}, {"setlist editor", setlister, song, 404}, {"friend", friend, none, 404},
		{"ex-member", exmate, none, 404}, {"stranger", stranger, none, 404}, {"signed out", anon, none, 401},
	} {
		want := func(need, ok int) int {
			switch {
			case x.level >= need:
				return ok
			case x.level >= see || (x.level == song && need != see):
				return 403
			}
			return x.deny
		}
		try := func(want int, method, path string, body any) {
			t.Helper()
			if got := x.c.do(method, path, body, nil); got != want {
				t.Errorf("%s: %s %s: %d, want %d", x.name, method, path, got, want)
			}
		}
		// Things around the draft are 404 for someone who only sees the song.
		around := func(need, ok int) int {
			if x.level == song {
				return 404
			}
			return want(need, ok)
		}
		base := fmt.Sprintf("/api/drafts/%d", d.ID)
		songCode := want(see, 200)
		if x.level == song {
			songCode = 200
		}
		try(songCode, "GET", base, nil)
		try(songCode, "GET", fmt.Sprintf("/api/takes/%d/audio", takeID["used00001"]), nil)
		try(around(see, 200), "GET", fmt.Sprintf("/api/takes/%d/audio", takeID["spare0001"]), nil)
		try(around(see, 200), "GET", fmt.Sprintf("/api/takes/%d/peaks", exPart.Take.ID), nil)
		for _, p := range []string{"/collab", "/live", "/revisions", fmt.Sprintf("/revisions/%d", revID)} {
			try(around(see, 200), "GET", base+p, nil)
		}
		try(around(see, 204), "POST", base+"/seen", map[string]int{"n": 0, "rev": 0})
		// Talk.
		commentSeq++
		try(around(talk, 200), "POST", base+"/comments", map[string]any{"uid": fmt.Sprintf("comment%05d", commentSeq), "body": "hi from " + x.name})
		try(around(talk, 200), "PATCH", fmt.Sprintf("/api/draft-comments/%d", root.ID), map[string]any{"resolved": true})
		try(around(own, 200), "PATCH", fmt.Sprintf("/api/draft-comments/%d", root.ID), map[string]any{"body": "Slower here!"})
		try(around(own+1, 0), "DELETE", fmt.Sprintf("/api/draft-parts/%d", exPart.ID), nil)
		m := takeMeta("p"+strings.ReplaceAll(strings.ReplaceAll(x.name, " ", ""), "-", "")+"00000001", flac)
		m["uid"] = m["uid"].(string)[:9]
		m["part"] = map[string]any{"track": json.RawMessage(`{"id":"t1","name":"","kind":"bass","vol":1,"pan":0,"regions":[` + regionJSON("r1", m["uid"].(string)) + `]}`)}
		try(want(talk, 200), "POST", base+"/takes", m)
		// Change.
		m2 := takeMeta(m["uid"].(string)+"b", flac)
		try(want(edit, 200), "POST", base+"/takes", m2)
		try(want(edit, 409), "PUT", base, map[string]any{"base_rev": 1})
		try(want(edit, 200), "PATCH", fmt.Sprintf("/api/songs/%d", d.ID), map[string]any{"tuning_name": "Drop D"})
		try(want(edit, 404), "POST", base+"/takes/clip", map[string]any{"clip_id": 1, "uid": "fromclip1"})
		try(around(edit, 400), "POST", base+"/revisions", map[string]string{"name": ""})
		try(around(edit, 200), "PATCH", fmt.Sprintf("%s/revisions/%d", base, revID), map[string]string{"name": "First go"})
		try(want(edit, 404), "POST", base+"/revisions/999999/restore", nil)
		try(around(edit, 400), "PATCH", fmt.Sprintf("/api/draft-parts/%d", exPart.ID), map[string]string{"status": "nope"})
		try(want(own, 200), "POST", base+"/promote", map[string]bool{"draft": true})
		if x.level != own {
			try(want(own, 0), "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, friendID), map[string]string{"permission": "edit"})
			try(want(own, 0), "DELETE", fmt.Sprintf("/api/songs/%d", d.ID), nil)
		}
	}
	// Presence doesn't list people who've lost access.
	exmate.do("GET", fmt.Sprintf("/api/drafts/%d/live", d.ID), nil, nil)
	for _, p := range owner.collab(d.ID).Here {
		if p.ID == exID || p.ID == friendID {
			t.Errorf("%s is listed as here", p.Username)
		}
	}
	// A finished song is in the friend's sight: the song, nothing around it.
	owner.mustDo(200, "POST", fmt.Sprintf("/api/drafts/%d/promote", d.ID), nil, nil)
	var fd Draft
	friend.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &fd)
	if fd.Access != AccessView || len(fd.Takes) != 1 || fd.Takes[0].UID != "used00001" {
		t.Fatalf("friend: %s %+v", fd.Access, fd.Takes)
	}
	for _, p := range []string{"collab", "live", "revisions"} {
		friend.mustDo(404, "GET", fmt.Sprintf("/api/drafts/%d/%s", d.ID, p), nil, nil)
	}
	friend.mustDo(404, "GET", fmt.Sprintf("/api/takes/%d/audio", takeID["spare0001"]), nil, nil)
	// Nothing leaks: a public link, the feed, search.
	var link PublicLink
	owner.mustDo(200, "POST", fmt.Sprintf("/api/songs/%d/link", d.ID), nil, &link)
	_, _, body := anon.getRaw("/api/public/" + link.Token)
	_, _, feed := friend.getRaw("/api/feed")
	_, _, search := friend.getRaw("/api/search?q=Slower")
	for name, b := range map[string][]byte{"link": body, "feed": feed, "search": search} {
		for _, secret := range []string{"Slower here", "hi from", "First go", "low end"} {
			if strings.Contains(string(b), secret) {
				t.Errorf("%s shows %q", name, secret)
			}
		}
	}
	if !strings.Contains(string(body), "Shared idea") {
		t.Fatalf("public link: %s", body)
	}
}

func TestSuggestedParts(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	bobID := e.userID("bob")
	d := alice.newDraft("Night drive")
	alice.saveStructure(200, d.ID, trackStructure())
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, bobID), map[string]string{"permission": "suggest"}, nil)

	// A plain take from someone who may only suggest is refused; so is a
	// part that plays something else, and a mixdown.
	bob.mustDo(403, "POST", fmt.Sprintf("/api/drafts/%d/takes", d.ID), takeMeta("bobtake01", fakeFlac(2, 1, 300)), nil)
	bad := takeMeta("bobtake01", fakeFlac(2, 1, 300))
	bad["part"] = map[string]any{"track": json.RawMessage(`{"id":"t1","name":"","kind":"bass","vol":1,"pan":0,"regions":[` + regionJSON("r1", "someoneelse") + `]}`)}
	bob.mustDo(400, "POST", fmt.Sprintf("/api/drafts/%d/takes", d.ID), bad, nil)
	bad["part"] = map[string]any{"track": json.RawMessage(`{"id":"t1","name":"","kind":"bass","vol":1,"pan":0,"regions":[` + regionJSON("r1", "bobtake01") + `]}`)}
	bad["kind"] = "mix"
	bob.mustDo(400, "POST", fmt.Sprintf("/api/drafts/%d/takes", d.ID), bad, nil)

	// Alice asks bob; he answers it.
	ask := alice.comment(200, d.ID, map[string]any{"body": "Bass on the chorus?", "ask": "bass", "for": bobID}).Comments[0]
	alice.comment(400, d.ID, map[string]any{"body": "?", "ask": "kazoo"})
	alice.comment(400, d.ID, map[string]any{"body": "?", "ask": "bass", "for": 999})
	bob.addPart(200, d.ID, "bobpart01", fakeFlac(2, 2, 300), &ask.ID)
	c := alice.collab(d.ID)
	if len(c.Parts) != 1 || c.Parts[0].Status != "new" || c.Parts[0].By.ID != bobID || c.Parts[0].Take == nil || c.Parts[0].Ask == nil || c.Parts[0].Note != "bit of low end" {
		t.Fatalf("parts: %+v", c.Parts)
	}
	p := c.Parts[0]
	var u ClipUsage
	if u, _ = e.store.clipUsage(bobID); u.Bytes == 0 {
		t.Fatal("bob's part doesn't count toward his room")
	}
	// Waiting: it can't be deleted or purged from under the owner.
	alice.mustDo(400, "DELETE", fmt.Sprintf("/api/takes/%d", p.Take.ID), nil, nil)
	bob.mustDo(403, "PATCH", fmt.Sprintf("/api/draft-parts/%d", p.ID), map[string]string{"status": "added"}, nil)
	alice.mustDo(403, "DELETE", fmt.Sprintf("/api/draft-parts/%d", p.ID), nil, nil)

	// Declined, reconsidered, declined and purged.
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/draft-parts/%d", p.ID), map[string]string{"status": "declined", "reply": "Lovely, but a bit busy"}, &c)
	if c.Parts[0].Status != "declined" || c.Parts[0].Take.DeletedAt == "" {
		t.Fatalf("declined: %+v", c.Parts[0])
	}
	c = bob.collab(d.ID)
	if c.Parts[0].Reply != "Lovely, but a bit busy" || c.Parts[0].DecidedBy == nil || c.Parts[0].DecidedN <= c.SeenN {
		t.Fatalf("bob sees: %+v", c.Parts[0])
	}
	var nb Notebook
	bob.mustDo(200, "GET", "/api/drafts", nil, &nb)
	if len(nb.Shared) != 1 || nb.Shared[0].News == nil || nb.Shared[0].News.Answers != 1 || !nb.Shared[0].News.Fresh || nb.Shared[0].Access != AccessSuggest {
		t.Fatalf("bob's news: %+v", nb.Shared)
	}
	bob.mustDo(204, "POST", fmt.Sprintf("/api/drafts/%d/seen", d.ID), map[string]int64{"n": c.N, "rev": c.Rev}, nil)
	nb = Notebook{}
	bob.mustDo(200, "GET", "/api/drafts", nil, &nb)
	if nb.Shared[0].News != nil {
		t.Fatalf("still news: %+v", nb.Shared[0].News)
	}
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/draft-parts/%d", p.ID), map[string]string{"status": "new"}, fresh(&c))
	if c.Parts[0].Status != "new" || c.Parts[0].Take.DeletedAt != "" {
		t.Fatalf("back on the list: %+v", c.Parts[0])
	}
	tick(takeTrashKeep * 2)
	if err := e.store.purgeTakes(); err != nil {
		t.Fatal(err)
	}
	if c = alice.collab(d.ID); c.Parts[0].Take == nil {
		t.Fatal("a waiting part was purged")
	}
	// Added: in the song, the request met. It survives bob leaving, and his account going.
	alice.saveStructure(200, d.ID, trackStructure(regionJSON("r1", "bobpart01")))
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/draft-parts/%d", p.ID), map[string]string{"status": "added"}, &c)
	if c.Comments[0].ResolvedAt == "" {
		t.Fatal("the request is still open")
	}
	bob.mustDo(400, "DELETE", fmt.Sprintf("/api/draft-parts/%d", p.ID), nil, nil)
	// One more he takes back, one that's left behind.
	bob.addPart(200, d.ID, "bobpart02", fakeFlac(2, 3, 300), nil)
	bob.addPart(200, d.ID, "bobpart03", fakeFlac(2, 4, 300), nil)
	var back DraftCollab
	bob.mustDo(200, "DELETE", fmt.Sprintf("/api/draft-parts/%d", bob.collab(d.ID).Parts[1].ID), nil, &back)
	if len(back.Parts) != 2 {
		t.Fatalf("taken back: %+v", back.Parts)
	}
	bob.comment(200, d.ID, map[string]any{"body": "Done!"})
	if err := e.store.DeleteUser(bobID); err != nil {
		t.Fatal(err)
	}
	c = alice.collab(d.ID)
	if len(c.Parts) != 2 || c.Parts[0].By != nil || c.Parts[0].Take == nil || len(c.Comments) != 2 || c.Comments[1].By != nil || c.Comments[0].For != nil {
		t.Fatalf("after bob's gone: %+v", c)
	}
	var full Draft
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &full)
	if len(full.Takes) != 1 || full.Takes[0].UID != "bobpart01" {
		t.Fatalf("takes: %+v", full.Takes)
	}
	alice.mustDo(200, "GET", fmt.Sprintf("/api/takes/%d/audio", full.Takes[0].ID), nil, nil)
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/draft-parts/%d", c.Parts[0].ID), map[string]string{"status": "declined"}, nil)

	// A copy carries the song, not what the band said.
	var cp struct{ ID int64 }
	carol, carolID := e.addUser(alice, "carol")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, carolID), map[string]string{"permission": "view"}, nil)
	carol.mustDo(201, "POST", fmt.Sprintf("/api/songs/%d/copy", d.ID), nil, &cp)
	if x := carol.collab(cp.ID); len(x.Comments)+len(x.Parts) != 0 {
		t.Fatalf("the copy: %+v", x)
	}
	carol.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", cp.ID), nil, &full)
	if len(full.Takes) != 1 {
		t.Fatalf("the copy's takes: %+v", full.Takes)
	}
}

func TestComments(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	bobID := e.userID("bob")
	d := alice.newDraft("Talk")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, bobID), map[string]string{"permission": "suggest"}, nil)
	line := 0
	p := map[string]any{"body": " Try D here ", "pin": Pin{Item: "v1", Section: "v1", Bar: 1, To: 1, Line: &line, Text: "secret words here", Where: "Verse, bar 2"}}
	c := bob.comment(200, d.ID, p)
	root := c.Comments[0]
	if root.Body != "Try D here" || root.Pin == nil || root.Pin.Bar != 1 || *root.Pin.Line != 0 || !root.CanEdit || !root.CanDelete {
		t.Fatalf("comment: %+v", root)
	}
	// Sent twice (the answer got lost): there once.
	p["uid"] = root.UID
	bob.mustDo(200, "POST", fmt.Sprintf("/api/drafts/%d/comments", d.ID), p, &c)
	if len(c.Comments) != 1 {
		t.Fatal("sent twice, there twice")
	}
	for _, bad := range []map[string]any{{"body": "  "}, {"body": strings.Repeat("x", 2001)}, {"body": "x", "pin": map[string]any{"item": "v1", "bar": 3, "to": 1}},
		{"body": "x", "pin": map[string]any{"item": "no such id!", "bar": 0, "to": 0}}, {"body": "x", "parent": 999}} {
		bob.comment(400, d.ID, bad)
	}
	// The owner sees one new thing, and an unread reply makes two.
	var nb Notebook
	alice.mustDo(200, "GET", "/api/drafts", nil, &nb)
	if nb.Drafts[0].News == nil || nb.Drafts[0].News.Comments != 1 || nb.Drafts[0].News.Fresh {
		t.Fatalf("news: %+v", nb.Drafts[0].News)
	}
	c = alice.comment(200, d.ID, map[string]any{"body": "Yes", "parent": root.ID})
	reply := c.Comments[1]
	alice.comment(400, d.ID, map[string]any{"body": "no", "parent": reply.ID})
	bob.mustDo(403, "PATCH", fmt.Sprintf("/api/draft-comments/%d", reply.ID), map[string]any{"body": "No"}, nil)
	bob.mustDo(403, "DELETE", fmt.Sprintf("/api/draft-comments/%d", reply.ID), nil, nil)
	alice.mustDo(403, "PATCH", fmt.Sprintf("/api/draft-comments/%d", root.ID), map[string]any{"body": "No"}, nil)
	bob.mustDo(400, "PATCH", fmt.Sprintf("/api/draft-comments/%d", reply.ID), map[string]any{"resolved": true}, nil)
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/draft-comments/%d", root.ID), map[string]any{"resolved": true}, &c)
	if c.Comments[0].ResolvedBy == nil || c.Comments[0].ResolvedBy.ID == bobID {
		t.Fatalf("resolved: %+v", c.Comments[0])
	}
	c = DraftCollab{}
	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/draft-comments/%d", root.ID), map[string]any{"resolved": false, "body": "Try D/F#"}, &c)
	if c.Comments[0].ResolvedAt != "" || c.Comments[0].Body != "Try D/F#" || c.Comments[0].EditedAt == "" {
		t.Fatalf("reopened: %+v", c.Comments[0])
	}
	// Deleting a thread keeps the replies; the last one gone, all is.
	bob.mustDo(200, "DELETE", fmt.Sprintf("/api/draft-comments/%d", root.ID), nil, &c)
	if len(c.Comments) != 2 || !c.Comments[0].Deleted || c.Comments[0].Body != "" {
		t.Fatalf("deleted: %+v", c.Comments)
	}
	alice.mustDo(200, "DELETE", fmt.Sprintf("/api/draft-comments/%d", reply.ID), nil, &c)
	if len(c.Comments) != 0 {
		t.Fatalf("all gone: %+v", c.Comments)
	}
	// Who's here.
	bob.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d/live", d.ID), nil, nil)
	var l DraftLive
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d/live", d.ID), nil, &l)
	if len(l.Here) != 1 || l.Here[0].ID != bobID || !l.Shared {
		t.Fatalf("here: %+v", l)
	}
	bob.mustDo(204, "DELETE", fmt.Sprintf("/api/drafts/%d/live", d.ID), nil, nil)
	l = DraftLive{}
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d/live", d.ID), nil, &l)
	if len(l.Here) != 0 {
		t.Fatalf("still here: %+v", l)
	}
}

func TestHistory(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	bobID := e.userID("bob")
	d := alice.newDraft("Night drive")
	url := fmt.Sprintf("/api/drafts/%d", d.ID)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/shares/%d", d.ID, bobID), map[string]string{"permission": "edit"}, nil)
	revs := func() (out []DraftRevision) {
		alice.mustDo(200, "GET", url+"/revisions", nil, &out)
		return out
	}
	alice.mustDo(200, "PUT", url, map[string]any{"base_rev": 1, "key": "D"}, nil)
	alice.mustDo(204, "POST", url+"/seen", map[string]int64{"n": 0, "rev": 2}, nil)
	tick(2 * time.Minute)
	// Bob's turn: what alice did becomes an entry of hers.
	chorus := `{"id":"c1","name":"Chorus","kind":"chorus","repeat":1,"chords":[["C","","",""]],"lyrics":[]}`
	bob.mustDo(200, "PUT", url, map[string]any{"base_rev": 2, "structure": structureJSON(strings.Replace(verseG, `"D"`, `"Em"`, 1), chorus)}, nil)
	rs := revs()
	if len(rs) != 3 || rs[0].ID != 0 || !slices.Equal(rs[0].Changes, []string{"changed the chords in Verse", "added Chorus"}) || rs[0].Authors[0].ID != bobID ||
		!slices.Equal(rs[1].Changes, []string{"set the key to D"}) || rs[1].Authors[0].ID == bobID {
		t.Fatalf("history: %+v", rs)
	}
	c := alice.collab(d.ID)
	if len(c.Since) != 1 || c.Since[0].By[0].ID != bobID || len(c.Since[0].Changes) != 2 {
		t.Fatalf("since alice looked: %+v", c.Since)
	}
	if s := bob.collab(d.ID).Since; len(s) != 0 {
		t.Fatalf("bob's never looked, that's all new: %+v", s)
	}

	// A named version keeps its recordings, whatever happens to them after.
	alice.addTake(d.ID, "keepme001", fakeFlac(2, 1, 300))
	alice.addTake(d.ID, "loseme001", fakeFlac(2, 2, 300))
	alice.saveStructure(200, d.ID, trackStructure(regionJSON("r1", "keepme001")))
	alice.mustDo(400, "POST", url+"/revisions", map[string]string{"name": " "}, nil)
	alice.mustDo(200, "POST", url+"/revisions", map[string]string{"name": "Before the  rewrite"}, nil)
	alice.mustDo(400, "POST", url+"/revisions", map[string]string{"name": "Again"}, nil)
	named := revs()[1]
	if named.Name != "Before the rewrite" || named.Reason != "named" {
		t.Fatalf("named: %+v", named)
	}
	alice.saveStructure(200, d.ID, trackStructure())
	var full Draft
	alice.mustDo(200, "GET", url, nil, &full)
	for _, k := range full.Takes {
		alice.mustDo(204, "DELETE", fmt.Sprintf("/api/takes/%d", k.ID), nil, nil)
		if k.UID == "keepme001" {
			alice.mustDo(400, "DELETE", fmt.Sprintf("/api/takes/%d?forever=1", k.ID), nil, nil)
		}
	}
	tick(takeTrashKeep + 24*time.Hour)
	if err := e.store.purgeTakes(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 130; i++ {
		tick(7 * time.Minute)
		alice.saveStructure(200, d.ID, trackStructure())
	}
	rs = revs()
	if i := slices.IndexFunc(rs, func(r DraftRevision) bool { return r.ID == named.ID }); i < 0 || len(rs) > 60 {
		t.Fatalf("named version at %d of %d", i, len(rs))
	}
	var det RevisionDetail
	bob.mustDo(200, "GET", fmt.Sprintf("%s/revisions/%d", url, named.ID), nil, &det)
	if len(det.Authors) == 0 || det.SavedBy == nil {
		t.Fatalf("a version says who made it: %+v", det.DraftRevision)
	}
	if det.Missing != 0 || !slices.Contains(det.Back, "recorded a take on Lead vox") || len(det.Fields.Structure) == 0 {
		t.Fatalf("detail: %+v", det)
	}
	alice.mustDo(200, "POST", fmt.Sprintf("%s/revisions/%d/restore", url, named.ID), nil, &full)
	if len(full.Takes) != 1 || full.Takes[0].UID != "keepme001" || full.Takes[0].DeletedAt != "" {
		t.Fatalf("restored takes: %+v", full.Takes)
	}
	// Unnamed, it's like any other: its recording can go.
	alice.saveStructure(200, d.ID, trackStructure())
	alice.mustDo(200, "PATCH", fmt.Sprintf("%s/revisions/%d", url, named.ID), map[string]string{"name": ""}, nil)
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/takes/%d?forever=1", full.Takes[0].ID), nil, nil)
	alice.mustDo(400, "PATCH", url+"/revisions/99999", map[string]string{"name": "x"}, nil)
}

func TestThinPlan(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	var list []revInfo
	for i := 0; i < 5000; i++ { // every half hour for 100 days
		list = append(list, revInfo{id: int64(5000 - i), at: now.Add(-time.Duration(i) * 30 * time.Minute), size: 1000, named: i%1000 == 999, lost: i == 300})
	}
	drop := thinPlan(list, now)
	kept := 0
	for i, r := range list {
		if drop[r.id] {
			if r.named || i < keepNewestRevs || r.lost {
				t.Fatalf("dropped %d (%+v)", i, r)
			}
			continue
		}
		if !r.named {
			kept++
		}
	}
	if kept < 60 || kept > maxAutoRevs {
		t.Fatalf("kept %d", kept)
	}
	// Big ones: bounded by size, but never nothing.
	for i := range list {
		list[i].size = 3 << 20
	}
	drop = thinPlan(list, now)
	if drop[5000] || !drop[4990] {
		t.Fatal("not bounded by size")
	}
	list[0].size = 1 << 30
	if thinPlan(list, now)[5000] {
		t.Fatal("dropped the only one")
	}
}

func TestBandIdeas(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	bobID := e.userID("bob")
	gid := alice.newGroup("Band")
	e.store.db.Exec("INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, 'member', 'x')", gid, bobID)
	d := alice.newDraft("For the band")
	bob.mustDo(200, "GET", fmt.Sprintf("/api/groups/%d/ideas", gid), nil, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/songs/%d/groups/%d", d.ID, gid), map[string]string{"permission": "suggest"}, nil)
	var list []BandIdea
	bob.mustDo(200, "GET", fmt.Sprintf("/api/groups/%d/ideas", gid), nil, &list)
	if len(list) != 1 || list[0].News == nil || !list[0].News.Fresh {
		t.Fatalf("bob: %+v", list)
	}
	list = nil
	alice.mustDo(200, "GET", fmt.Sprintf("/api/groups/%d/ideas", gid), nil, &list)
	if len(list) != 1 || list[0].News != nil {
		t.Fatalf("alice: %+v", list)
	}
	carol, _ := e.addUser(alice, "carol")
	if code := carol.do("GET", fmt.Sprintf("/api/groups/%d/ideas", gid), nil, nil); code != http.StatusNotFound {
		t.Fatalf("not a member: %d", code)
	}
	// Out of the band: gone at once.
	bob.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, nil)
	e.store.db.Exec("DELETE FROM group_members WHERE user_id = ?", bobID)
	bob.mustDo(404, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, nil)
	bob.mustDo(404, "GET", fmt.Sprintf("/api/drafts/%d/collab", d.ID), nil, nil)
}
