package main

// Working sessions ("I have 25 minutes") and notes to self: what the
// planner in web/src/lib/write/session/ remembers. Which song to work on is
// decided there; this keeps what was worked on, for how long and whether it
// got anywhere, and a line per song from the person to themselves.
//
// Private: nobody else can see any of it, also not for a song that's shared.
// A session is sent whole once it's over, under an id made on the device, so
// sending it again (offline, a lost answer) changes nothing.

import (
	"database/sql"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
)

const (
	maxWorkSessions = 400 // kept for each person: the newest
	maxWorkSteps    = 40
	sentWork        = 60 // sent to the browser
	maxSelfNote     = 300
)

var (
	workUIDRe  = regexp.MustCompile(`^[a-z0-9]{8,40}$`)
	workKindRe = regexp.MustCompile(`^[a-z]{1,20}$`)
)

type WorkSession struct {
	UID       string     `json:"uid"`
	StartedAt string     `json:"started_at"`
	EndedAt   string     `json:"ended_at"`
	Minutes   int        `json:"minutes"` // what they said they had
	Quiet     bool       `json:"quiet"`
	Steps     []WorkStep `json:"steps"`
}

// WorkStep is one thing worked on. Units: how many of it got finished (parts
// recorded, sections given words); 0 is not yet.
type WorkStep struct {
	SongID  *int64 `json:"song_id"` // nil: none, or not there (or not theirs to see) any more
	Kind    string `json:"kind"`
	Seconds int    `json:"seconds"`
	Units   int    `json:"units"`
}

type SelfNote struct {
	SongID int64  `json:"song_id"`
	Text   string `json:"text"`
	At     string `json:"at"`
}

type Work struct {
	Sessions []WorkSession `json:"sessions"` // the newest first
	Notes    []SelfNote    `json:"notes"`
}

// tidy checks a session; times must already be in the server's clock.
func (x *WorkSession) tidy() error {
	if !workUIDRe.MatchString(x.UID) {
		return userError("that isn't a session's id")
	}
	if x.StartedAt == "" || x.EndedAt == "" {
		return userError("a session needs a start and an end")
	}
	x.EndedAt = max(x.StartedAt, x.EndedAt)
	if x.Minutes < 1 || x.Minutes > 600 {
		return userError("a session is 1 to 600 minutes")
	}
	if len(x.Steps) > maxWorkSteps {
		return userError(fmt.Sprintf("a session has at most %d steps", maxWorkSteps))
	}
	for i := range x.Steps {
		if !workKindRe.MatchString(x.Steps[i].Kind) {
			return userError("unknown kind of step")
		}
		x.Steps[i].Seconds = clampInt(x.Steps[i].Seconds, 0, 24*3600)
		x.Steps[i].Units = clampInt(x.Steps[i].Units, 0, 100)
	}
	return nil
}

// putWork writes a session over the one with its id, if there is one. A song
// they can't see (deleted since, say) is left out, not refused.
func putWork(tx *sql.Tx, user int64, x WorkSession) error {
	if _, err := tx.Exec("DELETE FROM work_sessions WHERE owner_id = ? AND uid = ?", user, x.UID); err != nil {
		return err
	}
	res, err := tx.Exec("INSERT INTO work_sessions (owner_id, uid, started_at, ended_at, minutes, quiet) VALUES (?,?,?,?,?,?)",
		user, x.UID, x.StartedAt, x.EndedAt, x.Minutes, x.Quiet)
	if err != nil {
		return err
	}
	id, _ := res.LastInsertId()
	for i, st := range x.Steps {
		if _, err := tx.Exec(`INSERT INTO work_steps (session_id, n, song_id, kind, seconds, units)
			VALUES (@id, @n, (SELECT s.id FROM songs s WHERE s.id = @s AND `+songVisible+`), @k, @sec, @units)`,
			sql.Named("id", id), sql.Named("n", i), sql.Named("s", st.SongID), sql.Named("u", user),
			sql.Named("k", st.Kind), sql.Named("sec", st.Seconds), sql.Named("units", st.Units)); err != nil {
			return err
		}
	}
	_, err = tx.Exec(`DELETE FROM work_sessions WHERE owner_id = @u AND id NOT IN
		(SELECT id FROM work_sessions WHERE owner_id = @u ORDER BY started_at DESC, id DESC LIMIT @n)`, sql.Named("u", user), sql.Named("n", maxWorkSessions))
	return err
}

