package main

import (
	"database/sql"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestAdminEndpointsAreAdminOnly(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()
	anon := e.client()
	for _, ep := range []struct{ method, path string }{
		{"GET", "/api/admin/stats"},
		{"GET", "/api/admin/users"},
		{"GET", "/api/admin/events"},
		{"GET", "/api/admin/settings"},
		{"PATCH", "/api/admin/settings"},
		{"GET", "/api/admin/anything-else"},
	} {
		var body any
		if ep.method == "PATCH" {
			body = map[string]any{"allow_signup": true}
		}
		if code := bob.do(ep.method, ep.path, body, nil); code != 403 {
			t.Errorf("bob %s %s: %d, want 403", ep.method, ep.path, code)
		}
		if code := anon.do(ep.method, ep.path, body, nil); code != 401 {
			t.Errorf("anon %s %s: %d, want 401", ep.method, ep.path, code)
		}
	}
	// Bob's try didn't change anything.
	var st stateResponse
	anon.mustDo(200, "GET", "/api/auth/state", nil, &st)
	if st.Signup {
		t.Fatal("non-admin PATCH took effect")
	}
	for _, p := range []string{"/api/admin/stats", "/api/admin/users", "/api/admin/events", "/api/admin/settings"} {
		alice.mustDo(200, "GET", p, nil, nil)
	}
	// Invites without the members setting: 403 too.
	bob.mustDo(403, "GET", "/api/invites", nil, nil)
	bob.mustDo(403, "POST", "/api/invites", map[string]any{}, nil)
	bob.mustDo(403, "DELETE", "/api/invites/1", nil, nil)
}

func TestSettingsPrecedence(t *testing.T) {
	get := func(c *client) ServerSettings {
		var r settingsResponse
		c.mustDo(200, "GET", "/api/admin/settings", nil, &r)
		return r.Settings
	}
	signupOpen := func(e *testEnv) bool {
		var st stateResponse
		e.client().mustDo(200, "GET", "/api/auth/state", nil, &st)
		return st.Signup
	}

	// Nothing set anywhere: the built-in default (closed).
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	s := get(alice)
	if s.AllowSignup.Value || s.AllowSignup.Source != sourceDefault || s.MembersCanInvite.Value || s.MembersCanInvite.Source != sourceDefault {
		t.Fatalf("defaults: %+v", s)
	}

	// The environment opens it.
	e = newEnv(t, AuthConfig{AllowSignup: true, SignupFromEnv: true})
	alice, _ = e.adminAndUser()
	s = get(alice)
	if !s.AllowSignup.Value || s.AllowSignup.Source != sourceEnv || !signupOpen(e) {
		t.Fatalf("env: %+v", s.AllowSignup)
	}
	e.client().mustDo(201, "POST", "/api/auth/signup", map[string]string{"username": "carol", "password": "carol-password"}, nil)

	// The settings page wins over the environment.
	alice.mustDo(200, "PATCH", "/api/admin/settings", map[string]any{"allow_signup": false}, nil)
	s = get(alice)
	if s.AllowSignup.Value || s.AllowSignup.Source != sourceDB || !s.AllowSignup.Fallback || s.AllowSignup.FallbackSource != sourceEnv || s.AllowSignup.UpdatedBy != "alice" {
		t.Fatalf("db override: %+v", s.AllowSignup)
	}
	if signupOpen(e) {
		t.Fatal("state still says open")
	}
	e.client().mustDo(403, "POST", "/api/auth/signup", map[string]string{"username": "dave", "password": "dave-password"}, nil)

	// Reset: back to the environment.
	alice.mustDo(200, "PATCH", "/api/admin/settings", map[string]any{"allow_signup": nil}, nil)
	s = get(alice)
	if !s.AllowSignup.Value || s.AllowSignup.Source != sourceEnv {
		t.Fatalf("after reset: %+v", s.AllowSignup)
	}
	e.client().mustDo(201, "POST", "/api/auth/signup", map[string]string{"username": "dave", "password": "dave-password"}, nil)

	// Bad input.
	alice.mustDo(400, "PATCH", "/api/admin/settings", map[string]any{"allow_signup": "yes"}, nil)
	alice.mustDo(400, "PATCH", "/api/admin/settings", map[string]any{"oidc_secret": "x"}, nil)

	// Secrets are reported, not revealed.
	var r settingsResponse
	alice.mustDo(200, "GET", "/api/admin/settings", nil, &r)
	if r.Env.OIDC.Configured || r.Env.Navidrome.Configured {
		t.Fatalf("env status: %+v", r.Env)
	}
}

func TestSettingsEnvOIDCStatusHidesSecret(t *testing.T) {
	e, _ := oidcEnv(t, true)
	alice := e.client()
	alice.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	var raw map[string]any
	alice.mustDo(200, "GET", "/api/admin/settings", nil, &raw)
	if fmt.Sprint(raw) == "" || strings.Contains(fmt.Sprint(raw), "s3cret") {
		t.Fatalf("settings leak the client secret: %v", raw)
	}
	var r settingsResponse
	alice.mustDo(200, "GET", "/api/admin/settings", nil, &r)
	if !r.Env.OIDC.Configured || !r.Env.OIDC.SecretSet || r.Env.OIDC.Name != "Authentik" || !r.Env.OIDC.AutoCreate {
		t.Fatalf("oidc status: %+v", r.Env.OIDC)
	}
}

// fixedClock is fakeClock at a set time (mid-week, midday UTC), so tests
// about days and weeks don't depend on when they run.
func fixedClock(t *testing.T) (time.Time, func(time.Duration)) {
	start := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	cur := start
	clock = func() time.Time { return cur }
	t.Cleanup(func() { clock = time.Now })
	return start, func(d time.Duration) { cur = cur.Add(d) }
}

func TestStatsOnSeededData(t *testing.T) {
	start, tick := fixedClock(t)
	e := newEnv(t, AuthConfig{})
	alice, bob := e.adminAndUser()

	// An old song, 3 weeks back, then this week's.
	clock = func() time.Time { return start.Add(-21 * 24 * time.Hour) }
	alice.newTyped("Old", "Ann", "Chords")
	clock = func() time.Time { return start.Add(time.Minute) }
	alice.newTyped("A", "Ann", "Chords")
	alice.newTyped("B", "Ann", "Tabs")
	bob.newTyped("C", "Bo", "Bass Tabs")
	bob.newTyped("D", "Bo", "Ukulele Chords")
	bob.newTyped("E", "Bo", "Tab")
	alice.mustDo(201, "POST", "/api/setlists", map[string]any{"name": "Gig"}, nil)
	gid := alice.newGroup("Band")
	alice.mustDo(201, "POST", "/api/invites", map[string]any{"group_id": gid}, nil)
	var used Invite
	alice.mustDo(201, "POST", "/api/invites", map[string]any{}, &used)
	if code, _, _ := e.inviteSignup(used.Token, "carol"); code != 201 {
		t.Fatal("carol signup")
	}
	e.store.db.Exec(`INSERT INTO import_failures (owner_id, ug_id, batch_id, created_at) VALUES (1, 10, 'b1', ?), (1, 11, 'b1', ?)`, now(), now())
	tick(time.Minute)

	var st Stats
	alice.mustDo(200, "GET", "/api/admin/stats", nil, &st)
	if st.Users.Total != 3 || st.Users.Admins != 1 || st.Users.Active7 != 3 || st.Users.New30 != 3 {
		t.Fatalf("users: %+v", st.Users)
	}
	via := map[string]int{}
	for _, c := range st.Users.CreatedBy {
		via[c.Key] = c.Count
	}
	if via["setup"] != 1 || via["admin"] != 1 || via["invite"] != 1 {
		t.Fatalf("created via: %v", st.Users.CreatedBy)
	}
	if st.Songs.Total != 6 || st.Songs.Added7 != 5 {
		t.Fatalf("songs: %+v", st.Songs)
	}
	kinds := map[string]int{}
	for _, c := range st.Songs.ByType {
		kinds[c.Key] = c.Count
	}
	if kinds["chords"] != 2 || kinds["tab"] != 2 || kinds["bass"] != 1 || kinds["ukulele"] != 1 {
		t.Fatalf("by type: %v", st.Songs.ByType)
	}
	inst := map[string]int{}
	for _, c := range st.Songs.ByInstrument {
		inst[c.Key] = c.Count
	}
	if inst["guitar"] != 4 || inst["bass"] != 1 || inst["ukulele"] != 1 || st.Songs.ByInstrument[0].Key != "guitar" {
		t.Fatalf("by instrument: %v", st.Songs.ByInstrument)
	}
	if st.Artists.Total != 2 || st.Setlists.Total != 1 || st.Bands.Total != 1 || st.Bands.Members != 1 {
		t.Fatalf("artists/setlists/bands: %+v %+v %+v", st.Artists, st.Setlists, st.Bands)
	}
	if st.Invites.Total != 2 || st.Invites.Active != 1 || st.Invites.Joined != 1 {
		t.Fatalf("invites: %+v", st.Invites)
	}
	if st.Imports.Failures != 2 || len(st.Imports.Batches) != 1 || st.Imports.Batches[0].Failures != 2 || st.Imports.Batches[0].Owner != "alice" {
		t.Fatalf("imports: %+v", st.Imports)
	}
	if !st.Integrations.Search.OK || st.Integrations.Search.Indexed != 6 {
		t.Fatalf("search: %+v", st.Integrations.Search)
	}
	if st.Storage.DB <= 0 || st.Build.Schema != len(migrations) || st.Build.Version == "" || st.Build.SQLite == "" {
		t.Fatalf("storage/build: %+v %+v", st.Storage, st.Build)
	}
	if len(st.Weeks) != statWeeks {
		t.Fatalf("weeks: %d", len(st.Weeks))
	}
	last := st.Weeks[statWeeks-1]
	if last.SongsAdded != 5 || last.ActiveUsers != 3 || last.Week != weekStart(start).Format("2006-01-02") {
		t.Fatalf("this week: %+v", last)
	}
	if w := st.Weeks[statWeeks-4]; w.SongsAdded != 1 {
		t.Fatalf("3 weeks ago: %+v (all: %+v)", w, st.Weeks)
	}
	total := 0
	for _, w := range st.Weeks {
		total += w.SongsAdded
	}
	if total != 6 {
		t.Fatalf("weekly total %d", total)
	}

	// Per-user table.
	var users []AdminUser
	alice.mustDo(200, "GET", "/api/admin/users", nil, &users)
	byName := map[string]AdminUser{}
	for _, u := range users {
		byName[u.Username] = u
	}
	if a := byName["alice"]; a.Songs != 3 || a.Setlists != 1 || len(a.Bands) != 1 || a.Bands[0].Name != "Band" || a.CreatedVia != "setup" || a.LastSeenAt == nil {
		t.Fatalf("alice row: %+v", a)
	}
	if b := byName["bob"]; b.Songs != 3 || b.CreatedVia != "admin" {
		t.Fatalf("bob row: %+v", b)
	}
	if c := byName["carol"]; c.CreatedVia != "invite" || c.InvitedBy != "alice" {
		t.Fatalf("carol row: %+v", c)
	}
}

func TestWeekStart(t *testing.T) {
	for in, want := range map[string]string{
		"2026-12-18T23:00:00Z": "2026-12-14", // Friday
		"2026-12-14T00:00:00Z": "2026-12-14", // Monday
		"2026-12-20T12:00:00Z": "2026-12-14", // Sunday
		"2026-12-21T00:00:01Z": "2026-12-21",
	} {
		at, _ := time.Parse(time.RFC3339, in)
		if got := weekStart(at).Format("2006-01-02"); got != want {
			t.Errorf("weekStart(%s) = %s, want %s", in, got, want)
		}
	}
}

func TestLastSeenThrottled(t *testing.T) {
	start, tick := fixedClock(t)
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	seen := func() string {
		var s sql.NullString
		e.store.db.QueryRow("SELECT last_seen_at FROM users WHERE username = 'alice'").Scan(&s)
		return s.String
	}
	writes := 0
	prev := ""
	request := func() {
		alice.mustDo(200, "GET", "/api/songs", nil, nil)
		if s := seen(); s != prev {
			writes++
			prev = s
		}
	}
	request()
	if prev != start.Format(time.RFC3339) {
		t.Fatalf("first: %q", prev)
	}
	for range 4 {
		tick(time.Minute)
		request()
	}
	if writes != 1 {
		t.Fatalf("written %d times within %v", writes, lastSeenEvery)
	}
	tick(2 * time.Minute) // now 6 minutes on
	request()
	if writes != 2 || prev != start.Add(6*time.Minute).Format(time.RFC3339) {
		t.Fatalf("after %v: writes=%d seen=%s", lastSeenEvery, writes, prev)
	}
	// One user_days row per day.
	tick(48 * time.Hour)
	request()
	var days int
	e.store.db.QueryRow("SELECT COUNT(*) FROM user_days d JOIN users u ON u.id = d.user_id WHERE u.username = 'alice'").Scan(&days)
	if days != 2 {
		t.Fatalf("days: %d", days)
	}
}

func TestAdminEvents(t *testing.T) {
	fakeClock(t)
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser() // creates bob: "user.created"
	var bobID int64
	e.store.db.QueryRow("SELECT id FROM users WHERE username = 'bob'").Scan(&bobID)
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/users/%d", bobID), map[string]any{"is_admin": true}, nil)
	alice.mustDo(200, "PATCH", fmt.Sprintf("/api/users/%d", bobID), map[string]any{"is_admin": true}, nil) // no change: no event
	inv := alice.newInvite(map[string]any{"label": "For Sam"})
	if code, _, _ := e.inviteSignup(inv.Token, "sam"); code != 201 {
		t.Fatal("sam")
	}
	alice.mustDo(200, "PATCH", "/api/admin/settings", map[string]any{"members_can_invite": true}, nil)
	alice.mustDo(204, "DELETE", fmt.Sprintf("/api/users/%d", bobID), nil, nil)

	var evs []AdminEvent
	alice.mustDo(200, "GET", "/api/admin/events", nil, &evs)
	kinds := []string{}
	for _, ev := range evs {
		kinds = append(kinds, ev.Kind)
	}
	want := []string{"user.deleted", "settings.changed", "invite.used", "invite.created", "user.admin_granted", "user.created"}
	if strings.Join(kinds, ",") != strings.Join(want, ",") {
		t.Fatalf("events newest first: %v", kinds)
	}
	if evs[0].Actor != "alice" || evs[0].Detail != "deleted bob" {
		t.Fatalf("delete event: %+v", evs[0])
	}
	if evs[2].Actor != "SAM" || !strings.Contains(evs[2].Detail, `"For Sam"`) || !strings.Contains(evs[2].Detail, "from alice") {
		t.Fatalf("invite used event: %+v", evs[2])
	}

	// Pruned to the newest maxAdminEvents.
	for i := range maxAdminEvents + 5 {
		if err := logEvent(e.store.db, nil, "test", fmt.Sprint(i)); err != nil {
			t.Fatal(err)
		}
	}
	var n int
	e.store.db.QueryRow("SELECT COUNT(*) FROM admin_events").Scan(&n)
	if n != maxAdminEvents {
		t.Fatalf("kept %d events", n)
	}
	alice.mustDo(200, "GET", "/api/admin/events?limit=3", nil, &evs)
	if len(evs) != 3 || evs[0].Detail != fmt.Sprint(maxAdminEvents+4) {
		t.Fatalf("limit: %+v", evs)
	}
}

func TestRestoreLogsEventWithMissingActor(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	// An actor who isn't in the database (as after restoring an older backup).
	ghost := &User{ID: 999, Username: "ghost"}
	if err := logEvent(e.store.db, ghost, "backup.restored", "x"); err != nil {
		t.Fatal(err)
	}
	var actor sql.NullInt64
	var name string
	e.store.db.QueryRow("SELECT actor_id, actor_name FROM admin_events").Scan(&actor, &name)
	if actor.Valid || name != "ghost" {
		t.Fatalf("actor %v %q", actor, name)
	}
}

func TestBandSessionCounter(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	var l struct{ ID int64 }
	alice.mustDo(201, "POST", "/api/setlists", map[string]any{"name": "Gig"}, &l)
	alice.mustDo(201, "POST", "/api/band/sessions", map[string]any{"setlist_id": l.ID}, nil)
	alice.mustDo(200, "POST", "/api/band/sessions", map[string]any{"setlist_id": l.ID}, nil) // the same session again
	var st Stats
	alice.mustDo(200, "GET", "/api/admin/stats", nil, &st)
	if st.BandSessions.Started != 1 || st.BandSessions.Live != 1 {
		t.Fatalf("band sessions: %+v", st.BandSessions)
	}
}
