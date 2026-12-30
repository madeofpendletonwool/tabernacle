package main

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"
)

// Sharing: songs and setlists can be shared with other users on this server
// (view or edit), and with anyone through a revocable read-only public link.

var ErrShareSelf = errors.New("that's the owner")

// shareKind maps the URL segment to its tables.
type shareKind struct {
	name       string // "song" or "setlist"
	shareTable string
	idCol      string
}

var (
	kindSong    = shareKind{"song", "song_shares", "song_id"}
	kindSetlist = shareKind{"setlist", "setlist_shares", "setlist_id"}
)

// permission: what a song or setlist can be shared to do. Songs also have
// "suggest": comment and record parts, without changing the song.
func (k shareKind) permission(p string) bool {
	return p == AccessView || p == AccessEdit || (p == AccessSuggest && k == kindSong)
}

func (k shareKind) badPermission() string {
	if k == kindSong {
		return "permission must be view, suggest or edit"
	}
	return "permission must be view or edit"
}

// canShareAs: comments and suggested parts belong to songs written here.
func (s *Store) canShareAs(k shareKind, id int64, perm string) error {
	if perm != AccessSuggest {
		return nil
	}
	var written bool
	if err := s.db.QueryRow("SELECT EXISTS (SELECT 1 FROM song_drafts WHERE song_id = ?)", id).Scan(&written); err != nil {
		return err
	}
	if !written {
		return userError("only a song written here can be shared for comments and parts")
	}
	return nil
}

type ShareEntry struct {
	User       Person `json:"user"`
	Permission string `json:"permission"`
	CreatedAt  string `json:"created_at"`
}

type PublicLink struct {
	Token     string `json:"token"`
	CreatedAt string `json:"created_at"`
}

type SharingInfo struct {
	Shares []ShareEntry      `json:"shares"`
	Groups []GroupShareEntry `json:"groups"`
	Link   *PublicLink       `json:"link"`
}

func (s *Store) access(k shareKind, user, id int64) (string, error) {
	if k.name == "song" {
		return s.songAccess(user, id)
	}
	return s.setlistAccess(user, id)
}

// ownerOnly returns ErrNotFound if the user can't see the item at all, and
// ErrForbidden if they can see it but don't own it.
func (s *Store) ownerOnly(k shareKind, user, id int64) error {
	a, err := s.access(k, user, id)
	if err != nil {
		return err
	}
	if a != AccessOwner {
		return ErrForbidden
	}
	return nil
}

func (s *Store) Sharing(k shareKind, user, id int64) (SharingInfo, error) {
	info := SharingInfo{Shares: []ShareEntry{}, Groups: []GroupShareEntry{}}
	if err := s.ownerOnly(k, user, id); err != nil {
		return info, err
	}
	rows, err := s.db.Query(`SELECT u.id, u.username, u.display_name, x.permission, x.created_at
		FROM `+k.shareTable+` x JOIN users u ON u.id = x.user_id
		WHERE x.`+k.idCol+` = ? ORDER BY u.username COLLATE NOCASE`, id)
	if err != nil {
		return info, err
	}
	defer rows.Close()
	for rows.Next() {
		var e ShareEntry
		if err := rows.Scan(&e.User.ID, &e.User.Username, &e.User.DisplayName, &e.Permission, &e.CreatedAt); err != nil {
			return info, err
		}
		info.Shares = append(info.Shares, e)
	}
	if err := rows.Err(); err != nil {
		return info, err
	}
	if info.Groups, err = s.groupShares(k, user, id); err != nil {
		return info, err
	}
	var l PublicLink
	err = s.db.QueryRow("SELECT token, created_at FROM share_links WHERE "+k.idCol+" = ?", id).Scan(&l.Token, &l.CreatedAt)
	if err == nil {
		info.Link = &l
	} else if !errors.Is(err, sql.ErrNoRows) {
		return info, err
	}
	return info, rows.Err()
}

