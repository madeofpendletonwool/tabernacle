package main

// Writing with a band: comments pinned to bars, requests for parts, parts
// recorded by people who may suggest but not change the song, who has the
// draft open, and what's new since each person last looked.
//
// All of it is for the people a draft is shared with directly (or through a
// band it's shared with): collabAccess. Someone who sees the song some other
// way (a friend's library, a setlist, a public link) sees the song only.
// Changes to the song itself go through SaveDraft; its history is history.go.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	maxComments     = 2000
	maxCommentRunes = 2000
	maxNewParts     = 60 // waiting, a song
	maxMyNewParts   = 20 // and from one person
	maxOldParts     = 200
	presenceFor     = 25 * time.Second
)

// collabAccess is what the user may do around a draft: owner, edit, suggest
// or view. ErrNotFound unless it's theirs or shared with them.
func (s *Store) collabAccess(user, id int64) (string, error) {
	var access string
	err := s.db.QueryRow(`SELECT `+songAccessCase+` FROM songs s WHERE s.id = @id AND EXISTS (SELECT 1 FROM song_drafts d WHERE d.song_id = s.id)
		AND (s.owner_id = @u OR EXISTS (SELECT 1 FROM song_shares x WHERE x.song_id = s.id AND x.user_id = @u)
			OR EXISTS (SELECT 1 FROM song_group_shares gs JOIN group_members gm ON gm.group_id = gs.group_id WHERE gs.song_id = s.id AND gm.user_id = @u))`,
		sql.Named("id", id), sql.Named("u", user)).Scan(&access)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return access, err
}

// needSuggest: may comment and suggest parts.
func (s *Store) needSuggest(user, id int64) (string, error) {
	access, err := s.collabAccess(user, id)
	if err == nil && access == AccessView {
		err = ErrForbidden
	}
	return access, err
}

// bump counts something that happened around a draft; its number.
func bump(tx *sql.Tx, song int64) (n int64, err error) {
	err = tx.QueryRow("UPDATE song_drafts SET collab = collab + 1 WHERE song_id = ? RETURNING collab", song).Scan(&n)
	return n, err
}

