package main

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"
)

type API struct {
	store    *Store
	enricher *Enricher    // nil: artist details are off
	tempo    *TempoLookup // nil: no tempo lookups
	media    *Media       // never nil; off when Navidrome isn't configured
	band     *BandHub     // live band sessions, for the home screen (nil in some tests)
}

func NewAPI(s *Store, e *Enricher) *API { return &API{store: s, enricher: e, media: NewMedia(s, nil)} }

func (a *API) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/songs", a.listSongs)
	mux.HandleFunc("POST /api/songs", a.importSong)
	mux.HandleFunc("POST /api/songs/new", a.createSong)
	mux.HandleFunc("GET /api/songs/{id}", a.getSong)
	mux.HandleFunc("GET /api/songs/{id}/versions", a.songVersions)
	mux.HandleFunc("PATCH /api/songs/{id}", a.patchSong)
	mux.HandleFunc("DELETE /api/songs/{id}", a.deleteSong)

	mux.HandleFunc("GET /api/setlists", a.listSetlists)
	mux.HandleFunc("POST /api/setlists", a.createSetlist)
	mux.HandleFunc("GET /api/setlists/{id}", a.getSetlist)
	mux.HandleFunc("PATCH /api/setlists/{id}", a.updateSetlist)
	mux.HandleFunc("DELETE /api/setlists/{id}", a.deleteSetlist)

	a.registerSharing(mux)
	a.registerArtists(mux)
	a.registerLibrary(mux)
	a.registerLibraryIndex(mux)
	a.registerGroups(mux)
	a.registerMedia(mux)
	a.registerSearch(mux)
	a.registerHome(mux)
	a.registerSocial(mux)
	a.registerFiles(mux)
	a.registerDrafts(mux)
	a.registerAlbums(mux)
	a.registerWork(mux)

	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeErr(w, http.StatusNotFound, "no such endpoint")
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (a *API) fail(w http.ResponseWriter, err error) {
	if errors.Is(err, ErrNotFound) {
		writeErr(w, http.StatusNotFound, "not found")
		return
	}
	if errors.Is(err, ErrForbidden) {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	var ue userError
	if errors.Is(err, ErrForeignSong) || errors.Is(err, ErrBadInstrument) || errors.As(err, &ue) {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	log.Printf("error: %v", err)
	writeErr(w, http.StatusInternalServerError, "internal error")
}

func pathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "bad id")
		return 0, false
	}
	return id, true
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 4<<20)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return false
	}
	return true
}

func (a *API) listSongs(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	songs, err := a.store.ListSongs(uid(r), SongQuery{
		Q:        strings.TrimSpace(q.Get("q")),
		Type:     q.Get("type"),
		Favorite: q.Get("favorite") == "1" || q.Get("favorite") == "true",
		Scope:    q.Get("scope"),
		Sort:     q.Get("sort"),
		Limit:    qInt(q.Get("limit")),
	})
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, songs)
}

