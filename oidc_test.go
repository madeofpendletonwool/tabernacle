package main

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

// fakeIdP is a minimal OpenID provider: discovery, JWKS and a token endpoint
// that checks PKCE and signs ID tokens with whatever identity the test sets.
type fakeIdP struct {
	srv      *httptest.Server
	key      *rsa.PrivateKey
	mu       sync.Mutex
	codes    map[string]authReq // code -> the authorize request it came from
	sub      string
	name     string
	user     string
	groups   []string
	badNonce bool
}

type authReq struct{ nonce, challenge string }

func newFakeIdP(t *testing.T) *fakeIdP {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeIdP{key: key, codes: map[string]authReq{}}
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{
			"issuer":                                f.srv.URL,
			"authorization_endpoint":                f.srv.URL + "/authorize",
			"token_endpoint":                        f.srv.URL + "/token",
			"jwks_uri":                              f.srv.URL + "/keys",
			"id_token_signing_alg_values_supported": []string{"RS256"},
		})
	})
	mux.HandleFunc("/keys", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "k1", Algorithm: "RS256", Use: "sig"}}})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		r.ParseForm()
		f.mu.Lock()
		req, ok := f.codes[r.Form.Get("code")]
		delete(f.codes, r.Form.Get("code"))
		f.mu.Unlock()
		sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
		if !ok || base64.RawURLEncoding.EncodeToString(sum[:]) != req.challenge {
			w.WriteHeader(http.StatusBadRequest)
			json.NewEncoder(w).Encode(map[string]string{"error": "invalid_grant"})
			return
		}
		nonce := req.nonce
		if f.badNonce {
			nonce = "something-else"
		}
		signer, _ := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: key}, (&jose.SignerOptions{}).WithHeader("kid", "k1"))
		claims := map[string]any{
			"iss": f.srv.URL, "sub": f.sub, "aud": "tabernacle", "nonce": nonce,
			"iat": time.Now().Unix(), "exp": time.Now().Add(time.Hour).Unix(),
			"preferred_username": f.user, "name": f.name, "groups": f.groups,
		}
		tok, err := jwt.Signed(signer).Claims(claims).Serialize()
		if err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"access_token": "at", "token_type": "Bearer", "expires_in": 3600, "id_token": tok})
	})
	f.srv = httptest.NewServer(mux)
	t.Cleanup(f.srv.Close)
	return f
}

// signIn runs the browser side of the flow: start login, "approve" at the
// IdP, and hit our callback. Returns the final redirect location.
func (f *fakeIdP) signIn(t *testing.T, c *client, next string, tamperState bool) string {
	t.Helper()
	return f.signInFrom(t, c, "/api/auth/oidc/login?next="+url.QueryEscape(next), tamperState)
}

// signInFrom is signIn starting at any login URL (e.g. with ?invite=).
func (f *fakeIdP) signInFrom(t *testing.T, c *client, start string, tamperState bool) string {
	t.Helper()
	res, err := c.hc.Get(c.env.srv.URL + start)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	authURL, err := url.Parse(res.Header.Get("Location"))
	if err != nil || !strings.HasPrefix(authURL.String(), f.srv.URL+"/authorize") {
		t.Fatalf("login redirect: %d %q", res.StatusCode, res.Header.Get("Location"))
	}
	q := authURL.Query()
	if q.Get("code_challenge_method") != "S256" || q.Get("nonce") == "" {
		t.Fatalf("missing PKCE/nonce: %v", q)
	}
	code := randomToken(8)
	f.mu.Lock()
	f.codes[code] = authReq{nonce: q.Get("nonce"), challenge: q.Get("code_challenge")}
	f.mu.Unlock()
	state := q.Get("state")
	if tamperState {
		state = "forged"
	}
	res, err = c.hc.Get(q.Get("redirect_uri") + "?code=" + code + "&state=" + url.QueryEscape(state))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res.Header.Get("Location")
}

func oidcEnv(t *testing.T, autoCreate bool) (*testEnv, *fakeIdP) {
	idp := newFakeIdP(t)
	e := newEnv(t, AuthConfig{OIDC: OIDCConfig{
		Issuer: idp.srv.URL, ClientID: "tabernacle", ClientSecret: "s3cret", Name: "Authentik",
		AutoCreate: autoCreate, AdminGroup: "guitar-admins",
	}})
	return e, idp
}