// inTx runs one short write.
func (s *Store) inTx(f func(tx *sql.Tx) error) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := f(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// ---- Comments ----

// Pin is where a comment sits: bars Bar..To (0-based, To included) of an
// arrangement item, so it moves with it; optionally on an audio track or a
// line of the words. Section and Text find it again when the item is gone or
// lines have moved; Where says it in words, for when nothing's left of it.
type Pin struct {
	Item    string `json:"item"`
	Section string `json:"section,omitempty"`
	Bar     int    `json:"bar"`
	To      int    `json:"to"`
	Track   string `json:"track,omitempty"`
	Line    *int   `json:"line,omitempty"`
	Text    string `json:"text,omitempty"`
	Where   string `json:"where,omitempty"`
}

func (p *Pin) clean() error {
	if p == nil {
		return nil
	}
	p.Where = strings.Join(strings.Fields(p.Where), " ")
	switch {
	case !sectionIDRe.MatchString(p.Item), p.Section != "" && !sectionIDRe.MatchString(p.Section), p.Track != "" && !sectionIDRe.MatchString(p.Track),
		p.Bar < 0 || p.To < p.Bar || p.To > maxPlayedBars, p.Line != nil && (*p.Line < 0 || *p.Line >= maxLyricLines),
		utf8.RuneCountInString(p.Text) > maxLyricRunes, utf8.RuneCountInString(p.Where) > 120:
		return userError("that comment isn't on a place in the song")
	}
	return nil
}

type DraftComment struct {
	ID         int64   `json:"id"`
	UID        string  `json:"uid"`
	Parent     *int64  `json:"parent"`
	N          int64   `json:"n"`
	By         *Person `json:"by"` // nil: their account is gone
	Body       string  `json:"body"`
	Pin        *Pin    `json:"pin"`
	Ask        string  `json:"ask,omitempty"` // a request for a part: what plays it
	For        *Person `json:"for,omitempty"`
	CreatedAt  string  `json:"created_at"`
	EditedAt   string  `json:"edited_at,omitempty"`
	Deleted    bool    `json:"deleted,omitempty"`
	ResolvedAt string  `json:"resolved_at,omitempty"`
	ResolvedBy *Person `json:"resolved_by,omitempty"`
	CanEdit    bool    `json:"can_edit"`
	CanDelete  bool    `json:"can_delete"`
}

type CommentInput struct {
	UID    string  `json:"uid"`
	Parent *int64  `json:"parent"`
	Body   *string `json:"body"`
	Pin    *Pin    `json:"pin"`
	Ask    string  `json:"ask"`
	For    *int64  `json:"for"`
	// PATCH: resolve or reopen a thread.
	Resolved *bool `json:"resolved"`
}

func cleanComment(b string) (string, error) {
	b = strings.TrimSpace(strings.ReplaceAll(b, "\r", ""))
	if b == "" {
		return "", userError("write something first")
	}
	if utf8.RuneCountInString(b) > maxCommentRunes {
		return "", userError("comments are at most 2000 characters")
	}
	return b, nil
}

// AddComment starts a thread or replies to one. Safe to repeat (uid).
func (s *Store) AddComment(user, song int64, in CommentInput) error {
	if _, err := s.needSuggest(user, song); err != nil {
		return err
	}
	if !takeUIDRe.MatchString(in.UID) {
		return userError("bad comment id")
	}
	if in.Body == nil {
		in.Body = new(string)
	}
	body, err := cleanComment(*in.Body)
	if err != nil {
		return err
	}
	if err := in.Pin.clean(); err != nil {
		return err
	}
	if in.Ask != "" && !trackKinds[in.Ask] {
		return userError("unknown kind of part")
	}
	if in.Parent != nil && (in.Pin != nil || in.Ask != "") {
		return userError("a reply goes where its thread is")
	}
	if in.Ask == "" {
		in.For = nil
	}
	if in.For != nil {
		if _, err := s.needSuggest(*in.For, song); err != nil {
			return userError("they can't record parts for this song")
		}
	}
	pin := ""
	if in.Pin != nil {
		b, _ := json.Marshal(in.Pin)
		pin = string(b)
	}
	return s.inTx(func(tx *sql.Tx) error {
		var n int
		var have bool
		if err := tx.QueryRow("SELECT COUNT(*), COALESCE(MAX(uid = ?), 0) FROM draft_comments WHERE song_id = ?", in.UID, song).Scan(&n, &have); err != nil {
			return err
		}
		if have {
			return nil
		}
		if n >= maxComments {
			return userError("this song has as many comments as it can hold: delete some old ones")
		}
		if in.Parent != nil {
			var ok bool
			if err := tx.QueryRow("SELECT EXISTS (SELECT 1 FROM draft_comments WHERE id = ? AND song_id = ? AND parent_id IS NULL)", *in.Parent, song).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				return userError("that thread isn't there any more")
			}
		}
		at, err := bump(tx, song)
		if err != nil {
			return err
		}
		_, err = tx.Exec(`INSERT INTO draft_comments (song_id, parent_id, by_id, uid, n, body, pin, ask, for_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
			song, in.Parent, user, in.UID, at, body, pin, in.Ask, in.For, now())
		return err
	})
}

type commentRow struct {
	song, by int64
	parent   *int64
	deleted  bool
}

// commentFor finds a comment for someone who may change something about it.
func (s *Store) commentFor(user, id int64) (c commentRow, access string, err error) {
	var by *int64
	err = s.db.QueryRow("SELECT song_id, by_id, parent_id, deleted_at IS NOT NULL FROM draft_comments WHERE id = ?", id).Scan(&c.song, &by, &c.parent, &c.deleted)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	if err != nil {
		return c, "", err
	}
	if by != nil {
		c.by = *by
	}
	access, err = s.needSuggest(user, c.song)
	return c, access, err
}

// PatchComment: the words (one's own), or resolving and reopening a thread
// (anyone who may comment). Returns the song.
func (s *Store) PatchComment(user, id int64, in CommentInput) (int64, error) {
	c, _, err := s.commentFor(user, id)
	if err != nil {
		return 0, err
	}
	body := ""
	if in.Body != nil {
		if c.by != user || c.deleted {
			return 0, ErrForbidden
		}
		if body, err = cleanComment(*in.Body); err != nil {
			return 0, err
		}
	}
	if in.Resolved != nil && c.parent != nil {
		return 0, userError("only a whole thread can be resolved")
	}
	return c.song, s.inTx(func(tx *sql.Tx) error {
		if _, err := bump(tx, c.song); err != nil {
			return err
		}
		if in.Body != nil {
			if _, err := tx.Exec("UPDATE draft_comments SET body = ?, edited_at = ? WHERE id = ?", body, now(), id); err != nil {
				return err
			}
		}
		if in.Resolved != nil {
			var at, by any
			if *in.Resolved {
				at, by = now(), user
			}
			_, err := tx.Exec("UPDATE draft_comments SET resolved_at = ?, resolved_by = ? WHERE id = ?", at, by, id)
			return err
		}
		return nil
	})
}

// DeleteComment: one's own, or any on one's own song. A thread with
// replies keeps its place, without the words.
func (s *Store) DeleteComment(user, id int64) (int64, error) {
	c, access, err := s.commentFor(user, id)
	if err != nil {
		return 0, err
	}
	if c.by != user && access != AccessOwner {
		return 0, ErrForbidden
	}
	return c.song, s.inTx(func(tx *sql.Tx) error {
		if _, err := bump(tx, c.song); err != nil {
			return err
		}
		var replies int
		if err := tx.QueryRow("SELECT COUNT(*) FROM draft_comments WHERE parent_id = ?", id).Scan(&replies); err != nil {
			return err
		}
		if replies > 0 {
			_, err := tx.Exec("UPDATE draft_comments SET body = '', ask = '', for_id = NULL, deleted_at = ? WHERE id = ?", now(), id)
			return err
		}
		if _, err := tx.Exec("DELETE FROM draft_comments WHERE id = ?", id); err != nil {
			return err
		}
		if c.parent != nil {
			// The last reply under a deleted comment takes it along.
			_, err := tx.Exec(`DELETE FROM draft_comments WHERE id = ? AND deleted_at IS NOT NULL
				AND NOT EXISTS (SELECT 1 FROM draft_comments r WHERE r.parent_id = draft_comments.id)`, *c.parent)
			return err
		}
		return nil
	})
}

func (s *Store) comments(user, song int64, access string) ([]DraftComment, error) {
	rows, err := s.db.Query(`SELECT id, uid, parent_id, n, by_id, body, pin, ask, for_id, created_at, COALESCE(edited_at, ''), deleted_at IS NOT NULL,
		COALESCE(resolved_at, ''), resolved_by FROM draft_comments WHERE song_id = ? ORDER BY id`, song)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DraftComment{}
	type refs struct{ by, forID, resolved *int64 }
	var who []refs
	var ids []int64
	for rows.Next() {
		var c DraftComment
		var r refs
		var pin string
		if err := rows.Scan(&c.ID, &c.UID, &c.Parent, &c.N, &r.by, &c.Body, &pin, &c.Ask, &r.forID, &c.CreatedAt, &c.EditedAt, &c.Deleted, &c.ResolvedAt, &r.resolved); err != nil {
			return nil, err
		}
		if pin != "" {
			c.Pin = &Pin{}
			if json.Unmarshal([]byte(pin), c.Pin) != nil {
				c.Pin = nil
			}
		}
		mine := r.by != nil && *r.by == user
		c.CanEdit = mine && !c.Deleted && access != AccessView
		c.CanDelete = !c.Deleted && access != AccessView && (mine || access == AccessOwner)
		for _, p := range []*int64{r.by, r.forID, r.resolved} {
			if p != nil {
				ids = append(ids, *p)
			}
		}
		out, who = append(out, c), append(who, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	ps, err := s.persons(ids)
	if err != nil {
		return nil, err
	}
	at := func(id *int64) *Person {
		if id != nil {
			if p, ok := ps[*id]; ok {
				return &p
			}
		}
		return nil
	}
	for i, r := range who {
		out[i].By, out[i].For, out[i].ResolvedBy = at(r.by), at(r.forID), at(r.resolved)
	}
	return out, nil
}

// ---- Suggested parts ----

// PartInput comes with a take (TakeInput.Part): the track it would make,
// with regions that play that take and no other.
type PartInput struct {
	Track DraftTrack `json:"track"`
	Note  string     `json:"note"`
	Ask   *int64     `json:"ask,omitempty"` // the request it answers
}

func (p *PartInput) clean(uid string) error {
	st := DraftStructure{Tracks: []DraftTrack{p.Track}}
	if err := st.checkTracks(); err != nil {
		return err
	}
	p.Track = st.Tracks[0]
	if len(p.Track.Regions) == 0 {
		return userError("the part has nothing on it")
	}
	if refs := st.takeRefs(); len(refs) != 1 || !refs[uid] {
		return userError("a part plays the recording it comes with")
	}
	p.Note = strings.TrimSpace(p.Note)
	if utf8.RuneCountInString(p.Note) > 500 {
		return userError("the note is at most 500 characters")
	}
	return nil
}

type DraftPart struct {
	ID        int64      `json:"id"`
	N         int64      `json:"n"`
	By        *Person    `json:"by"`
	Track     DraftTrack `json:"track"`
	Note      string     `json:"note"`
	Ask       *int64     `json:"ask"`
	Status    string     `json:"status"` // new, added, declined
	Reply     string     `json:"reply"`
	DecidedN  int64      `json:"decided_n"`
	DecidedBy *Person    `json:"decided_by"`
	DecidedAt string     `json:"decided_at,omitempty"`
	CreatedAt string     `json:"created_at"`
	Mine      bool       `json:"mine"`
	Take      *Take      `json:"take"` // nil: deleted since
}

// roomForPart: nobody can fill a song with suggestions.
func (s *Store) roomForPart(user, song int64) error {
	var all, mine int
	if err := s.db.QueryRow("SELECT COUNT(*), COALESCE(SUM(by_id = ?), 0) FROM draft_parts WHERE song_id = ? AND status = 'new'", user, song).Scan(&all, &mine); err != nil {
		return err
	}
	if all >= maxNewParts || mine >= maxMyNewParts {
		return errTooBig{"there are a lot of parts waiting for an answer already: wait for one, or take one of yours back"}
	}
	return nil
}

func addPart(tx *sql.Tx, user, song int64, uid string, p *PartInput) error {
	n, err := bump(tx, song)
	if err != nil {
		return err
	}
	track, _ := json.Marshal(p.Track)
	// The request may be gone by now; the part still arrives.
	_, err = tx.Exec(`INSERT INTO draft_parts (song_id, take_uid, by_id, n, track, note, ask_id, created_at)
		VALUES (?,?,?,?,?,?,(SELECT id FROM draft_comments WHERE id = ? AND song_id = ? AND ask != ''),?)`, song, uid, user, n, string(track), p.Note, p.Ask, song, now())
	if err != nil {
		return err
	}
	_, err = tx.Exec(`DELETE FROM draft_parts WHERE song_id = ? AND status != 'new' AND id NOT IN
		(SELECT id FROM draft_parts WHERE song_id = ? AND status != 'new' ORDER BY id DESC LIMIT ?)`, song, song, maxOldParts)
	return err
}

type partRow struct {
	song, by, ask int64
	uid, status   string
}

func (s *Store) partFor(user, id int64) (p partRow, access string, err error) {
	var by, ask *int64
	err = s.db.QueryRow("SELECT song_id, by_id, ask_id, take_uid, status FROM draft_parts WHERE id = ?", id).Scan(&p.song, &by, &ask, &p.uid, &p.status)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	if err != nil {
		return p, "", err
	}
	if by != nil {
		p.by = *by
	}
	if ask != nil {
		p.ask = *ask
	}
	access, err = s.collabAccess(user, p.song)
	return p, access, err
}

// AnswerPart: the owner or an editor added it to the song (the editor puts
// it on the tracks itself), declined it, or put it back on the list. A
// declined part's recording goes in the trash like any deleted take.
func (s *Store) AnswerPart(user, id int64, status, reply string) (int64, error) {
	p, access, err := s.partFor(user, id)
	if err != nil {
		return 0, err
	}
	if !canEditAccess(access) {
		return 0, ErrForbidden
	}
	if status != "new" && status != "added" && status != "declined" {
		return 0, userError("a part is added, declined, or put back on the list")
	}
	reply = strings.TrimSpace(reply)
	if utf8.RuneCountInString(reply) > 500 {
		return 0, userError("the reply is at most 500 characters")
	}
	return p.song, s.inTx(func(tx *sql.Tx) error {
		n, err := bump(tx, p.song)
		if err != nil {
			return err
		}
		var at any = now()
		var by any = user
		if status == "new" {
			at, by, reply, n = nil, nil, "", 0
		}
		if _, err := tx.Exec("UPDATE draft_parts SET status = ?, reply = ?, decided_n = ?, decided_by = ?, decided_at = ? WHERE id = ?", status, reply, n, by, at, id); err != nil {
			return err
		}
		if status == "declined" {
			var structure string
			if err := tx.QueryRow("SELECT structure FROM song_drafts WHERE song_id = ?", p.song).Scan(&structure); err != nil {
				return err
			}
			// (Unless the song plays it already: an undone "add" that was redone.)
			if st, err := readStoredStructure(structure); err == nil && !st.takeRefs()[p.uid] {
				_, err := tx.Exec("UPDATE draft_takes SET deleted_at = COALESCE(deleted_at, ?) WHERE song_id = ? AND uid = ?", now(), p.song, p.uid)
				return err
			}
			return nil
		}
		if _, err := tx.Exec("UPDATE draft_takes SET deleted_at = NULL WHERE song_id = ? AND uid = ?", p.song, p.uid); err != nil {
			return err
		}
		if status == "added" && p.ask != 0 {
			// The request is met.
			_, err := tx.Exec("UPDATE draft_comments SET resolved_at = ?, resolved_by = ? WHERE id = ? AND resolved_at IS NULL", now(), user, p.ask)
			return err
		}
		return nil
	})
}

// WithdrawPart: whoever recorded it takes it back, recording and all. Once
// it's in the song it stays there.
func (s *Store) WithdrawPart(user, id int64) (int64, error) {
	p, _, err := s.partFor(user, id)
	if err != nil {
		return 0, err
	}
	if p.by != user {
		return 0, ErrForbidden
	}
	if p.status == "added" {
		return 0, userError("it's in the song already")
	}
	used, err := s.takeInUse(p.song, p.uid)
	if err != nil {
		return 0, err
	}
	return p.song, s.inTx(func(tx *sql.Tx) error {
		if _, err := bump(tx, p.song); err != nil {
			return err
		}
		if _, err := tx.Exec("DELETE FROM draft_parts WHERE id = ?", id); err != nil || used {
			return err
		}
		_, err := tx.Exec("DELETE FROM draft_takes WHERE song_id = ? AND uid = ?", p.song, p.uid)
		return err
	})
}

func (s *Store) parts(user, song int64) ([]DraftPart, error) {
	rows, err := s.db.Query("SELECT "+takeCols+" WHERE t.song_id = ? AND t.uid IN (SELECT take_uid FROM draft_parts WHERE song_id = ?)", song, song)
	if err != nil {
		return nil, err
	}
	list, err := scanTakes(rows, user)
	if err != nil {
		return nil, err
	}
	takes := map[string]*Take{}
	for i := range list {
		takes[list[i].UID] = &list[i].Take
	}
	rows, err = s.db.Query(`SELECT id, take_uid, n, by_id, track, note, ask_id, status, reply, decided_n, decided_by, COALESCE(decided_at, ''), created_at
		FROM draft_parts WHERE song_id = ? ORDER BY id DESC`, song)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DraftPart{}
	var by, dec []*int64
	var ids []int64
	for rows.Next() {
		var p DraftPart
		var uid, track string
		var b, d *int64
		if err := rows.Scan(&p.ID, &uid, &p.N, &b, &track, &p.Note, &p.Ask, &p.Status, &p.Reply, &p.DecidedN, &d, &p.DecidedAt, &p.CreatedAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(track), &p.Track); err != nil {
			continue
		}
		p.Take, p.Mine = takes[uid], b != nil && *b == user
		for _, x := range []*int64{b, d} {
			if x != nil {
				ids = append(ids, *x)
			}
		}
		out, by, dec = append(out, p), append(by, b), append(dec, d)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	ps, err := s.persons(ids)
	if err != nil {
		return nil, err
	}
	for i := range out {
		if by[i] != nil {
			if p, ok := ps[*by[i]]; ok {
				out[i].By = &p
			}
		}
		if dec[i] != nil {
			if p, ok := ps[*dec[i]]; ok {
				out[i].DecidedBy = &p
			}
		}
	}
	return out, nil
}

// ---- Who's here ----

// presence remembers who asked about a draft in the last moments (it's
// open on their screen). In memory only.
type presence struct {
	mu   sync.Mutex
	last map[int64]map[int64]time.Time // song → person → when
}

// see notes the user is here and lists the others who are.
func (p *presence) see(song, user int64, t time.Time) []int64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.last == nil {
		p.last = map[int64]map[int64]time.Time{}
	}
	if len(p.last) > 1000 { // drafts nobody has asked about lately
		for id, m := range p.last {
			for u, at := range m {
				if t.Sub(at) > presenceFor {
					delete(m, u)
				}
			}
			if len(m) == 0 {
				delete(p.last, id)
			}
		}
	}
	m := p.last[song]
	if m == nil {
		m = map[int64]time.Time{}
		p.last[song] = m
	}
	m[user] = t
	out := []int64{}
	for u, at := range m {
		if t.Sub(at) > presenceFor {
			delete(m, u)
		} else if u != user {
			out = append(out, u)
		}
	}
	return out
}

func (p *presence) leave(song, user int64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.last[song], user)
}

// DraftLive is the short answer an open editor asks for every few seconds.
type DraftLive struct {
	Rev    int64    `json:"rev"`
	N      int64    `json:"n"`
	Access string   `json:"access"`
	Shared bool     `json:"shared"`
	Here   []Person `json:"here"` // others with it open
}

func (s *Store) DraftLive(user, id int64) (DraftLive, error) {
	d := DraftLive{Here: []Person{}}
	var err error
	if d.Access, err = s.collabAccess(user, id); err != nil {
		return d, err
	}
	if err := s.db.QueryRow(`SELECT rev, collab, EXISTS (SELECT 1 FROM song_shares x WHERE x.song_id = d.song_id)
		OR EXISTS (SELECT 1 FROM song_group_shares gs WHERE gs.song_id = d.song_id) FROM song_drafts d WHERE song_id = ?`, id).Scan(&d.Rev, &d.N, &d.Shared); err != nil {
		return d, err
	}
	others := s.here.see(id, user, clock())
	ps, err := s.persons(others)
	if err != nil {
		return d, err
	}
	for _, u := range others {
		// Someone unshared a moment ago isn't here any more.
		if p, ok := ps[u]; ok {
			if _, err := s.collabAccess(u, id); err == nil {
				d.Here = append(d.Here, p)
			}
		}
	}
	sort.Slice(d.Here, func(i, j int) bool { return d.Here[i].ID < d.Here[j].ID })
	return d, nil
}

// ---- What's new ----

// DraftNews counts what others did since the person last looked.
type DraftNews struct {
	Fresh    bool `json:"fresh,omitempty"`    // shared with them, never opened
	Comments int  `json:"comments,omitempty"` // and replies, and requests
	Parts    int  `json:"parts,omitempty"`    // suggested (for those who can answer)
	Answers  int  `json:"answers,omitempty"`  // to parts of theirs
	Changed  bool `json:"changed,omitempty"`  // the song itself
}

const draftNewsSelect = `SELECT s.id, ` + songAccessCase + `, ds.n IS NULL AND s.owner_id != @u,
	(SELECT COUNT(*) FROM draft_comments c WHERE c.song_id = s.id AND c.n > COALESCE(ds.n, 0) AND c.by_id IS NOT @u AND c.deleted_at IS NULL),
	(SELECT COUNT(*) FROM draft_parts p WHERE p.song_id = s.id AND p.status = 'new' AND p.n > COALESCE(ds.n, 0) AND p.by_id IS NOT @u),
	(SELECT COUNT(*) FROM draft_parts p WHERE p.song_id = s.id AND p.by_id = @u AND p.decided_n > COALESCE(ds.n, 0) AND p.decided_by IS NOT @u),
	ds.rev IS NOT NULL AND d.rev > ds.rev AND d.updated_by IS NOT @u
	FROM songs s JOIN song_drafts d ON d.song_id = s.id LEFT JOIN draft_seen ds ON ds.song_id = s.id AND ds.user_id = @u
	WHERE (s.owner_id = @u OR EXISTS (SELECT 1 FROM song_shares x WHERE x.song_id = s.id AND x.user_id = @u)
		OR EXISTS (SELECT 1 FROM song_group_shares gs JOIN group_members gm ON gm.group_id = gs.group_id WHERE gs.song_id = s.id AND gm.user_id = @u))`

// draftNews: by song, of the drafts that are the user's or shared with
// them; those with nothing new are left out.
func (s *Store) draftNews(user int64, where string, args ...any) (map[int64]DraftNews, error) {
	rows, err := s.db.Query(draftNewsSelect+where, append([]any{sql.Named("u", user)}, args...)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]DraftNews{}
	for rows.Next() {
		var id int64
		var access string
		var n DraftNews
		if err := rows.Scan(&id, &access, &n.Fresh, &n.Comments, &n.Parts, &n.Answers, &n.Changed); err != nil {
			return nil, err
		}
		if !canEditAccess(access) {
			n.Parts = 0
		}
		if n != (DraftNews{}) {
			out[id] = n
		}
	}
	return out, rows.Err()
}

func (s *Store) addDraftNews(user int64, lists ...[]DraftSummary) error {
	news, err := s.draftNews(user, "")
	if err != nil {
		return err
	}
	for _, l := range lists {
		for i := range l {
			if n, ok := news[l[i].ID]; ok {
				l[i].News = &n
			}
		}
	}
	return nil
}

// BandIdea is a draft shared with a band, on the band's page.
type BandIdea struct {
	ID        int64      `json:"id"`
	Title     string     `json:"title"`
	Owner     Person     `json:"owner"`
	UpdatedAt string     `json:"updated_at"`
	News      *DraftNews `json:"news,omitempty"`
}

// BandIdeas: songs being written with a band, those with news first.
func (s *Store) BandIdeas(user, gid int64) ([]BandIdea, error) {
	if _, err := s.groupRole(user, gid); err != nil {
		return nil, err
	}
	rows, err := s.db.Query(`SELECT s.id, s.title, o.id, o.username, o.display_name, d.updated_at
		FROM song_group_shares gs JOIN songs s ON s.id = gs.song_id JOIN song_drafts d ON d.song_id = s.id JOIN users o ON o.id = s.owner_id
		WHERE gs.group_id = ? AND s.draft = 1 ORDER BY d.updated_at DESC LIMIT 100`, gid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []BandIdea{}
	for rows.Next() {
		var b BandIdea
		if err := rows.Scan(&b.ID, &b.Title, &b.Owner.ID, &b.Owner.Username, &b.Owner.DisplayName, &b.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	news, err := s.draftNews(user, " AND s.id IN (SELECT song_id FROM song_group_shares WHERE group_id = @g)", sql.Named("g", gid))
	if err != nil {
		return nil, err
	}
	for i := range out {
		if n, ok := news[out[i].ID]; ok {
			out[i].News = &n
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].News != nil && out[j].News == nil })
	return out, nil
}

// SeenChange: what someone did to the song since the reader last looked.
type SeenChange struct {
	By      []Person `json:"by"`
	Changes []string `json:"changes"`
}

// DraftCollab is everything around a draft.
type DraftCollab struct {
	DraftLive
	Comments []DraftComment `json:"comments"`
	Parts    []DraftPart    `json:"parts"`
	People   []Person       `json:"people"` // who can record a part (for requests)
	SeenN    int64          `json:"seen_n"`
	SeenRev  int64          `json:"seen_rev"`
	SeenAt   string         `json:"seen_at"` // "" = never
	Since    []SeenChange   `json:"since"`   // changes by others since then
}

func (s *Store) DraftCollab(user, id int64) (DraftCollab, error) {
	c := DraftCollab{People: []Person{}, Since: []SeenChange{}}
	var err error
	if c.DraftLive, err = s.DraftLive(user, id); err != nil {
		return c, err
	}
	if c.Comments, err = s.comments(user, id, c.Access); err != nil {
		return c, err
	}
	if c.Parts, err = s.parts(user, id); err != nil {
		return c, err
	}
	if err = s.db.QueryRow("SELECT n, rev, at FROM draft_seen WHERE song_id = ? AND user_id = ?", id, user).Scan(&c.SeenN, &c.SeenRev, &c.SeenAt); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return c, err
	}
	if c.SeenAt != "" && c.SeenRev < c.Rev {
		if c.Since, err = s.changesSince(user, id, c.SeenRev); err != nil {
			return c, err
		}
	}
	rows, err := s.db.Query(`SELECT u.id, u.username, u.display_name FROM users u WHERE u.id != @u AND u.id IN (
			SELECT owner_id FROM songs WHERE id = @id UNION SELECT user_id FROM song_shares WHERE song_id = @id AND permission != 'view'
			UNION SELECT gm.user_id FROM song_group_shares gs JOIN group_members gm ON gm.group_id = gs.group_id WHERE gs.song_id = @id AND gs.permission != 'view')
		ORDER BY u.username COLLATE NOCASE LIMIT 100`, sql.Named("u", user), sql.Named("id", id))
	if err != nil {
		return c, err
	}
	defer rows.Close()
	for rows.Next() {
		var p Person
		if err := rows.Scan(&p.ID, &p.Username, &p.DisplayName); err != nil {
			return c, err
		}
		c.People = append(c.People, p)
	}
	return c, rows.Err()
}

// changesSince: the history's entries since a revision that others had a hand in.
func (s *Store) changesSince(user, id, rev int64) ([]SeenChange, error) {
	out := []SeenChange{}
	rows, err := s.revisionRows(id)
	if err != nil {
		return out, err
	}
	var ids []int64
	for _, r := range rows {
		ids = append(ids, r.authors...)
	}
	ps, err := s.persons(ids)
	if err != nil {
		return out, err
	}
	for i := len(rows) - 1; i >= 0; i-- {
		r := rows[i]
		if r.Rev <= rev || len(r.Changes) == 0 || (len(r.authors) == 1 && r.authors[0] == user) {
			continue
		}
		c := SeenChange{By: []Person{}, Changes: r.Changes}
		for _, a := range r.authors {
			if p, ok := ps[a]; ok {
				c.By = append(c.By, p)
			}
		}
		out = append(out, c)
	}
	return out, nil
}

// MarkDraftSeen: the user has looked, up to here.
func (s *Store) MarkDraftSeen(user, id, n, rev int64) error {
	if _, err := s.collabAccess(user, id); err != nil {
		return err
	}
	_, err := s.db.Exec(`INSERT INTO draft_seen (song_id, user_id, n, rev, at)
		SELECT song_id, ?, MIN(collab, MAX(?, 0)), MIN(rev, MAX(?, 0)), ? FROM song_drafts WHERE song_id = ?
		ON CONFLICT DO UPDATE SET n = MAX(n, excluded.n), rev = MAX(rev, excluded.rev), at = excluded.at`, user, n, rev, now(), id)
	return err
}

// ---- HTTP ----

func (a *API) registerCollab(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/drafts/{id}/live", a.draftLive)
	mux.HandleFunc("DELETE /api/drafts/{id}/live", a.draftLeave)
	mux.HandleFunc("GET /api/drafts/{id}/collab", a.draftCollab)
	mux.HandleFunc("POST /api/drafts/{id}/seen", a.draftSeen)
	mux.HandleFunc("POST /api/drafts/{id}/comments", a.addComment)
	mux.HandleFunc("PATCH /api/draft-comments/{id}", a.patchComment)
	mux.HandleFunc("DELETE /api/draft-comments/{id}", a.deleteComment)
	mux.HandleFunc("PATCH /api/draft-parts/{id}", a.answerPart)
	mux.HandleFunc("DELETE /api/draft-parts/{id}", a.withdrawPart)
	mux.HandleFunc("GET /api/groups/{id}/ideas", a.bandIdeas)
}

func (a *API) sendCollab(w http.ResponseWriter, user, song int64) {
	c, err := a.store.DraftCollab(user, song)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (a *API) draftCollab(w http.ResponseWriter, r *http.Request) {
	if id, ok := pathID(w, r); ok {
		a.sendCollab(w, uid(r), id)
	}
}

func (a *API) draftLive(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	l, err := a.store.DraftLive(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, l)
}

func (a *API) draftLeave(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	a.store.here.leave(id, uid(r))
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) draftSeen(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in struct{ N, Rev int64 }
	if !decode(w, r, &in) {
		return
	}
	if err := a.store.MarkDraftSeen(uid(r), id, in.N, in.Rev); err != nil {
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) addComment(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in CommentInput
	if !decode(w, r, &in) {
		return
	}
	if err := a.store.AddComment(uid(r), id, in); err != nil {
		a.fail(w, err)
		return
	}
	a.sendCollab(w, uid(r), id)
}

func (a *API) patchComment(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in CommentInput
	if !decode(w, r, &in) {
		return
	}
	a.collabChange(w, r, func() (int64, error) { return a.store.PatchComment(uid(r), id, in) })
}

func (a *API) deleteComment(w http.ResponseWriter, r *http.Request) {
	if id, ok := pathID(w, r); ok {
		a.collabChange(w, r, func() (int64, error) { return a.store.DeleteComment(uid(r), id) })
	}
}

func (a *API) answerPart(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in struct {
		Status string `json:"status"`
		Reply  string `json:"reply"`
	}
	if !decode(w, r, &in) {
		return
	}
	a.collabChange(w, r, func() (int64, error) { return a.store.AnswerPart(uid(r), id, in.Status, in.Reply) })
}

func (a *API) withdrawPart(w http.ResponseWriter, r *http.Request) {
	if id, ok := pathID(w, r); ok {
		a.collabChange(w, r, func() (int64, error) { return a.store.WithdrawPart(uid(r), id) })
	}
}

// collabChange does something and answers with how things are now.
func (a *API) collabChange(w http.ResponseWriter, r *http.Request, f func() (int64, error)) {
	song, err := f()
	if err != nil {
		a.fail(w, err)
		return
	}
	a.sendCollab(w, uid(r), song)
}

func (a *API) bandIdeas(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	list, err := a.store.BandIdeas(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}
