package main

// Albums and sound templates in "Download my library" (library.go). An
// album's tracks name their songs by ref, as setlists do. Drafts themselves
// travel as ordinary songs (their text and details; see libSong), so on
// another server an album's songs are there but no longer open in the
// editor; the stage each had is kept on its track.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

type libAlbum struct {
	Title     string          `json:"title"`
	Artist    string          `json:"artist,omitempty"`
	Preset    string          `json:"preset,omitempty"`
	StartDate *string         `json:"start_date,omitempty"`
	Deadline  *string         `json:"deadline,omitempty"`
	Goal      AlbumGoal       `json:"goal"`
	Theme     string          `json:"theme,omitempty"`
	Rules     []string        `json:"rules,omitempty"`
	Words     []string        `json:"words,omitempty"`
	Refs      []libAlbumRef   `json:"references,omitempty"`
	Template  string          `json:"template,omitempty"` // by name
	Archived  bool            `json:"archived,omitempty"`
	CreatedAt string          `json:"created_at"`
	UpdatedAt string          `json:"updated_at"`
	Tracks    []libAlbumTrack `json:"tracks"`
	// How it's finished (its one MP3 as a place in Tracks, from 1), and the
	// cover's path in the archive.
	Finish *AlbumFinish `json:"finish,omitempty"`
	Pick   int          `json:"pick,omitempty"`
	Cover  string       `json:"cover,omitempty"`
	cover  string       // its hash, while exporting
}

type libAlbumRef struct {
	Text string `json:"text,omitempty"`
	Song string `json:"song,omitempty"`
}

type libAlbumTrack struct {
	Song   string       `json:"song,omitempty"`
	Title  string       `json:"title,omitempty"`
	Note   string       `json:"note,omitempty"`
	Key    string       `json:"key,omitempty"`
	BPM    *float64     `json:"bpm,omitempty"`
	Energy *int         `json:"energy,omitempty"`
	Mood   string       `json:"mood,omitempty"`
	Stage  string       `json:"stage,omitempty"`
	Finish *TrackFinish `json:"finish,omitempty"`
}

// exportAlbums adds the person's albums and templates. ref names a song in
// the file. Songs not shared with them any more are left out, like in setlists.
func (s *Store) exportAlbums(user int64, m *libraryManifest, ref func(id int64) (string, error)) error {
	templates, err := s.Templates(user)
	if err != nil {
		return err
	}
	m.Templates = templates
	albums, err := s.Albums(user)
	if err != nil {
		return err
	}
	for _, a := range albums {
		x := libAlbum{Title: a.Title, Artist: a.Artist, Preset: a.Preset, StartDate: a.StartDate, Deadline: a.Deadline, Goal: a.Goal,
			Theme: a.Theme, Rules: a.Rules, Words: a.Words, Archived: a.Archived, CreatedAt: a.CreatedAt, UpdatedAt: a.UpdatedAt,
			Tracks: []libAlbumTrack{}}
		if a.Cover != nil {
			if x.cover, err = s.albumCover(user, a.ID); err != nil {
				return err
			}
			x.Cover = fmt.Sprintf("covers/%03d.jpg", len(m.Albums)+1)
		}
		if a.Finish != nil {
			f := *a.Finish
			f.Pick = 0
			x.Finish = &f
		}
		for _, t := range templates {
			if a.TemplateID != nil && t.ID == *a.TemplateID {
				x.Template = t.Name
			}
		}
		for _, r := range a.Refs {
			y := libAlbumRef{Text: r.Text}
			if r.Song != nil {
				if y.Song, err = ref(r.Song.ID); err != nil {
					return err
				}
			}
			if y != (libAlbumRef{}) {
				x.Refs = append(x.Refs, y)
			}
		}
		for _, t := range a.Tracks {
			if t.Gone {
				continue
			}
			y := libAlbumTrack{Title: t.Title, Note: t.Note, Key: t.Key, BPM: t.BPM, Energy: t.Energy, Mood: t.Mood, Stage: t.Stage, Finish: t.Finish}
			if t.Song != nil {
				if y.Song, err = ref(t.Song.ID); err != nil {
					return err
				}
				if t.Song.Written {
					y.Stage = t.Song.Stage
				}
			}
			x.Tracks = append(x.Tracks, y)
			if a.Finish != nil && a.Finish.Pick == t.ID {
				x.Pick = len(x.Tracks)
			}
		}
		m.Albums = append(m.Albums, x)
	}
	return nil
}

