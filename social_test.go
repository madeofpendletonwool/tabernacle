package main

import (
	"database/sql"
	"fmt"
	"math/rand"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

// befriend makes a and b friends (a asks, b accepts).
func befriend(t *testing.T, a, b *client, aID, bID int64) {
	t.Helper()
	var st struct{ Status string }
	a.mustDo(200, "PUT", fmt.Sprintf("/api/friends/%d", bID), nil, &st)
	if st.Status != FriendOutgoing && st.Status != FriendFriends {
		t.Fatalf("request: %q", st.Status)
	}
	b.mustDo(200, "PUT", fmt.Sprintf("/api/friends/%d", aID), nil, &st)
	if st.Status != FriendFriends {
		t.Fatalf("accept: %q", st.Status)
	}
}

func (c *client) feed() FeedPage {
	c.env.t.Helper()
	var p FeedPage
	c.mustDo(200, "GET", "/api/feed?limit=50", nil, &p)
	return p
}

func (c *client) importSong(title, artist string, content string) int64 {
	c.env.t.Helper()
	var r struct{ ID int64 }
	c.mustDo(201, "POST", "/api/songs", map[string]any{"content": content, "title": title, "artist": artist}, &r)
	return r.ID
}

func (c *client) prefs(p map[string]any) {
	c.env.t.Helper()
	c.mustDo(200, "PATCH", "/api/social/prefs", p, nil)
}

// feedSongs: every song in the feed, by title, with whether it links.
func feedSongs(p FeedPage) map[string]*int64 {
	out := map[string]*int64{}
	for _, c := range p.Cards {
		for _, s := range c.Songs {
			out[c.Kind+":"+s.Title] = s.ID
		}
	}
	return out
}

func feedKinds(p FeedPage) []string {
	var out []string
	for _, c := range p.Cards {
		out = append(out, c.Kind)
	}
	return out
}

func TestFriendRequestFlow(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, carolID := e.threeUsers()
	aliceID := e.userID("alice")

	alice.mustDo(400, "PUT", fmt.Sprintf("/api/friends/%d", aliceID), nil, nil) // yourself
	alice.mustDo(404, "PUT", "/api/friends/9999", nil, nil)

	var st struct{ Status string }
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/friends/%d", bobID), nil, &st)
	if st.Status != FriendOutgoing {
		t.Fatalf("status %q", st.Status)
	}
	var c SocialCounts
	bob.mustDo(200, "GET", "/api/social/counts", nil, &c)
	if c.Requests != 1 {
		t.Fatalf("bob's requests: %+v", c)
	}
	var ov FriendsOverview
	bob.mustDo(200, "GET", "/api/friends", nil, &ov)
	if len(ov.Incoming) != 1 || ov.Incoming[0].ID != aliceID || len(ov.Friends) != 0 {
		t.Fatalf("bob's overview: %+v", ov)
	}
	// Decline.
	bob.mustDo(204, "DELETE", fmt.Sprintf("/api/friends/%d", aliceID), nil, nil)
	alice.mustDo(200, "GET", "/api/friends", nil, &ov)
	if len(ov.Outgoing) != 0 {
		t.Fatalf("declined request still out: %+v", ov.Outgoing)
	}
	// Ask again and cancel.
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/friends/%d", bobID), nil, nil)
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/friends/%d", bobID), nil, nil)
	bob.mustDo(200, "GET", "/api/social/counts", nil, &c)
	if c.Requests != 0 {
		t.Fatalf("cancelled request still counted: %+v", c)
	}
	// Both asking = friends.
	befriend(t, alice, bob, aliceID, bobID)
	alice.mustDo(200, "GET", "/api/friends", nil, &ov)
	if len(ov.Friends) != 1 || ov.Friends[0].ID != bobID || ov.Friends[0].Since == "" {
		t.Fatalf("friends: %+v", ov.Friends)
	}
	// The friendship is in both feeds as "you and … are now friends".
	if k := feedKinds(bob.feed()); len(k) != 1 || k[0] != ActFriends {
		t.Fatalf("bob's feed: %v", k)
	}
	// Unfriend: gone, and so is the news.
	bob.mustDo(204, "DELETE", fmt.Sprintf("/api/friends/%d", aliceID), nil, nil)
	alice.mustDo(200, "GET", "/api/friends", nil, &ov)
	if len(ov.Friends) != 0 {
		t.Fatalf("still friends: %+v", ov.Friends)
	}
	if k := feedKinds(bob.feed()); len(k) != 0 {
		t.Fatalf("bob's feed after unfriending: %v", k)
	}

	// Bandmates are suggested; hiding someone stops that and their requests.
	gid := alice.newGroup("Hounds")
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/groups/%d/members/%d", gid, carolID), nil, nil)
	carol.mustDo(200, "GET", "/api/friends", nil, &ov)
	if len(ov.Suggestions) != 1 || ov.Suggestions[0].ID != aliceID || ov.Suggestions[0].Reason != "band" {
		t.Fatalf("carol's suggestions: %+v", ov.Suggestions)
	}
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/friends/%d", carolID), nil, nil)
	carol.mustDo(204, "PUT", fmt.Sprintf("/api/friends/%d/hide", aliceID), nil, nil)
	carol.mustDo(200, "GET", "/api/friends", nil, &ov)
	if len(ov.Suggestions) != 0 || len(ov.Incoming) != 0 || len(ov.Hidden) != 1 {
		t.Fatalf("after hiding: %+v", ov)
	}
	for _, p := range ov.People {
		if p.ID == aliceID {
			t.Fatalf("hidden person in the directory")
		}
	}
	alice.mustDo(400, "PUT", fmt.Sprintf("/api/friends/%d", carolID), nil, nil)
	// Un-hiding lets them ask again.
	carol.mustDo(204, "DELETE", fmt.Sprintf("/api/friends/%d/hide", aliceID), nil, nil)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/friends/%d", carolID), nil, nil)
}

func TestFeedPrivacy(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, _ := e.threeUsers()
	aliceID := e.userID("alice")
	befriend(t, alice, bob, aliceID, bobID)
	tick(time.Minute)

	creep := bob.importSong("Creep", "Radiohead", "[ch]G[/ch] [ch]B[/ch] [ch]C[/ch] [ch]Cm[/ch]\nThe lamps are something special")
	tick(time.Minute)

	// Private song, titles off (the default): nothing for anyone.
	if s := feedSongs(alice.feed()); len(s) != 0 {
		t.Fatalf("private song in a friend's feed: %v", s)
	}
	if s := feedSongs(carol.feed()); len(s) != 0 {
		t.Fatalf("non-friend sees: %v", s)
	}
	// Titles allowed: the title, no link; the song still can't be opened.
	bob.prefs(map[string]any{"private_titles": true})
	s := feedSongs(alice.feed())
	if id, ok := s[ActSongAdded+":Creep"]; !ok || id != nil {
		t.Fatalf("title-only item: %v", s)
	}
	alice.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", creep), nil, nil)
	if s := feedSongs(carol.feed()); len(s) != 0 {
		t.Fatalf("non-friend sees titles: %v", s)
	}
	// Library shared with friends: a link, and the song opens.
	bob.prefs(map[string]any{"share_library": true})
	s = feedSongs(alice.feed())
	if id := s[ActSongAdded+":Creep"]; id == nil || *id != creep {
		t.Fatalf("shared song item: %v", s)
	}
	var song Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", creep), nil, &song)
	if !song.ViaFriend || song.Access != AccessView {
		t.Fatalf("friend's song: %+v", song)
	}
	alice.mustDo(403, "PATCH", fmt.Sprintf("/api/songs/%d", creep), map[string]any{"title": "Mine now"}, nil)
	carol.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", creep), nil, nil)
	var list []Song
	alice.mustDo(200, "GET", "/api/songs?scope=friends", nil, &list)
	if len(list) != 1 || list[0].ID != creep {
		t.Fatalf("friends scope: %+v", list)
	}
	if r := search(t, e.store, aliceID, "special"); len(allIDs(r)) != 1 {
		t.Fatalf("search for a friend's lyric: %+v", r)
	}
	if r := search(t, e.store, e.userID("carol"), "special"); len(allIDs(r)) != 0 {
		t.Fatalf("non-friend's search: %+v", r)
	}

	// Practice: hidden by default, and turning it on doesn't reveal the past.
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d?open=1", creep), nil, nil)
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d?open=1", creep), nil, nil) // same day: one event
	var n int
	e.store.db.QueryRow("SELECT COUNT(*) FROM activity WHERE kind = 'practice'").Scan(&n)
	if n != 1 {
		t.Fatalf("practice events: %d", n)
	}
	if s := feedSongs(alice.feed()); s[ActPractice+":Creep"] != nil {
		t.Fatalf("practice shown by default")
	}
	tick(time.Hour)
	bob.prefs(map[string]any{"practice": true})
	if _, ok := feedSongs(alice.feed())[ActPractice+":Creep"]; ok {
		t.Fatalf("practice from before it was turned on")
	}
	tick(24 * time.Hour)
	bob.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d?open=1", creep), nil, nil)
	if _, ok := feedSongs(alice.feed())[ActPractice+":Creep"]; !ok {
		t.Fatalf("practice after turning it on: %v", feedSongs(alice.feed()))
	}

	// Favourites show; taking one back hides it.
	tick(time.Hour)
	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", creep), map[string]any{"favorite": true}, nil)
	if _, ok := feedSongs(alice.feed())[ActFavorite+":Creep"]; !ok {
		t.Fatalf("favorite not in feed")
	}
	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", creep), map[string]any{"favorite": false}, nil)
	if _, ok := feedSongs(alice.feed())[ActFavorite+":Creep"]; ok {
		t.Fatalf("taken-back favorite still in feed")
	}

	// Activity off: nothing at all.
	bob.prefs(map[string]any{"activity": false})
	if k := feedKinds(alice.feed()); len(k) != 0 {
		t.Fatalf("activity off, still: %v", k)
	}
	bob.prefs(map[string]any{"activity": true})

	// The profile: library and activity for a friend, nothing for a stranger.
	var p Profile
	alice.mustDo(200, "GET", "/api/profile/bob", nil, &p)
	if p.Status != FriendFriends || p.LibraryCount != 1 || len(p.Activity) == 0 || !p.SharesLibrary {
		t.Fatalf("friend's profile: %+v", p)
	}
	carol.mustDo(200, "GET", "/api/profile/bob", nil, &p)
	if p.Status != FriendNone || p.LibraryCount != 0 || len(p.Activity) != 0 || len(p.TopArtists) != 0 {
		t.Fatalf("stranger's profile: %+v", p)
	}

	// Unfriending takes everything away at once.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/friends/%d", bobID), nil, nil)
	if k := feedKinds(alice.feed()); len(k) != 0 {
		t.Fatalf("feed after unfriending: %v", k)
	}
	alice.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", creep), nil, nil)
	alice.mustDo(200, "GET", "/api/songs?scope=all", nil, &list)
	if len(list) != 0 {
		t.Fatalf("library after unfriending: %+v", list)
	}
	if r := search(t, e.store, aliceID, "special"); len(allIDs(r)) != 0 {
		t.Fatalf("search after unfriending: %+v", r)
	}
	alice.mustDo(200, "GET", "/api/profile/bob", nil, &p)
	if p.LibraryCount != 0 || len(p.Activity) != 0 {
		t.Fatalf("profile after unfriending: %+v", p)
	}
	var recs Recommendations
	alice.mustDo(200, "GET", "/api/recommendations", nil, &recs)
	if len(recs.Songs) != 0 {
		t.Fatalf("recs after unfriending: %+v", recs.Songs)
	}
	var arts []Artist
	alice.mustDo(200, "GET", "/api/artists", nil, &arts)
	if len(arts) != 0 {
		t.Fatalf("artists after unfriending: %+v", arts)
	}
}

// Sharing off on one side: friends who don't share libraries can't open
// each other's songs, wherever they look.
func TestFriendWithoutSharing(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, _, bobID, _ := e.threeUsers()
	aliceID := e.userID("alice")
	befriend(t, alice, bob, aliceID, bobID)
	sid := bob.importSong("Karma Police", "Radiohead", "[ch]Am[/ch] Karma police")
	alice.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", sid), nil, nil)
	alice.mustDo(404, "POST", fmt.Sprintf("/api/songs/%d/copy", sid), nil, nil)
	alice.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d/versions", sid), nil, nil)
	if r := search(t, e.store, aliceID, "karma"); len(allIDs(r)) != 0 {
		t.Fatalf("search: %+v", r)
	}
	var p Profile
	alice.mustDo(200, "GET", "/api/profile/bob", nil, &p)
	if p.LibraryCount != 0 || p.SharesLibrary || len(p.BothKnow) != 0 {
		t.Fatalf("profile: %+v", p)
	}
	// Alice sharing hers doesn't open Bob's.
	alice.prefs(map[string]any{"share_library": true})
	alice.mustDo(404, "GET", fmt.Sprintf("/api/songs/%d", sid), nil, nil)
}

func TestBandScopedFeed(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, _, carol, _, carolID := e.threeUsers()
	dave, daveID := e.addUser(alice, "dave")
	aliceID := e.userID("alice")
	// Dave is Carol's friend but not in the band.
	befriend(t, dave, carol, daveID, carolID)
	gid := alice.newGroup("Hounds")
	tick(time.Minute)
	alice.mustDo(200, "PUT", fmt.Sprintf("/api/groups/%d/members/%d", gid, carolID), nil, nil)
	tick(time.Minute)

	has := func(p FeedPage, kind string) bool {
		for _, c := range p.Cards {
			if c.Kind == kind && c.Actor.ID == carolID {
				return true
			}
		}
		return false
	}
	if !has(alice.feed(), ActBandJoined) {
		t.Fatalf("bandmate's join not in alice's feed: %v", feedKinds(alice.feed()))
	}
	if has(dave.feed(), ActBandJoined) {
		t.Fatalf("non-member sees the band join")
	}

	// A gig shared with the band: the band sees it; Carol's friend outside it doesn't.
	l := carol.newSetlist("Saturday")
	gig := time.Now().AddDate(0, 0, 3).Format("2006-01-02")
	carol.mustDo(200, "PATCH", fmt.Sprintf("/api/setlists/%d", l), map[string]any{"gig_date": gig}, nil)
	if has(alice.feed(), ActGig) {
		t.Fatalf("unshared gig visible to a bandmate")
	}
	carol.mustDo(200, "PUT", fmt.Sprintf("/api/setlists/%d/groups/%d", l, gid), map[string]any{"permission": "view"}, nil)
	if !has(alice.feed(), ActGig) || has(alice.feed(), ActSetlist) {
		t.Fatalf("gig: %v", feedKinds(alice.feed()))
	}
	if has(dave.feed(), ActGig) {
		t.Fatalf("a gig only the band can open is in a friend's feed")
	}
	// Bandmates (not friends) never see favourites, even if visible.
	sid := carol.importSong("Hey Jude", "The Beatles", "[ch]F[/ch] Hey")
	carol.mustDo(200, "PATCH", fmt.Sprintf("/api/groups/%d/me", gid), map[string]any{"share_library": true}, nil)
	tick(time.Minute)
	carol.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", sid), map[string]any{"favorite": true}, nil)
	if has(alice.feed(), ActFavorite) {
		t.Fatalf("bandmate's favourite shown to a non-friend")
	}
	if !has(alice.feed(), ActSongAdded) {
		t.Fatalf("bandmate's shared song not in feed")
	}
	if has(dave.feed(), ActSongAdded) {
		t.Fatalf("band-only song in a friend's feed (carol doesn't share with friends)")
	}
	if has(dave.feed(), ActFavorite) {
		// Dave is a friend, but the song isn't visible to him and titles are off.
		t.Fatalf("friend sees a favourite of a song he can't open")
	}
	// Leaving the band takes it all away.
	carol.mustDo(204, "DELETE", fmt.Sprintf("/api/groups/%d/members/%d", gid, carolID), nil, nil)
	for _, k := range []string{ActBandJoined, ActGig, ActSongAdded} {
		if has(alice.feed(), k) {
			t.Fatalf("%s still visible after carol left", k)
		}
	}
	_ = aliceID
}

func TestReactionsAndAddToLibrary(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, _ := e.threeUsers()
	aliceID := e.userID("alice")
	befriend(t, alice, bob, aliceID, bobID)
	bob.prefs(map[string]any{"share_library": true})
	hidden := bob.importSong("Secret", "Nobody", "[ch]G[/ch] x")
	bob.prefs(map[string]any{"share_library": false})
	var lastID int64
	e.store.db.QueryRow("SELECT id FROM activity WHERE song_id = ?", hidden).Scan(&lastID)
	bob.prefs(map[string]any{"share_library": true})
	sid := bob.importSong("Lucky", "Radiohead", "[ch]Em[/ch] lucky")
	var cardID int64
	for _, c := range alice.feed().Cards {
		if c.Kind == ActSongAdded {
			cardID = c.ID
		}
	}
	if cardID == 0 {
		t.Fatal("no card")
	}
	alice.mustDo(204, "PUT", fmt.Sprintf("/api/feed/%d/reactions/fire", cardID), nil, nil)
	alice.mustDo(204, "PUT", fmt.Sprintf("/api/feed/%d/reactions/fire", cardID), nil, nil) // twice = once
	alice.mustDo(400, "PUT", fmt.Sprintf("/api/feed/%d/reactions/poop", cardID), nil, nil)
	carol.mustDo(404, "PUT", fmt.Sprintf("/api/feed/%d/reactions/heart", cardID), nil, nil) // not visible to carol
	bob.mustDo(404, "PUT", fmt.Sprintf("/api/feed/%d/reactions/heart", cardID), nil, nil)   // own
	for _, c := range alice.feed().Cards {
		if c.ID == cardID && (c.Reactions["fire"] != 1 || len(c.Mine) != 1) {
			t.Fatalf("reactions: %+v", c)
		}
	}
	// Bob sees it on his own profile.
	var p Profile
	bob.mustDo(200, "GET", "/api/profile/bob", nil, &p)
	found := false
	for _, c := range p.Activity {
		found = found || c.Reactions["fire"] == 1
	}
	if !found {
		t.Fatalf("own profile reactions: %+v", p.Activity)
	}
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/feed/%d/reactions/fire", cardID), nil, nil)
	for _, c := range alice.feed().Cards {
		if c.ID == cardID && c.Reactions["fire"] != 0 {
			t.Fatalf("reaction not removed: %+v", c)
		}
	}
	// Add to my library: a copy, attributed.
	var r struct {
		ID      int64
		Existed bool
	}
	alice.mustDo(201, "POST", fmt.Sprintf("/api/songs/%d/copy", sid), nil, &r)
	var copySong Song
	alice.mustDo(200, "GET", fmt.Sprintf("/api/songs/%d", r.ID), nil, &copySong)
	if copySong.ForkedFrom == nil || *copySong.ForkedFrom != sid || copySong.Access != AccessOwner {
		t.Fatalf("copy: %+v", copySong)
	}
	// Now alice "has" it.
	for _, c := range alice.feed().Cards {
		for _, s := range c.Songs {
			if s.Title == "Lucky" && !s.Have {
				t.Fatalf("have flag: %+v", s)
			}
		}
	}
	carol.mustDo(404, "POST", fmt.Sprintf("/api/songs/%d/copy", sid), nil, nil)
}

func TestFeedCoalescingAndPaging(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, bob, _, bobID, _ := e.threeUsers()
	aliceID := e.userID("alice")
	befriend(t, alice, bob, aliceID, bobID)
	bob.prefs(map[string]any{"share_library": true})
	tick(5 * time.Hour)
	// A bulk import: 40 songs by one artist in a few minutes.
	for i := range 40 {
		bob.importSong(fmt.Sprintf("Track %02d", i), "Radiohead", "[ch]G[/ch] x")
		tick(5 * time.Second)
	}
	p := alice.feed()
	if len(p.Cards) != 2 || p.Cards[0].Count != 40 || p.Cards[0].Artist == nil || p.Cards[0].Artist.Name != "Radiohead" || p.Cards[0].Via != "import" {
		t.Fatalf("coalesced card: %+v", p.Cards[0])
	}
	// Separate bursts: 30 cards, 4 hours apart.
	for i := range 30 {
		tick(4 * time.Hour)
		bob.newSong(fmt.Sprintf("Single %02d", i))
	}
	seen := map[int64]bool{}
	total := 0
	cursor := ""
	pages := 0
	for {
		var pg FeedPage
		alice.mustDo(200, "GET", "/api/feed?limit=7&before="+cursor, nil, &pg)
		pages++
		if pages == 2 {
			// New activity meanwhile doesn't shift the next pages.
			tick(time.Minute)
			bob.newSong("Brand new")
		}
		for _, c := range pg.Cards {
			if seen[c.ID] {
				t.Fatalf("card %d on two pages", c.ID)
			}
			seen[c.ID] = true
			total += c.Count
		}
		if pg.Next == "" {
			break
		}
		cursor = pg.Next
		if pages > 20 {
			t.Fatal("paging doesn't end")
		}
	}
	if len(seen) != 32 || total != 40+30+1 {
		t.Fatalf("paged through %d cards, %d items", len(seen), total)
	}
	alice.mustDo(400, "GET", "/api/feed?before=nonsense", nil, nil)

	// Unread and seen.
	var c SocialCounts
	alice.mustDo(200, "GET", "/api/social/counts", nil, &c)
	if c.Feed == 0 {
		t.Fatalf("unread: %+v", c)
	}
	alice.mustDo(204, "POST", "/api/feed/seen", nil, nil)
	tick(time.Second)
	alice.mustDo(200, "GET", "/api/social/counts", nil, &c)
	if c.Feed != 0 {
		t.Fatalf("unread after seen: %+v", c)
	}
	tick(time.Minute)
	bob.newSong("After")
	alice.mustDo(200, "GET", "/api/social/counts", nil, &c)
	if c.Feed != 1 {
		t.Fatalf("unread after a new song: %+v", c)
	}

	// Pruning.
	e.store.db.Exec("UPDATE activity SET at = '2020-01-01T00:00:00Z' WHERE id IN (SELECT id FROM activity LIMIT 5)")
	n, err := e.store.PruneActivity()
	if err != nil || n != 5 {
		t.Fatalf("pruned %d, %v", n, err)
	}
}

func TestInviteBefriend(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	aliceID := e.userID("alice")
	inv := alice.newInvite(map[string]any{"label": "Sam"})
	if !inv.Befriend {
		t.Fatalf("befriend should default on: %+v", inv)
	}
	code, _, sam := e.inviteSignup(inv.Token, "sam")
	if code != 201 {
		t.Fatalf("signup %d", code)
	}
	var ov FriendsOverview
	sam.mustDo(200, "GET", "/api/friends", nil, &ov)
	if len(ov.Friends) != 1 || ov.Friends[0].ID != aliceID {
		t.Fatalf("sam's friends: %+v", ov)
	}
	inv2 := alice.newInvite(map[string]any{"label": "Tom", "befriend": false})
	_, _, tom := e.inviteSignup(inv2.Token, "tom")
	tom.mustDo(200, "GET", "/api/friends", nil, &ov)
	if len(ov.Friends) != 0 || len(ov.Suggestions) != 1 || ov.Suggestions[0].Reason != "inviter" {
		t.Fatalf("tom's friends: %+v", ov)
	}
	alice.mustDo(200, "GET", "/api/friends", nil, &ov)
	if len(ov.Suggestions) != 1 || ov.Suggestions[0].Username != "tom" || ov.Suggestions[0].Reason != "invited" {
		t.Fatalf("alice's suggestions: %+v", ov.Suggestions)
	}
}

const gcd = "[ch]G[/ch] [ch]C[/ch] [ch]D[/ch] [ch]Em[/ch]\nla la"

func TestRecommendations(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob, carol, bobID, carolID := e.threeUsers()
	dave, daveID := e.addUser(alice, "dave")
	aliceID := e.userID("alice")
	befriend(t, alice, bob, aliceID, bobID)
	befriend(t, alice, carol, aliceID, carolID)

	// Alice plays Radiohead with G C D Em.
	alice.importSong("Creep", "Radiohead", gcd)
	alice.importSong("Karma Police", "Radiohead", gcd)
	alice.importSong("High and Dry", "Radiohead", gcd)

	bob.prefs(map[string]any{"share_library": true})
	carol.prefs(map[string]any{"share_library": true})
	bob.importSong("Creep", "Radiohead", gcd) // alice has it: never recommended
	for _, t := range []string{"No Surprises", "Lucky", "Nude", "Reckoner"} {
		bob.importSong(t, "Radiohead", gcd)
	}
	bob.importSong("Glory Box", "Portishead", "[ch]Am[/ch] [ch]Bb[/ch] [ch]F#m7b5[/ch] [ch]Eb[/ch]\nx")
	ww := bob.importSong("Wonderwall", "Oasis", "[ch]Em7[/ch] [ch]G[/ch] [ch]Dsus4[/ch] [ch]A7sus4[/ch]\nx")
	cww := carol.importSong("Wonderwall", "Oasis", "[ch]Em7[/ch] [ch]G[/ch]\nx")
	bob.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", ww), map[string]any{"favorite": true}, nil)
	carol.mustDo(200, "PATCH", fmt.Sprintf("/api/songs/%d", cww), map[string]any{"favorite": true}, nil)

	// A band gig with a song from Dave (not a friend).
	gid := dave.newGroup("Hounds")
	dave.mustDo(200, "PUT", fmt.Sprintf("/api/groups/%d/members/%d", gid, aliceID), nil, nil)
	gs := dave.importSong("Gig Song", "The Band", gcd)
	l := dave.newSetlist("Saturday", gs)
	dave.mustDo(200, "PATCH", fmt.Sprintf("/api/setlists/%d", l), map[string]any{"gig_date": time.Now().AddDate(0, 0, 2).Format("2006-01-02")}, nil)
	dave.mustDo(200, "PUT", fmt.Sprintf("/api/setlists/%d/groups/%d", l, gid), map[string]any{"permission": "view"}, nil)
	_ = daveID

	var recs Recommendations
	alice.mustDo(200, "GET", "/api/recommendations", nil, &recs)
	if len(recs.Songs) == 0 {
		t.Fatal("no recommendations")
	}
	reasons := func(r Rec) []string {
		var k []string
		for _, x := range r.Reasons {
			k = append(k, x.Kind)
		}
		return k
	}
	first := recs.Songs[0]
	if first.Song.Title != "Gig Song" || reasons(first)[0] != "gig" || first.Reasons[0].Group == nil || first.Reasons[0].Group.Name != "Hounds" {
		t.Fatalf("first should be the gig song: %+v %v", first.Song.Title, reasons(first))
	}
	var titles []string
	perArtist := map[string]int{}
	for _, r := range recs.Songs {
		titles = append(titles, r.Song.Title)
		perArtist[r.Song.Artist]++
		if r.Song.Title == "Creep" {
			t.Fatalf("recommended a song alice has")
		}
		if r.Reasons[len(r.Reasons)-1].Kind != "source" {
			t.Fatalf("no source reason: %v", reasons(r))
		}
	}
	if perArtist["Radiohead"] != 2 {
		t.Fatalf("diversity: %v", titles)
	}
	if recs.Songs[1].Song.Title != "Wonderwall" {
		t.Fatalf("second should be wonderwall (two friends' favourite): %v", titles)
	}
	ww2 := recs.Songs[1]
	if ww2.Reasons[0].Kind != "friend_favs" || len(ww2.Reasons[0].People) != 2 || ww2.Versions != 2 {
		t.Fatalf("wonderwall reasons: %+v", ww2.Reasons)
	}
	var rh *Rec
	for i := range recs.Songs {
		if recs.Songs[i].Song.Artist == "Radiohead" {
			x := recs.Songs[i] // a copy: decoding again reuses the slice
			rh = &x
			break
		}
	}
	if k := reasons(*rh); k[0] != "top_artist" || rh.Reasons[0].Count != 3 || !strings.Contains(strings.Join(k, ","), "chords_known") {
		t.Fatalf("radiohead reasons: %v", rh.Reasons)
	}
	if len(recs.Artists) == 0 || recs.Artists[0].Name != "Portishead" || recs.Artists[0].Because[0] != "Radiohead" {
		t.Fatalf("artists: %+v", recs.Artists)
	}

	// Carol stops sharing favourites: Wonderwall drops to one friend.
	carol.prefs(map[string]any{"favorites": false})
	e.store.forgetRecs(aliceID)
	alice.mustDo(200, "GET", "/api/recommendations", nil, &recs)
	for _, r := range recs.Songs {
		if r.Song.Title == "Wonderwall" && len(r.Reasons[0].People) != 1 {
			t.Fatalf("carol's hidden favourite still counts: %+v", r.Reasons)
		}
	}

	// Dismiss: gone, and stays gone; other songs by that artist drop.
	alice.mustDo(204, "POST", "/api/recommendations/dismiss", map[string]any{"key": rh.Key, "artist_key": rh.ArtistKey}, nil)
	alice.mustDo(200, "GET", "/api/recommendations", nil, &recs)
	for _, r := range recs.Songs {
		if r.Key == rh.Key {
			t.Fatalf("dismissed song still recommended")
		}
		if r.Song.Artist == "Radiohead" && r.Score >= rh.Score {
			t.Fatalf("feedback didn't lower similar songs: %v >= %v", r.Score, rh.Score)
		}
	}
	alice.mustDo(204, "POST", "/api/recommendations/dismiss", map[string]any{"key": "artist:" + recs.Artists[0].Key}, nil)
	alice.mustDo(200, "GET", "/api/recommendations", nil, &recs)
	for _, a := range recs.Artists {
		if a.Name == "Portishead" {
			t.Fatalf("dismissed artist still recommended")
		}
	}
	for _, r := range recs.Songs {
		if r.Song.Artist == "Portishead" {
			t.Fatalf("dismissed artist's song still recommended")
		}
	}
	alice.mustDo(204, "DELETE", "/api/recommendations/dismiss", map[string]any{"key": rh.Key}, nil)

	// The home screen shows them too.
	var h Home
	alice.mustDo(200, "GET", "/api/home", nil, &h)
	if len(h.ForYou) == 0 || h.Friends.Friends != 2 {
		t.Fatalf("home social: %+v %+v", h.ForYou, h.Friends)
	}
}

func TestMigration15To16(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:15] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 15")
	for _, q := range []string{
		`INSERT INTO users (id, username, created_at) VALUES (1, 'old', '2026-01-01T00:00:00Z'), (2, 'mate', '2026-01-01T00:00:00Z')`,
		`INSERT INTO songs (owner_id, title, content, created_at, updated_at) VALUES (2, 'Old song', '[ch]G[/ch] x', '2026-01-01T00:00:00Z', 'x')`,
		`INSERT INTO invites (token_hash, created_by, created_at) VALUES ('h', 1, '2026-01-01T00:00:00Z')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var v, befriend int
	s.db.QueryRow("PRAGMA user_version").Scan(&v)
	if v != len(migrations) {
		t.Fatalf("version %d", v)
	}
	s.db.QueryRow("SELECT befriend FROM invites").Scan(&befriend)
	if befriend != 0 {
		t.Fatal("old invites must not befriend")
	}
	song, err := s.GetSong(2, 1)
	if err != nil || song.ForkedFrom != nil {
		t.Fatalf("song: %+v %v", song, err)
	}
	p, err := s.socialPrefs(1)
	if err != nil || p != defaultSocialPrefs() || p.Practice || p.ShareLibrary || p.PrivateTitles {
		t.Fatalf("default prefs: %+v", p)
	}
	page, err := s.Feed(1, FeedOptions{})
	if err != nil || len(page.Cards) != 0 {
		t.Fatalf("feed: %+v %v", page, err)
	}
	checkIndex(t, s)
}

// TestFeedRecsSpeed times the feed and recommendations on a big server:
// 20k songs, 50 people, 100k activity rows, the viewer with 15 friends
// sharing libraries and a band.
func TestFeedRecsSpeed(t *testing.T) {
	if testing.Short() {
		t.Skip("slow")
	}
	s := newSearchStore(t)
	u := seedSearchCorpus(t, s, 20000)
	var users []int64
	rows, _ := s.db.Query("SELECT id FROM users ORDER BY id")
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		users = append(users, id)
	}
	rows.Close()
	for i := len(users); i < 50; i++ {
		users = append(users, mkUser(t, s, fmt.Sprintf("x%02d", i)))
	}
	rng := rand.New(rand.NewSource(2))
	tx, _ := s.db.Begin()
	ts := time.Now().UTC()
	for _, f := range users[1:16] {
		a, b := pair(u, f)
		tx.Exec("INSERT INTO friendships (user_a, user_b, status, requested_by, created_at, accepted_at) VALUES (?,?,'accepted',?,?,?)", a, b, a, now(), now())
		tx.Exec("INSERT INTO social_prefs (user_id, share_library, practice_since, show_private_titles, updated_at) VALUES (?,?,?,?,?)",
			f, rng.Intn(3) > 0, "", rng.Intn(2), now())
	}
	// Other friendships among everyone else.
	for i := 0; i < 120; i++ {
		a, b := pair(users[1+rng.Intn(49)], users[1+rng.Intn(49)])
		if a != b {
			tx.Exec("INSERT OR IGNORE INTO friendships (user_a, user_b, status, requested_by, created_at, accepted_at) VALUES (?,?,'accepted',?,?,?)", a, b, a, now(), now())
		}
	}
	var songIDs []int64
	r2, _ := tx.Query("SELECT id, owner_id FROM songs")
	owner := map[int64]int64{}
	for r2.Next() {
		var id, o int64
		r2.Scan(&id, &o)
		songIDs = append(songIDs, id)
		owner[id] = o
	}
	r2.Close()
	kinds := []string{ActSongAdded, ActSongAdded, ActPractice, ActPractice, ActPractice, ActFavorite}
	stmt, _ := tx.Prepare("INSERT INTO activity (actor_id, kind, song_id, meta, at) VALUES (?,?,?,'{}',?)")
	for i := range 100000 {
		sid := songIDs[rng.Intn(len(songIDs))]
		actor := owner[sid]
		k := kinds[rng.Intn(len(kinds))]
		if k != ActSongAdded {
			actor = users[rng.Intn(len(users))]
		}
		at := ts.Add(-time.Duration(i) * 90 * time.Second).Format(time.RFC3339)
		stmt.Exec(actor, k, sid, at)
		if k == ActFavorite && i%3 == 0 {
			tx.Exec("INSERT OR IGNORE INTO user_song_prefs (user_id, song_id, favorite) VALUES (?,?,1)", actor, sid)
		}
	}
	stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	s.db.Exec("ANALYZE")

	median := func(name string, f func()) time.Duration {
		var times []time.Duration
		for range 9 {
			start := time.Now()
			f()
			times = append(times, time.Since(start))
		}
		sort.Slice(times, func(a, b int) bool { return times[a] < times[b] })
		med := times[len(times)/2]
		t.Logf("%s: median %.2fms, max %.2fms", name, float64(med.Microseconds())/1000, float64(times[len(times)-1].Microseconds())/1000)
		return med
	}
	var page FeedPage
	feed := median("feed page", func() {
		var err error
		if page, err = s.Feed(u, FeedOptions{Limit: 20}); err != nil {
			t.Fatal(err)
		}
	})
	if len(page.Cards) != 20 || page.Next == "" {
		t.Fatalf("feed: %d cards", len(page.Cards))
	}
	next := median("feed page 2", func() {
		if _, err := s.Feed(u, FeedOptions{Limit: 20, Before: page.Next}); err != nil {
			t.Fatal(err)
		}
	})
	var recs Recommendations
	cold := median("recommendations (no cache)", func() {
		s.forgetRecs(u)
		var err error
		if recs, err = s.Recommendations(u, false); err != nil {
			t.Fatal(err)
		}
	})
	warm := median("recommendations (cached)", func() {
		if _, err := s.Recommendations(u, false); err != nil {
			t.Fatal(err)
		}
	})
	t.Logf("%d recs, %d artists", len(recs.Songs), len(recs.Artists))
	if len(recs.Songs) == 0 {
		t.Fatal("no recommendations")
	}
	for name, d := range map[string]time.Duration{"feed": feed, "feed page 2": next, "recs": cold, "recs cached": warm} {
		if d > 30*time.Millisecond {
			t.Errorf("%s took %v (median), want < 30ms", name, d)
		}
	}
}