func (s *Store) PutWork(user int64, x WorkSession) error {
	if err := x.tidy(); err != nil {
		return err
	}
	return s.inTx(func(tx *sql.Tx) error { return putWork(tx, user, x) })
}

// putSelfNote keeps the newer of two notes about a song. An empty one (it's
// been dealt with) stays as such, so an older one sent late doesn't bring it back.
func putSelfNote(tx *sql.Tx, user int64, n SelfNote) error {
	_, err := tx.Exec(`INSERT INTO self_notes (owner_id, song_id, body, at) VALUES (?,?,?,?)
		ON CONFLICT (owner_id, song_id) DO UPDATE SET body = excluded.body, at = excluded.at WHERE excluded.at >= at`, user, n.SongID, n.Text, n.At)
	return err
}

func (s *Store) PutSelfNote(user int64, n SelfNote) error {
	text, err := albumText(strings.Join(strings.Fields(n.Text), " "), "a note", maxSelfNote)
	if err != nil {
		return err
	}
	n.Text = text
	return s.inTx(func(tx *sql.Tx) error {
		if err := songSeen(tx, user, n.SongID); err != nil {
			return err
		}
		return putSelfNote(tx, user, n)
	})
}

// Work is the person's own sessions (the newest `most`) and notes to self.
func (s *Store) Work(user int64, most int) (Work, error) {
	out := Work{Sessions: []WorkSession{}, Notes: []SelfNote{}}
	u, n := sql.Named("u", user), sql.Named("n", most)
	rows, err := s.db.Query(`SELECT w.id, w.uid, w.started_at, w.ended_at, w.minutes, w.quiet FROM work_sessions w
		WHERE w.owner_id = @u ORDER BY w.started_at DESC, w.id DESC LIMIT @n`, u, n)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	at := map[int64]int{}
	for rows.Next() {
		x := WorkSession{Steps: []WorkStep{}}
		var id int64
		if err := rows.Scan(&id, &x.UID, &x.StartedAt, &x.EndedAt, &x.Minutes, &x.Quiet); err != nil {
			return out, err
		}
		at[id] = len(out.Sessions)
		out.Sessions = append(out.Sessions, x)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return out, err
	}
	rows, err = s.db.Query(`SELECT t.session_id, s.id, t.kind, t.seconds, t.units FROM work_steps t
		LEFT JOIN songs s ON s.id = t.song_id AND `+songVisible+`
		WHERE t.session_id IN (SELECT id FROM work_sessions WHERE owner_id = @u ORDER BY started_at DESC, id DESC LIMIT @n)
		ORDER BY t.session_id, t.n`, u, n)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var t WorkStep
		if err := rows.Scan(&id, &t.SongID, &t.Kind, &t.Seconds, &t.Units); err != nil {
			return out, err
		}
		x := &out.Sessions[at[id]]
		x.Steps = append(x.Steps, t)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return out, err
	}
	rows, err = s.db.Query(`SELECT n.song_id, n.body, n.at FROM self_notes n JOIN songs s ON s.id = n.song_id
		WHERE n.owner_id = @u AND n.body != '' AND `+songVisible+` ORDER BY n.at DESC, n.song_id`, u)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var x SelfNote
		if err := rows.Scan(&x.SongID, &x.Text, &x.At); err != nil {
			return out, err
		}
		out.Notes = append(out.Notes, x)
	}
	return out, rows.Err()
}

// ---- "Download my library" (library.go) ----

type libWork struct {
	UID       string        `json:"uid"`
	StartedAt string        `json:"started_at"`
	EndedAt   string        `json:"ended_at"`
	Minutes   int           `json:"minutes"`
	Quiet     bool          `json:"quiet,omitempty"`
	Steps     []libWorkStep `json:"steps,omitempty"`
}

type libWorkStep struct {
	Song    string `json:"song,omitempty"`
	Kind    string `json:"kind"`
	Seconds int    `json:"seconds"`
	Units   int    `json:"units,omitempty"`
}

