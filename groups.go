package main

// Groups, called "Bands" in the app: a set of users that songs and setlists
// can be shared with in one go. (Not band mode: that's the live session in
// band.go. A live session can invite a group, see BandHub.InviteGroup.)
//
// Roles: one owner, any number of admins, and members.
//
//   - Owner: everything, including deleting the group and handing it over.
//   - Admins: edit the details, add and remove members (not other admins or
//     the owner), make and revoke invite links, take items off the group.
//   - Members: see what's shared with the group, share their own songs and
//     setlists with it, let it see their library, leave.
//
// Access through a group is resolved in SQL (see songVisible and friends in
// store.go); every rule goes through group_members, so leaving a group or
// deleting it takes the access away at once.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	GroupOwner  = "owner"
	GroupAdmin  = "admin"
	GroupMember = "member"
)

// A userError is a mistake in the request; the API answers 400 with it.
type userError string

func (e userError) Error() string { return string(e) }

var (
	errGroupName       = userError("give the band a name (up to 60 characters)")
	errGroupOwnerLeave = userError("hand the band over to someone else before leaving, or delete it")
	errGroupNotMember  = userError("that person isn't in the band")
	errGroupShareJoin  = userError("you can only share with bands you're in")
	errInviteExpired   = userError("this invite link has expired")
)

// GroupRef is a group as a badge: "via The Hounds".
type GroupRef struct {
	ID    int64  `json:"id"`
	Name  string `json:"name"`
	Emoji string `json:"emoji"`
	Color string `json:"color"`
}

func parseGroupRefs(s string) []GroupRef {
	if s == "" || s == "[]" {
		return nil
	}
	var refs []GroupRef
	if json.Unmarshal([]byte(s), &refs) != nil {
		return nil
	}
	return refs
}

type Group struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Color       string `json:"color"`
	Emoji       string `json:"emoji"`
	CreatedAt   string `json:"created_at"`
	UpdatedAt   string `json:"updated_at"`
	// The signed-in user's place in it.
	Role         string `json:"role"`
	ShareLibrary bool   `json:"share_library"`
	MemberCount  int    `json:"member_count"`
	// A few members, for the avatars in lists.
	Members []GroupMemberEntry `json:"members"`
}

type GroupMemberEntry struct {
	User         Person `json:"user"`
	Role         string `json:"role"`
	ShareLibrary bool   `json:"share_library"`
	JoinedAt     string `json:"joined_at"`
}

type GroupInvite struct {
	Token     string  `json:"token"`
	CreatedAt string  `json:"created_at"`
	ExpiresAt *string `json:"expires_at"`
	CreatedBy *Person `json:"created_by"`
}

type GroupDetail struct {
	Group
	Setlists []Setlist     `json:"setlists"` // shared with the group
	Invites  []GroupInvite `json:"invites"`  // admins and the owner only
}

// GroupShareEntry is one group's access to a song or setlist (Sharing()).
type GroupShareEntry struct {
	Group      GroupRef `json:"group"`
	Permission string   `json:"permission"`
	CreatedAt  string   `json:"created_at"`
	Member     bool     `json:"member"` // the owner is in it (else they can only remove it)
}

func roleRank(r string) int {
	switch r {
	case GroupOwner:
		return 3
	case GroupAdmin:
		return 2
	case GroupMember:
		return 1
	}
	return 0
}