func (c *client) me(t *testing.T) *User {
	var st stateResponse
	c.mustDo(200, "GET", "/api/auth/state", nil, &st)
	return st.User
}

func TestOIDCAutoCreateAndReturn(t *testing.T) {
	e, idp := oidcEnv(t, true)
	// Someone else set the server up already.
	e.client().mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)

	var st stateResponse
	e.client().mustDo(200, "GET", "/api/auth/state", nil, &st)
	if !st.OIDC.Enabled || st.OIDC.Name != "Authentik" {
		t.Fatalf("state: %+v", st)
	}

	idp.sub, idp.user, idp.name = "sub-123", "Alice", "Alice SSO" // username clashes with the local alice
	c := e.client()
	if loc := idp.signIn(t, c, "/import", false); loc != "/import" {
		t.Fatalf("redirect after login: %q", loc)
	}
	me := c.me(t)
	if me == nil || me.Username != "Alice2" || me.IsAdmin || !me.OIDCLinked || me.HasPassword {
		t.Fatalf("auto-created user: %+v", me)
	}
	// Same identity again → same account; now in the admin group → promoted.
	idp.groups = []string{"guitar-admins"}
	c2 := e.client()
	idp.signIn(t, c2, "/", false)
	if me2 := c2.me(t); me2 == nil || me2.ID != me.ID || !me2.IsAdmin {
		t.Fatalf("second login: %+v", me2)
	}
}

func TestOIDCRejectsBadStateNonceAndUnknownUsers(t *testing.T) {
	e, idp := oidcEnv(t, false)
	e.client().mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)
	idp.sub, idp.user = "sub-9", "mallory"

	c := e.client()
	if loc := idp.signIn(t, c, "/", true); !strings.Contains(loc, "auth_error=") || c.me(t) != nil {
		t.Fatalf("forged state accepted: %q", loc)
	}
	idp.badNonce = true
	if loc := idp.signIn(t, c, "/", false); !strings.Contains(loc, "auth_error=") || c.me(t) != nil {
		t.Fatalf("bad nonce accepted: %q", loc)
	}
	idp.badNonce = false
	// Auto-create is off and nothing is linked.
	if loc := idp.signIn(t, c, "/", false); !strings.Contains(loc, "auth_error=") || c.me(t) != nil {
		t.Fatalf("unknown user signed in: %q", loc)
	}
}

func TestOIDCLinkExistingAccount(t *testing.T) {
	e, idp := oidcEnv(t, false)
	alice := e.client()
	alice.mustDo(201, "POST", "/api/auth/setup", map[string]string{"username": "alice", "password": "alice-password"}, nil)

	idp.sub, idp.user = "alice-at-idp", "alice"
	if loc := idp.signIn(t, alice, "/", false); loc != "/" {
		t.Fatalf("link: %q", loc)
	}
	if me := alice.me(t); me == nil || !me.OIDCLinked {
		t.Fatalf("not linked: %+v", me)
	}
	// A fresh browser can now sign in as alice through SSO alone.
	fresh := e.client()
	idp.signIn(t, fresh, "/", false)
	if me := fresh.me(t); me == nil || me.Username != "alice" {
		t.Fatalf("SSO login after linking: %+v", me)
	}

	// That IdP account can't be linked to a second user too.
	alice.mustDo(201, "POST", "/api/users", map[string]any{"username": "bob", "password": "bob-password"}, nil)
	bob := e.client()
	bob.mustDo(200, "POST", "/api/auth/login", map[string]string{"username": "bob", "password": "bob-password"}, nil)
	if loc := idp.signIn(t, bob, "/", false); !strings.Contains(loc, "auth_error=") {
		t.Fatalf("linked one IdP account to two users: %q", loc)
	}
}

func TestSafeNext(t *testing.T) {
	for in, want := range map[string]string{
		"/song/3?x=1": "/song/3?x=1", "": "/", "//evil.com": "/", "https://evil.com": "/", "/\\evil.com": "/",
	} {
		if got := safeNext(in); got != want {
			t.Errorf("safeNext(%q) = %q, want %q", in, got, want)
		}
	}
}
