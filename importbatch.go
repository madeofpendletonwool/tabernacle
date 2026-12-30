package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
)

// importPayload is what the bookmarklet (or the paste form) sends for one tab.
// Batch imports add ug_song_id, version and artist_url.
type importPayload struct {
	Format     string   `json:"format"` // "ug" (UG markup with [ch] tags) or "text"
	Content    string   `json:"content"`
	SourceURL  string   `json:"source_url"`
	UGID       *int64   `json:"ug_id"`
	Title      string   `json:"title"`
	Artist     string   `json:"artist"`
	Type       string   `json:"type"`
	Key        string   `json:"key"`
	Capo       int      `json:"capo"`
	Tuning     string   `json:"tuning"`
	TuningName string   `json:"tuning_name"`
	Difficulty string   `json:"difficulty"`
	Rating     *float64 `json:"rating"`
	Votes      *int64   `json:"votes"`
	UGSongID   *int64   `json:"ug_song_id"`
	Version    *int     `json:"version"`
	ArtistURL  string   `json:"artist_url"`
	// Tempo, when the bookmarklet found it: UG's raw strumming data
	// (page.data.tab_view.strummings; see strum.go) and
	// any explicit tempo field. Both optional; older bookmarklets send neither.
	Strummings json.RawMessage `json:"strummings"`
	BPM        *float64        `json:"bpm"`
}

// Limits on what an import may send.
const (
	maxContent      = 512 << 10 // one tab's text
	maxBatchItems   = 50        // tabs per batch request
	maxBatchRefs    = 5000      // planned or failed tabs per batch request
	maxBatchBody    = 16 << 20
	maxKnownLookups = 10000
)

// prepareImport validates and tidies one imported tab. strict (batch
// imports) also requires a UG id, since that's what makes a re-run update
// rather than duplicate. Returns a message for the user when it's unusable.
func prepareImport(p importPayload, strict bool) (Song, string) {
	p.Content = strings.ReplaceAll(p.Content, "\r\n", "\n")
	if strings.TrimSpace(p.Content) == "" {
		return Song{}, "content is empty"
	}
	if len(p.Content) > maxContent {
		return Song{}, "content is too long"
	}
	if p.Format != "text" {
		p.Format = "ug"
	}
	title := clip(p.Title, 300)
	if title == "" {
		title = "Untitled"
	}
	if p.Capo < 0 || p.Capo > 24 {
		p.Capo = 0
	}
	if p.UGID != nil && *p.UGID <= 0 {
		p.UGID = nil
	}
	if strict && p.UGID == nil {
		return Song{}, "missing ug_id"
	}
	if p.UGSongID != nil && *p.UGSongID <= 0 {
		p.UGSongID = nil
	}
	if p.Version != nil && (*p.Version <= 0 || *p.Version > 10000) {
		p.Version = nil
	}
	song := Song{
		UGID: p.UGID, Title: title, Artist: clip(p.Artist, 300), Type: clip(p.Type, 60),
		Key: clip(p.Key, 30), Capo: p.Capo, Tuning: clip(p.Tuning, 100), TuningName: clip(p.TuningName, 100),
		Difficulty: clip(p.Difficulty, 60), Rating: p.Rating, Votes: p.Votes,
		Content: p.Content, Format: p.Format, SourceURL: httpURL(p.SourceURL),
		UGSongID: p.UGSongID, Version: p.Version,
		Strummings: tidyStrummings(p.Strummings),
	}
	if bpm := importBPM(p.BPM, p.Strummings); bpm > 0 {
		song.BPM, song.BPMSource = &bpm, "ug"
	}
	return song, ""
}

// batchRef names a UG tab without its content: one planned, failed or left over.
type batchRef struct {
	UGID  int64  `json:"ug_id"`
	URL   string `json:"url"`
	Song  string `json:"song"`
	Type  string `json:"type"`
	Error string `json:"error"`
}

// batchRequest is one step of a batch import from a UG artist page, sent by
// the /import-batch page as the bookmarklet hands it tabs. Every part is
// optional and every step is safe to repeat.
type batchRequest struct {
	BatchID string          `json:"batch_id"`
	Artist  *UGArtist       `json:"artist"`  // upserted first
	Pending []batchRef      `json:"pending"` // the plan: listed as "not imported" until each arrives
	Items   []importPayload `json:"items"`   // tabs to store (upsert by UG id)
	Failed  []batchRef      `json:"failed"`  // tabs the bookmarklet gave up on, with why
}

type batchResult struct {
	UGID    int64  `json:"ug_id"`
	ID      int64  `json:"id,omitempty"`
	Updated bool   `json:"updated,omitempty"`
	Error   string `json:"error,omitempty"`
}

const pendingMsg = "The import stopped before this one was fetched."

