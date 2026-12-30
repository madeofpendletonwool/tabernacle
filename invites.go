package main

// Account invite links: /invite/<token> lets someone create an account (or
// sign in with SSO) even when open sign-up is off, and can put them straight
// into a band. Not to be confused with a band's own invite links
// (group_invites in groups.go), which only work for people who already have
// an account.
//
// Security: a token is 32 random bytes (base64url). Only its SHA-256 is
// stored, so a database or backup leak doesn't hand out working links, and
// lookups go by hash (no timing side channel on the secret itself). The
// link is therefore shown once, when it's made; to share it again, make a
// new one (and revoke the old). Each use is counted by one conditional
// UPDATE inside the transaction that creates the account, so concurrent
// sign-ups can't go past max_uses, and a failed sign-up (username taken)
// doesn't use it up. Attempts are rate-limited per IP.

import (
	"database/sql"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	inviteTokenBytes = 32
	maxInviteUses    = 1000
	maxInviteLabel   = 80
	maxInviteExpiry  = 366 * 24 * time.Hour
)

// Invite statuses.
const (
	InviteActive  = "active"
	InviteExpired = "expired"
	InviteUsedUp  = "used_up"
	InviteRevoked = "revoked"
)

type InviteUse struct {
	UserID      *int64 `json:"user_id"` // nil: the account was deleted since
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	Kind        string `json:"kind"` // signup (new account) or join (existing account joined the band)
	UsedAt      string `json:"used_at"`
}

type Invite struct {
	ID        int64       `json:"id"`
	Label     string      `json:"label"`
	CreatedBy *Person     `json:"created_by"`
	CreatedAt string      `json:"created_at"`
	ExpiresAt *string     `json:"expires_at"`
	MaxUses   *int        `json:"max_uses"` // nil = unlimited
	Uses      int         `json:"uses"`
	Group     *GroupRef   `json:"group"`
	MakeAdmin bool        `json:"make_admin"`
	Befriend  bool        `json:"befriend"`
	RevokedAt *string     `json:"revoked_at"`
	Status    string      `json:"status"`
	UsedBy    []InviteUse `json:"used_by"`
	// The secret, only in the answer to creating it.
	Token string `json:"token,omitempty"`
}

func inviteStatus(revokedAt, expiresAt *string, maxUses *int, uses int, at string) string {
	switch {
	case revokedAt != nil:
		return InviteRevoked
	case maxUses != nil && uses >= *maxUses:
		return InviteUsedUp
	case expiresAt != nil && *expiresAt <= at:
		return InviteExpired
	}
	return InviteActive
}

// inviteGone is an invite that exists but can't be used; it carries why.
type inviteGone string

func (e inviteGone) Error() string {
	switch string(e) {
	case InviteExpired:
		return "This invite link has expired. Ask whoever sent it for a new one."
	case InviteUsedUp:
		return "This invite link has already been used. Ask whoever sent it for a new one."
	case InviteRevoked:
		return "This invite link was turned off. Ask whoever sent it for a new one."
	}
	return "This invite link can't be used."
}

var errInviteUnknown = errors.New("This invite link doesn't exist. Check that you copied all of it.")

// InviteInput is what creating an invite takes.
type InviteInput struct {
	Label          string  `json:"label"`
	ExpiresInHours float64 `json:"expires_in_hours"` // 0 = never
	MaxUses        *int    `json:"max_uses"`         // omitted = 1; 0 = unlimited
	GroupID        *int64  `json:"group_id"`         // a band to join
	MakeAdmin      bool    `json:"make_admin"`
	// Whoever signs up with it becomes the inviter's friend (default on).
	Befriend *bool `json:"befriend"`
}

func (in *InviteInput) clean() error {
	in.Label = strings.TrimSpace(in.Label)
	if utf8.RuneCountInString(in.Label) > maxInviteLabel {
		return userError(fmt.Sprintf("the label can be at most %d characters", maxInviteLabel))
	}
	if in.ExpiresInHours < 0 || time.Duration(in.ExpiresInHours*float64(time.Hour)) > maxInviteExpiry {
		return userError("an invite can last at most a year (or never expire)")
	}
	if in.MaxUses == nil {
		one := 1
		in.MaxUses = &one
	}
	if *in.MaxUses < 0 || *in.MaxUses > maxInviteUses {
		return userError(fmt.Sprintf("uses must be 1–%d, or 0 for unlimited", maxInviteUses))
	}
	if *in.MaxUses == 0 {
		in.MaxUses = nil
	}
	if in.GroupID != nil && *in.GroupID <= 0 {
		in.GroupID = nil
	}
	return nil
}

