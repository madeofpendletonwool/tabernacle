package main

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

type OIDCConfig struct {
	Issuer       string
	ClientID     string
	ClientSecret string
	Name         string // login button label
	AutoCreate   bool   // create an account on first SSO login
	AdminGroup   string // members of this "groups" claim value become admins
}

const (
	oidcStateCookie = "sg_oidc_state"
	oidcFlowTTL     = 10 * time.Minute
)

type oidcFlow struct {
	nonce    string
	verifier string
	next     string
	redirect string
	invite   string // an account invite token: create the account (and join its band) with it
	expires  time.Time
}

type oidcClient struct {
	cfg OIDCConfig

	mu       sync.Mutex
	provider *oidc.Provider // discovered lazily so a down IdP doesn't stop startup
	flows    map[string]oidcFlow
}

func newOIDCClient(cfg OIDCConfig) *oidcClient {
	return &oidcClient{cfg: cfg, flows: map[string]oidcFlow{}}
}

func (c *oidcClient) getProvider(ctx context.Context) (*oidc.Provider, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.provider != nil {
		return c.provider, nil
	}
	p, err := oidc.NewProvider(ctx, c.cfg.Issuer)
	if err != nil {
		return nil, err
	}
	c.provider = p
	return p, nil
}

func (c *oidcClient) oauth(p *oidc.Provider, redirect string) *oauth2.Config {
	return &oauth2.Config{
		ClientID:     c.cfg.ClientID,
		ClientSecret: c.cfg.ClientSecret,
		Endpoint:     p.Endpoint(),
		RedirectURL:  redirect,
		Scopes:       []string{oidc.ScopeOpenID, "profile", "email", "groups"},
	}
}

func (c *oidcClient) putFlow(state string, f oidcFlow) {
	c.mu.Lock()
	defer c.mu.Unlock()
	t := clock()
	for k, v := range c.flows {
		if t.After(v.expires) {
			delete(c.flows, k)
		}
	}
	c.flows[state] = f
}

// takeFlow returns and forgets a pending login; each state works once.
func (c *oidcClient) takeFlow(state string) (oidcFlow, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	f, ok := c.flows[state]
	delete(c.flows, state)
	if !ok || clock().After(f.expires) {
		return oidcFlow{}, false
	}
	return f, true
}

// safeNext keeps post-login redirects on this site.
func safeNext(next string) string {
	if !strings.HasPrefix(next, "/") || strings.HasPrefix(next, "//") || strings.HasPrefix(next, "/\\") {
		return "/"
	}
	return next
}

func (a *Auth) redirectURL(r *http.Request) string {
	base := strings.TrimRight(a.cfg.PublicURL, "/")
	if base == "" {
		scheme := "http"
		if a.isHTTPS(r) {
			scheme = "https"
		}
		host := r.Host
		if a.cfg.TrustProxy && r.Header.Get("X-Forwarded-Host") != "" {
			host = r.Header.Get("X-Forwarded-Host")
		}
		base = scheme + "://" + host
	}
	return base + "/api/auth/oidc/callback"
}

func authFail(w http.ResponseWriter, r *http.Request, msg string) {
	http.Redirect(w, r, "/?auth_error="+url.QueryEscape(msg), http.StatusFound)
}

func (a *Auth) oidcLogin(w http.ResponseWriter, r *http.Request) {
	if a.oidc == nil {
		writeErr(w, http.StatusNotFound, "single sign-on is not configured")
		return
	}
	p, err := a.oidc.getProvider(r.Context())
	if err != nil {
		log.Printf("oidc discovery: %v", err)
		authFail(w, r, "The sign-on provider can't be reached right now.")
		return
	}
	state := randomToken(24)
	flow := oidcFlow{
		nonce:    randomToken(24),
		verifier: oauth2.GenerateVerifier(),
		next:     safeNext(r.URL.Query().Get("next")),
		redirect: a.redirectURL(r),
		expires:  clock().Add(oidcFlowTTL),
	}
	// Coming from an invite link: check it now, so a dead link fails before
	// the trip to the provider.
	if tok := r.URL.Query().Get("invite"); tok != "" {
		if _, err := a.store.lookupInvite(tok); err != nil {
			http.Redirect(w, r, "/invite/"+url.PathEscape(tok), http.StatusFound)
			return
		}
		flow.invite = tok
	}
	a.oidc.putFlow(state, flow)
	http.SetCookie(w, &http.Cookie{
		Name: oidcStateCookie, Value: state, Path: "/api/auth/oidc", MaxAge: int(oidcFlowTTL.Seconds()),
		HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: a.isHTTPS(r),
	})
	u := a.oidc.oauth(p, flow.redirect).AuthCodeURL(state, oidc.Nonce(flow.nonce), oauth2.S256ChallengeOption(flow.verifier))
	http.Redirect(w, r, u, http.StatusFound)
}

type oidcClaims struct {
	PreferredUsername string   `json:"preferred_username"`
	Name              string   `json:"name"`
	Email             string   `json:"email"`
	Groups            []string `json:"groups"`
}

