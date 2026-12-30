package main

// Friends on this server, and what friends get to see.
//
// A friendship is mutual: one person asks, the other accepts (a row in
// friendships, user_a < user_b, pending until accepted). Either can end it
// at any time (DELETE), which takes away everything seen through it at
// once: the feed, the profile, recommendations, search and songVisible all
// read friendships live. Bandmates aren't friends automatically, but are
// suggested ("people you play with"), as are people who joined through
// your invite links. Someone can hide a person from their suggestions
// (friend_hidden): that person isn't suggested to them, can't send them
// requests, and any pending request from them goes.
//
// Privacy (social_prefs; a missing row means the defaults):
//
//   - activity:       friends and bandmates see my activity at all (on)
//   - adds:           songs I add, import or copy (on)
//   - favorites:      songs I favourite (on; friends only)
//   - practice:       songs I open (OFF; friends only)
//   - setlists:       setlists and gigs I make (on) — only ever ones the
//                     viewer can open (setlistVisible)
//   - private_titles: friends may see "added Creep by Radiohead" (no link)
//                     for my songs they can't open (off: those are left out)
//   - share_library:  friends can open my songs (off; view only, through
//                     songVisible)
//
// Each kind of activity remembers since when it's been on (the *_since
// columns): turning a kind off hides all of it, past included, and turning
// it on only shows what happens from then on, so switching practice on
// never reveals what you practised last month.

import (
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
)

// SocialPrefs is what a person lets friends see.
type SocialPrefs struct {
	Activity      bool `json:"activity"`
	Adds          bool `json:"adds"`
	Favorites     bool `json:"favorites"`
	Practice      bool `json:"practice"`
	Setlists      bool `json:"setlists"`
	PrivateTitles bool `json:"private_titles"`
	ShareLibrary  bool `json:"share_library"`

	// When each kind was turned on: "" = all along; only set when on.
	addsSince, favoritesSince, practiceSince, setlistsSince string
	feedSeenAt                                              string
}

func defaultSocialPrefs() SocialPrefs {
	return SocialPrefs{Activity: true, Adds: true, Favorites: true, Setlists: true}
}

const socialPrefCols = `user_id, activity, adds_since, favorites_since, practice_since, setlists_since, show_private_titles, share_library, COALESCE(feed_seen_at, '')`

func scanSocialPrefs(row scanner) (int64, SocialPrefs, error) {
	var id int64
	var p SocialPrefs
	var adds, favs, practice, lists sql.NullString
	err := row.Scan(&id, &p.Activity, &adds, &favs, &practice, &lists, &p.PrivateTitles, &p.ShareLibrary, &p.feedSeenAt)
	p.Adds, p.addsSince = adds.Valid, adds.String
	p.Favorites, p.favoritesSince = favs.Valid, favs.String
	p.Practice, p.practiceSince = practice.Valid, practice.String
	p.Setlists, p.setlistsSince = lists.Valid, lists.String
	return id, p, err
}

// socialPrefs reads a person's settings (the defaults when they never set any).
func (s *Store) socialPrefs(user int64) (SocialPrefs, error) {
	_, p, err := scanSocialPrefs(s.db.QueryRow("SELECT "+socialPrefCols+" FROM social_prefs WHERE user_id = ?", user))
	if errors.Is(err, sql.ErrNoRows) {
		return defaultSocialPrefs(), nil
	}
	return p, err
}

// socialPrefsOf reads several people's settings at once.
func (s *Store) socialPrefsOf(ids []int64) (map[int64]SocialPrefs, error) {
	out := make(map[int64]SocialPrefs, len(ids))
	for _, id := range ids {
		out[id] = defaultSocialPrefs()
	}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.db.Query("SELECT " + socialPrefCols + " FROM social_prefs WHERE user_id IN (" + idList(ids) + ")")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		id, p, err := scanSocialPrefs(rows)
		if err != nil {
			return nil, err
		}
		out[id] = p
	}
	return out, rows.Err()
}

// SocialPrefsPatch changes some settings; nil = leave alone.
type SocialPrefsPatch struct {
	Activity      *bool `json:"activity"`
	Adds          *bool `json:"adds"`
	Favorites     *bool `json:"favorites"`
	Practice      *bool `json:"practice"`
	Setlists      *bool `json:"setlists"`
	PrivateTitles *bool `json:"private_titles"`
	ShareLibrary  *bool `json:"share_library"`
}