// CreateInvite makes a link; the token is in the result and nowhere else.
// A band must be one the creator owns or administers.
func (s *Store) CreateInvite(by User, in InviteInput) (Invite, error) {
	if err := in.clean(); err != nil {
		return Invite{}, err
	}
	if in.MakeAdmin && !by.IsAdmin {
		return Invite{}, ErrForbidden
	}
	if in.GroupID != nil {
		if _, err := s.needRole(by.ID, *in.GroupID, GroupAdmin); err != nil {
			if errors.Is(err, ErrNotFound) {
				return Invite{}, userError("you can only add people to bands you run")
			}
			return Invite{}, err
		}
	}
	token := randomToken(inviteTokenBytes)
	var exp any
	if in.ExpiresInHours > 0 {
		exp = clock().Add(time.Duration(in.ExpiresInHours * float64(time.Hour))).UTC().Format(time.RFC3339)
	}
	var maxUses, gid any
	if in.MaxUses != nil {
		maxUses = *in.MaxUses
	}
	if in.GroupID != nil {
		gid = *in.GroupID
	}
	tx, err := s.db.Begin()
	if err != nil {
		return Invite{}, err
	}
	defer tx.Rollback()
	befriend := in.Befriend == nil || *in.Befriend
	res, err := tx.Exec(`INSERT INTO invites (token_hash, label, created_by, created_at, expires_at, max_uses, group_id, make_admin, befriend)
		VALUES (?,?,?,?,?,?,?,?,?)`, hashToken(token), in.Label, by.ID, now(), exp, maxUses, gid, in.MakeAdmin, befriend)
	if err != nil {
		return Invite{}, err
	}
	id, _ := res.LastInsertId()
	detail := inviteDetail(in.Label)
	if in.MakeAdmin {
		detail += " (makes an admin)"
	}
	if err := logEvent(tx, &by, "invite.created", detail); err != nil {
		return Invite{}, err
	}
	if err := tx.Commit(); err != nil {
		return Invite{}, err
	}
	inv, err := s.GetInvite(id)
	inv.Token = token
	return inv, err
}

func inviteDetail(label string) string {
	if label == "" {
		return "an invite link"
	}
	return fmt.Sprintf("invite %q", label)
}

const inviteCols = `i.id, i.label, i.created_at, i.expires_at, i.max_uses, i.uses, i.make_admin, i.befriend, i.revoked_at,
	cu.id, cu.username, cu.display_name, g.id, g.name, g.emoji, g.color`
const inviteFrom = ` FROM invites i LEFT JOIN users cu ON cu.id = i.created_by LEFT JOIN groups g ON g.id = i.group_id`

func scanInvite(row scanner) (Invite, error) {
	var inv Invite
	var maxUses sql.NullInt64
	var cid, gid sql.NullInt64
	var cun, cdn, gn, ge, gc sql.NullString
	err := row.Scan(&inv.ID, &inv.Label, &inv.CreatedAt, &inv.ExpiresAt, &maxUses, &inv.Uses, &inv.MakeAdmin, &inv.Befriend, &inv.RevokedAt,
		&cid, &cun, &cdn, &gid, &gn, &ge, &gc)
	if errors.Is(err, sql.ErrNoRows) {
		return inv, ErrNotFound
	}
	if err != nil {
		return inv, err
	}
	if maxUses.Valid {
		n := int(maxUses.Int64)
		inv.MaxUses = &n
	}
	if cid.Valid {
		inv.CreatedBy = &Person{ID: cid.Int64, Username: cun.String, DisplayName: cdn.String}
	}
	if gid.Valid {
		inv.Group = &GroupRef{ID: gid.Int64, Name: gn.String, Emoji: ge.String, Color: gc.String}
	}
	inv.Status = inviteStatus(inv.RevokedAt, inv.ExpiresAt, inv.MaxUses, inv.Uses, now())
	inv.UsedBy = []InviteUse{}
	return inv, nil
}