type libSelfNote struct {
	Song string `json:"song"`
	Text string `json:"text"`
	At   string `json:"at"`
}

func (s *Store) exportWork(user int64, m *libraryManifest, ref func(id int64) (string, error)) error {
	w, err := s.Work(user, maxWorkSessions)
	if err != nil {
		return err
	}
	for _, x := range w.Sessions {
		y := libWork{UID: x.UID, StartedAt: x.StartedAt, EndedAt: x.EndedAt, Minutes: x.Minutes, Quiet: x.Quiet}
		for _, t := range x.Steps {
			z := libWorkStep{Kind: t.Kind, Seconds: t.Seconds, Units: t.Units}
			if t.SongID != nil {
				if z.Song, err = ref(*t.SongID); err != nil {
					return err
				}
			}
			y.Steps = append(y.Steps, z)
		}
		m.Sessions = append(m.Sessions, y)
	}
	for _, n := range w.Notes {
		song, err := ref(n.SongID)
		if err != nil {
			return err
		}
		m.SelfNotes = append(m.SelfNotes, libSelfNote{Song: song, Text: n.Text, At: n.At})
	}
	return nil
}

// importWork brings sessions and notes back: a session that's here already
// stays as it is, and of two notes about a song the newer one does.
func (s *Store) importWork(tx *sql.Tx, user int64, m *libraryManifest, res *LibraryImportResult, song func(ref string) int64) error {
	for _, y := range m.Sessions[:min(len(m.Sessions), maxWorkSessions)] {
		x := WorkSession{UID: y.UID, StartedAt: normTime(y.StartedAt), EndedAt: normTime(y.EndedAt), Minutes: y.Minutes, Quiet: y.Quiet}
		for _, t := range y.Steps {
			z := WorkStep{Kind: t.Kind, Seconds: t.Seconds, Units: t.Units}
			if id := song(t.Song); id != 0 {
				z.SongID = &id
			}
			x.Steps = append(x.Steps, z)
		}
		if err := x.tidy(); err != nil {
			res.skip("A working session: %v", err)
			continue
		}
		var has bool
		if err := tx.QueryRow("SELECT EXISTS (SELECT 1 FROM work_sessions WHERE owner_id = ? AND uid = ?)", user, x.UID).Scan(&has); err != nil {
			return err
		}
		if has {
			continue
		}
		if err := putWork(tx, user, x); err != nil {
			return err
		}
	}
	for _, n := range m.SelfNotes {
		id, at, text := song(n.Song), normTime(n.At), clip(strings.Join(strings.Fields(n.Text), " "), maxSelfNote)
		if id == 0 || at == "" || text == "" {
			continue
		}
		if err := putSelfNote(tx, user, SelfNote{SongID: id, Text: text, At: at}); err != nil {
			return err
		}
	}
	return nil
}

// ---- HTTP ----

func (a *API) registerWork(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/work", func(w http.ResponseWriter, r *http.Request) {
		x, err := a.store.Work(uid(r), sentWork)
		if err != nil {
			a.fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, x)
	})
	// sent_at: what the device's clock shows now (deviceTime).
	mux.HandleFunc("PUT /api/work/sessions/{uid}", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			WorkSession
			SentAt string `json:"sent_at"`
		}
		if !decode(w, r, &in) {
			return
		}
		x := in.WorkSession
		x.UID = r.PathValue("uid")
		x.StartedAt, x.EndedAt = deviceTime(x.StartedAt, in.SentAt), deviceTime(x.EndedAt, in.SentAt)
		a.done(w, a.store.PutWork(uid(r), x))
	})
	mux.HandleFunc("PUT /api/work/notes/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(w, r)
		var in struct {
			SelfNote
			SentAt string `json:"sent_at"`
		}
		if !ok || !decode(w, r, &in) {
			return
		}
		at := deviceTime(in.At, in.SentAt)
		if at == "" {
			at = clock().UTC().Format(time.RFC3339)
		}
		a.done(w, a.store.PutSelfNote(uid(r), SelfNote{SongID: id, Text: in.Text, At: at}))
	})
}