func (s *Store) PatchSocialPrefs(user int64, p SocialPrefsPatch) (SocialPrefs, error) {
	cur, err := s.socialPrefs(user)
	if err != nil {
		return cur, err
	}
	ts := now()
	// A kind turned on starts now; one turned off forgets when it started.
	toggle := func(on *bool, was bool, since *string) {
		if on == nil || *on == was {
			return
		}
		if *on {
			*since = ts
		} else {
			*since = ""
		}
	}
	next := cur
	set := func(dst *bool, v *bool) {
		if v != nil {
			*dst = *v
		}
	}
	toggle(p.Adds, cur.Adds, &next.addsSince)
	toggle(p.Favorites, cur.Favorites, &next.favoritesSince)
	toggle(p.Practice, cur.Practice, &next.practiceSince)
	toggle(p.Setlists, cur.Setlists, &next.setlistsSince)
	set(&next.Activity, p.Activity)
	set(&next.Adds, p.Adds)
	set(&next.Favorites, p.Favorites)
	set(&next.Practice, p.Practice)
	set(&next.Setlists, p.Setlists)
	set(&next.PrivateTitles, p.PrivateTitles)
	set(&next.ShareLibrary, p.ShareLibrary)
	since := func(on bool, v string) any {
		if !on {
			return nil
		}
		return v
	}
	_, err = s.db.Exec(`INSERT INTO social_prefs (user_id, activity, adds_since, favorites_since, practice_since, setlists_since,
		show_private_titles, share_library, updated_at) VALUES (?,?,?,?,?,?,?,?,?)
		ON CONFLICT (user_id) DO UPDATE SET activity = excluded.activity, adds_since = excluded.adds_since,
		favorites_since = excluded.favorites_since, practice_since = excluded.practice_since, setlists_since = excluded.setlists_since,
		show_private_titles = excluded.show_private_titles, share_library = excluded.share_library, updated_at = excluded.updated_at`,
		user, next.Activity, since(next.Adds, next.addsSince), since(next.Favorites, next.favoritesSince),
		since(next.Practice, next.practiceSince), since(next.Setlists, next.setlistsSince), next.PrivateTitles, next.ShareLibrary, ts)
	if err != nil {
		return cur, err
	}
	if p.ShareLibrary != nil && *p.ShareLibrary != cur.ShareLibrary {
		// What friends can open changed: their recommendations too.
		ids, _ := s.friendIDs(user)
		s.forgetRecs(append(ids, user)...)
	}
	return next, nil
}

// ---- Friendships ----

// Friend statuses, as one person sees another.
const (
	FriendNone     = "none"
	FriendFriends  = "friends"
	FriendIncoming = "incoming" // they asked me
	FriendOutgoing = "outgoing" // I asked them
	FriendSelf     = "self"
)

var (
	errFriendSelf    = userError("that's you")
	errFriendBlocked = userError("you can't send a friend request to this person")
)

func pair(a, b int64) (int64, int64) {
	if a < b {
		return a, b
	}
	return b, a
}

func idList(ids []int64) string {
	parts := make([]string, len(ids))
	for i, id := range ids {
		parts[i] = strconv.FormatInt(id, 10)
	}
	return strings.Join(parts, ",")
}

// friendIDs: my accepted friends.
func (s *Store) friendIDs(user int64) ([]int64, error) {
	rows, err := s.db.Query(`SELECT user_b FROM friendships WHERE user_a = @u AND status = 'accepted'
		UNION ALL SELECT user_a FROM friendships WHERE user_b = @u AND status = 'accepted'`, sql.Named("u", user))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// friendStatus: how me sees other, and since when they've been friends.
func (s *Store) friendStatus(me, other int64) (status, since string, err error) {
	if me == other {
		return FriendSelf, "", nil
	}
	a, b := pair(me, other)
	var st string
	var by int64
	var acc sql.NullString
	err = s.db.QueryRow("SELECT status, requested_by, accepted_at FROM friendships WHERE user_a = ? AND user_b = ?", a, b).Scan(&st, &by, &acc)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return FriendNone, "", nil
	case err != nil:
		return "", "", err
	case st == "accepted":
		return FriendFriends, acc.String, nil
	case by == me:
		return FriendOutgoing, "", nil
	}
	return FriendIncoming, "", nil
}