func (s *Store) GetInvite(id int64) (Invite, error) {
	inv, err := scanInvite(s.db.QueryRow("SELECT "+inviteCols+inviteFrom+" WHERE i.id = ?", id))
	if err != nil {
		return inv, err
	}
	uses, err := s.inviteUses([]int64{id})
	inv.UsedBy = append(inv.UsedBy, uses[id]...)
	return inv, err
}

// ListInvites: everyone's (createdBy 0) or one person's, newest first.
func (s *Store) ListInvites(createdBy int64) ([]Invite, error) {
	q := "SELECT " + inviteCols + inviteFrom
	args := []any{}
	if createdBy != 0 {
		q += " WHERE i.created_by = ?"
		args = append(args, createdBy)
	}
	rows, err := s.db.Query(q+" ORDER BY i.id DESC", args...)
	if err != nil {
		return nil, err
	}
	out := []Invite{}
	ids := []int64{}
	for rows.Next() {
		inv, err := scanInvite(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, inv)
		ids = append(ids, inv.ID)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	uses, err := s.inviteUses(ids)
	if err != nil {
		return nil, err
	}
	for i := range out {
		out[i].UsedBy = append(out[i].UsedBy, uses[out[i].ID]...)
	}
	return out, nil
}

func (s *Store) inviteUses(ids []int64) (map[int64][]InviteUse, error) {
	out := map[int64][]InviteUse{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.db.Query(`SELECT iu.invite_id, iu.user_id, COALESCE(u.username, iu.username), COALESCE(u.display_name, ''), iu.kind, iu.used_at
		FROM invite_uses iu LEFT JOIN users u ON u.id = iu.user_id
		WHERE iu.invite_id IN (SELECT value FROM json_each(?)) ORDER BY iu.used_at, iu.rowid`, jsonIDs(ids))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var u InviteUse
		if err := rows.Scan(&id, &u.UserID, &u.Username, &u.DisplayName, &u.Kind, &u.UsedAt); err != nil {
			return nil, err
		}
		out[id] = append(out[id], u)
	}
	return out, rows.Err()
}

func jsonIDs(ids []int64) string {
	var b strings.Builder
	b.WriteByte('[')
	for i, id := range ids {
		if i > 0 {
			b.WriteByte(',')
		}
		fmt.Fprint(&b, id)
	}
	b.WriteByte(']')
	return b.String()
}

// inviteOwner checks that by may manage invite id: admins any, others their own.
func (s *Store) inviteOwner(id int64, by *User) (Invite, error) {
	inv, err := s.GetInvite(id)
	if err != nil {
		return inv, err
	}
	if !by.IsAdmin && (inv.CreatedBy == nil || inv.CreatedBy.ID != by.ID) {
		return inv, ErrNotFound
	}
	return inv, nil
}

func (s *Store) RevokeInvite(id int64, by *User) (Invite, error) {
	inv, err := s.inviteOwner(id, by)
	if err != nil {
		return inv, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return inv, err
	}
	defer tx.Rollback()
	if _, err := tx.Exec("UPDATE invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", now(), id); err != nil {
		return inv, err
	}
	if err := logEvent(tx, by, "invite.revoked", inviteDetail(inv.Label)); err != nil {
		return inv, err
	}
	if err := tx.Commit(); err != nil {
		return inv, err
	}
	return s.GetInvite(id)
}

func (s *Store) DeleteInvite(id int64, by *User) error {
	inv, err := s.inviteOwner(id, by)
	if err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec("DELETE FROM invites WHERE id = ?", id); err != nil {
		return err
	}
	if err := logEvent(tx, by, "invite.deleted", inviteDetail(inv.Label)); err != nil {
		return err
	}
	return tx.Commit()
}

// lookupInvite finds a token's invite and checks it can be used:
// errInviteUnknown, or inviteGone with why.
func (s *Store) lookupInvite(token string) (Invite, error) {
	if token == "" || len(token) > 128 {
		return Invite{}, errInviteUnknown
	}
	inv, err := scanInvite(s.db.QueryRow("SELECT "+inviteCols+inviteFrom+" WHERE i.token_hash = ?", hashToken(token)))
	if errors.Is(err, ErrNotFound) {
		return inv, errInviteUnknown
	}
	if err != nil {
		return inv, err
	}
	if inv.Status != InviteActive {
		return inv, inviteGone(inv.Status)
	}
	return inv, nil
}

// consumeInvite counts one use, atomically: the conditional UPDATE only
// matches a live invite with uses left. On no match it says why.
func consumeInvite(tx *sql.Tx, token string) (id int64, label string, gid *int64, makeAdmin bool, err error) {
	h := hashToken(token)
	err = tx.QueryRow(`UPDATE invites SET uses = uses + 1
		WHERE token_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) AND (max_uses IS NULL OR uses < max_uses)
		RETURNING id, label, group_id, make_admin`, h, now()).Scan(&id, &label, &gid, &makeAdmin)
	if !errors.Is(err, sql.ErrNoRows) {
		return
	}
	var revoked, expires *string
	var maxUses *int
	var uses int
	err = tx.QueryRow("SELECT revoked_at, expires_at, max_uses, uses FROM invites WHERE token_hash = ?", h).Scan(&revoked, &expires, &maxUses, &uses)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, "", nil, false, errInviteUnknown
	}
	if err != nil {
		return
	}
	st := inviteStatus(revoked, expires, maxUses, uses, now())
	if st == InviteActive { // can't happen: the UPDATE would have matched
		st = InviteUsedUp
	}
	return 0, "", nil, false, inviteGone(st)
}

