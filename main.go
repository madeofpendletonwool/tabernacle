// Tabernacle: a self-hosted library for guitar tabs and chord sheets.
package main

import (
	"context"
	"embed"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata" // TZ works in the slim container image, which has no zoneinfo
)

//go:embed all:web/dist
var webDist embed.FS

// getenv reads TABERNACLE_<name>, falling back to the old SG_<name> so
// configs from before the rename keep working.
func getenv(name string) string {
	if v := os.Getenv("TABERNACLE_" + name); v != "" {
		return v
	}
	return os.Getenv("SG_" + name)
}

func env(name, def string) string {
	if v := getenv(name); v != "" {
		return v
	}
	return def
}

func envBool(name string, def bool) bool {
	switch strings.ToLower(getenv(name)) {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	}
	return def
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "import-files" {
		os.Exit(runImportFiles(os.Args[2:], os.Stdout, os.Stderr))
	}
	addr := env("ADDR", ":8080")
	dbPath := legacyDBPath(env("DB", "data/tabernacle.db"))
	if getenv("PASSWORD") != "" {
		log.Printf("WARNING: SG_PASSWORD is no longer used and is ignored. Tabernacle now has user accounts: " +
			"open the app to create the admin account. Remove SG_PASSWORD from your config.")
	}
	cfg := AuthConfig{
		AllowSignup:   envBool("ALLOW_SIGNUP", false),
		SignupFromEnv: getenv("ALLOW_SIGNUP") != "",
		TrustProxy:    envBool("TRUST_PROXY", false),
		PublicURL:     getenv("PUBLIC_URL"),
		OIDC: OIDCConfig{
			Issuer:       getenv("OIDC_ISSUER"),
			ClientID:     getenv("OIDC_CLIENT_ID"),
			ClientSecret: getenv("OIDC_CLIENT_SECRET"),
			Name:         env("OIDC_NAME", "Single sign-on"),
			AutoCreate:   envBool("OIDC_AUTO_CREATE", true),
			AdminGroup:   getenv("OIDC_ADMIN_GROUP"),
		},
	}
	if cfg.OIDC.Issuer != "" && cfg.OIDC.ClientID == "" {
		log.Fatal("TABERNACLE_OIDC_ISSUER is set but TABERNACLE_OIDC_CLIENT_ID is not")
	}

	if err := os.MkdirAll(filepath.Dir(dbPath), 0o755); err != nil {
		log.Fatalf("create data dir: %v", err)
	}
	store, err := OpenStore(dbPath)
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	defer store.Close()

	dist, err := fs.Sub(webDist, "web/dist")
	if err != nil {
		log.Fatal(err)
	}

	ecfg := DefaultEnrichConfig()
	ecfg.Enabled = envBool("ENRICH", true)
	ecfg.MusicBrainzURL = env("MUSICBRAINZ_URL", ecfg.MusicBrainzURL)
	ecfg.WikipediaURL = env("WIKIPEDIA_URL", ecfg.WikipediaURL)
	ecfg.WikidataURL = env("WIKIDATA_URL", ecfg.WikidataURL)
	enricher := NewEnricher(store, ecfg)
	enricher.Start()
	if !ecfg.Enabled {
		log.Printf("artist details from MusicBrainz/Wikipedia are off (TABERNACLE_ENRICH=false)")
	}

	tcfg := DefaultTempoConfig()
	tcfg.Enabled = envBool("TEMPO_LOOKUP", true)
	tcfg.DeezerURL = env("DEEZER_URL", tcfg.DeezerURL)
	tcfg.GetSongBPMURL = env("GETSONGBPM_URL", tcfg.GetSongBPMURL)
	tcfg.GetSongBPMKey = strings.TrimSpace(getenv("GETSONGBPM_KEY"))
	tempo := NewTempoLookup(store, tcfg)
	tempo.Start()
	switch {
	case !tcfg.Enabled:
		log.Printf("tempo lookups (Deezer/GetSongBPM) are off (TABERNACLE_TEMPO_LOOKUP=false)")
	case tcfg.GetSongBPMKey == "":
		log.Printf("tempo lookups: Deezer only (set TABERNACLE_GETSONGBPM_KEY to add GetSongBPM)")
	}

	bcfg, err := backupConfigFromEnv(filepath.Dir(dbPath))
	if err != nil {
		log.Fatal(err)
	}
	backups := NewBackups(store, bcfg)
	if err := repairArtistImages(context.Background(), store.db, store.imageDir()); err != nil {
		log.Printf("artist pictures: %v", err)
	}

	ncfg := navidromeConfigFromEnv()
	media := NewMedia(store, NewNavidrome(ncfg))
	media.yt = NewYouTube(store, youtubeConfigFromEnv())
	if media.yt.CanSearch() {
		log.Printf("youtube: searching with an API key (up to %d searches a day)", media.yt.cfg.DailySearches)
	} else {
		log.Printf("youtube: pasted links only (set TABERNACLE_YOUTUBE_API_KEY to search)")
	}
	if media.Enabled() {
		log.Printf("navidrome: %s as %s", ncfg.URL, ncfg.User)
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			if v, err := media.nav.Ping(ctx); err != nil {
				log.Printf("navidrome: ping failed (play-along will retry when used): %v", err)
			} else {
				log.Printf("navidrome: connected (%s)", v)
			}
		}()
		media.Start()
	} else {
		log.Printf("navidrome: off")
	}

	handler, band := newAppMedia(store, cfg, dist, enricher, backups, tempo, media)
	backups.Start()
	stopGC := make(chan struct{})
	store.StartFileGC(stopGC)
	srv := &http.Server{
		Addr:              addr,
		Handler:           logRequests(handler),
		ReadHeaderTimeout: 10 * time.Second,
	}
	// On stop, save live band sessions and close their streams so shutdown
	// doesn't wait on them; devices reconnect to the next server.
	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
		<-sig
		band.Close()
		enricher.Close()
		tempo.Close()
		media.Close()
		backups.Close()
		close(stopGC)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		srv.Shutdown(ctx)
	}()
	if cfg.OIDC.Issuer != "" {
		log.Printf("single sign-on enabled (issuer %s)", cfg.OIDC.Issuer)
	}
	log.Printf("tabernacle listening on %s (db: %s)", addr, dbPath)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