func (s *Store) hiddenEitherWay(a, b int64) (bool, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM friend_hidden WHERE (user_id = ? AND hidden_id = ?) OR (user_id = ? AND hidden_id = ?)`,
		a, b, b, a).Scan(&n)
	return n > 0, err
}

// RequestFriend asks other to be friends, or accepts their request if
// they already asked. Returns the new status.
func (s *Store) RequestFriend(me, other int64) (string, error) {
	if me == other {
		return "", errFriendSelf
	}
	if _, err := s.GetUser(other); err != nil {
		return "", err
	}
	st, _, err := s.friendStatus(me, other)
	if err != nil {
		return "", err
	}
	switch st {
	case FriendFriends, FriendOutgoing:
		return st, nil
	case FriendIncoming:
		return s.AcceptFriend(me, other)
	}
	if hidden, err := s.hiddenEitherWay(me, other); err != nil {
		return "", err
	} else if hidden {
		// Asking someone you hid un-hides them; someone who hid you can't be asked.
		var mine int
		s.db.QueryRow("SELECT COUNT(*) FROM friend_hidden WHERE user_id = ? AND hidden_id = ?", other, me).Scan(&mine)
		if mine > 0 {
			return "", errFriendBlocked
		}
		if _, err := s.db.Exec("DELETE FROM friend_hidden WHERE user_id = ? AND hidden_id = ?", me, other); err != nil {
			return "", err
		}
	}
	a, b := pair(me, other)
	_, err = s.db.Exec(`INSERT INTO friendships (user_a, user_b, status, requested_by, created_at) VALUES (?,?,'pending',?,?)
		ON CONFLICT DO NOTHING`, a, b, me, now())
	if err != nil {
		return "", err
	}
	return FriendOutgoing, nil
}

// AcceptFriend accepts other's pending request.
func (s *Store) AcceptFriend(me, other int64) (string, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	if err := acceptFriendTx(tx, me, other, "pending"); err != nil {
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	s.forgetRecs(me, other)
	return FriendFriends, nil
}

// acceptFriendTx makes me and other friends: from their pending request,
// or (from = "") outright, as an invite does. me is the one accepting.
func acceptFriendTx(tx *sql.Tx, me, other int64, from string) error {
	a, b := pair(me, other)
	ts := now()
	var res sql.Result
	var err error
	if from == "pending" {
		res, err = tx.Exec(`UPDATE friendships SET status = 'accepted', accepted_at = ?
			WHERE user_a = ? AND user_b = ? AND status = 'pending' AND requested_by = ?`, ts, a, b, other)
	} else {
		res, err = tx.Exec(`INSERT INTO friendships (user_a, user_b, status, requested_by, created_at, accepted_at)
			VALUES (?,?,'accepted',?,?,?) ON CONFLICT (user_a, user_b) DO UPDATE SET status = 'accepted', accepted_at = excluded.accepted_at
			WHERE status = 'pending'`, a, b, other, ts, ts)
	}
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		if from == "pending" {
			return ErrNotFound
		}
		return nil // friends already
	}
	if _, err := tx.Exec("DELETE FROM friend_hidden WHERE (user_id = ? AND hidden_id = ?) OR (user_id = ? AND hidden_id = ?)", me, other, other, me); err != nil {
		return err
	}
	return addActivity(tx, activityRow{actor: me, kind: ActFriends, other: &other})
}

// RemoveFriend ends a friendship, declines their request or cancels mine.
func (s *Store) RemoveFriend(me, other int64) error {
	a, b := pair(me, other)
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.Exec("DELETE FROM friendships WHERE user_a = ? AND user_b = ?", a, b)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	// "Sam and Bob are now friends" goes with it.
	if _, err := tx.Exec(`DELETE FROM activity WHERE kind = 'friends' AND ((actor_id = ? AND other_id = ?) OR (actor_id = ? AND other_id = ?))`,
		me, other, other, me); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.forgetRecs(me, other)
	return nil
}

// HideFromSuggestions: never suggest other to me; their pending request goes.
func (s *Store) HideFromSuggestions(me, other int64, hide bool) error {
	if me == other {
		return errFriendSelf
	}
	if _, err := s.GetUser(other); err != nil {
		return err
	}
	if !hide {
		_, err := s.db.Exec("DELETE FROM friend_hidden WHERE user_id = ? AND hidden_id = ?", me, other)
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec("INSERT INTO friend_hidden (user_id, hidden_id, created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING", me, other, now()); err != nil {
		return err
	}
	a, b := pair(me, other)
	if _, err := tx.Exec("DELETE FROM friendships WHERE user_a = ? AND user_b = ? AND status = 'pending'", a, b); err != nil {
		return err
	}
	return tx.Commit()
}

// FriendEntry is a person in one of the friends lists.
type FriendEntry struct {
	Person
	Status string `json:"status"`
	// friends: since when; requests: when it was sent.
	Since string `json:"since,omitempty"`
	// Bands we're both in.
	Bands []GroupRef `json:"bands"`
	// They share their library with friends (friends only).
	SharesLibrary bool `json:"shares_library,omitempty"`
	// Why they're suggested: band (we play together), invited (joined
	// through my invite), inviter (I joined through theirs).
	Reason string `json:"reason,omitempty"`
}

type FriendsOverview struct {
	Friends     []FriendEntry `json:"friends"`
	Incoming    []FriendEntry `json:"incoming"`
	Outgoing    []FriendEntry `json:"outgoing"`
	Suggestions []FriendEntry `json:"suggestions"`
	// Everyone else on the server (the people directory).
	People []FriendEntry `json:"people"`
	Hidden []Person      `json:"hidden"`
}

// Friends gathers everything the friends page shows.
func (s *Store) Friends(me int64) (FriendsOverview, error) {
	ov := FriendsOverview{Friends: []FriendEntry{}, Incoming: []FriendEntry{}, Outgoing: []FriendEntry{},
		Suggestions: []FriendEntry{}, People: []FriendEntry{}, Hidden: []Person{}}
	people := map[int64]*FriendEntry{}
	var order []int64
	rows, err := s.db.Query(`SELECT id, username, display_name FROM users WHERE id != ? ORDER BY COALESCE(NULLIF(display_name, ''), username) COLLATE NOCASE`, me)
	if err != nil {
		return ov, err
	}
	for rows.Next() {
		e := &FriendEntry{Status: FriendNone, Bands: []GroupRef{}}
		if err := rows.Scan(&e.ID, &e.Username, &e.DisplayName); err != nil {
			rows.Close()
			return ov, err
		}
		people[e.ID] = e
		order = append(order, e.ID)
	}
	rows.Close()

	rows, err = s.db.Query(`SELECT CASE WHEN user_a = @u THEN user_b ELSE user_a END, status, requested_by, created_at, COALESCE(accepted_at, '')
		FROM friendships WHERE user_a = @u OR user_b = @u`, sql.Named("u", me))
	if err != nil {
		return ov, err
	}
	for rows.Next() {
		var other, by int64
		var st, created, accepted string
		if err := rows.Scan(&other, &st, &by, &created, &accepted); err != nil {
			rows.Close()
			return ov, err
		}
		e := people[other]
		if e == nil {
			continue
		}
		switch {
		case st == "accepted":
			e.Status, e.Since = FriendFriends, accepted
		case by == me:
			e.Status, e.Since = FriendOutgoing, created
		default:
			e.Status, e.Since = FriendIncoming, created
		}
	}
	rows.Close()

	// Bands in common.
	rows, err = s.db.Query(`SELECT o.user_id, g.id, g.name, g.emoji, g.color FROM group_members me
		JOIN group_members o ON o.group_id = me.group_id AND o.user_id != me.user_id
		JOIN groups g ON g.id = me.group_id WHERE me.user_id = ? ORDER BY g.name COLLATE NOCASE`, me)
	if err != nil {
		return ov, err
	}
	for rows.Next() {
		var uid int64
		var g GroupRef
		if err := rows.Scan(&uid, &g.ID, &g.Name, &g.Emoji, &g.Color); err != nil {
			rows.Close()
			return ov, err
		}
		if e := people[uid]; e != nil {
			e.Bands = append(e.Bands, g)
		}
	}
	rows.Close()

	// Invites: people who joined with my links, and whoever's link I used.
	invited := map[int64]string{}
	rows, err = s.db.Query(`SELECT u.id, 'invited' FROM users u JOIN invites i ON i.id = u.invite_id WHERE i.created_by = @u
		UNION ALL SELECT i.created_by, 'inviter' FROM users u JOIN invites i ON i.id = u.invite_id WHERE u.id = @u AND i.created_by IS NOT NULL`,
		sql.Named("u", me))
	if err != nil {
		return ov, err
	}
	for rows.Next() {
		var id int64
		var why string
		if err := rows.Scan(&id, &why); err != nil {
			rows.Close()
			return ov, err
		}
		invited[id] = why
	}
	rows.Close()

	hidden := map[int64]bool{}
	rows, err = s.db.Query(`SELECT hidden_id, 1 FROM friend_hidden WHERE user_id = @u UNION ALL SELECT user_id, 0 FROM friend_hidden WHERE hidden_id = @u`, sql.Named("u", me))
	if err != nil {
		return ov, err
	}
	for rows.Next() {
		var id int64
		var mine bool
		if err := rows.Scan(&id, &mine); err != nil {
			rows.Close()
			return ov, err
		}
		hidden[id] = true
		if e := people[id]; mine && e != nil {
			ov.Hidden = append(ov.Hidden, e.Person)
		}
	}
	rows.Close()

	var friendIDs []int64
	for _, id := range order {
		if people[id].Status == FriendFriends {
			friendIDs = append(friendIDs, id)
		}
	}
	prefs, err := s.socialPrefsOf(friendIDs)
	if err != nil {
		return ov, err
	}

	for _, id := range order {
		e := people[id]
		switch e.Status {
		case FriendFriends:
			e.SharesLibrary = prefs[id].ShareLibrary
			ov.Friends = append(ov.Friends, *e)
		case FriendIncoming:
			ov.Incoming = append(ov.Incoming, *e)
		case FriendOutgoing:
			ov.Outgoing = append(ov.Outgoing, *e)
		default:
			if !hidden[id] {
				if why, ok := invited[id]; ok {
					e.Reason = why
				} else if len(e.Bands) > 0 {
					e.Reason = "band"
				}
				if e.Reason != "" {
					ov.Suggestions = append(ov.Suggestions, *e)
				}
			}
		}
		if e.Status == FriendNone && !hidden[id] {
			ov.People = append(ov.People, *e)
		}
	}
	// Invites first, then the most bands in common.
	rank := func(e FriendEntry) int {
		if e.Reason == "invited" || e.Reason == "inviter" {
			return 1000
		}
		return len(e.Bands)
	}
	slices.SortStableFunc(ov.Suggestions, func(a, b FriendEntry) int { return rank(b) - rank(a) })
	slices.SortStableFunc(ov.Incoming, func(a, b FriendEntry) int { return strings.Compare(b.Since, a.Since) })
	return ov, nil
}

// SocialCounts: the badges.
type SocialCounts struct {
	Requests int `json:"requests"` // friend requests waiting for me
	Feed     int `json:"feed"`     // feed cards I haven't seen (capped)
}

func (s *Store) SocialCounts(me int64) (SocialCounts, error) {
	var c SocialCounts
	if err := s.db.QueryRow(`SELECT (SELECT COUNT(*) FROM friendships WHERE user_a = @u AND status = 'pending' AND requested_by != @u)
		+ (SELECT COUNT(*) FROM friendships WHERE user_b = @u AND status = 'pending' AND requested_by != @u)`, sql.Named("u", me)).Scan(&c.Requests); err != nil {
		return c, err
	}
	page, err := s.Feed(me, FeedOptions{Limit: feedUnreadCap})
	if err != nil {
		return c, err
	}
	c.Feed = page.Unread
	return c, nil
}

// MarkFeedSeen: everything in the feed until now has been seen.
func (s *Store) MarkFeedSeen(me int64) error {
	ts := now()
	_, err := s.db.Exec(`INSERT INTO social_prefs (user_id, adds_since, favorites_since, setlists_since, feed_seen_at, updated_at)
		VALUES (?, '', '', '', ?, ?) ON CONFLICT (user_id) DO UPDATE SET feed_seen_at = excluded.feed_seen_at`, me, ts, ts)
	return err
}

// ---- Profiles ----

type ProfileArtist struct {
	ID    *int64 `json:"id"`
	Name  string `json:"name"`
	Image string `json:"image"`
	Count int    `json:"count"`
}

type BothKnow struct {
	Title   string `json:"title"`
	Artist  string `json:"artist"`
	MyID    int64  `json:"my_id"`              // my version
	TheirID *int64 `json:"their_id,omitempty"` // theirs, when I can open it
}

type Profile struct {
	Person
	Status    string `json:"status"`
	Since     string `json:"since,omitempty"`
	CreatedAt string `json:"created_at"`
	// Bands we're both in.
	Bands         []GroupRef `json:"bands"`
	SharesLibrary bool       `json:"shares_library"`
	HiddenByMe    bool       `json:"hidden_by_me"`
	// Their songs I can open (one per song, newest first), and how many.
	Library      []Song          `json:"library"`
	LibraryCount int             `json:"library_count"`
	Activity     []FeedCard      `json:"activity"`
	TopArtists   []ProfileArtist `json:"top_artists"`
	BothKnow     []BothKnow      `json:"both_know"`
	BothCount    int             `json:"both_count"`
}

const profileLibrary = 60

// Profile is what me sees of the person called username.
func (s *Store) Profile(me int64, username string) (Profile, error) {
	u, err := s.GetUserByUsername(username)
	if err != nil {
		return Profile{}, err
	}
	p := Profile{Person: Person{ID: u.ID, Username: u.Username, DisplayName: u.DisplayName}, CreatedAt: u.CreatedAt,
		Bands: []GroupRef{}, Library: []Song{}, Activity: []FeedCard{}, TopArtists: []ProfileArtist{}, BothKnow: []BothKnow{}}
	if p.Status, p.Since, err = s.friendStatus(me, u.ID); err != nil {
		return p, err
	}
	friends := p.Status == FriendFriends || p.Status == FriendSelf
	theirPrefs, err := s.socialPrefs(u.ID)
	if err != nil {
		return p, err
	}
	p.SharesLibrary = friends && theirPrefs.ShareLibrary
	var hidden int
	s.db.QueryRow("SELECT COUNT(*) FROM friend_hidden WHERE user_id = ? AND hidden_id = ?", me, u.ID).Scan(&hidden)
	p.HiddenByMe = hidden > 0

	rows, err := s.db.Query(`SELECT g.id, g.name, g.emoji, g.color FROM group_members a JOIN group_members b ON b.group_id = a.group_id
		JOIN groups g ON g.id = a.group_id WHERE a.user_id = ? AND b.user_id = ? ORDER BY g.name COLLATE NOCASE`, me, u.ID)
	if err != nil {
		return p, err
	}
	for rows.Next() {
		var g GroupRef
		if err := rows.Scan(&g.ID, &g.Name, &g.Emoji, &g.Color); err != nil {
			rows.Close()
			return p, err
		}
		p.Bands = append(p.Bands, g)
	}
	rows.Close()

	// Their songs I can open: songVisible decides, as everywhere.
	rows, err = s.db.Query(songSelect+`, COALESCE(a.image_path, '')`+songFrom+` LEFT JOIN artists a ON a.id = s.artist_id
		WHERE s.owner_id = @o AND `+songVisible+` ORDER BY s.created_at DESC, s.id DESC`, sql.Named("u", me), sql.Named("o", u.ID))
	if err != nil {
		return p, err
	}
	grp := newSongGrouper()
	artists := map[string]*ProfileArtist{}
	var artistOrder []string
	var visible []homeCand
	for rows.Next() {
		var image string
		song, err := scanSong(extraScanner{rows, []any{&image}}, false)
		if err != nil {
			rows.Close()
			return p, err
		}
		c := homeCand{id: song.ID, title: song.Title, artist: song.Artist, artistID: song.ArtistID, ugSongID: song.UGSongID}
		if !grp.add(c) {
			continue
		}
		visible = append(visible, c)
		p.LibraryCount++
		if len(p.Library) < profileLibrary {
			p.Library = append(p.Library, song)
		}
		if k := artistKey(song.ArtistID, song.Artist); k != "" {
			a := artists[k]
			if a == nil {
				a = &ProfileArtist{ID: song.ArtistID, Name: song.Artist}
				if image != "" && song.ArtistID != nil {
					a.Image = artistImageURL(*song.ArtistID, image)
				}
				artists[k] = a
				artistOrder = append(artistOrder, k)
			}
			a.Count++
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return p, err
	}
	for _, k := range artistOrder {
		p.TopArtists = append(p.TopArtists, *artists[k])
	}
	slices.SortStableFunc(p.TopArtists, func(a, b ProfileArtist) int { return b.Count - a.Count })
	if len(p.TopArtists) > 8 {
		p.TopArtists = p.TopArtists[:8]
	}

	// Songs we both know: my versions of their songs. Only songs of theirs I
	// can open, plus, for a friend who allows it, the titles of the rest.
	if me != u.ID {
		mine, err := s.homeCands(`SELECT `+homeCandCols+`, NULL FROM songs s WHERE s.owner_id = ? ORDER BY s.title COLLATE NOCASE`, me)
		if err != nil {
			return p, err
		}
		theirs := visible
		openable := map[int64]bool{}
		for _, c := range visible {
			openable[c.id] = true
		}
		if p.Status == FriendFriends && theirPrefs.PrivateTitles {
			all, err := s.homeCands(`SELECT `+homeCandCols+`, NULL FROM songs s WHERE s.owner_id = ? ORDER BY s.id DESC`, u.ID)
			if err != nil {
				return p, err
			}
			theirs = all
		}
		tg := newSongGrouper()
		byKey := map[string]homeCand{}
		for _, c := range theirs {
			for _, k := range tg.keys(c) {
				if _, ok := byKey[k]; !ok || openable[c.id] {
					byKey[k] = c
				}
			}
		}
		seen := newSongGrouper()
		for _, c := range mine {
			var match *homeCand
			for _, k := range seen.keys(c) {
				if t, ok := byKey[k]; ok {
					match = &t
					break
				}
			}
			if match == nil || !seen.add(c) {
				continue
			}
			p.BothCount++
			if len(p.BothKnow) < 24 {
				b := BothKnow{Title: c.title, Artist: c.artist, MyID: c.id}
				if openable[match.id] {
					id := match.id
					b.TheirID = &id
				}
				p.BothKnow = append(p.BothKnow, b)
			}
		}
	}

	page, err := s.Feed(me, FeedOptions{Limit: 8, Actor: u.ID})
	if err != nil {
		return p, err
	}
	p.Activity = page.Cards
	return p, nil
}

// artistKey names an artist for counting: its row, else its name.
func artistKey(id *int64, name string) string {
	if id != nil {
		return "a" + strconv.FormatInt(*id, 10)
	}
	if n := strings.ToLower(strings.TrimSpace(name)); n != "" {
		return "n" + n
	}
	return ""
}

// ---- HTTP ----

func (a *API) registerSocial(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/friends", a.friends)
	mux.HandleFunc("PUT /api/friends/{user}", a.putFriend)
	mux.HandleFunc("DELETE /api/friends/{user}", a.deleteFriend)
	mux.HandleFunc("PUT /api/friends/{user}/hide", a.hideFriend(true))
	mux.HandleFunc("DELETE /api/friends/{user}/hide", a.hideFriend(false))
	mux.HandleFunc("GET /api/social/prefs", a.getSocialPrefs)
	mux.HandleFunc("PATCH /api/social/prefs", a.patchSocialPrefs)
	mux.HandleFunc("GET /api/social/counts", a.socialCounts)
	mux.HandleFunc("GET /api/profile/{username}", a.profile)
	a.registerFeed(mux)
	a.registerRecs(mux)
}

func (a *API) friends(w http.ResponseWriter, r *http.Request) {
	ov, err := a.store.Friends(uid(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, ov)
}

func (a *API) putFriend(w http.ResponseWriter, r *http.Request) {
	target, ok := pathUser(w, r)
	if !ok {
		return
	}
	st, err := a.store.RequestFriend(uid(r), target)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": st})
}

func (a *API) deleteFriend(w http.ResponseWriter, r *http.Request) {
	target, ok := pathUser(w, r)
	if !ok {
		return
	}
	if err := a.store.RemoveFriend(uid(r), target); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) hideFriend(hide bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		target, ok := pathUser(w, r)
		if !ok {
			return
		}
		if err := a.store.HideFromSuggestions(uid(r), target, hide); err != nil {
			a.fail(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a *API) getSocialPrefs(w http.ResponseWriter, r *http.Request) {
	p, err := a.store.socialPrefs(uid(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (a *API) patchSocialPrefs(w http.ResponseWriter, r *http.Request) {
	var p SocialPrefsPatch
	if !decode(w, r, &p) {
		return
	}
	out, err := a.store.PatchSocialPrefs(uid(r), p)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *API) socialCounts(w http.ResponseWriter, r *http.Request) {
	c, err := a.store.SocialCounts(uid(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, c)
}

func (a *API) profile(w http.ResponseWriter, r *http.Request) {
	p, err := a.store.Profile(uid(r), r.PathValue("username"))
	if err != nil {
		a.fail(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, p)
}