// joinGroupTx adds a member; false when they were in it already.
func joinGroupTx(tx *sql.Tx, gid, user int64) (bool, error) {
	res, err := tx.Exec("INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING",
		gid, user, GroupMember, now())
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	if n > 0 {
		g := gid
		if err := addActivity(tx, activityRow{actor: user, kind: ActBandJoined, group: &g}); err != nil {
			return false, err
		}
	}
	return n > 0, nil
}

// SignupWithInvite creates an account through an invite (password or SSO
// identity in nu), joins its band, and records the use, all or nothing.
func (s *Store) SignupWithInvite(token string, nu NewUser) (User, *int64, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return User{}, nil, err
	}
	defer tx.Rollback()
	id, label, gid, makeAdmin, err := consumeInvite(tx, token)
	if err != nil {
		return User{}, nil, err
	}
	var inviter sql.NullString
	tx.QueryRow(`SELECT COALESCE(NULLIF(u.display_name, ''), u.username) FROM invites i JOIN users u ON u.id = i.created_by WHERE i.id = ?`, id).Scan(&inviter)
	nu.InviteID, nu.InviteLabel = id, label
	if nu.CreatedVia == "" {
		nu.CreatedVia = "invite"
	}
	nu.IsAdmin = nu.IsAdmin || makeAdmin
	u, err := createUserTx(tx, nu)
	if err != nil {
		return User{}, nil, err
	}
	if gid != nil {
		if _, err := joinGroupTx(tx, *gid, u.ID); err != nil {
			return User{}, nil, err
		}
	}
	// "Become friends": the new account and whoever made the invite.
	var by sql.NullInt64
	var befriend bool
	if err := tx.QueryRow("SELECT created_by, befriend FROM invites WHERE id = ?", id).Scan(&by, &befriend); err != nil {
		return User{}, nil, err
	}
	if befriend && by.Valid && by.Int64 != u.ID {
		if err := acceptFriendTx(tx, u.ID, by.Int64, ""); err != nil {
			return User{}, nil, err
		}
	}
	if _, err := tx.Exec("INSERT INTO invite_uses (invite_id, user_id, username, kind, used_at) VALUES (?,?,?,?,?)",
		id, u.ID, u.Username, "signup", now()); err != nil {
		return User{}, nil, err
	}
	detail := fmt.Sprintf("%s joined with %s", u.Username, inviteDetail(label))
	if inviter.Valid {
		detail += " from " + inviter.String
	}
	if u.IsAdmin {
		detail += " (as an admin)"
	}
	if err := logEvent(tx, &u, "invite.used", detail); err != nil {
		return User{}, nil, err
	}
	return u, gid, tx.Commit()
}

