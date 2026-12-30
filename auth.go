package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

const sessionCookie = "sg_session"

type AuthConfig struct {
	AllowSignup bool // the default for open sign-up; the settings page can override it
	// TABERNACLE_ALLOW_SIGNUP was set (so the settings page can say where
	// the value comes from).
	SignupFromEnv bool
	TrustProxy    bool
	PublicURL     string // e.g. https://guitar.example.com; used for the OIDC redirect URL
	OIDC          OIDCConfig
}

type Auth struct {
	store   *Store
	cfg     AuthConfig
	limiter *loginLimiter
	oidc    *oidcClient // nil when SSO is not configured
	backups *Backups    // for the admins' failing-backups warning
	// Invite sign-ups and lookups of unknown invite tokens, per IP.
	inviteLimiter *loginLimiter
	seen          *seenTracker
}

func NewAuth(store *Store, cfg AuthConfig) *Auth {
	a := &Auth{store: store, cfg: cfg, limiter: newLoginLimiter(10, 15*time.Minute),
		inviteLimiter: newLoginLimiter(20, 15*time.Minute), seen: &seenTracker{last: map[int64]time.Time{}}}
	if cfg.OIDC.Issuer != "" {
		a.oidc = newOIDCClient(cfg.OIDC)
	}
	return a
}

type ctxKey struct{}

// currentUser is the signed-in user, or nil. Handlers behind Middleware that
// aren't public can rely on it being set.
func currentUser(r *http.Request) *User {
	u, _ := r.Context().Value(ctxKey{}).(*User)
	return u
}

func uid(r *http.Request) int64 { return currentUser(r).ID }

// Routes that work without a session.
var publicAPI = map[string]bool{
	"/api/auth/state":         true,
	"/api/auth/login":         true,
	"/api/auth/logout":        true,
	"/api/auth/setup":         true,
	"/api/auth/signup":        true,
	"/api/auth/oidc/login":    true,
	"/api/auth/oidc/callback": true,
}

// Middleware loads the session, enforces CSRF rules on writes, and requires a
// session (and admin for /api/users) on the API. Non-API paths pass through.
func (a *Auth) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			next.ServeHTTP(w, r)
			return
		}
		// Personal data: never kept in the browser's HTTP cache, where signing
		// out couldn't clear it. The app keeps its own offline copy per user.
		w.Header().Set("Cache-Control", "no-store")
		// Cross-site forms can't send a JSON content type or custom header,
		// and cross-site fetch() with either needs a CORS preflight we never allow.
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
			ct := r.Header.Get("Content-Type")
			if !strings.HasPrefix(ct, "application/json") && r.Header.Get("X-Requested-With") == "" {
				writeErr(w, http.StatusForbidden, "missing X-Requested-With header")
				return
			}
		}
		if c, err := r.Cookie(sessionCookie); err == nil && c.Value != "" {
			u, refreshed, err := a.store.SessionUser(c.Value)
			if err == nil {
				if refreshed {
					a.setSessionCookie(w, r, c.Value, clock().Add(sessionTTL))
				}
				r = r.WithContext(context.WithValue(r.Context(), ctxKey{}, &u))
				a.seen.touch(a.store, u.ID)
			} else if errors.Is(err, ErrNotFound) {
				a.clearSessionCookie(w, r)
			}
		}
		// Public share links: readable by anyone, never indexed.
		isPublicLink := strings.HasPrefix(r.URL.Path, "/api/public/")
		// Band join codes resolve for guests too (rate-limited in band.go).
		isBandCode := strings.HasPrefix(r.URL.Path, "/api/band/code/")
		// Account invite links: the landing page and signing up (see invites.go).
		isInvite := strings.HasPrefix(r.URL.Path, "/api/invite/")
		if isPublicLink {
			w.Header().Set("X-Robots-Tag", "noindex, nofollow")
		}
		if !publicAPI[r.URL.Path] && !isPublicLink && !isBandCode && !isInvite {
			u := currentUser(r)
			if u == nil {
				writeErr(w, http.StatusUnauthorized, "not signed in")
				return
			}
			if adminAPI(r.URL.Path) && !u.IsAdmin {
				writeErr(w, http.StatusForbidden, "admins only")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// adminAPI says the path is for admins only.
func adminAPI(p string) bool {
	for _, prefix := range []string{"/api/users", "/api/backups", "/api/admin"} {
		if p == prefix || strings.HasPrefix(p, prefix+"/") {
			return true
		}
	}
	return false
}

func (a *Auth) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/auth/state", a.state)
	mux.HandleFunc("POST /api/auth/setup", a.setup)
	mux.HandleFunc("POST /api/auth/login", a.login)
	mux.HandleFunc("POST /api/auth/logout", a.logout)
	mux.HandleFunc("POST /api/auth/signup", a.signup)
	mux.HandleFunc("POST /api/auth/password", a.changePassword)
	mux.HandleFunc("PATCH /api/auth/me", a.updateMe)
	mux.HandleFunc("GET /api/auth/oidc/login", a.oidcLogin)
	mux.HandleFunc("GET /api/auth/oidc/callback", a.oidcCallback)

	a.registerInvites(mux)

	mux.HandleFunc("GET /api/users", a.listUsers)
	mux.HandleFunc("POST /api/users", a.createUser)
	mux.HandleFunc("PATCH /api/users/{id}", a.updateUser)
	mux.HandleFunc("DELETE /api/users/{id}", a.deleteUser)
}

// ---- cookies ----

func (a *Auth) isHTTPS(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	return a.cfg.TrustProxy && strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

func (a *Auth) setSessionCookie(w http.ResponseWriter, r *http.Request, token string, expires time.Time) {
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: token, Path: "/", Expires: expires,
		HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: a.isHTTPS(r),
	})
}