// SetShare grants (or changes) a user's access. Owner only.
func (s *Store) SetShare(k shareKind, user, id, target int64, perm string) error {
	if err := s.ownerOnly(k, user, id); err != nil {
		return err
	}
	if target == user {
		return ErrShareSelf
	}
	if _, err := s.GetUser(target); err != nil {
		return err
	}
	if err := s.canShareAs(k, id, perm); err != nil {
		return err
	}
	_, err := s.db.Exec(`INSERT INTO `+k.shareTable+` (`+k.idCol+`, user_id, permission, created_at) VALUES (?,?,?,?)
		ON CONFLICT DO UPDATE SET permission = excluded.permission`, id, target, perm, now())
	if err == nil && k == kindSong {
		err = s.recordIdeaShared(user, id)
	}
	return err
}

// RemoveShare revokes a user's access. The owner can remove anyone; a
// recipient can remove themselves ("leave").
func (s *Store) RemoveShare(k shareKind, user, id, target int64) error {
	if target != user {
		if err := s.ownerOnly(k, user, id); err != nil {
			return err
		}
	}
	res, err := s.db.Exec("DELETE FROM "+k.shareTable+" WHERE "+k.idCol+" = ? AND user_id = ?", id, target)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// CreateLink returns the item's public link, creating it if needed.
func (s *Store) CreateLink(k shareKind, user, id int64) (PublicLink, error) {
	if err := s.ownerOnly(k, user, id); err != nil {
		return PublicLink{}, err
	}
	l := PublicLink{Token: randomToken(18), CreatedAt: now()} // 144 bits
	_, err := s.db.Exec("INSERT INTO share_links (token, "+k.idCol+", created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING",
		l.Token, id, l.CreatedAt)
	if err != nil {
		return l, err
	}
	err = s.db.QueryRow("SELECT token, created_at FROM share_links WHERE "+k.idCol+" = ?", id).Scan(&l.Token, &l.CreatedAt)
	return l, err
}

func (s *Store) DeleteLink(k shareKind, user, id int64) error {
	if err := s.ownerOnly(k, user, id); err != nil {
		return err
	}
	_, err := s.db.Exec("DELETE FROM share_links WHERE "+k.idCol+" = ?", id)
	return err
}

// People lists other users to share with, matching q on username or display name.
func (s *Store) People(user int64, q string) ([]Person, error) {
	like := "%" + q + "%"
	rows, err := s.db.Query(`SELECT id, username, display_name FROM users
		WHERE id != ? AND (username LIKE ? OR display_name LIKE ?)
		ORDER BY username COLLATE NOCASE LIMIT 20`, user, like, like)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	people := []Person{}
	for rows.Next() {
		var p Person
		if err := rows.Scan(&p.ID, &p.Username, &p.DisplayName); err != nil {
			return nil, err
		}
		people = append(people, p)
	}
	return people, rows.Err()
}

// ---- Public links ----

// PublicSong is what an anonymous viewer gets: the tab and nothing about who owns it.
type PublicSong struct {
	ID         int64  `json:"id"`
	Title      string `json:"title"`
	Artist     string `json:"artist"`
	Type       string `json:"type"`
	Key        string `json:"key"`
	Capo       int    `json:"capo"`
	Tuning     string `json:"tuning"`
	TuningName string `json:"tuning_name"`
	Difficulty string `json:"difficulty"`
	Content    string `json:"content,omitempty"`
	Format     string `json:"format"`
	SourceURL  string `json:"source_url"`

	BPM           *float64 `json:"bpm"`
	TimeSignature string   `json:"time_signature"`
	DurationSec   *int     `json:"duration_sec"`
	BPMSource     string   `json:"bpm_source"`

	// Single songs only (with content), like Song.Patterns.
	Patterns       []StrumPattern `json:"patterns,omitempty"`
	PatternsSource string         `json:"patterns_source,omitempty"`
	// A score file song's file (single songs only).
	File *SongFile `json:"file,omitempty"`
}

type PublicSetlist struct {
	Name  string       `json:"name"`
	Songs []PublicSong `json:"songs"`
	// Entries[i]: how Songs[i] is played in the set (key, capo, set breaks).
	Entries []EntryInput `json:"entries"`
}

type PublicItem struct {
	Kind    string         `json:"kind"`
	Song    *PublicSong    `json:"song,omitempty"`
	Setlist *PublicSetlist `json:"setlist,omitempty"`
}

const publicSongCols = `s.id, s.title, s.artist, s.type, s.song_key, s.capo, s.tuning, s.tuning_name, s.difficulty, s.format, s.source_url,
	s.bpm, s.time_signature, s.duration_sec, s.bpm_source`

func scanPublicSong(row scanner, withContent bool) (PublicSong, error) {
	var p PublicSong
	dest := []any{&p.ID, &p.Title, &p.Artist, &p.Type, &p.Key, &p.Capo, &p.Tuning, &p.TuningName, &p.Difficulty, &p.Format, &p.SourceURL,
		&p.BPM, &p.TimeSignature, &p.DurationSec, &p.BPMSource}
	var strum, own string
	if withContent {
		dest = append(dest, &p.Content, &strum, &own)
	}
	err := row.Scan(dest...)
	if withContent && err == nil {
		p.Patterns, p.PatternsSource = resolvePatterns(strum, own)
	}
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return p, err
}

func (s *Store) resolveLink(token string) (songID, setlistID *int64, err error) {
	err = s.db.QueryRow("SELECT song_id, setlist_id FROM share_links WHERE token = ?", token).Scan(&songID, &setlistID)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return
}

func (s *Store) PublicItem(token string) (PublicItem, error) {
	songID, setlistID, err := s.resolveLink(token)
	if err != nil {
		return PublicItem{}, err
	}
	if songID != nil {
		song, err := scanPublicSong(s.db.QueryRow("SELECT "+publicSongCols+", s.content, s.strummings, s.patterns FROM songs s WHERE s.id = ?", *songID), true)
		s.attachPublicFile(&song)
		return PublicItem{Kind: "song", Song: &song}, err
	}
	l := PublicSetlist{Songs: []PublicSong{}, Entries: []EntryInput{}}
	if err := s.db.QueryRow("SELECT name FROM setlists WHERE id = ?", *setlistID).Scan(&l.Name); err != nil {
		return PublicItem{}, err
	}
	rows, err := s.db.Query(`SELECT `+publicSongCols+`, ls.transpose, ls.capo, ls.notes, ls.set_break FROM setlist_songs ls
		JOIN songs s ON s.id = ls.song_id JOIN setlists l ON l.id = ls.setlist_id
		WHERE l.id = ? AND `+songInSetlistOK+` ORDER BY ls.position`, *setlistID)
	if err != nil {
		return PublicItem{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var p PublicSong
		var e EntryInput
		err := rows.Scan(&p.ID, &p.Title, &p.Artist, &p.Type, &p.Key, &p.Capo, &p.Tuning, &p.TuningName, &p.Difficulty, &p.Format, &p.SourceURL,
			&p.BPM, &p.TimeSignature, &p.DurationSec, &p.BPMSource, &e.Transpose, &e.Capo, &e.Notes, &e.SetBreak)
		if err != nil {
			return PublicItem{}, err
		}
		e.SongID = p.ID
		l.Songs = append(l.Songs, p)
		l.Entries = append(l.Entries, e)
	}
	return PublicItem{Kind: "setlist", Setlist: &l}, rows.Err()
}

// PublicSetlistSong returns one song of a publicly linked setlist, only if it's in it.
func (s *Store) PublicSetlistSong(token string, songID int64) (PublicSong, error) {
	_, setlistID, err := s.resolveLink(token)
	if err != nil {
		return PublicSong{}, err
	}
	if setlistID == nil {
		return PublicSong{}, ErrNotFound
	}
	song, err := scanPublicSong(s.db.QueryRow(`SELECT `+publicSongCols+`, s.content, s.strummings, s.patterns FROM setlist_songs ls
		JOIN songs s ON s.id = ls.song_id JOIN setlists l ON l.id = ls.setlist_id
		WHERE l.id = ? AND s.id = ? AND `+songInSetlistOK+` LIMIT 1`, *setlistID, songID), true)
	if err == nil {
		s.attachPublicFile(&song)
	}
	return song, err
}

// attachPublicFile fills in a file song's file and its tracks.
func (s *Store) attachPublicFile(p *PublicSong) {
	if p.Format != "file" {
		return
	}
	if f, err := s.songFileRow(p.ID); err == nil {
		f.Meta = s.songFileMeta(p.ID)
		p.File = &f
	}
}

// ---- HTTP ----

func (a *API) registerSharing(mux *http.ServeMux) {
	for _, k := range []shareKind{kindSong, kindSetlist} {
		base := "/api/" + k.name + "s/{id}"
		mux.HandleFunc("GET "+base+"/sharing", a.getSharing(k))
		mux.HandleFunc("PUT "+base+"/shares/{user}", a.putShare(k))
		mux.HandleFunc("DELETE "+base+"/shares/{user}", a.deleteShare(k))
		mux.HandleFunc("POST "+base+"/link", a.createLink(k))
		mux.HandleFunc("DELETE "+base+"/link", a.deleteLink(k))
	}
	mux.HandleFunc("POST /api/songs/{id}/copy", a.copySong)
	mux.HandleFunc("GET /api/people", a.people)
	mux.HandleFunc("GET /api/public/{token}", a.publicItem)
	mux.HandleFunc("GET /api/public/{token}/songs/{id}", a.publicSetlistSong)
}

func (a *API) getSharing(k shareKind) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		if !ok {
			return
		}
		info, err := a.store.Sharing(k, uid(r), id)
		if err != nil {
			a.fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, info)
	}
}

