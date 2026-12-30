package main

import (
	"database/sql"
	"errors"
	"strconv"
)

// Server settings an admin can change from the app. Each has a default; for
// some the environment sets it (TABERNACLE_ALLOW_SIGNUP), and a value saved
// from the settings page (the settings table) wins over both until it's
// reset. Secrets (OIDC, Navidrome, API keys) stay in the environment only and
// are shown read-only.

const (
	settingAllowSignup      = "allow_signup"
	settingMembersCanInvite = "members_can_invite"
)

// Where a setting's current value comes from.
const (
	sourceDefault = "default"
	sourceEnv     = "environment"
	sourceDB      = "admin" // saved from the settings page
)

// BoolSetting is one setting as the settings page shows it.
type BoolSetting struct {
	Value  bool   `json:"value"`
	Source string `json:"source"` // default, environment or admin
	// What it would be without the saved value (the environment's or the default).
	Fallback       bool   `json:"fallback"`
	FallbackSource string `json:"fallback_source"`
	EnvVar         string `json:"env_var,omitempty"`
	UpdatedAt      string `json:"updated_at,omitempty"`
	UpdatedBy      string `json:"updated_by,omitempty"`
}

// settingRow reads a saved value; ok is false when none is saved.
func (s *Store) settingRow(key string) (value, updatedAt, updatedBy string, ok bool, err error) {
	var by sql.NullString
	err = s.db.QueryRow(`SELECT st.value, st.updated_at, COALESCE(NULLIF(u.display_name, ''), u.username)
		FROM settings st LEFT JOIN users u ON u.id = st.updated_by WHERE st.key = ?`, key).Scan(&value, &updatedAt, &by)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", "", false, nil
	}
	return value, updatedAt, by.String, err == nil, err
}

// SetSetting saves a value (nil removes it: back to the environment/default).
func (s *Store) SetSetting(key string, value *string, by int64) error {
	if value == nil {
		_, err := s.db.Exec("DELETE FROM settings WHERE key = ?", key)
		return err
	}
	_, err := s.db.Exec(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?,?,?,?)
		ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
		key, *value, now(), by)
	return err
}

// boolSetting resolves a setting: saved value, else env (when envSet), else def.
func (s *Store) boolSetting(key string, fallback bool, fallbackSource, envVar string) (BoolSetting, error) {
	bs := BoolSetting{Value: fallback, Source: fallbackSource, Fallback: fallback, FallbackSource: fallbackSource, EnvVar: envVar}
	v, at, by, ok, err := s.settingRow(key)
	if err != nil || !ok {
		return bs, err
	}
	if b, err := strconv.ParseBool(v); err == nil {
		bs.Value, bs.Source, bs.UpdatedAt, bs.UpdatedBy = b, sourceDB, at, by
	}
	return bs, nil
}

// ServerSettings is everything the settings page can change.
type ServerSettings struct {
	AllowSignup      BoolSetting `json:"allow_signup"`
	MembersCanInvite BoolSetting `json:"members_can_invite"`
}

func (a *Auth) settings() (ServerSettings, error) {
	var ss ServerSettings
	src := sourceDefault
	if a.cfg.SignupFromEnv {
		src = sourceEnv
	}
	var err error
	if ss.AllowSignup, err = a.store.boolSetting(settingAllowSignup, a.cfg.AllowSignup, src, "TABERNACLE_ALLOW_SIGNUP"); err != nil {
		return ss, err
	}
	ss.MembersCanInvite, err = a.store.boolSetting(settingMembersCanInvite, false, sourceDefault, "")
	return ss, err
}

// signupOpen: anyone may create an account from the sign-in screen.
func (a *Auth) signupOpen() bool {
	ss, err := a.settings()
	if err != nil {
		return a.cfg.AllowSignup
	}
	return ss.AllowSignup.Value
}

// canInvite: admins always; everyone else when the setting is on.
func (a *Auth) canInvite(u *User) bool {
	if u == nil {
		return false
	}
	if u.IsAdmin {
		return true
	}
	ss, err := a.settings()
	return err == nil && ss.MembersCanInvite.Value
}

// EnvStatus is the read-only part of the settings page: what's configured
// in the environment (secrets only as "set" or not).
type EnvStatus struct {
	PublicURL  string `json:"public_url"`
	TrustProxy bool   `json:"trust_proxy"`
	OIDC       struct {
		Configured bool   `json:"configured"`
		Name       string `json:"name"`
		IssuerHost string `json:"issuer_host"`
		AutoCreate bool   `json:"auto_create"`
		AdminGroup string `json:"admin_group"`
		SecretSet  bool   `json:"secret_set"`
	} `json:"oidc"`
	Navidrome struct {
		Configured bool   `json:"configured"`
		Host       string `json:"host"`
		User       string `json:"user"`
	} `json:"navidrome"`
	Tempo struct {
		Enabled       bool `json:"enabled"`
		GetSongBPMKey bool `json:"getsongbpm_key"`
	} `json:"tempo"`
	Enrich  bool `json:"enrich"`
	Backups struct {
		Enabled bool   `json:"enabled"`
		Dir     string `json:"dir"`
		CopyDir string `json:"copy_dir"`
		Time    string `json:"time"`
	} `json:"backups"`
}
