package main

import (
	"database/sql"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func (c *client) newInvite(body map[string]any) Invite {
	c.env.t.Helper()
	var inv Invite
	c.mustDo(201, "POST", "/api/invites", body, &inv)
	if inv.Token == "" || inv.ID == 0 {
		c.env.t.Fatalf("new invite: %+v", inv)
	}
	return inv
}

type signupAnswer struct {
	User   User   `json:"user"`
	BandID *int64 `json:"band_id"`
	Error  string `json:"error"`
	Status string `json:"status"`
}

func (e *testEnv) inviteSignup(token, username string) (int, signupAnswer, *client) {
	c := e.client()
	var a signupAnswer
	code := c.do("POST", "/api/invite/"+token+"/signup", map[string]string{"username": username, "password": username + "-password", "display_name": strings.ToUpper(username)}, &a)
	return code, a, c
}

func TestMigration13To14(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for i, m := range migrations[:13] {
		if _, err := db.Exec(m); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	db.Exec("PRAGMA user_version = 13")
	for _, q := range []string{
		`INSERT INTO users (id, username, created_at, is_admin) VALUES (1, 'old', '2026-01-01T00:00:00Z', 1), (2, 'quiet', '2026-01-01T00:00:00Z', 0)`,
		`INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES
			('a', 1, '2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z', '2026-03-04T05:06:07Z'),
			('b', 1, '2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z', '2026-02-01T00:00:00Z')`,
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
	var v int
	s.db.QueryRow("PRAGMA user_version").Scan(&v)
	if v < 14 || v != len(migrations) {
		t.Fatalf("version %d", v)
	}
	var seen sql.NullString
	var via string
	s.db.QueryRow("SELECT last_seen_at, created_via FROM users WHERE id = 1").Scan(&seen, &via)
	if seen.String != "2026-03-04T05:06:07Z" || via != "" {
		t.Fatalf("user 1 after migration: %v %q", seen, via)
	}
	s.db.QueryRow("SELECT last_seen_at FROM users WHERE id = 2").Scan(&seen)
	if seen.Valid {
		t.Fatalf("user 2 never seen, got %v", seen)
	}
	var days int
	s.db.QueryRow("SELECT COUNT(*) FROM user_days WHERE user_id = 1 AND day = '2026-03-04'").Scan(&days)
	if days != 1 {
		t.Fatal("user_days not seeded from last_seen_at")
	}
	for _, tbl := range []string{"invites", "invite_uses", "settings", "admin_events", "stat_counters"} {
		if _, err := s.db.Exec("SELECT COUNT(*) FROM " + tbl); err != nil {
			t.Fatalf("%s: %v", tbl, err)
		}
	}
	// New accounts record how they were made.
	u, err := s.CreateUser(NewUser{Username: "new", DisplayName: "New", CreatedVia: "admin"})
	if err != nil {
		t.Fatal(err)
	}
	s.db.QueryRow("SELECT created_via FROM users WHERE id = ?", u.ID).Scan(&via)
	if via != "admin" {
		t.Fatalf("created_via = %q", via)
	}
}

func TestInviteLifecycle(t *testing.T) {
	_, tick := fakeClock(t)
	e := newEnv(t, AuthConfig{}) // open sign-up is off
	alice, _ := e.adminAndUser()

	inv := alice.newInvite(map[string]any{"label": "For Sam", "expires_in_hours": 24 * 7, "max_uses": 2})
	if inv.Status != InviteActive || inv.Uses != 0 || inv.MaxUses == nil || *inv.MaxUses != 2 || inv.ExpiresAt == nil || inv.Label != "For Sam" {
		t.Fatalf("created: %+v", inv)
	}
	if len(inv.Token) < 43 {
		t.Fatalf("token too short: %d chars", len(inv.Token))
	}

	// Only the hash is stored.
	var stored string
	e.store.db.QueryRow("SELECT token_hash FROM invites WHERE id = ?", inv.ID).Scan(&stored)
	if stored != hashToken(inv.Token) || strings.Contains(stored, inv.Token) {
		t.Fatalf("stored %q", stored)
	}
	var n int
	e.store.db.QueryRow("SELECT COUNT(*) FROM invites WHERE token_hash = ? OR label LIKE ?", inv.Token, "%"+inv.Token+"%").Scan(&n)
	if n != 0 {
		t.Fatal("raw token stored")
	}
	// ...and never listed again.
	var list []Invite
	alice.mustDo(200, "GET", "/api/invites", nil, &list)
	if len(list) != 1 || list[0].Token != "" {
		t.Fatalf("list: %+v", list)
	}

	// The landing page, signed out.
	var land InviteLanding
	e.client().mustDo(200, "GET", "/api/invite/"+inv.Token, nil, &land)
	if land.InvitedBy != "alice" || land.Band != nil || land.SignedIn {
		t.Fatalf("landing: %+v", land)
	}

	// Sign-up is closed, but the invite works.
	e.client().mustDo(403, "POST", "/api/auth/signup", map[string]string{"username": "sam", "password": "sam-password"}, nil)
	code, a, sam := e.inviteSignup(inv.Token, "sam")
	if code != 201 || a.User.Username != "sam" || a.User.IsAdmin || a.BandID != nil {
		t.Fatalf("signup: %d %+v", code, a)
	}
	if me := sam.me(t); me == nil || me.Username != "sam" || me.DisplayName != "SAM" {
		t.Fatalf("not signed in after invite signup: %+v", me)
	}
	// Bad input doesn't use it up.
	if code, _, _ := e.inviteSignup(inv.Token, "sam"); code != 409 {
		t.Fatalf("taken username: %d", code)
	}
	if code, _, _ := e.inviteSignup(inv.Token, "x"); code != 400 {
		t.Fatalf("bad username: %d", code)
	}
	if code, _, _ := e.inviteSignup(inv.Token, "tom"); code != 201 {
		t.Fatalf("second use: %d", code)
	}
	code, a, _ = e.inviteSignup(inv.Token, "ann")
	if code != 410 || a.Status != InviteUsedUp {
		t.Fatalf("third use: %d %+v", code, a)
	}
	var got Invite
	alice.mustDo(200, "GET", "/api/invites", nil, &list)
	got = list[0]
	if got.Uses != 2 || got.Status != InviteUsedUp || len(got.UsedBy) != 2 || got.UsedBy[0].Username != "sam" || got.UsedBy[1].Username != "tom" || got.UsedBy[0].Kind != "signup" {
		t.Fatalf("after uses: %+v", got)
	}
	var land2 map[string]string
	if code := e.client().do("GET", "/api/invite/"+inv.Token, nil, &land2); code != 410 || land2["status"] != InviteUsedUp {
		t.Fatalf("used-up landing: %d %v", code, land2)
	}

	// Revoked.
	rev := alice.newInvite(map[string]any{"label": "oops"})
	alice.mustDo(200, "POST", fmt.Sprintf("/api/invites/%d/revoke", rev.ID), nil, &got)
	if got.Status != InviteRevoked || got.RevokedAt == nil {
		t.Fatalf("revoked: %+v", got)
	}
	if code, a, _ := e.inviteSignup(rev.Token, "rev"); code != 410 || a.Status != InviteRevoked {
		t.Fatalf("revoked signup: %d %+v", code, a)
	}

	// Expired (default: one use).
	exp := alice.newInvite(map[string]any{"expires_in_hours": 24})
	if exp.MaxUses == nil || *exp.MaxUses != 1 {
		t.Fatalf("default uses: %+v", exp.MaxUses)
	}
	tick(25 * time.Hour)
	if code, a, _ := e.inviteSignup(exp.Token, "late"); code != 410 || a.Status != InviteExpired {
		t.Fatalf("expired signup: %d %+v", code, a)
	}

	// Unknown tokens.
	if code := e.client().do("GET", "/api/invite/not-a-real-token", nil, nil); code != 404 {
		t.Fatalf("unknown: %d", code)
	}
	// A deleted invite is gone; the accounts stay (and remember the label).
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/invites/%d", inv.ID), nil, nil)
	if code := e.client().do("GET", "/api/invite/"+inv.Token, nil, nil); code != 404 {
		t.Fatalf("deleted: %d", code)
	}
	var users []AdminUser
	alice.mustDo(200, "GET", "/api/admin/users", nil, &users)
	for _, u := range users {
		if u.Username == "sam" && (u.CreatedVia != "invite" || u.InviteLabel != "For Sam") {
			t.Fatalf("sam: %+v", u)
		}
	}

	// Validation.
	alice.mustDo(400, "POST", "/api/invites", map[string]any{"max_uses": -1}, nil)
	alice.mustDo(400, "POST", "/api/invites", map[string]any{"expires_in_hours": 24 * 400}, nil)
	alice.mustDo(400, "POST", "/api/invites", map[string]any{"label": strings.Repeat("x", 81)}, nil)
	unl := alice.newInvite(map[string]any{"max_uses": 0})
	if unl.MaxUses != nil || unl.ExpiresAt != nil {
		t.Fatalf("unlimited, never expires: %+v", unl)
	}
}

func TestInviteMaxUsesRace(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	inv := alice.newInvite(map[string]any{"max_uses": 3})

	const tries = 12
	var wg sync.WaitGroup
	codes := make([]int, tries)
	for i := range tries {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i], _, _ = e.inviteSignup(inv.Token, fmt.Sprintf("racer%d", i))
		}()
	}
	wg.Wait()
	ok, gone := 0, 0
	for _, c := range codes {
		switch c {
		case 201:
			ok++
		case 410:
			gone++
		default:
			t.Errorf("unexpected status %d", c)
		}
	}
	var uses, accounts, records int
	e.store.db.QueryRow("SELECT uses FROM invites WHERE id = ?", inv.ID).Scan(&uses)
	e.store.db.QueryRow("SELECT COUNT(*) FROM users WHERE invite_id = ?", inv.ID).Scan(&accounts)
	e.store.db.QueryRow("SELECT COUNT(*) FROM invite_uses WHERE invite_id = ?", inv.ID).Scan(&records)
	if ok != 3 || gone != tries-3 || uses != 3 || accounts != 3 || records != 3 {
		t.Fatalf("ok=%d gone=%d uses=%d accounts=%d records=%d", ok, gone, uses, accounts, records)
	}
}

func TestInviteRateLimit(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	inv := alice.newInvite(map[string]any{"max_uses": 0})
	for i := range 20 {
		if code, _, _ := e.inviteSignup(inv.Token, fmt.Sprintf("u%02d", i)); code != 201 {
			t.Fatalf("attempt %d: %d", i, code)
		}
	}
	if code, _, _ := e.inviteSignup(inv.Token, "one-more"); code != 429 {
		t.Fatalf("21st attempt: %d", code)
	}
	if code := e.client().do("GET", "/api/invite/"+inv.Token, nil, nil); code != 429 {
		t.Fatalf("landing while blocked: %d", code)
	}
}

func TestInviteBandAutoJoin(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	gid := alice.newGroup("The Hymnals")
	other := bob.newGroup("Bob's band")

	// Only bands you run.
	alice.mustDo(400, "POST", "/api/invites", map[string]any{"group_id": other}, nil)
	inv := alice.newInvite(map[string]any{"label": "Drummer", "group_id": gid, "max_uses": 5})
	if inv.Group == nil || inv.Group.ID != gid || inv.Group.Name != "The Hymnals" {
		t.Fatalf("invite band: %+v", inv.Group)
	}
	var land InviteLanding
	e.client().mustDo(200, "GET", "/api/invite/"+inv.Token, nil, &land)
	if land.Band == nil || land.Band.Name != "The Hymnals" {
		t.Fatalf("landing band: %+v", land)
	}
	code, a, dan := e.inviteSignup(inv.Token, "dan")
	if code != 201 || a.BandID == nil || *a.BandID != gid {
		t.Fatalf("signup: %d %+v", code, a)
	}
	var d GroupDetail
	dan.mustDo(200, "GET", fmt.Sprintf("/api/groups/%d", gid), nil, &d)
	if d.Role != GroupMember || d.MemberCount != 2 {
		t.Fatalf("dan in band: %+v", d)
	}

	// A signed-in person: offered the band, joins it, once.
	bob.mustDo(200, "GET", "/api/invite/"+inv.Token, nil, &land)
	if !land.SignedIn || land.Member {
		t.Fatalf("bob landing: %+v", land)
	}
	var j map[string]int64
	bob.mustDo(200, "POST", "/api/invite/"+inv.Token+"/join", nil, &j)
	if j["band_id"] != gid {
		t.Fatalf("join: %v", j)
	}
	bob.mustDo(200, "GET", "/api/invite/"+inv.Token, nil, &land)
	if !land.Member {
		t.Fatal("bob should be a member now")
	}
	bob.mustDo(200, "POST", "/api/invite/"+inv.Token+"/join", nil, nil) // again: no-op
	var got Invite
	got, _ = e.store.GetInvite(inv.ID)
	if got.Uses != 2 || len(got.UsedBy) != 2 || got.UsedBy[1].Kind != "join" || got.UsedBy[1].Username != "bob" {
		t.Fatalf("uses after join: %+v", got)
	}
	// Signed-in people can't make a second account with it, and joining needs a session.
	bob.mustDo(409, "POST", "/api/invite/"+inv.Token+"/signup", map[string]string{"username": "bob2", "password": "bob2-password"}, nil)
	e.client().mustDo(401, "POST", "/api/invite/"+inv.Token+"/join", nil, nil)

	// No band: nothing to join ("you already have an account").
	plain := alice.newInvite(nil)
	bob.mustDo(200, "GET", "/api/invite/"+plain.Token, nil, &land)
	if !land.SignedIn || land.Band != nil {
		t.Fatalf("plain landing: %+v", land)
	}
	bob.mustDo(400, "POST", "/api/invite/"+plain.Token+"/join", nil, nil)

	// make_admin: admins only, and makes an admin.
	adm := alice.newInvite(map[string]any{"make_admin": true})
	code, a, _ = e.inviteSignup(adm.Token, "newadmin")
	if code != 201 || !a.User.IsAdmin {
		t.Fatalf("admin invite: %d %+v", code, a)
	}
}

func TestInviteOIDC(t *testing.T) {
	e, idp := oidcEnv(t, false) // auto-create off
	alice := e.client()
	alice.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	gid := alice.newGroup("Choir")
	inv := alice.newInvite(map[string]any{"group_id": gid, "max_uses": 2})

	var land InviteLanding
	e.client().mustDo(200, "GET", "/api/invite/"+inv.Token, nil, &land)
	if !land.OIDC.Enabled || land.OIDC.Name != "Authentik" {
		t.Fatalf("landing oidc: %+v", land)
	}

	// No invite: no account.
	idp.sub, idp.user, idp.name = "sub-sam", "sam", "Sam S"
	c := e.client()
	if loc := idp.signIn(t, c, "/", false); !strings.Contains(loc, "auth_error=") {
		t.Fatalf("without invite: %q", loc)
	}
	// With it: account made, band joined, use counted.
	start := "/api/auth/oidc/login?invite=" + url.QueryEscape(inv.Token) + "&next=" + url.QueryEscape("/invite/"+inv.Token)
	loc := idp.signInFrom(t, c, start, false)
	if loc != fmt.Sprintf("/bands/%d", gid) {
		t.Fatalf("redirect: %q", loc)
	}
	me := c.me(t)
	if me == nil || me.Username != "sam" || !me.OIDCLinked || me.HasPassword {
		t.Fatalf("sso invite account: %+v", me)
	}
	var via string
	e.store.db.QueryRow("SELECT created_via FROM users WHERE id = ?", me.ID).Scan(&via)
	if via != "invite" {
		t.Fatalf("created_via %q", via)
	}
	if role, err := e.store.groupRole(me.ID, gid); err != nil || role != GroupMember {
		t.Fatalf("band role %q %v", role, err)
	}
	got, _ := e.store.GetInvite(inv.ID)
	if got.Uses != 1 {
		t.Fatalf("uses %d", got.Uses)
	}

	// Signing in again through the link: same account, no second use.
	c2 := e.client()
	idp.signInFrom(t, c2, start, false)
	if me2 := c2.me(t); me2 == nil || me2.ID != me.ID {
		t.Fatalf("second sso: %+v", me2)
	}
	if got, _ = e.store.GetInvite(inv.ID); got.Uses != 1 {
		t.Fatalf("uses after re-login %d", got.Uses)
	}

	// A dead invite is turned away before the provider.
	alice.mustDo(200, "POST", fmt.Sprintf("/api/invites/%d/revoke", inv.ID), nil, nil)
	res, err := e.client().hc.Get(e.srv.URL + start)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if l := res.Header.Get("Location"); l != "/invite/"+inv.Token {
		t.Fatalf("revoked invite sso start: %q", l)
	}
}

func TestMembersCanInvite(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	var st stateResponse
	bob.mustDo(200, "GET", "/api/auth/state", nil, &st)
	if st.CanInvite {
		t.Fatal("members can't invite by default")
	}
	bob.mustDo(403, "GET", "/api/invites", nil, nil)
	bob.mustDo(403, "POST", "/api/invites", map[string]any{}, nil)
	aliceInv := alice.newInvite(map[string]any{"label": "alice's"})
	bob.mustDo(403, "POST", fmt.Sprintf("/api/invites/%d/revoke", aliceInv.ID), nil, nil)

	alice.mustDo(200, "PATCH", "/api/admin/settings", map[string]any{"members_can_invite": true}, nil)
	bob.mustDo(200, "GET", "/api/auth/state", nil, &st)
	if !st.CanInvite {
		t.Fatal("setting on: bob can invite")
	}
	bob.mustDo(403, "POST", "/api/invites", map[string]any{"make_admin": true}, nil)
	mine := bob.newInvite(map[string]any{"label": "bob's"})
	var list []Invite
	bob.mustDo(200, "GET", "/api/invites", nil, &list)
	if len(list) != 1 || list[0].ID != mine.ID {
		t.Fatalf("bob sees only his: %+v", list)
	}
	alice.mustDo(200, "GET", "/api/invites", nil, &list)
	if len(list) != 2 {
		t.Fatalf("admin sees all: %d", len(list))
	}
	// Not someone else's.
	bob.mustDo(404, "POST", fmt.Sprintf("/api/invites/%d/revoke", aliceInv.ID), nil, nil)
	bob.mustDo(404, "DELETE", fmt.Sprintf("/api/invites/%d", aliceInv.ID), nil, nil)
	bob.mustDo(200, "POST", fmt.Sprintf("/api/invites/%d/revoke", mine.ID), nil, nil)
	// Admins can manage everyone's.
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/invites/%d", mine.ID), nil, nil)

	// Off again: bob's links stop being his to manage, but working links keep working.
	still := bob.newInvite(nil)
	alice.mustDo(200, "PATCH", "/api/admin/settings", map[string]any{"members_can_invite": false}, nil)
	bob.mustDo(403, "GET", "/api/invites", nil, nil)
	if code, _, _ := e.inviteSignup(still.Token, "friend"); code != 201 {
		t.Fatalf("existing link after setting off: %d", code)
	}
}