func pathUser(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("user"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "bad user id")
		return 0, false
	}
	return id, true
}

func (a *API) putShare(k shareKind) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		if !ok {
			return
		}
		target, ok := pathUser(w, r)
		if !ok {
			return
		}
		var p struct {
			Permission string `json:"permission"`
		}
		if !decode(w, r, &p) {
			return
		}
		if p.Permission == "" {
			p.Permission = AccessView
		}
		if !k.permission(p.Permission) {
			writeErr(w, http.StatusBadRequest, k.badPermission())
			return
		}
		if err := a.store.SetShare(k, uid(r), id, target, p.Permission); err != nil {
			if errors.Is(err, ErrShareSelf) {
				writeErr(w, http.StatusBadRequest, "you can't share with the owner")
				return
			}
			a.fail(w, err)
			return
		}
		a.getSharing(k)(w, r)
	}
}

func (a *API) deleteShare(k shareKind) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		if !ok {
			return
		}
		target, ok := pathUser(w, r)
		if !ok {
			return
		}
		if err := a.store.RemoveShare(k, uid(r), id, target); err != nil {
			a.fail(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a *API) createLink(k shareKind) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		if !ok {
			return
		}
		l, err := a.store.CreateLink(k, uid(r), id)
		if err != nil {
			a.fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, l)
	}
}

func (a *API) deleteLink(k shareKind) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		if !ok {
			return
		}
		if err := a.store.DeleteLink(k, uid(r), id); err != nil {
			a.fail(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a *API) copySong(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	newID, existed, err := a.store.CopySong(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	status := http.StatusCreated
	if existed {
		status = http.StatusOK
	}
	writeJSON(w, status, map[string]any{"id": newID, "existed": existed})
}

func (a *API) people(w http.ResponseWriter, r *http.Request) {
	people, err := a.store.People(uid(r), strings.TrimSpace(r.URL.Query().Get("q")))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, people)
}

func (a *API) publicItem(w http.ResponseWriter, r *http.Request) {
	item, err := a.store.PublicItem(r.PathValue("token"))
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (a *API) publicSetlistSong(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	song, err := a.store.PublicSetlistSong(r.PathValue("token"), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, song)
}