// importAlbums brings albums and templates back. An album is the same one if
// its title and creation time are (as for setlists), a template if its name
// is; either is only replaced by a newer copy. song finds a ref (0: not here).
func (s *Store) importAlbums(tx *sql.Tx, user int64, m *libraryManifest, res *LibraryImportResult, originals libraryOriginals, song func(ref string) int64) error {
	templates := map[string]int64{}
	for _, t := range m.Templates {
		var c setter
		raw, _ := json.Marshal(t.Setup)
		in := TemplateInput{Name: &t.Name, Setup: raw}
		if err := in.set(&c); err != nil {
			res.skip("Template %s: %v", clip(t.Name, 60), err)
			continue
		}
		created, updated := importTimes(t.CreatedAt, t.UpdatedAt)
		var id int64
		var had string
		err := tx.QueryRow("SELECT id, updated_at FROM sound_templates WHERE owner_id = ? AND name = ? ORDER BY id LIMIT 1", user, c.args[0]).Scan(&id, &had)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			var n int
			if err := tx.QueryRow("SELECT COUNT(*) FROM sound_templates WHERE owner_id = ?", user).Scan(&n); err != nil {
				return err
			}
			if n >= maxTemplates {
				res.skip("Template %s: there are %d already", t.Name, maxTemplates)
				continue
			}
			r, err := tx.Exec("INSERT INTO sound_templates (owner_id, name, setup, created_at, updated_at) VALUES (?,?,?,?,?)",
				user, c.args[0], c.args[1], created, updated)
			if err != nil {
				return err
			}
			id, _ = r.LastInsertId()
			res.TemplatesAdded++
		case err != nil:
			return err
		case newer(updated, had):
			if _, err := tx.Exec("UPDATE sound_templates SET setup = ?, updated_at = ? WHERE id = ?", c.args[1], updated, id); err != nil {
				return err
			}
		}
		templates[c.args[0].(string)] = id
	}

	for _, a := range m.Albums {
		title := clip(a.Title, 120)
		if title == "" {
			continue
		}
		created, updated := importTimes(a.CreatedAt, a.UpdatedAt)
		var id int64
		var had string
		err := tx.QueryRow("SELECT id, updated_at FROM albums WHERE owner_id = ? AND title = ? AND created_at = ? ORDER BY id LIMIT 1", user, title, created).Scan(&id, &had)
		isNew := errors.Is(err, sql.ErrNoRows)
		if err != nil && !isNew {
			return err
		}
		if !isNew && !newer(updated, had) {
			continue
		}
		in := AlbumInput{Title: &title, Artist: &a.Artist, Preset: &a.Preset, Goal: &a.Goal, Theme: &a.Theme, Rules: &a.Rules, Words: &a.Words,
			StartDate: OptString{true, a.StartDate}, Deadline: OptString{true, a.Deadline}, Archived: &a.Archived}
		if !albumPresets[a.Preset] {
			custom := "custom"
			in.Preset = &custom
		}
		if a.Finish != nil {
			in.Finish, _ = json.Marshal(a.Finish)
		}
		in.TemplateID.Set = true
		if t := templates[a.Template]; t != 0 {
			in.TemplateID.Val = &t
		}
		var c setter
		if err := in.set(tx, user, &Album{}, &c); err != nil {
			var ue userError
			if !errors.As(err, &ue) {
				return err
			}
			res.skip("Album %s: %v", title, err)
			continue
		}
		if isNew {
			var n int
			if err := tx.QueryRow("SELECT COUNT(*) FROM albums WHERE owner_id = ?", user).Scan(&n); err != nil {
				return err
			}
			if n >= maxAlbums {
				res.skip("Album %s: there are %d already", title, maxAlbums)
				continue
			}
			r, err := tx.Exec("INSERT INTO albums (owner_id, title, created_at, updated_at) VALUES (?,?,?,?)", user, title, created, updated)
			if err != nil {
				return err
			}
			id, _ = r.LastInsertId()
			res.AlbumsCreated++
		} else {
			res.AlbumsUpdated++
		}
		c.add("updated_at", updated)
		if _, err := tx.Exec("UPDATE albums SET "+strings.Join(c.sets, ", ")+" WHERE id = ?", append(slices.Clone(c.args), id)...); err != nil {
			return err
		}
		for _, q := range []string{"DELETE FROM album_tracks WHERE album_id = ?", "DELETE FROM album_refs WHERE album_id = ?"} {
			if _, err := tx.Exec(q, id); err != nil {
				return err
			}
		}
		for i, r := range a.Refs[:min(len(a.Refs), maxAlbumRefs)] {
			var sid *int64
			if n := song(r.Song); n != 0 {
				sid = &n
			}
			text := clip(r.Text, 300)
			if sid == nil && text == "" {
				res.skip("Album %s: a reference that isn't in your library", title)
				continue
			}
			if _, err := tx.Exec("INSERT INTO album_refs (album_id, song_id, position, text) VALUES (?,?,?,?)", id, sid, i, text); err != nil {
				return err
			}
		}
		if read := originals[a.Cover]; read != nil {
			if err := s.importCover(tx, user, id, read); err != nil {
				res.skip("Album %s: its cover: %v", title, err)
			}
		}
		on := map[int64]bool{}
		for i, t := range a.Tracks[:min(len(a.Tracks), maxAlbumTracks)] {
			var sid *int64
			if t.Song != "" {
				n := song(t.Song)
				if n == 0 || on[n] {
					res.skip("Album %s: a song that isn't in your library", title)
					continue
				}
				on[n] = true
				sid = &n
			}
			in := AlbumTrackInput{Title: &t.Title, Note: &t.Note, Key: &t.Key, BPM: OptFloat{Set: true, Val: t.BPM},
				Energy: OptInt{Set: true, Val: t.Energy}, Mood: &t.Mood, Stage: &t.Stage}
			if t.Finish != nil {
				in.Finish, _ = json.Marshal(t.Finish)
			}
			var c setter
			if err := in.set(&c); err != nil {
				res.skip("Album %s, track %d: %v", title, i+1, err)
				continue
			}
			r, err := tx.Exec("INSERT INTO album_tracks (album_id, song_id, position) VALUES (?,?,?)", id, sid, i)
			if err != nil {
				return err
			}
			tid, _ := r.LastInsertId()
			if _, err := tx.Exec("UPDATE album_tracks SET "+strings.Join(c.sets, ", ")+" WHERE id = ?", append(c.args, tid)...); err != nil {
				return err
			}
			if a.Finish != nil && a.Pick == i+1 {
				f := *a.Finish
				f.Pick = tid
				b, _ := json.Marshal(f)
				if _, err := tx.Exec("UPDATE albums SET finish = ? WHERE id = ?", string(b), id); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// importCover keeps a cover from an export like one that's uploaded: drawn
// again, and only while there's room.
func (s *Store) importCover(tx *sql.Tx, user, album int64, read func() ([]byte, error)) error {
	raw, err := read()
	if err != nil {
		return err
	}
	jpg, err := coverJPEG(raw)
	if err != nil {
		return err
	}
	use, err := clipUsageIn(tx, user)
	if err != nil {
		return err
	}
	if use.Bytes+int64(len(jpg)) > use.Quota {
		return errQuota
	}
	sha := sha256Hex(jpg)
	if err := putBlob(s.filesDir(), sha, jpg); err != nil {
		return err
	}
	return keepCover(tx, user, album, sha, len(jpg))
}

func importTimes(created, updated string) (string, string) {
	c, u := normTime(created), normTime(updated)
	if c == "" {
		c = now()
	}
	if u == "" {
		u = c
	}
	return c, u
}