func (a *API) getSong(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if r.URL.Query().Get("open") == "1" {
		if err := a.store.TouchOpened(uid(r), id); err != nil {
			a.fail(w, err)
			return
		}
	}
	song, err := a.store.GetSong(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	if song.Written {
		if song.Mix, err = a.store.songMix(uid(r), id); err != nil {
			a.fail(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, song)
}

func (a *API) importSong(w http.ResponseWriter, r *http.Request) {
	var p importPayload
	if !decode(w, r, &p) {
		return
	}
	song, msg := prepareImport(p, false)
	if msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	artistID, err := a.store.artistForImport(song.Artist, p.ArtistURL)
	if err != nil {
		a.fail(w, err)
		return
	}
	song.ArtistID = artistID
	id, updated, err := a.store.UpsertSong(uid(r), song)
	if err != nil {
		a.fail(w, err)
		return
	}
	a.enricher.Kick()
	a.tempo.Kick()
	a.media.Kick()
	status := http.StatusCreated
	if updated {
		status = http.StatusOK
	}
	writeJSON(w, status, map[string]any{"id": id, "updated": updated})
}

// newSongPayload is a song written from scratch in the editor.
type newSongPayload struct {
	Title      string `json:"title"`
	Artist     string `json:"artist"`
	Type       string `json:"type"`
	Key        string `json:"key"`
	Capo       int    `json:"capo"`
	Tuning     string `json:"tuning"`
	TuningName string `json:"tuning_name"`
	Difficulty string `json:"difficulty"`
	Content    string `json:"content"`

	BPM           *float64 `json:"bpm"`
	BPMSource     string   `json:"bpm_source"`
	TimeSignature string   `json:"time_signature"`
	DurationSec   *int     `json:"duration_sec"`

	Patterns []StrumPattern `json:"patterns"`
}

// createSong adds a hand-written song. Unlike an import it may start empty
// and never replaces an existing song.
func (a *API) createSong(w http.ResponseWriter, r *http.Request) {
	var p newSongPayload
	if !decode(w, r, &p) {
		return
	}
	if p.Capo < 0 || p.Capo > 24 {
		writeErr(w, http.StatusBadRequest, "capo must be between 0 and 24")
		return
	}
	p.Title = strings.TrimSpace(p.Title)
	if p.Title == "" {
		p.Title = "Untitled"
	}
	// The same rules as a patch.
	tp := SongPatch{BPM: OptFloat{Set: p.BPM != nil, Val: p.BPM}, TimeSignature: &p.TimeSignature,
		DurationSec: OptInt{Set: p.DurationSec != nil, Val: p.DurationSec}}
	if p.BPM != nil && p.BPMSource != "" {
		tp.BPMSource = &p.BPMSource
	}
	if err := checkTempoPatch(&tp); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	src := ""
	if tp.BPM.Val != nil {
		src = "manual"
		if tp.BPMSource != nil {
			src = *tp.BPMSource
		}
	}
	patterns := ""
	if p.Patterns != nil {
		var err error
		if patterns, err = tidyPatterns(p.Patterns); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	id, err := a.store.CreateSong(uid(r), Song{
		BPM: tp.BPM.Val, BPMSource: src, TimeSignature: *tp.TimeSignature, DurationSec: tp.DurationSec.Val,
		Title: p.Title, Artist: strings.TrimSpace(p.Artist), Type: strings.TrimSpace(p.Type),
		Key: strings.TrimSpace(p.Key), Capo: p.Capo, Tuning: strings.TrimSpace(p.Tuning),
		TuningName: strings.TrimSpace(p.TuningName), Difficulty: strings.TrimSpace(p.Difficulty),
		Content: strings.ReplaceAll(p.Content, "\r\n", "\n"), Format: "ug", patternsRaw: patterns,
	})
	if err != nil {
		a.fail(w, err)
		return
	}
	song, err := a.store.GetSong(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, song)
}

func (a *API) patchSong(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var p SongPatch
	if !decode(w, r, &p) {
		return
	}
	if p.Content != nil {
		c := strings.ReplaceAll(*p.Content, "\r\n", "\n")
		p.Content = &c
	}
	if p.Capo != nil && (*p.Capo < 0 || *p.Capo > 24) {
		writeErr(w, http.StatusBadRequest, "capo must be between 0 and 24")
		return
	}
	if err := checkTempoPatch(&p); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := checkViewPatch(&p); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if _, err := p.Patterns.column(); p.Patterns.Set && err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if p.Title != nil {
		t := strings.TrimSpace(*p.Title)
		if t == "" {
			t = "Untitled"
		}
		p.Title = &t
	}
	if err := a.store.PatchSong(uid(r), id, p); err != nil {
		a.fail(w, err)
		return
	}
	if p.Title != nil || p.Artist != nil {
		// Renamed: an automatic recording match may be wrong now.
		a.store.forgetAutoTrack(id)
		a.store.forgetAutoVideo(id)
		a.media.Kick()
	}
	song, err := a.store.GetSong(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, song)
}

func (a *API) deleteSong(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if err := a.store.DeleteSong(uid(r), id); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) listSetlists(w http.ResponseWriter, r *http.Request) {
	lists, err := a.store.ListSetlists(uid(r))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, lists)
}

func (a *API) createSetlist(w http.ResponseWriter, r *http.Request) {
	var p struct {
		Name    string  `json:"name"`
		GigDate *string `json:"gig_date"`
		Venue   *string `json:"venue"`
		Notes   *string `json:"notes"`
	}
	if !decode(w, r, &p) {
		return
	}
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" {
		writeErr(w, http.StatusBadRequest, "name is required")
		return
	}
	gig := SetlistPatch{GigDate: OptString{Set: p.GigDate != nil, Val: p.GigDate}, Venue: p.Venue, Notes: p.Notes}
	if err := gig.clean(); err != nil {
		a.fail(w, err)
		return
	}
	id, err := a.store.CreateSetlist(uid(r), p.Name)
	if err != nil {
		a.fail(w, err)
		return
	}
	if gig.GigDate.Set || gig.Venue != nil || gig.Notes != nil {
		if err := a.store.PatchSetlist(uid(r), id, gig); err != nil {
			a.fail(w, err)
			return
		}
	}
	writeJSON(w, http.StatusCreated, map[string]int64{"id": id})
}

func (a *API) getSetlist(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	l, err := a.store.GetSetlist(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, l)
}

func (a *API) updateSetlist(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var p SetlistPatch
	if !decode(w, r, &p) {
		return
	}
	if err := a.store.PatchSetlist(uid(r), id, p); err != nil {
		a.fail(w, err)
		return
	}
	l, err := a.store.GetSetlist(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, l)
}

func (a *API) deleteSetlist(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if err := a.store.DeleteSetlist(uid(r), id); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
