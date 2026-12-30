package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"golang.org/x/crypto/argon2"
)

var (
	ErrUsernameTaken = errors.New("that username is taken")
	ErrLastAdmin     = errors.New("there must be at least one admin")
	ErrOIDCTaken     = errors.New("that single sign-on account is linked to another user")
)

const sessionTTL = 30 * 24 * time.Hour

type User struct {
	ID          int64  `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	IsAdmin     bool   `json:"is_admin"`
	HasPassword bool   `json:"has_password"`
	OIDCLinked  bool   `json:"oidc_linked"`
	CreatedAt   string `json:"created_at"`

	passwordHash string
}

// NewUser is what CreateUser needs. The very first user is always an admin.
type NewUser struct {
	Username     string
	DisplayName  string
	PasswordHash string // empty for SSO-only accounts
	IsAdmin      bool
	OIDCIssuer   string
	OIDCSubject  string
	// How the account came to be: setup, signup, admin, oidc or invite
	// (with the invite and its label).
	CreatedVia  string
	InviteID    int64
	InviteLabel string
}

const userCols = `id, username, display_name, COALESCE(password_hash, ''), is_admin, oidc_subject IS NOT NULL, created_at`

func scanUser(row scanner) (User, error) {
	var u User
	err := row.Scan(&u.ID, &u.Username, &u.DisplayName, &u.passwordHash, &u.IsAdmin, &u.OIDCLinked, &u.CreatedAt)
	u.HasPassword = u.passwordHash != ""
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return u, err
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func isUniqueErr(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

func (s *Store) CountUsers() (int, error) {
	var n int
	err := s.db.QueryRow("SELECT COUNT(*) FROM users").Scan(&n)
	return n, err
}

// CreateUser adds an account. If it is the first account, it becomes an admin
// and claims every song and setlist that predates accounts.
func (s *Store) CreateUser(nu NewUser) (User, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return User{}, err
	}
	defer tx.Rollback()
	u, err := createUserTx(tx, nu)
	if err != nil {
		return User{}, err
	}
	return u, tx.Commit()
}

// createUserTx is CreateUser inside the caller's transaction.
func createUserTx(tx *sql.Tx, nu NewUser) (User, error) {
	var count int
	if err := tx.QueryRow("SELECT COUNT(*) FROM users").Scan(&count); err != nil {
		return User{}, err
	}
	first := count == 0
	via := nu.CreatedVia
	if first && via == "" {
		via = "setup"
	}
	var inviteID any
	if nu.InviteID != 0 {
		inviteID = nu.InviteID
	}
	res, err := tx.Exec(`INSERT INTO users (username, display_name, password_hash, is_admin, oidc_issuer, oidc_subject, created_at,
		created_via, invite_id, invite_label)
		VALUES (?,?,?,?,?,?,?,?,?,?)`, nu.Username, nu.DisplayName, nullable(nu.PasswordHash), nu.IsAdmin || first,
		nullable(nu.OIDCIssuer), nullable(nu.OIDCSubject), now(), via, inviteID, nu.InviteLabel)
	if isUniqueErr(err) {
		if strings.Contains(err.Error(), "oidc") {
			return User{}, ErrOIDCTaken
		}
		return User{}, ErrUsernameTaken
	}
	if err != nil {
		return User{}, err
	}
	id, _ := res.LastInsertId()
	if first {
		// Pre-accounts songs kept their settings in the old songs columns.
		if _, err := tx.Exec(`INSERT INTO user_song_prefs (user_id, song_id, favorite, transpose, scroll_speed, notes, last_opened_at)
			SELECT ?, id, favorite, transpose, scroll_speed, notes, last_opened_at FROM songs WHERE owner_id IS NULL`, id); err != nil {
			return User{}, err
		}
		if _, err := tx.Exec("UPDATE songs SET owner_id = ? WHERE owner_id IS NULL", id); err != nil {
			return User{}, err
		}
		if _, err := tx.Exec("UPDATE setlists SET owner_id = ? WHERE owner_id IS NULL", id); err != nil {
			return User{}, err
		}
	}
	return scanUser(tx.QueryRow("SELECT "+userCols+" FROM users WHERE id = ?", id))
}

func (s *Store) GetUser(id int64) (User, error) {
	return scanUser(s.db.QueryRow("SELECT "+userCols+" FROM users WHERE id = ?", id))
}

func (s *Store) GetUserByUsername(username string) (User, error) {
	return scanUser(s.db.QueryRow("SELECT "+userCols+" FROM users WHERE username = ?", username))
}

func (s *Store) GetUserByOIDC(issuer, subject string) (User, error) {
	return scanUser(s.db.QueryRow("SELECT "+userCols+" FROM users WHERE oidc_issuer = ? AND oidc_subject = ?", issuer, subject))
}

func (s *Store) ListUsers() ([]User, error) {
	rows, err := s.db.Query("SELECT " + userCols + " FROM users ORDER BY username COLLATE NOCASE")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	users := []User{}
	for rows.Next() {
		u, err := scanUser(rows)
		if err != nil {
			return nil, err
		}
		users = append(users, u)
	}
	return users, rows.Err()
}

func (s *Store) UsernameExists(username string) (bool, error) {
	var n int
	err := s.db.QueryRow("SELECT COUNT(*) FROM users WHERE username = ?", username).Scan(&n)
	return n > 0, err
}

func (s *Store) LinkOIDC(userID int64, issuer, subject string) error {
	_, err := s.db.Exec("UPDATE users SET oidc_issuer = ?, oidc_subject = ? WHERE id = ?", issuer, subject, userID)
	if isUniqueErr(err) {
		return ErrOIDCTaken
	}
	return err
}

func (s *Store) SetDisplayName(userID int64, name string) error {
	_, err := s.db.Exec("UPDATE users SET display_name = ? WHERE id = ?", name, userID)
	return err
}

// SetPassword changes a password and signs the user out everywhere except
// the session whose hash is keepSession (may be empty).
func (s *Store) SetPassword(userID int64, hash, keepSession string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.Exec("UPDATE users SET password_hash = ? WHERE id = ?", hash, userID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	if _, err := tx.Exec("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?", userID, keepSession); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) SetAdmin(userID int64, admin bool) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if !admin {
		if err := guardLastAdmin(tx, userID); err != nil {
			return err
		}
	}
	res, err := tx.Exec("UPDATE users SET is_admin = ? WHERE id = ?", admin, userID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

// DeleteUser removes an account and, by cascade, its songs, setlists and sessions.
func (s *Store) DeleteUser(userID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := guardLastAdmin(tx, userID); err != nil {
		return err
	}
	if err := handOverGroups(tx, userID); err != nil {
		return err
	}
	res, err := tx.Exec("DELETE FROM users WHERE id = ?", userID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

// guardLastAdmin fails if userID is the only admin.
func guardLastAdmin(tx *sql.Tx, userID int64) error {
	var isAdmin bool
	err := tx.QueryRow("SELECT is_admin FROM users WHERE id = ?", userID).Scan(&isAdmin)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil || !isAdmin {
		return err
	}
	var admins int
	if err := tx.QueryRow("SELECT COUNT(*) FROM users WHERE is_admin = 1").Scan(&admins); err != nil {
		return err
	}
	if admins <= 1 {
		return ErrLastAdmin
	}
	return nil
}

// ---- Sessions ----

func randomToken(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// CreateSession returns the raw token for the cookie; only its hash is stored.
func (s *Store) CreateSession(userID int64) (token string, expires time.Time, err error) {
	token = randomToken(32)
	t := clock().UTC()
	expires = t.Add(sessionTTL)
	_, err = s.db.Exec("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?,?,?,?,?)",
		hashToken(token), userID, t.Format(time.RFC3339), expires.Format(time.RFC3339), t.Format(time.RFC3339))
	return token, expires, err
}

// SessionUser resolves a session token, sliding its expiry forward (at most
// once an hour). The bool reports whether the cookie should be refreshed.
func (s *Store) SessionUser(token string) (User, bool, error) {
	h := hashToken(token)
	var userID int64
	var expires, lastSeen string
	err := s.db.QueryRow("SELECT user_id, expires_at, last_seen_at FROM sessions WHERE token_hash = ?", h).
		Scan(&userID, &expires, &lastSeen)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, false, ErrNotFound
	}
	if err != nil {
		return User{}, false, err
	}
	t := clock().UTC()
	exp, _ := time.Parse(time.RFC3339, expires)
	if !t.Before(exp) {
		s.db.Exec("DELETE FROM sessions WHERE token_hash = ?", h)
		return User{}, false, ErrNotFound
	}
	refreshed := false
	if seen, _ := time.Parse(time.RFC3339, lastSeen); t.Sub(seen) > time.Hour {
		_, err := s.db.Exec("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?",
			t.Format(time.RFC3339), t.Add(sessionTTL).Format(time.RFC3339), h)
		if err != nil {
			return User{}, false, err
		}
		refreshed = true
	}
	u, err := s.GetUser(userID)
	return u, refreshed, err
}

func (s *Store) DeleteSession(token string) error {
	_, err := s.db.Exec("DELETE FROM sessions WHERE token_hash = ?", hashToken(token))
	return err
}

// ---- Passwords (argon2id, PHC string format) ----

const (
	argonTime    = 2
	argonMemory  = 19 * 1024 // KiB; OWASP minimum for argon2id
	argonThreads = 1
	argonKeyLen  = 32
)

func hashPassword(pw string) string {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		panic(err)
	}
	key := argon2.IDKey([]byte(pw), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s", argon2.Version, argonMemory, argonTime, argonThreads,
		base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(key))
}

// dummyHash is checked against when a username doesn't exist, so a failed
// login takes the same time either way.
var dummyHash = hashPassword("not-a-real-password")

func verifyPassword(pw, encoded string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}
	var m uint32
	var t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil {
		return false
	}
	salt, err1 := base64.RawStdEncoding.DecodeString(parts[4])
	want, err2 := base64.RawStdEncoding.DecodeString(parts[5])
	if err1 != nil || err2 != nil {
		return false
	}
	got := argon2.IDKey([]byte(pw), salt, t, m, p, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1
}