func (a *Auth) oidcCallback(w http.ResponseWriter, r *http.Request) {
	if a.oidc == nil {
		writeErr(w, http.StatusNotFound, "single sign-on is not configured")
		return
	}
	q := r.URL.Query()
	http.SetCookie(w, &http.Cookie{Name: oidcStateCookie, Value: "", Path: "/api/auth/oidc", MaxAge: -1, HttpOnly: true})
	if e := q.Get("error"); e != "" {
		authFail(w, r, "Sign-on was cancelled or refused ("+e+").")
		return
	}
	state := q.Get("state")
	c, err := r.Cookie(oidcStateCookie)
	if state == "" || err != nil || subtle.ConstantTimeCompare([]byte(c.Value), []byte(state)) != 1 {
		authFail(w, r, "Sign-on failed: the login request didn't match. Please try again.")
		return
	}
	flow, ok := a.oidc.takeFlow(state)
	if !ok {
		authFail(w, r, "Sign-on took too long. Please try again.")
		return
	}
	p, err := a.oidc.getProvider(r.Context())
	if err != nil {
		authFail(w, r, "The sign-on provider can't be reached right now.")
		return
	}
	tok, err := a.oidc.oauth(p, flow.redirect).Exchange(r.Context(), q.Get("code"), oauth2.VerifierOption(flow.verifier))
	if err != nil {
		log.Printf("oidc exchange: %v", err)
		authFail(w, r, "Sign-on failed while talking to the provider.")
		return
	}
	raw, _ := tok.Extra("id_token").(string)
	idt, err := p.Verifier(&oidc.Config{ClientID: a.oidc.cfg.ClientID}).Verify(r.Context(), raw)
	if err != nil {
		log.Printf("oidc verify: %v", err)
		authFail(w, r, "Sign-on failed: the identity token was invalid.")
		return
	}
	if subtle.ConstantTimeCompare([]byte(idt.Nonce), []byte(flow.nonce)) != 1 {
		authFail(w, r, "Sign-on failed: the identity token was invalid.")
		return
	}
	var claims oidcClaims
	if err := idt.Claims(&claims); err != nil {
		authFail(w, r, "Sign-on failed: unreadable identity token.")
		return
	}

	u, band, err := a.resolveOIDCUser(currentUser(r), idt.Issuer, idt.Subject, claims, flow.invite)
	if err != nil {
		if flow.invite != "" {
			http.Redirect(w, r, "/invite/"+url.PathEscape(flow.invite)+"?auth_error="+url.QueryEscape(err.Error()), http.StatusFound)
			return
		}
		authFail(w, r, err.Error())
		return
	}
	if err := a.startSession(w, r, u); err != nil {
		authFail(w, r, "Couldn't start a session.")
		return
	}
	next := flow.next
	if band != nil {
		next = fmt.Sprintf("/bands/%d", *band)
	}
	http.Redirect(w, r, next, http.StatusFound)
}

// resolveOIDCUser finds the account for an SSO identity: an already-linked
// account; otherwise the signed-in user (who is linking SSO); otherwise a new
// account when auto-create is on. It never links by matching username or
// email, so an IdP account can't take over an existing local account.
//
// With an invite token, a new identity gets an account through the invite
// even when auto-create is off (the invite's use is counted, and its band
// joined, in the same transaction); an existing account joins the invite's
// band. band is the band joined, if any.
func (a *Auth) resolveOIDCUser(current *User, issuer, subject string, claims oidcClaims, invite string) (u User, band *int64, err error) {
	u, err = a.store.GetUserByOIDC(issuer, subject)
	created := false
	switch {
	case err == nil:
		if current != nil && current.ID != u.ID {
			return User{}, nil, ErrOIDCTaken
		}
	case !errors.Is(err, ErrNotFound):
		return User{}, nil, err
	case current != nil:
		if err := a.store.LinkOIDC(current.ID, issuer, subject); err != nil {
			return User{}, nil, err
		}
		u, err = a.store.GetUser(current.ID)
		if err != nil {
			return User{}, nil, err
		}
	case invite != "" || a.oidc.cfg.AutoCreate:
		username, err := a.uniqueUsername(claims)
		if err != nil {
			return User{}, nil, err
		}
		name := claims.Name
		if name == "" {
			name = username
		}
		if len([]rune(name)) > 64 {
			name = string([]rune(name)[:64])
		}
		nu := NewUser{Username: username, DisplayName: name, OIDCIssuer: issuer, OIDCSubject: subject, CreatedVia: "oidc"}
		if invite != "" {
			nu.CreatedVia = "invite"
			u, band, err = a.store.SignupWithInvite(invite, nu)
		} else {
			u, err = a.store.CreateUser(nu)
			if err == nil {
				a.store.LogEvent(&u, "user.created", u.Username+" signed up with "+a.oidc.cfg.Name)
			}
		}
		if err != nil {
			return User{}, nil, err
		}
		created = true
	default:
		return User{}, nil, errors.New("No Tabernacle account is linked to that sign-on. Ask an admin to create one, then link it from your account menu.")
	}
	if g := a.oidc.cfg.AdminGroup; g != "" && !u.IsAdmin && slices.Contains(claims.Groups, g) {
		if err := a.store.SetAdmin(u.ID, true); err != nil {
			return User{}, nil, err
		}
		u.IsAdmin = true
	}
	// An existing account that came through an invite: join its band. A
	// dead link or one without a band doesn't stop the sign-in.
	if invite != "" && !created {
		if gid, err := a.store.JoinWithInvite(&u, invite); err == nil {
			band = &gid
		}
	}
	return u, band, nil
}

var badUsernameChars = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

func (a *Auth) uniqueUsername(c oidcClaims) (string, error) {
	base := c.PreferredUsername
	if base == "" && c.Email != "" {
		base = strings.SplitN(c.Email, "@", 2)[0]
	}
	base = strings.Trim(badUsernameChars.ReplaceAllString(base, "-"), "-._")
	if len(base) > 28 {
		base = base[:28]
	}
	if len(base) < 2 {
		base = "user"
	}
	for i := 1; i < 1000; i++ {
		name := base
		if i > 1 {
			name = fmt.Sprintf("%s%d", base, i)
		}
		taken, err := a.store.UsernameExists(name)
		if err != nil {
			return "", err
		}
		if !taken {
			return name, nil
		}
	}
	return "", errors.New("couldn't pick a username")
}