func (a *Auth) clearSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: "", Path: "/", MaxAge: -1,
		HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: a.isHTTPS(r),
	})
}

func (a *Auth) startSession(w http.ResponseWriter, r *http.Request, u User) error {
	token, expires, err := a.store.CreateSession(u.ID)
	if err != nil {
		return err
	}
	a.setSessionCookie(w, r, token, expires)
	a.seen.touch(a.store, u.ID) // signing in counts as being seen
	return nil
}

// ---- validation ----

var usernameRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{1,31}$`)

const minPassword = 8

func validateCredentials(username, password string) string {
	if !usernameRE.MatchString(username) {
		return "username must be 2–32 letters, numbers, dots, dashes or underscores"
	}
	if len(password) < minPassword {
		return "password must be at least 8 characters"
	}
	if len(password) > 1024 {
		return "password is too long"
	}
	return ""
}

// ---- handlers ----

type stateResponse struct {
	SetupNeeded bool  `json:"setup_needed"`
	Signup      bool  `json:"signup"`
	OIDC        oidcS `json:"oidc"`
	User        *User `json:"user"`
	// Admins only: backups are failing.
	BackupWarning string `json:"backup_warning,omitempty"`
	// The signed-in person may make account invite links.
	CanInvite bool `json:"can_invite"`
}

type oidcS struct {
	Enabled bool   `json:"enabled"`
	Name    string `json:"name"`
}

func (a *Auth) state(w http.ResponseWriter, r *http.Request) {
	n, err := a.store.CountUsers()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	resp := stateResponse{SetupNeeded: n == 0, Signup: a.signupOpen(), User: currentUser(r)}
	resp.CanInvite = a.canInvite(resp.User)
	if a.oidc != nil {
		resp.OIDC = oidcS{Enabled: true, Name: a.cfg.OIDC.Name}
	}
	if resp.User != nil && resp.User.IsAdmin {
		resp.BackupWarning = a.backups.Warning()
	}
	writeJSON(w, http.StatusOK, resp)
}

type credentials struct {
	Username    string `json:"username"`
	Password    string `json:"password"`
	DisplayName string `json:"display_name"`
}

func (a *Auth) createLocalUser(w http.ResponseWriter, c credentials, admin bool, via string) (User, bool) {
	c.Username = strings.TrimSpace(c.Username)
	if msg := validateCredentials(c.Username, c.Password); msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return User{}, false
	}
	name := strings.TrimSpace(c.DisplayName)
	if name == "" {
		name = c.Username
	}
	if len([]rune(name)) > 64 {
		writeErr(w, http.StatusBadRequest, "display name must be 1–64 characters")
		return User{}, false
	}
	u, err := a.store.CreateUser(NewUser{Username: c.Username, DisplayName: name, PasswordHash: hashPassword(c.Password), IsAdmin: admin, CreatedVia: via})
	if errors.Is(err, ErrUsernameTaken) {
		writeErr(w, http.StatusConflict, err.Error())
		return User{}, false
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return User{}, false
	}
	return u, true
}

func (a *Auth) setup(w http.ResponseWriter, r *http.Request) {
	var c credentials
	if !decode(w, r, &c) {
		return
	}
	n, err := a.store.CountUsers()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	if n > 0 {
		writeErr(w, http.StatusConflict, "setup is already done")
		return
	}
	u, ok := a.createLocalUser(w, c, true, "setup")
	if !ok {
		return
	}
	if !u.IsAdmin { // lost a race with another first user
		writeErr(w, http.StatusConflict, "setup is already done")
		return
	}
	if err := a.startSession(w, r, u); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusCreated, u)
}

func (a *Auth) signup(w http.ResponseWriter, r *http.Request) {
	if !a.signupOpen() {
		writeErr(w, http.StatusForbidden, "sign-up is turned off; ask an admin for an account or an invite link")
		return
	}
	var c credentials
	if !decode(w, r, &c) {
		return
	}
	u, ok := a.createLocalUser(w, c, false, "signup")
	if !ok {
		return
	}
	a.store.LogEvent(&u, "user.created", u.Username+" signed up")
	if err := a.startSession(w, r, u); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusCreated, u)
}

func (a *Auth) clientIP(r *http.Request) string {
	if a.cfg.TrustProxy {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			return strings.TrimSpace(strings.Split(xff, ",")[0])
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func (a *Auth) login(w http.ResponseWriter, r *http.Request) {
	ip := a.clientIP(r)
	if a.limiter.blocked(ip) {
		writeErr(w, http.StatusTooManyRequests, "too many failed attempts; try again in a few minutes")
		return
	}
	var c credentials
	if !decode(w, r, &c) {
		return
	}
	u, err := a.store.GetUserByUsername(strings.TrimSpace(c.Username))
	hash := u.passwordHash
	if err != nil || hash == "" {
		hash = dummyHash
	}
	if !verifyPassword(c.Password, hash) || err != nil || !u.HasPassword {
		a.limiter.fail(ip)
		writeErr(w, http.StatusUnauthorized, "wrong username or password")
		return
	}
	a.limiter.reset(ip)
	if err := a.startSession(w, r, u); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, u)
}

func (a *Auth) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(sessionCookie); err == nil && c.Value != "" {
		a.store.DeleteSession(c.Value)
	}
	a.clearSessionCookie(w, r)
	w.WriteHeader(http.StatusNoContent)
}

func (a *Auth) changePassword(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	var p struct {
		Current string `json:"current"`
		New     string `json:"new"`
	}
	if !decode(w, r, &p) {
		return
	}
	// SSO-only accounts may set a first password without a current one.
	if u.HasPassword && !verifyPassword(p.Current, u.passwordHash) {
		writeErr(w, http.StatusBadRequest, "current password is wrong")
		return
	}
	if msg := validateCredentials(u.Username, p.New); msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	keep := ""
	if c, err := r.Cookie(sessionCookie); err == nil {
		keep = hashToken(c.Value)
	}
	if err := a.store.SetPassword(u.ID, hashPassword(p.New), keep); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *Auth) updateMe(w http.ResponseWriter, r *http.Request) {
	var p struct {
		DisplayName string `json:"display_name"`
	}
	if !decode(w, r, &p) {
		return
	}
	name := strings.TrimSpace(p.DisplayName)
	if name == "" || len(name) > 64 {
		writeErr(w, http.StatusBadRequest, "display name must be 1–64 characters")
		return
	}
	if err := a.store.SetDisplayName(uid(r), name); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	u, _ := a.store.GetUser(uid(r))
	writeJSON(w, http.StatusOK, u)
}

// ---- admin ----

func (a *Auth) listUsers(w http.ResponseWriter, r *http.Request) {
	users, err := a.store.ListUsers()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, users)
}

func (a *Auth) createUser(w http.ResponseWriter, r *http.Request) {
	var c struct {
		credentials
		IsAdmin bool `json:"is_admin"`
	}
	if !decode(w, r, &c) {
		return
	}
	u, ok := a.createLocalUser(w, c.credentials, c.IsAdmin, "admin")
	if !ok {
		return
	}
	detail := "added " + u.Username
	if u.IsAdmin {
		detail += " as an admin"
	}
	a.store.LogEvent(currentUser(r), "user.created", detail)
	writeJSON(w, http.StatusCreated, u)
}

func (a *Auth) adminError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		writeErr(w, http.StatusNotFound, "not found")
	case errors.Is(err, ErrLastAdmin):
		writeErr(w, http.StatusConflict, err.Error())
	default:
		writeErr(w, http.StatusInternalServerError, "internal error")
	}
}

func (a *Auth) updateUser(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var p struct {
		IsAdmin  *bool   `json:"is_admin"`
		Password *string `json:"password"`
	}
	if !decode(w, r, &p) {
		return
	}
	target, err := a.store.GetUser(id)
	if err != nil {
		a.adminError(w, err)
		return
	}
	if p.Password != nil {
		if msg := validateCredentials(target.Username, *p.Password); msg != "" {
			writeErr(w, http.StatusBadRequest, msg)
			return
		}
		// A reset signs the user out everywhere.
		if err := a.store.SetPassword(id, hashPassword(*p.Password), ""); err != nil {
			a.adminError(w, err)
			return
		}
		a.store.LogEvent(currentUser(r), "user.password_reset", "reset the password of "+target.Username)
	}
	if p.IsAdmin != nil && *p.IsAdmin != target.IsAdmin {
		if err := a.store.SetAdmin(id, *p.IsAdmin); err != nil {
			a.adminError(w, err)
			return
		}
		if *p.IsAdmin {
			a.store.LogEvent(currentUser(r), "user.admin_granted", "made "+target.Username+" an admin")
		} else {
			a.store.LogEvent(currentUser(r), "user.admin_revoked", "removed admin from "+target.Username)
		}
	}
	u, err := a.store.GetUser(id)
	if err != nil {
		a.adminError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, u)
}

func (a *Auth) deleteUser(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if id == uid(r) {
		writeErr(w, http.StatusConflict, "you can't delete your own account")
		return
	}
	target, err := a.store.GetUser(id)
	if err != nil {
		a.adminError(w, err)
		return
	}
	if err := a.store.DeleteUser(id); err != nil {
		a.adminError(w, err)
		return
	}
	a.store.LogEvent(currentUser(r), "user.deleted", "deleted "+target.Username)
	w.WriteHeader(http.StatusNoContent)
}

// ---- login rate limiting ----

type loginLimiter struct {
	mu     sync.Mutex
	max    int
	window time.Duration
	fails  map[string][]time.Time
}

func newLoginLimiter(max int, window time.Duration) *loginLimiter {
	return &loginLimiter{max: max, window: window, fails: map[string][]time.Time{}}
}

func (l *loginLimiter) recent(ip string) []time.Time {
	cutoff := clock().Add(-l.window)
	kept := l.fails[ip][:0]
	for _, t := range l.fails[ip] {
		if t.After(cutoff) {
			kept = append(kept, t)
		}
	}
	if len(kept) == 0 {
		delete(l.fails, ip)
		return nil
	}
	l.fails[ip] = kept
	return kept
}

func (l *loginLimiter) blocked(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.recent(ip)) >= l.max
}

func (l *loginLimiter) fail(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.fails[ip] = append(l.recent(ip), clock())
	if len(l.fails) > 10000 { // don't grow without bound under a spray
		for k := range l.fails {
			l.recent(k)
		}
	}
}

func (l *loginLimiter) reset(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.fails, ip)
}