// legacyDBPath keeps using a database from before the rename: if the
// configured tabernacle.db doesn't exist yet but super-guitar.db sits next to
// it, use that file.
func legacyDBPath(path string) string {
	if filepath.Base(path) != "tabernacle.db" {
		return path
	}
	if _, err := os.Stat(path); err == nil {
		return path
	}
	old := filepath.Join(filepath.Dir(path), "super-guitar.db")
	if _, err := os.Stat(old); err == nil {
		log.Printf("using existing database %s (from before the rename to Tabernacle)", old)
		return old
	}
	return path
}

// newHandler wires the API, auth and frontend together.
func newHandler(store *Store, cfg AuthConfig, dist fs.FS) http.Handler {
	h, _ := newHandlerWithBand(store, cfg, dist)
	return h
}

func newHandlerWithBand(store *Store, cfg AuthConfig, dist fs.FS) (http.Handler, *BandHub) {
	return newApp(store, cfg, dist, nil, nil)
}

// newApp is the whole server. A nil enricher means no artist details; nil
// backups means manual backups only, in <data dir>/backups.
func newApp(store *Store, cfg AuthConfig, dist fs.FS, enricher *Enricher, backups *Backups) (http.Handler, *BandHub) {
	return newAppWith(store, cfg, dist, enricher, backups, nil)
}

// newAppWith is newApp with tempo lookups (nil = none).
func newAppWith(store *Store, cfg AuthConfig, dist fs.FS, enricher *Enricher, backups *Backups, tempo *TempoLookup) (http.Handler, *BandHub) {
	return newAppMedia(store, cfg, dist, enricher, backups, tempo, nil)
}

// newAppMedia is newAppWith with Navidrome play-along (nil = off).
func newAppMedia(store *Store, cfg AuthConfig, dist fs.FS, enricher *Enricher, backups *Backups, tempo *TempoLookup, media *Media) (http.Handler, *BandHub) {
	if backups == nil {
		bc := DefaultBackupConfig(store.dir)
		bc.Enabled = false
		backups = NewBackups(store, bc)
	}
	auth := NewAuth(store, cfg)
	auth.backups = backups
	mux := http.NewServeMux()
	auth.Register(mux)
	api := NewAPI(store, enricher)
	api.tempo = tempo
	if media != nil {
		api.media = media
	}
	api.Register(mux)
	band := NewBandHub(store, auth.clientIP)
	band.Register(mux)
	api.band = band
	backups.Register(mux)
	admin := &Admin{store: store, auth: auth, backups: backups, media: api.media, tempo: tempo, enricher: enricher, band: band}
	admin.Register(mux)
	// A restore swaps everything under live band sessions: end them first,
	// and again after (anything started meanwhile points at the old data).
	backups.beforeRestore = func() { band.EndAll("The server was restored from a backup.") }
	backups.afterRestore = func() {
		band.EndAll("The server was restored from a backup.")
		// Offline copies were taken from other data: they start again.
		store.newLibraryEpoch()
		store.resetSocialCaches()
		enricher.Kick()
		tempo.Kick()
		api.media.Kick()
	}
	mux.Handle("/", spaHandler(dist))
	return auth.Middleware(mux), band
}

// Files the browser must always revalidate, with the types browsers insist on:
// a stale service worker or manifest would pin people to an old version.
var noCacheTypes = map[string]string{
	"sw.js":                "text/javascript; charset=utf-8",
	"manifest.webmanifest": "application/manifest+json",
}

// spaHandler serves built frontend files, falling back to index.html so
// client-side routes like /song/12 work on reload.
func spaHandler(dist fs.FS) http.Handler {
	files := http.FileServer(http.FS(dist))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if strings.HasPrefix(p, "s/") {
			// Public share-link pages.
			w.Header().Set("X-Robots-Tag", "noindex, nofollow")
			w.Header().Set("Referrer-Policy", "no-referrer")
		}
		if p != "" {
			if st, err := fs.Stat(dist, p); err == nil && !st.IsDir() {
				if strings.HasPrefix(p, "assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				} else if ct, ok := noCacheTypes[p]; ok {
					w.Header().Set("Content-Type", ct)
					w.Header().Set("Cache-Control", "no-cache")
				}
				files.ServeHTTP(w, r)
				return
			}
			// A missing file (old hashed chunk, sw.js in a dev build) is a 404,
			// not the app: app routes never have a file extension.
			if path.Ext(p) != "" {
				http.NotFound(w, r)
				return
			}
		}
		index, err := fs.ReadFile(dist, "index.html")
		if err != nil {
			http.Error(w, "frontend not built: run `make build`", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Write(index)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

// Unwrap lets http.ResponseController reach Flush and write deadlines (band
// mode's event stream).
func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			next.ServeHTTP(w, r)
			return
		}
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: 200}
		next.ServeHTTP(rec, r)
		log.Printf("%s %s %d %s", r.Method, r.URL.Path, rec.status, time.Since(start).Round(time.Millisecond))
	})
}