func (a *API) importBatch(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxBatchBody)
	var req batchRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	switch {
	case len(req.Items) > maxBatchItems:
		writeErr(w, http.StatusBadRequest, "too many items (at most "+strconv.Itoa(maxBatchItems)+" per request)")
		return
	case len(req.Pending) > maxBatchRefs || len(req.Failed) > maxBatchRefs:
		writeErr(w, http.StatusBadRequest, "too many entries")
		return
	case len(req.BatchID) > 100:
		writeErr(w, http.StatusBadRequest, "batch_id is too long")
		return
	}
	user := uid(r)
	var batchArtist *int64
	var batchUGArtist int64
	if req.Artist != nil {
		id, err := a.store.UpsertUGArtist(*req.Artist)
		if err != nil {
			if errors.Is(err, ErrBadArtist) {
				writeErr(w, http.StatusBadRequest, err.Error())
				return
			}
			a.fail(w, err)
			return
		}
		batchArtist, batchUGArtist = &id, req.Artist.UGArtistID
	}
	if len(req.Pending) > 0 {
		if err := a.store.RecordFailures(user, batchArtist, req.BatchID, req.Pending, pendingMsg); err != nil {
			a.fail(w, err)
			return
		}
	}

	results := make([]batchResult, 0, len(req.Items))
	var rejected []batchRef
	for _, p := range req.Items {
		res := batchResult{}
		if p.UGID != nil {
			res.UGID = *p.UGID
		}
		song, msg := prepareImport(p, true)
		if msg != "" {
			res.Error = msg
			results = append(results, res)
			if res.UGID > 0 {
				rejected = append(rejected, batchRef{UGID: res.UGID, URL: p.SourceURL, Song: p.Title, Type: p.Type, Error: "Not imported: " + msg})
			}
			continue
		}
		// The batch's own artist, unless the tab says it's someone else's
		// (a tab by another artist featuring this one).
		ugArtist, _, hasURL := parseUGArtistURL(p.ArtistURL)
		var err error
		switch {
		case batchArtist != nil && ((hasURL && ugArtist == batchUGArtist) ||
			(!hasURL && strings.EqualFold(song.Artist, req.Artist.Name))):
			song.ArtistID = batchArtist
		default:
			song.ArtistID, err = a.store.artistForImport(song.Artist, p.ArtistURL)
		}
		if err == nil {
			res.ID, res.Updated, err = a.store.UpsertSong(user, song)
		}
		if err != nil {
			a.fail(w, err)
			return
		}
		results = append(results, res)
	}
	failed := append(rejected, req.Failed...)
	if len(failed) > 0 {
		if err := a.store.RecordFailures(user, batchArtist, req.BatchID, failed, ""); err != nil {
			a.fail(w, err)
			return
		}
	}
	if batchArtist != nil || len(req.Items) > 0 {
		a.enricher.Kick()
	}
	if len(req.Items) > 0 {
		a.tempo.Kick()
		a.media.Kick()
	}
	writeJSON(w, http.StatusOK, map[string]any{"artist_id": batchArtist, "results": results})
}

// knownImports says which of these UG tabs the user already has, so a
// re-run of an artist import can offer to fetch only the new ones.
func (a *API) knownImports(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UGIDs []int64 `json:"ug_ids"`
	}
	if !decode(w, r, &req) {
		return
	}
	if len(req.UGIDs) > maxKnownLookups {
		writeErr(w, http.StatusBadRequest, "too many ids")
		return
	}
	known, err := a.store.KnownUGIDs(uid(r), req.UGIDs)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"known": known})
}

// KnownUGIDs returns those of ids that the user has a song for.
func (s *Store) KnownUGIDs(user int64, ids []int64) ([]int64, error) {
	out := []int64{}
	for start := 0; start < len(ids); start += 500 {
		end := min(start+500, len(ids))
		var list []string
		for _, id := range ids[start:end] {
			if id > 0 {
				list = append(list, strconv.FormatInt(id, 10))
			}
		}
		if len(list) == 0 {
			continue
		}
		rows, err := s.db.Query("SELECT ug_id FROM songs WHERE owner_id = ? AND ug_id IN ("+strings.Join(list, ",")+")", user)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return nil, err
			}
			out = append(out, id)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// RecordFailures notes UG tabs that didn't come in. msg, when set, replaces
// each entry's own error.
func (s *Store) RecordFailures(user int64, artistID *int64, batchID string, refs []batchRef, msg string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	ts := now()
	for _, f := range refs {
		if f.UGID <= 0 {
			continue
		}
		e := msg
		if e == "" {
			e = clip(f.Error, 300)
		}
		if e == "" {
			e = "Couldn't be imported."
		}
		if _, err := tx.Exec(`INSERT INTO import_failures (owner_id, ug_id, artist_id, batch_id, url, song, type, error, created_at)
			VALUES (?,?,?,?,?,?,?,?,?)
			ON CONFLICT (owner_id, ug_id) DO UPDATE SET artist_id = COALESCE(excluded.artist_id, artist_id),
				batch_id = excluded.batch_id, url = CASE WHEN excluded.url != '' THEN excluded.url ELSE url END,
				song = CASE WHEN excluded.song != '' THEN excluded.song ELSE song END,
				type = CASE WHEN excluded.type != '' THEN excluded.type ELSE type END,
				error = excluded.error, created_at = excluded.created_at`,
			user, f.UGID, artistID, clip(batchID, 100), httpURL(f.URL), clip(f.Song, 300), clip(f.Type, 60), e, ts); err != nil {
			return err
		}
	}
	return tx.Commit()
}