// JoinWithInvite puts a signed-in person in the invite's band. Already in
// it: nothing happens and no use is counted.
func (s *Store) JoinWithInvite(u *User, token string) (int64, error) {
	inv, err := s.lookupInvite(token)
	if err != nil {
		return 0, err
	}
	if inv.Group == nil {
		return 0, userError("this invite doesn't add you to a band")
	}
	if _, err := s.groupRole(u.ID, inv.Group.ID); err == nil {
		return inv.Group.ID, nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	id, label, gid, _, err := consumeInvite(tx, token)
	if err != nil {
		return 0, err
	}
	if gid == nil {
		return 0, userError("this invite doesn't add you to a band")
	}
	added, err := joinGroupTx(tx, *gid, u.ID)
	if err != nil {
		return 0, err
	}
	if !added { // joined some other way meanwhile: don't count a use
		return *gid, nil
	}
	if _, err := tx.Exec("INSERT INTO invite_uses (invite_id, user_id, username, kind, used_at) VALUES (?,?,?,?,?)",
		id, u.ID, u.Username, "join", now()); err != nil {
		return 0, err
	}
	if err := logEvent(tx, u, "invite.used", fmt.Sprintf("%s joined %s with %s", u.Username, inv.Group.Name, inviteDetail(label))); err != nil {
		return 0, err
	}
	return *gid, tx.Commit()
}

// ---- HTTP ----

func (a *Auth) registerInvites(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/invites", a.listInvites)
	mux.HandleFunc("POST /api/invites", a.createInvite)
	mux.HandleFunc("POST /api/invites/{id}/revoke", a.revokeInvite)
	mux.HandleFunc("DELETE /api/invites/{id}", a.deleteInvite)
	// Public (see Middleware): what the link is, and signing up with it.
	mux.HandleFunc("GET /api/invite/{token}", a.inviteLanding)
	mux.HandleFunc("POST /api/invite/{token}/signup", a.inviteSignup)
	// Signed in: join the invite's band.
	mux.HandleFunc("POST /api/invite/{token}/join", a.inviteJoin)
}

func (a *Auth) inviteFail(w http.ResponseWriter, err error) {
	var gone inviteGone
	var ue userError
	switch {
	case errors.Is(err, errInviteUnknown):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error(), "status": "not_found"})
	case errors.As(err, &gone):
		writeJSON(w, http.StatusGone, map[string]string{"error": err.Error(), "status": string(gone)})
	case errors.Is(err, ErrUsernameTaken), errors.Is(err, ErrOIDCTaken):
		writeErr(w, http.StatusConflict, err.Error())
	case errors.Is(err, ErrNotFound):
		writeErr(w, http.StatusNotFound, "not found")
	case errors.Is(err, ErrForbidden):
		writeErr(w, http.StatusForbidden, err.Error())
	case errors.As(err, &ue):
		writeErr(w, http.StatusBadRequest, err.Error())
	default:
		log.Printf("invites: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
	}
}