// groupRole is the user's role in the group, or ErrNotFound if they aren't in
// it (the group's existence isn't confirmed to outsiders).
func (s *Store) groupRole(user, gid int64) (string, error) {
	var role string
	err := s.db.QueryRow("SELECT role FROM group_members WHERE group_id = ? AND user_id = ?", gid, user).Scan(&role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return role, err
}

// needRole: ErrNotFound for outsiders, ErrForbidden below min.
func (s *Store) needRole(user, gid int64, min string) (string, error) {
	role, err := s.groupRole(user, gid)
	if err != nil {
		return "", err
	}
	if roleRank(role) < roleRank(min) {
		return role, ErrForbidden
	}
	return role, nil
}

// ---- Details ----

// GroupInput holds a group's editable details; nil = leave alone.
type GroupInput struct {
	Name        *string `json:"name"`
	Description *string `json:"description"`
	Color       *string `json:"color"`
	Emoji       *string `json:"emoji"`
}

var colorRE = regexp.MustCompile(`^(#[0-9a-fA-F]{6}|[a-z]{1,16})?$`)

// clean trims and checks the input. create: the name is required.
func (in *GroupInput) clean(create bool) error {
	trim := func(p *string) {
		if p != nil {
			*p = strings.TrimSpace(*p)
		}
	}
	trim(in.Name)
	trim(in.Description)
	trim(in.Color)
	trim(in.Emoji)
	if (create && in.Name == nil) || (in.Name != nil && (*in.Name == "" || utf8.RuneCountInString(*in.Name) > 60)) {
		return errGroupName
	}
	if in.Description != nil && utf8.RuneCountInString(*in.Description) > 280 {
		return userError("keep the description under 280 characters")
	}
	if in.Color != nil && !colorRE.MatchString(*in.Color) {
		return userError("color must be a name like orange or #rrggbb")
	}
	if in.Emoji != nil && (utf8.RuneCountInString(*in.Emoji) > 8 || len(*in.Emoji) > 32) {
		return userError("the avatar is one emoji or a couple of letters")
	}
	return nil
}

func str(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func (s *Store) CreateGroup(user int64, in GroupInput) (int64, error) {
	if err := in.clean(true); err != nil {
		return 0, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	ts := now()
	res, err := tx.Exec("INSERT INTO groups (name, description, color, emoji, created_at, updated_at) VALUES (?,?,?,?,?,?)",
		*in.Name, str(in.Description), str(in.Color), str(in.Emoji), ts, ts)
	if err != nil {
		return 0, err
	}
	id, _ := res.LastInsertId()
	if _, err := tx.Exec("INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (?,?,?,?)", id, user, GroupOwner, ts); err != nil {
		return 0, err
	}
	if err := addActivity(tx, activityRow{actor: user, kind: ActBandJoined, group: &id, meta: map[string]any{"started": true}}); err != nil {
		return 0, err
	}
	return id, tx.Commit()
}

func (s *Store) UpdateGroup(user, gid int64, in GroupInput) error {
	if _, err := s.needRole(user, gid, GroupAdmin); err != nil {
		return err
	}
	if err := in.clean(false); err != nil {
		return err
	}
	var st setter
	if in.Name != nil {
		st.add("name", *in.Name)
	}
	if in.Description != nil {
		st.add("description", *in.Description)
	}
	if in.Color != nil {
		st.add("color", *in.Color)
	}
	if in.Emoji != nil {
		st.add("emoji", *in.Emoji)
	}
	if len(st.sets) == 0 {
		return nil
	}
	st.add("updated_at", now())
	_, err := s.db.Exec("UPDATE groups SET "+strings.Join(st.sets, ", ")+" WHERE id = ?", append(st.args, gid)...)
	return err
}

// DeleteGroup: owner only. Everything shared with the group stops being
// visible through it (the share rows go by cascade); copies people made stay.
func (s *Store) DeleteGroup(user, gid int64) error {
	if _, err := s.needRole(user, gid, GroupOwner); err != nil {
		return err
	}
	_, err := s.db.Exec("DELETE FROM groups WHERE id = ?", gid)
	return err
}

const groupCols = `g.id, g.name, g.description, g.color, g.emoji, g.created_at, g.updated_at, me.role, me.share_library,
	(SELECT COUNT(*) FROM group_members c WHERE c.group_id = g.id)`

func scanGroup(row scanner) (Group, error) {
	var g Group
	var lib int
	err := row.Scan(&g.ID, &g.Name, &g.Description, &g.Color, &g.Emoji, &g.CreatedAt, &g.UpdatedAt, &g.Role, &lib, &g.MemberCount)
	g.ShareLibrary = lib != 0
	g.Members = []GroupMemberEntry{}
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return g, err
}

// groupMembers lists the members of the given groups: owner, admins, then
// members by name.
func (s *Store) groupMembers(gids ...int64) (map[int64][]GroupMemberEntry, error) {
	out := map[int64][]GroupMemberEntry{}
	if len(gids) == 0 {
		return out, nil
	}
	ph := strings.TrimSuffix(strings.Repeat("?,", len(gids)), ",")
	args := make([]any, len(gids))
	for i, g := range gids {
		args[i] = g
	}
	rows, err := s.db.Query(`SELECT m.group_id, u.id, u.username, u.display_name, m.role, m.share_library, m.joined_at
		FROM group_members m JOIN users u ON u.id = m.user_id WHERE m.group_id IN (`+ph+`)
		ORDER BY m.group_id, CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
		COALESCE(NULLIF(u.display_name, ''), u.username) COLLATE NOCASE`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var gid int64
		var e GroupMemberEntry
		var lib int
		if err := rows.Scan(&gid, &e.User.ID, &e.User.Username, &e.User.DisplayName, &e.Role, &lib, &e.JoinedAt); err != nil {
			return nil, err
		}
		e.ShareLibrary = lib != 0
		out[gid] = append(out[gid], e)
	}
	return out, rows.Err()
}

// ListGroups returns the groups the user is in, with their members.
func (s *Store) ListGroups(user int64) ([]Group, error) {
	rows, err := s.db.Query(`SELECT `+groupCols+` FROM groups g JOIN group_members me ON me.group_id = g.id AND me.user_id = ?
		ORDER BY g.name COLLATE NOCASE, g.id`, user)
	if err != nil {
		return nil, err
	}
	groups := []Group{}
	var ids []int64
	for rows.Next() {
		g, err := scanGroup(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		groups = append(groups, g)
		ids = append(ids, g.ID)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	members, err := s.groupMembers(ids...)
	if err != nil {
		return nil, err
	}
	for i := range groups {
		if m := members[groups[i].ID]; m != nil {
			groups[i].Members = m
		}
	}
	return groups, nil
}

// GetGroup: members only.
func (s *Store) GetGroup(user, gid int64) (GroupDetail, error) {
	d := GroupDetail{Setlists: []Setlist{}, Invites: []GroupInvite{}}
	g, err := scanGroup(s.db.QueryRow(`SELECT `+groupCols+` FROM groups g JOIN group_members me ON me.group_id = g.id AND me.user_id = ?
		WHERE g.id = ?`, user, gid))
	if err != nil {
		return d, err
	}
	members, err := s.groupMembers(gid)
	if err != nil {
		return d, err
	}
	if m := members[gid]; m != nil {
		g.Members = m
	}
	d.Group = g

	rows, err := s.db.Query(setlistSelect+` JOIN setlist_group_shares gsl ON gsl.setlist_id = l.id AND gsl.group_id = @g
		WHERE `+setlistVisible+` ORDER BY l.name COLLATE NOCASE`, sql.Named("u", user), sql.Named("g", gid))
	if err != nil {
		return d, err
	}
	for rows.Next() {
		l, err := scanSetlist(rows)
		if err != nil {
			rows.Close()
			return d, err
		}
		d.Setlists = append(d.Setlists, l)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return d, err
	}

	if roleRank(g.Role) >= roleRank(GroupAdmin) {
		if d.Invites, err = s.groupInvites(gid); err != nil {
			return d, err
		}
	}
	return d, nil
}

// GroupLibrary is every song the group gives its members: songs shared with
// it, and the libraries of members who share theirs. Shared lists which of
// them were shared with the group one by one.
type GroupLibrary struct {
	Songs  []Song  `json:"songs"`
	Shared []int64 `json:"shared"`
}

func (s *Store) GroupLibrary(user, gid int64) (GroupLibrary, error) {
	lib := GroupLibrary{Songs: []Song{}, Shared: []int64{}}
	if _, err := s.groupRole(user, gid); err != nil {
		return lib, err
	}
	rows, err := s.db.Query(songSelect+songFrom+` WHERE
		EXISTS (SELECT 1 FROM song_group_shares b WHERE b.song_id = s.id AND b.group_id = @g)
		OR (s.draft = 0 AND EXISTS (SELECT 1 FROM group_members b WHERE b.group_id = @g AND b.user_id = s.owner_id AND b.share_library = 1))
		ORDER BY s.artist COLLATE NOCASE, s.title COLLATE NOCASE`, sql.Named("u", user), sql.Named("g", gid))
	if err != nil {
		return lib, err
	}
	if lib.Songs, err = scanSongs(rows); err != nil {
		return lib, err
	}
	rows, err = s.db.Query("SELECT song_id FROM song_group_shares WHERE group_id = ?", gid)
	if err != nil {
		return lib, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return lib, err
		}
		lib.Shared = append(lib.Shared, id)
	}
	return lib, rows.Err()
}

// ---- Members ----

// AddGroupMember adds an existing user. Admins and the owner.
func (s *Store) AddGroupMember(user, gid, target int64) error {
	if _, err := s.needRole(user, gid, GroupAdmin); err != nil {
		return err
	}
	if _, err := s.GetUser(target); err != nil {
		return err
	}
	return s.joinGroup(gid, target)
}

// joinGroup adds a member (nothing if they're in already), with a "joined
// the band" for the feed.
func (s *Store) joinGroup(gid, user int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := joinGroupTx(tx, gid, user); err != nil {
		return err
	}
	return tx.Commit()
}

// SetGroupRole makes a member an admin or a plain member. Owner only.
func (s *Store) SetGroupRole(user, gid, target int64, role string) error {
	if role != GroupAdmin && role != GroupMember {
		return userError("role must be admin or member (use transfer to change the owner)")
	}
	if _, err := s.needRole(user, gid, GroupOwner); err != nil {
		return err
	}
	if target == user {
		return userError("you're the owner; hand the band over to change your role")
	}
	res, err := s.db.Exec("UPDATE group_members SET role = ? WHERE group_id = ? AND user_id = ? AND role != 'owner'", role, gid, target)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errGroupNotMember
	}
	return nil
}

// TransferGroup hands ownership to another member; the old owner stays as an admin.
func (s *Store) TransferGroup(user, gid, target int64) error {
	if _, err := s.needRole(user, gid, GroupOwner); err != nil {
		return err
	}
	if target == user {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.Exec("UPDATE group_members SET role = 'owner' WHERE group_id = ? AND user_id = ?", gid, target)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errGroupNotMember
	}
	if _, err := tx.Exec("UPDATE group_members SET role = 'admin' WHERE group_id = ? AND user_id = ?", gid, user); err != nil {
		return err
	}
	return tx.Commit()
}

// RemoveGroupMember: anyone can leave (target == user), except the owner while
// others remain; the owner can remove anyone, admins can remove members.
// Leaving takes away everything seen through the group, except copies.
func (s *Store) RemoveGroupMember(user, gid, target int64) error {
	role, err := s.groupRole(user, gid)
	if err != nil {
		return err
	}
	if target == user {
		if role == GroupOwner {
			var n int
			if err := s.db.QueryRow("SELECT COUNT(*) FROM group_members WHERE group_id = ?", gid).Scan(&n); err != nil {
				return err
			}
			if n > 1 {
				return errGroupOwnerLeave
			}
			// The last one out: the band goes.
			_, err := s.db.Exec("DELETE FROM groups WHERE id = ?", gid)
			return err
		}
	} else {
		targetRole, err := s.groupRole(target, gid)
		if errors.Is(err, ErrNotFound) {
			return errGroupNotMember
		} else if err != nil {
			return err
		}
		if roleRank(role) < roleRank(GroupAdmin) || roleRank(targetRole) >= roleRank(role) {
			return ErrForbidden
		}
	}
	_, err = s.db.Exec("DELETE FROM group_members WHERE group_id = ? AND user_id = ?", gid, target)
	return err
}

// SetShareLibrary turns "Let band members see songs I import" on or off for
// the user in this group.
func (s *Store) SetShareLibrary(user, gid int64, on bool) error {
	res, err := s.db.Exec("UPDATE group_members SET share_library = ? WHERE group_id = ? AND user_id = ?", on, gid, user)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// handOverGroups runs before a user is deleted: groups they own pass to an
// admin (else the longest-standing member); groups left empty go.
func handOverGroups(tx *sql.Tx, user int64) error {
	rows, err := tx.Query("SELECT group_id FROM group_members WHERE user_id = ? AND role = 'owner'", user)
	if err != nil {
		return err
	}
	var owned []int64
	for rows.Next() {
		var g int64
		rows.Scan(&g)
		owned = append(owned, g)
	}
	rows.Close()
	for _, g := range owned {
		var next int64
		err := tx.QueryRow(`SELECT user_id FROM group_members WHERE group_id = ? AND user_id != ?
			ORDER BY role = 'admin' DESC, joined_at, user_id LIMIT 1`, g, user).Scan(&next)
		if errors.Is(err, sql.ErrNoRows) {
			if _, err := tx.Exec("DELETE FROM groups WHERE id = ?", g); err != nil {
				return err
			}
			continue
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec("UPDATE group_members SET role = 'owner' WHERE group_id = ? AND user_id = ?", g, next); err != nil {
			return err
		}
	}
	return nil
}

// ---- Invite links ----

func (s *Store) groupInvites(gid int64) ([]GroupInvite, error) {
	rows, err := s.db.Query(`SELECT i.token, i.created_at, i.expires_at, u.id, u.username, u.display_name
		FROM group_invites i LEFT JOIN users u ON u.id = i.created_by
		WHERE i.group_id = ? AND (i.expires_at IS NULL OR i.expires_at > ?) ORDER BY i.created_at DESC`, gid, now())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []GroupInvite{}
	for rows.Next() {
		var inv GroupInvite
		var uid sql.NullInt64
		var un, dn sql.NullString
		if err := rows.Scan(&inv.Token, &inv.CreatedAt, &inv.ExpiresAt, &uid, &un, &dn); err != nil {
			return nil, err
		}
		if uid.Valid {
			inv.CreatedBy = &Person{ID: uid.Int64, Username: un.String, DisplayName: dn.String}
		}
		out = append(out, inv)
	}
	return out, rows.Err()
}

// CreateGroupInvite makes a join link; expiresIn 0 = it never expires.
func (s *Store) CreateGroupInvite(user, gid int64, expiresIn time.Duration) (GroupInvite, error) {
	if _, err := s.needRole(user, gid, GroupAdmin); err != nil {
		return GroupInvite{}, err
	}
	inv := GroupInvite{Token: randomToken(18), CreatedAt: now()}
	if expiresIn > 0 {
		e := clock().Add(expiresIn).UTC().Format(time.RFC3339)
		inv.ExpiresAt = &e
	}
	// Clear out expired ones while we're here.
	if _, err := s.db.Exec("DELETE FROM group_invites WHERE group_id = ? AND expires_at IS NOT NULL AND expires_at <= ?", gid, now()); err != nil {
		return inv, err
	}
	_, err := s.db.Exec("INSERT INTO group_invites (token, group_id, created_by, created_at, expires_at) VALUES (?,?,?,?,?)",
		inv.Token, gid, user, inv.CreatedAt, inv.ExpiresAt)
	return inv, err
}

func (s *Store) DeleteGroupInvite(user, gid int64, token string) error {
	if _, err := s.needRole(user, gid, GroupAdmin); err != nil {
		return err
	}
	res, err := s.db.Exec("DELETE FROM group_invites WHERE group_id = ? AND token = ?", gid, token)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// InvitePreview is what someone opening an invite link sees before joining.
type InvitePreview struct {
	Group       GroupRef `json:"group"`
	Description string   `json:"description"`
	MemberCount int      `json:"member_count"`
	Member      bool     `json:"member"` // already in it
}

// resolveInvite finds a live invite's group: ErrNotFound for unknown or
// revoked tokens, errInviteExpired past its date.
func (s *Store) resolveInvite(token string) (int64, error) {
	var gid int64
	var exp sql.NullString
	err := s.db.QueryRow("SELECT group_id, expires_at FROM group_invites WHERE token = ?", token).Scan(&gid, &exp)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	if err != nil {
		return 0, err
	}
	if exp.Valid && exp.String <= now() {
		return 0, errInviteExpired
	}
	return gid, nil
}

func (s *Store) InviteInfo(user int64, token string) (InvitePreview, error) {
	var p InvitePreview
	gid, err := s.resolveInvite(token)
	if err != nil {
		return p, err
	}
	err = s.db.QueryRow(`SELECT g.id, g.name, g.emoji, g.color, g.description,
		(SELECT COUNT(*) FROM group_members c WHERE c.group_id = g.id),
		EXISTS (SELECT 1 FROM group_members c WHERE c.group_id = g.id AND c.user_id = ?)
		FROM groups g WHERE g.id = ?`, user, gid).Scan(&p.Group.ID, &p.Group.Name, &p.Group.Emoji, &p.Group.Color,
		&p.Description, &p.MemberCount, &p.Member)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return p, err
}

// JoinByInvite adds the user to the invite's group (a no-op if already in).
func (s *Store) JoinByInvite(user int64, token string) (int64, error) {
	gid, err := s.resolveInvite(token)
	if err != nil {
		return 0, err
	}
	return gid, s.joinGroup(gid, user)
}

// ---- Sharing songs and setlists with a group ----

func (k shareKind) groupTable() string { return k.name + "_group_shares" }

// SetGroupShare shares an item with a group. The item's owner, and only
// with a group they're in.
func (s *Store) SetGroupShare(k shareKind, user, id, gid int64, perm string) error {
	if err := s.ownerOnly(k, user, id); err != nil {
		return err
	}
	if _, err := s.groupRole(user, gid); err != nil {
		return errGroupShareJoin
	}
	if err := s.canShareAs(k, id, perm); err != nil {
		return err
	}
	_, err := s.db.Exec(`INSERT INTO `+k.groupTable()+` (`+k.idCol+`, group_id, permission, created_at) VALUES (?,?,?,?)
		ON CONFLICT DO UPDATE SET permission = excluded.permission`, id, gid, perm, now())
	if err == nil && k == kindSong {
		err = s.recordIdeaShared(user, id)
	}
	return err
}

// RemoveGroupShare: the item's owner, or an admin of the group ("take it off
// the band").
func (s *Store) RemoveGroupShare(k shareKind, user, id, gid int64) error {
	var owner int64
	tbl := "songs"
	if k.name == "setlist" {
		tbl = "setlists"
	}
	if err := s.db.QueryRow("SELECT owner_id FROM "+tbl+" WHERE id = ?", id).Scan(&owner); errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	if owner != user {
		if _, err := s.needRole(user, gid, GroupAdmin); err != nil {
			if errors.Is(err, ErrForbidden) {
				return err
			}
			return ErrNotFound
		}
	}
	res, err := s.db.Exec("DELETE FROM "+k.groupTable()+" WHERE "+k.idCol+" = ? AND group_id = ?", id, gid)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// groupShares lists the groups an item is shared with (for its owner).
func (s *Store) groupShares(k shareKind, user, id int64) ([]GroupShareEntry, error) {
	rows, err := s.db.Query(`SELECT g.id, g.name, g.emoji, g.color, x.permission, x.created_at,
		EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.user_id = ?)
		FROM `+k.groupTable()+` x JOIN groups g ON g.id = x.group_id
		WHERE x.`+k.idCol+` = ? ORDER BY g.name COLLATE NOCASE`, user, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []GroupShareEntry{}
	for rows.Next() {
		var e GroupShareEntry
		if err := rows.Scan(&e.Group.ID, &e.Group.Name, &e.Group.Emoji, &e.Group.Color, &e.Permission, &e.CreatedAt, &e.Member); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// groupIDs is the set of groups the user is in.
func (s *Store) groupIDs(user int64) (map[int64]bool, error) {
	rows, err := s.db.Query("SELECT group_id FROM group_members WHERE user_id = ?", user)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]bool{}
	for rows.Next() {
		var g int64
		if err := rows.Scan(&g); err != nil {
			return nil, err
		}
		out[g] = true
	}
	return out, rows.Err()
}

// ---- HTTP ----

func (a *API) registerGroups(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/groups", a.listGroups)
	mux.HandleFunc("POST /api/groups", a.createGroup)
	mux.HandleFunc("GET /api/groups/{id}", a.getGroup)
	mux.HandleFunc("PATCH /api/groups/{id}", a.updateGroup)
	mux.HandleFunc("DELETE /api/groups/{id}", a.deleteGroup)
	mux.HandleFunc("GET /api/groups/{id}/songs", a.groupLibrary)
	mux.HandleFunc("PUT /api/groups/{id}/members/{user}", a.addGroupMember)
	mux.HandleFunc("PATCH /api/groups/{id}/members/{user}", a.setGroupRole)
	mux.HandleFunc("DELETE /api/groups/{id}/members/{user}", a.removeGroupMember)
	mux.HandleFunc("POST /api/groups/{id}/transfer", a.transferGroup)
	mux.HandleFunc("PATCH /api/groups/{id}/me", a.groupMe)
	mux.HandleFunc("POST /api/groups/{id}/invites", a.createGroupInvite)
	mux.HandleFunc("DELETE /api/groups/{id}/invites/{token}", a.deleteGroupInvite)
	mux.HandleFunc("GET /api/group-invites/{token}", a.inviteInfo)
	mux.HandleFunc("POST /api/group-invites/{token}", a.joinByInvite)
	for _, k := range []shareKind{kindSong, kindSetlist} {
		base := "/api/" + k.name + "s/{id}/groups/{group}"
		mux.HandleFunc("PUT "+base, a.putGroupShare(k))
		mux.HandleFunc("DELETE "+base, a.deleteGroupShare(k))
	}
}

func pathInt(w http.ResponseWriter, r *http.Request, name string) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue(name), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "bad "+name+" id")
		return 0, false
	}
	return id, true
}

func (a *API) listGroups(w http.ResponseWriter, r *http.Request) {
	gs, err := a.store.ListGroups(uid(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, gs)
}

func (a *API) createGroup(w http.ResponseWriter, r *http.Request) {
	var in GroupInput
	if !decode(w, r, &in) {
		return
	}
	id, err := a.store.CreateGroup(uid(r), in)
	if err != nil {
		a.fail(w, err)
		return
	}
	d, err := a.store.GetGroup(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, d)
}

func (a *API) getGroup(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	d, err := a.store.GetGroup(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}

func (a *API) updateGroup(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in GroupInput
	if !decode(w, r, &in) {
		return
	}
	if err := a.store.UpdateGroup(uid(r), id, in); err != nil {
		a.fail(w, err)
		return
	}
	a.getGroup(w, r)
}

func (a *API) deleteGroup(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if err := a.store.DeleteGroup(uid(r), id); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) groupLibrary(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	lib, err := a.store.GroupLibrary(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, lib)
}

func (a *API) addGroupMember(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	target, ok := pathUser(w, r)
	if !ok {
		return
	}
	if err := a.store.AddGroupMember(uid(r), id, target); err != nil {
		a.fail(w, err)
		return
	}
	a.getGroup(w, r)
}

func (a *API) setGroupRole(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	target, ok := pathUser(w, r)
	if !ok {
		return
	}
	var p struct {
		Role string `json:"role"`
	}
	if !decode(w, r, &p) {
		return
	}
	if err := a.store.SetGroupRole(uid(r), id, target, p.Role); err != nil {
		a.fail(w, err)
		return
	}
	a.getGroup(w, r)
}

func (a *API) removeGroupMember(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	target, ok := pathUser(w, r)
	if !ok {
		return
	}
	if err := a.store.RemoveGroupMember(uid(r), id, target); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) transferGroup(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var p struct {
		UserID int64 `json:"user_id"`
	}
	if !decode(w, r, &p) {
		return
	}
	if err := a.store.TransferGroup(uid(r), id, p.UserID); err != nil {
		a.fail(w, err)
		return
	}
	a.getGroup(w, r)
}

func (a *API) groupMe(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var p struct {
		ShareLibrary *bool `json:"share_library"`
	}
	if !decode(w, r, &p) {
		return
	}
	if p.ShareLibrary != nil {
		if err := a.store.SetShareLibrary(uid(r), id, *p.ShareLibrary); err != nil {
			a.fail(w, err)
			return
		}
	}
	a.getGroup(w, r)
}

func (a *API) createGroupInvite(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var p struct {
		ExpiresInHours float64 `json:"expires_in_hours"` // 0 = never
	}
	if !decode(w, r, &p) {
		return
	}
	if p.ExpiresInHours < 0 || p.ExpiresInHours > 24*365 {
		writeErr(w, http.StatusBadRequest, "expires_in_hours must be between 0 (never) and a year")
		return
	}
	inv, err := a.store.CreateGroupInvite(uid(r), id, time.Duration(p.ExpiresInHours*float64(time.Hour)))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, inv)
}

func (a *API) deleteGroupInvite(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if err := a.store.DeleteGroupInvite(uid(r), id, r.PathValue("token")); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) inviteInfo(w http.ResponseWriter, r *http.Request) {
	p, err := a.store.InviteInfo(uid(r), r.PathValue("token"))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (a *API) joinByInvite(w http.ResponseWriter, r *http.Request) {
	gid, err := a.store.JoinByInvite(uid(r), r.PathValue("token"))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int64{"id": gid})
}

func (a *API) putGroupShare(k shareKind) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		if !ok {
			return
		}
		gid, ok := pathInt(w, r, "group")
		if !ok {
			return
		}
		var p struct {
			Permission string `json:"permission"`
		}
		if !decode(w, r, &p) {
			return
		}
		if p.Permission == "" {
			p.Permission = AccessView
		}
		if !k.permission(p.Permission) {
			writeErr(w, http.StatusBadRequest, k.badPermission())
			return
		}
		if err := a.store.SetGroupShare(k, uid(r), id, gid, p.Permission); err != nil {
			a.fail(w, err)
			return
		}
		a.getSharing(k)(w, r)
	}
}

func (a *API) deleteGroupShare(k shareKind) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		if !ok {
			return
		}
		gid, ok := pathInt(w, r, "group")
		if !ok {
			return
		}
		if err := a.store.RemoveGroupShare(k, uid(r), id, gid); err != nil {
			a.fail(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