func (a *Auth) listInvites(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	if !a.canInvite(u) {
		writeErr(w, http.StatusForbidden, "only admins can invite people to this server")
		return
	}
	var by int64
	if !u.IsAdmin {
		by = u.ID
	}
	list, err := a.store.ListInvites(by)
	if err != nil {
		a.inviteFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (a *Auth) createInvite(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	if !a.canInvite(u) {
		writeErr(w, http.StatusForbidden, "only admins can invite people to this server")
		return
	}
	var in InviteInput
	if !decode(w, r, &in) {
		return
	}
	if in.MakeAdmin && !u.IsAdmin {
		writeErr(w, http.StatusForbidden, "only admins can invite admins")
		return
	}
	inv, err := a.store.CreateInvite(*u, in)
	if err != nil {
		a.inviteFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, inv)
}

func (a *Auth) revokeInvite(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if !a.canInvite(currentUser(r)) {
		writeErr(w, http.StatusForbidden, "only admins can manage invites")
		return
	}
	inv, err := a.store.RevokeInvite(id, currentUser(r))
	if err != nil {
		a.inviteFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, inv)
}

func (a *Auth) deleteInvite(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if !a.canInvite(currentUser(r)) {
		writeErr(w, http.StatusForbidden, "only admins can manage invites")
		return
	}
	if err := a.store.DeleteInvite(id, currentUser(r)); err != nil {
		a.inviteFail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// InviteLanding is what /invite/<token> shows. Nothing private: not the
// label, not who else used it.
type InviteLanding struct {
	InvitedBy string    `json:"invited_by"`
	Band      *GroupRef `json:"band"`
	MakeAdmin bool      `json:"make_admin"`
	ExpiresAt *string   `json:"expires_at"`
	OIDC      oidcS     `json:"oidc"`
	SignedIn  bool      `json:"signed_in"`
	Member    bool      `json:"member"` // signed in and already in the band
}

func (a *Auth) inviteLanding(w http.ResponseWriter, r *http.Request) {
	ip := a.clientIP(r)
	if a.inviteLimiter.blocked(ip) {
		writeErr(w, http.StatusTooManyRequests, "too many attempts; try again in a few minutes")
		return
	}
	inv, err := a.store.lookupInvite(r.PathValue("token"))
	if err != nil {
		if errors.Is(err, errInviteUnknown) {
			a.inviteLimiter.fail(ip)
		}
		a.inviteFail(w, err)
		return
	}
	l := InviteLanding{Band: inv.Group, MakeAdmin: inv.MakeAdmin, ExpiresAt: inv.ExpiresAt}
	if inv.CreatedBy != nil {
		l.InvitedBy = inv.CreatedBy.DisplayName
		if l.InvitedBy == "" {
			l.InvitedBy = inv.CreatedBy.Username
		}
	}
	if a.oidc != nil {
		l.OIDC = oidcS{Enabled: true, Name: a.cfg.OIDC.Name}
	}
	if u := currentUser(r); u != nil {
		l.SignedIn = true
		if inv.Group != nil {
			_, err := a.store.groupRole(u.ID, inv.Group.ID)
			l.Member = err == nil
		}
	}
	writeJSON(w, http.StatusOK, l)
}

func (a *Auth) inviteSignup(w http.ResponseWriter, r *http.Request) {
	ip := a.clientIP(r)
	if a.inviteLimiter.blocked(ip) {
		writeErr(w, http.StatusTooManyRequests, "too many attempts; try again in a few minutes")
		return
	}
	// Every attempt counts, successful or not: an unlimited link can't be
	// used to make accounts in bulk from one place.
	a.inviteLimiter.fail(ip)
	if currentUser(r) != nil {
		writeErr(w, http.StatusConflict, "you're already signed in; sign out to create another account")
		return
	}
	var c credentials
	if !decode(w, r, &c) {
		return
	}
	c.Username = strings.TrimSpace(c.Username)
	if msg := validateCredentials(c.Username, c.Password); msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	name := strings.TrimSpace(c.DisplayName)
	if name == "" {
		name = c.Username
	}
	if utf8.RuneCountInString(name) > 64 {
		writeErr(w, http.StatusBadRequest, "display name must be 1–64 characters")
		return
	}
	// Cheap checks first, so a dead link doesn't cost a password hash.
	if _, err := a.store.lookupInvite(r.PathValue("token")); err != nil {
		a.inviteFail(w, err)
		return
	}
	u, gid, err := a.store.SignupWithInvite(r.PathValue("token"), NewUser{
		Username: c.Username, DisplayName: name, PasswordHash: hashPassword(c.Password), CreatedVia: "invite"})
	if err != nil {
		a.inviteFail(w, err)
		return
	}
	if err := a.startSession(w, r, u); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"user": u, "band_id": gid})
}

func (a *Auth) inviteJoin(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	if u == nil {
		writeErr(w, http.StatusUnauthorized, "not signed in")
		return
	}
	gid, err := a.store.JoinWithInvite(u, r.PathValue("token"))
	if err != nil {
		a.inviteFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int64{"band_id": gid})
}
