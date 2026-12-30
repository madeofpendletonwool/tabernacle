package main

// Band mode: a live session on a setlist. One person (the leader) drives which
// song is up and where in it; everyone else's device follows, each with their
// own instrument, capo and layout.
//
// Protocol
//
//   - Server → client: one Server-Sent Events stream per device.
//     Events: "hello" {you} once, then "session" (the whole session: leader,
//     members, settings, state) on connect and whenever membership changes,
//     "state" (the leader's position) on every move, and "ended" {reason}
//     before the server closes the stream for good. A "ping" event every
//     heartbeat keeps proxies from cutting an idle stream and lets the client
//     notice a stream that died silently (comments never reach JavaScript).
//   - Client → server: plain JSON POSTs (state, cue, presence, handoff, ...).
//
// Sessions live in memory. Each one's settings and the leader's last position
// are also written to SQLite (debounced) so a server restart doesn't end the
// gig: devices reconnect and get the same state back. Members are in memory
// only and reappear as their devices reconnect.

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Tunables (tests shorten some).
var (
	bandHeartbeat     = 15 * time.Second
	bandSweepEvery    = 30 * time.Second
	bandSaveEvery     = 3 * time.Second  // the leader's position reaches the database this often
	bandLeaderGrace   = 3 * time.Minute  // leader offline this long: hand over to someone connected
	bandMemberTTL     = 10 * time.Minute // offline members drop off the list after this
	bandEmptyTTL      = 15 * time.Minute // nobody connected this long: the session ends
	bandIdleTTL       = 4 * time.Hour    // no move by the leader this long: the session ends
	bandWriteTimeout  = 20 * time.Second
	bandMaxSessions   = 500
	bandMaxMembers    = 60
	bandMaxConns      = 6 // per member (phone + tablet + a stray tab)
	bandSubBuffer     = 64
	bandCodeAlphabet  = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" // no 0/O, 1/I
	bandCodeLen       = 6                                  // 32^6 ≈ 1.07e9, and lookups are rate-limited
	bandGuestKeyRE    = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)
	errBandNotFound   = errors.New("no such band session")
	errBandNotLeader  = errors.New("only the leader can do that")
	errBandFull       = errors.New("this band session is full")
	errBandNoGuests   = errors.New("the leader hasn't allowed guests")
	errBandBadHandoff = errors.New("leadership can only go to a signed-in member who is connected")
)

// BandState is what the leader drives.
type BandState struct {
	Pos       int      `json:"pos"`     // index in the setlist; -1 = not on a song yet
	SongID    int64    `json:"song_id"` // the song at Pos, to catch a reordered setlist
	Page      int      `json:"page"`    // stage mode, paged layout
	Pages     int      `json:"pages"`   // the leader's page count, to map onto other screens
	Scroll    float64  `json:"scroll"`  // 0..1, reading view
	Stage     bool     `json:"stage"`   // the leader is in stage mode
	Transpose int      `json:"transpose"`
	Cue       *BandCue `json:"cue,omitempty"`
	Seq       int64    `json:"seq"`
}

// BandCue is a one-off heads-up from the leader ("count-in", "next song").
type BandCue struct {
	ID   int64   `json:"id"`
	Kind string  `json:"kind"`
	At   int64   `json:"at"`            // unix ms, server time
	BPM  float64 `json:"bpm,omitempty"` // count-in tempo: the leader's song's, else 80
}

// defaultCountInBPM is the count-in tempo for songs without a known BPM.
const defaultCountInBPM = 80

type bandMember struct {
	ID        string
	UserID    int64 // 0 for guests
	Name      string
	Guest     bool
	Following bool
	Pos       int
	SongID    int64
	conns     map[*bandSub]struct{}
	joinedAt  time.Time
	lastSeen  time.Time
}

type bandSub struct {
	ch     chan []byte
	done   chan struct{}
	member *bandMember
	closed bool
}

type bandSession struct {
	ID          string
	Code        string
	SetlistID   int64
	SetlistName string
	LeaderUser  int64
	LeaderName  string
	AllowGuests bool
	State       BandState
	Members     map[string]*bandMember
	Groups      []int64 // bands (groups) invited to join; see InviteGroup
	CreatedAt   time.Time
	Active      time.Time // last move by the leader
	emptySince  time.Time // zero while someone is connected
	leaderGone  time.Time // zero while the leader is connected
	dirty       bool
}

type BandMemberView struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Guest     bool   `json:"guest"`
	Leader    bool   `json:"leader"`
	Connected bool   `json:"connected"`
	Following bool   `json:"following"`
	Pos       int    `json:"pos"`
	SongID    int64  `json:"song_id"`
}

type BandView struct {
	ID          string           `json:"id"`
	Code        string           `json:"code"`
	SetlistID   int64            `json:"setlist_id"`
	SetlistName string           `json:"setlist_name"`
	Leader      string           `json:"leader"`
	LeaderName  string           `json:"leader_name"`
	AllowGuests bool             `json:"allow_guests"`
	State       BandState        `json:"state"`
	Members     []BandMemberView `json:"members"`
	Groups      []int64          `json:"groups"` // invited bands (groups)
}

// BandHub holds every live session.
type BandHub struct {
	store    *Store
	clientIP func(*http.Request) string
	limiter  *loginLimiter

	mu        sync.Mutex
	sessions  map[string]*bandSession
	byCode    map[string]string
	bySetlist map[int64]string
	stop      chan struct{}
	stopOnce  sync.Once
}

func NewBandHub(store *Store, clientIP func(*http.Request) string) *BandHub {
	h := &BandHub{
		store:     store,
		clientIP:  clientIP,
		limiter:   newLoginLimiter(20, 10*time.Minute),
		sessions:  map[string]*bandSession{},
		byCode:    map[string]string{},
		bySetlist: map[int64]string{},
		stop:      make(chan struct{}),
	}
	h.load()
	go h.janitor()
	return h
}

// Close ends every stream (not the sessions: they're saved and resume).
func (h *BandHub) Close() {
	h.stopOnce.Do(func() {
		close(h.stop)
		h.mu.Lock()
		for _, s := range h.sessions {
			for _, m := range s.Members {
				for sub := range m.conns {
					h.closeSub(sub)
				}
			}
		}
		h.mu.Unlock()
		h.persist()
	})
}

func (h *BandHub) janitor() {
	t := time.NewTicker(bandSweepEvery)
	defer t.Stop()
	save := time.NewTicker(bandSaveEvery)
	defer save.Stop()
	for {
		select {
		case <-h.stop:
			return
		case <-t.C:
			h.sweep()
		case <-save.C:
			h.persist()
		}
	}
}

func memberIDForUser(id int64) string { return "u" + strconv.FormatInt(id, 10) }

func memberIDForGuest(key string) string {
	sum := sha256.Sum256([]byte(key))
	return "g" + hex.EncodeToString(sum[:])[:12]
}

func newBandCode() string {
	b := make([]byte, bandCodeLen)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	for i := range b {
		b[i] = bandCodeAlphabet[int(b[i])%len(bandCodeAlphabet)] // 256 % 32 == 0: no bias
	}
	return string(b)
}

// normalizeCode accepts "abc-234", "ABC 234" etc.
func normalizeCode(c string) string {
	c = strings.ToUpper(c)
	var b strings.Builder
	for _, r := range c {
		if strings.ContainsRune(bandCodeAlphabet, r) {
			b.WriteRune(r)
		} else if r != '-' && r != ' ' {
			return ""
		}
	}
	if b.Len() != bandCodeLen {
		return ""
	}
	return b.String()
}

// ---- views & events ----

func (s *bandSession) leaderID() string { return memberIDForUser(s.LeaderUser) }

func (s *bandSession) view() BandView {
	v := BandView{
		ID: s.ID, Code: s.Code, SetlistID: s.SetlistID, SetlistName: s.SetlistName,
		Leader: s.leaderID(), LeaderName: s.LeaderName, AllowGuests: s.AllowGuests, State: s.State,
		Members: []BandMemberView{}, Groups: append([]int64{}, s.Groups...),
	}
	ms := make([]*bandMember, 0, len(s.Members))
	for _, m := range s.Members {
		ms = append(ms, m)
	}
	sort.Slice(ms, func(i, j int) bool {
		// The leader first, then in order of joining.
		if li, lj := ms[i].ID == s.leaderID(), ms[j].ID == s.leaderID(); li != lj {
			return li
		}
		if ms[i].joinedAt.Equal(ms[j].joinedAt) {
			return ms[i].ID < ms[j].ID
		}
		return ms[i].joinedAt.Before(ms[j].joinedAt)
	})
	for _, m := range ms {
		v.Members = append(v.Members, BandMemberView{
			ID: m.ID, Name: m.Name, Guest: m.Guest, Leader: m.ID == s.leaderID(), Connected: len(m.conns) > 0,
			Following: m.Following || m.ID == s.leaderID(), Pos: m.Pos, SongID: m.SongID,
		})
	}
	return v
}

func sseEvent(name string, v any) []byte {
	b, _ := json.Marshal(v)
	return []byte("event: " + name + "\ndata: " + string(b) + "\n\n")
}

// broadcast sends msg to every stream in s. A stream that can't keep up is
// dropped; its device reconnects and gets a fresh snapshot. Caller holds h.mu.
func (h *BandHub) broadcast(s *bandSession, msg []byte) {
	for _, m := range s.Members {
		for sub := range m.conns {
			select {
			case sub.ch <- msg:
			default:
				h.closeSub(sub)
			}
		}
	}
}

func (h *BandHub) broadcastSession(s *bandSession) { h.broadcast(s, sseEvent("session", s.view())) }

func (h *BandHub) closeSub(sub *bandSub) {
	if !sub.closed {
		sub.closed = true
		close(sub.done)
	}
}

// end removes the session and tells everyone. Caller holds h.mu.
func (h *BandHub) end(s *bandSession, reason string) {
	msg := sseEvent("ended", map[string]string{"reason": reason})
	for _, m := range s.Members {
		for sub := range m.conns {
			select {
			case sub.ch <- msg:
			default:
			}
			h.closeSub(sub)
		}
	}
	delete(h.sessions, s.ID)
	delete(h.byCode, s.Code)
	delete(h.bySetlist, s.SetlistID)
	if _, err := h.store.db.Exec("DELETE FROM band_sessions WHERE id = ?", s.ID); err != nil {
		log.Printf("band: delete session: %v", err)
	}
}

// EndAll ends every live session (a restore replaced the data under them).
func (h *BandHub) EndAll(reason string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, s := range h.sessions {
		h.end(s, reason)
	}
}

// kick removes one member, closing their streams with an "ended" event.
func (h *BandHub) kick(s *bandSession, m *bandMember, reason string) {
	msg := sseEvent("ended", map[string]string{"reason": reason})
	for sub := range m.conns {
		select {
		case sub.ch <- msg:
		default:
		}
		h.closeSub(sub)
	}
	delete(s.Members, m.ID)
}

// ---- lifecycle ----

type bandWho struct {
	UserID int64
	Name   string
	Guest  bool
	Key    string // guests
}

func (w bandWho) memberID() string {
	if w.Guest {
		return memberIDForGuest(w.Key)
	}
	return memberIDForUser(w.UserID)
}

func userWho(u *User) bandWho {
	name := u.DisplayName
	if name == "" {
		name = u.Username
	}
	return bandWho{UserID: u.ID, Name: name}
}

// Start begins a session on a setlist the user can open, or returns the one
// already running there.
func (h *BandHub) Start(u *User, setlistID int64) (BandView, bool, error) {
	l, err := h.store.GetSetlist(u.ID, setlistID)
	if err != nil {
		return BandView{}, false, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if id, ok := h.bySetlist[setlistID]; ok {
		return h.sessions[id].view(), false, nil
	}
	if len(h.sessions) >= bandMaxSessions {
		return BandView{}, false, errBandFull
	}
	code := newBandCode()
	for h.byCode[code] != "" {
		code = newBandCode()
	}
	now := clock()
	who := userWho(u)
	s := &bandSession{
		ID: randomToken(16), Code: code, SetlistID: setlistID, SetlistName: l.Name,
		LeaderUser: u.ID, LeaderName: who.Name,
		State:     BandState{Pos: -1, Pages: 1, Seq: 1},
		Members:   map[string]*bandMember{},
		CreatedAt: now, Active: now, emptySince: now, leaderGone: now, dirty: true,
	}
	s.Members[who.memberID()] = &bandMember{ID: who.memberID(), UserID: u.ID, Name: who.Name, Following: true, Pos: -1,
		conns: map[*bandSub]struct{}{}, joinedAt: now, lastSeen: now}
	h.sessions[s.ID] = s
	h.byCode[code] = s.ID
	h.bySetlist[setlistID] = s.ID
	h.saveLocked(s)
	h.store.bumpCounter(counterBandSessions)
	return s.view(), true, nil
}

// LiveStats: sessions running now, and people connected to them.
func (h *BandHub) LiveStats() (sessions, connected int) {
	if h == nil {
		return 0, 0
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, s := range h.sessions {
		for _, m := range s.Members {
			if len(m.conns) > 0 {
				connected++
			}
		}
	}
	return len(h.sessions), connected
}

// session looks up a session a signed-in user may see.
func (h *BandHub) userSession(u *User, id string) (*bandSession, error) {
	h.mu.Lock()
	s := h.sessions[id]
	h.mu.Unlock()
	if s == nil {
		return nil, errBandNotFound
	}
	if _, err := h.store.setlistAccess(u.ID, s.SetlistID); err != nil {
		return nil, errBandNotFound // don't confirm it exists
	}
	return s, nil
}

// guestSession finds the guest-joinable session for a public setlist link.
func (h *BandHub) guestSession(token string) (*bandSession, error) {
	_, setlistID, err := h.store.resolveLink(token)
	if err != nil || setlistID == nil {
		return nil, ErrNotFound
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	s := h.sessions[h.bySetlist[*setlistID]]
	if s == nil {
		return nil, errBandNotFound
	}
	if !s.AllowGuests {
		return nil, errBandNoGuests
	}
	return s, nil
}

// subscribe adds a stream for who, creating their membership if needed.
func (h *BandHub) subscribe(s *bandSession, who bandWho) (*bandSub, []byte, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.sessions[s.ID] != s {
		return nil, nil, errBandNotFound
	}
	if who.Guest && !s.AllowGuests {
		return nil, nil, errBandNoGuests
	}
	now := clock()
	id := who.memberID()
	m := s.Members[id]
	if m == nil {
		if len(s.Members) >= bandMaxMembers {
			return nil, nil, errBandFull
		}
		m = &bandMember{ID: id, UserID: who.UserID, Name: who.Name, Guest: who.Guest, Following: true, Pos: -1,
			conns: map[*bandSub]struct{}{}, joinedAt: now}
		s.Members[id] = m
	}
	if len(m.conns) >= bandMaxConns {
		// Drop the oldest-looking one rather than refuse: a phone that lost
		// its network leaves a stream behind until the write deadline.
		for old := range m.conns {
			h.closeSub(old)
			delete(m.conns, old)
			break
		}
	}
	m.Name = who.Name
	m.lastSeen = now
	sub := &bandSub{ch: make(chan []byte, bandSubBuffer), done: make(chan struct{}), member: m}
	m.conns[sub] = struct{}{}
	s.emptySince = time.Time{}
	if id == s.leaderID() {
		s.leaderGone = time.Time{}
	}
	h.broadcastSession(s)
	// The new stream's own snapshot comes first; drain what broadcast queued for it.
	select {
	case <-sub.ch:
	default:
	}
	hello := sseEvent("hello", map[string]string{"you": id})
	return sub, append(hello, sseEvent("session", s.view())...), nil
}

func (h *BandHub) unsubscribe(s *bandSession, sub *bandSub) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closeSub(sub)
	m := sub.member
	if _, ok := m.conns[sub]; !ok {
		return
	}
	delete(m.conns, sub)
	if h.sessions[s.ID] != s || len(m.conns) > 0 {
		return
	}
	now := clock()
	m.lastSeen = now
	if m.ID == s.leaderID() {
		s.leaderGone = now
	}
	if s.connected() == 0 {
		s.emptySince = now
	}
	h.broadcastSession(s)
}

func (s *bandSession) connected() int {
	n := 0
	for _, m := range s.Members {
		if len(m.conns) > 0 {
			n++
		}
	}
	return n
}

// with runs f on a live session under the lock.
func (h *BandHub) with(s *bandSession, f func() error) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.sessions[s.ID] != s {
		return errBandNotFound
	}
	return f()
}

// statePatch is what the leader posts; omitted fields keep their value.
type statePatch struct {
	Pos       *int     `json:"pos"`
	SongID    *int64   `json:"song_id"`
	Page      *int     `json:"page"`
	Pages     *int     `json:"pages"`
	Scroll    *float64 `json:"scroll"`
	Stage     *bool    `json:"stage"`
	Transpose *int     `json:"transpose"`
}

func (p statePatch) valid() bool {
	in := func(v *int, lo, hi int) bool { return v == nil || (*v >= lo && *v <= hi) }
	return in(p.Pos, -1, 10000) && in(p.Page, 0, 10000) && in(p.Pages, 1, 10000) && in(p.Transpose, -11, 11) &&
		(p.SongID == nil || *p.SongID >= 0) && (p.Scroll == nil || (*p.Scroll >= 0 && *p.Scroll <= 1))
}

func (h *BandHub) SetState(s *bandSession, userID int64, p statePatch) (BandState, error) {
	var out BandState
	err := h.with(s, func() error {
		if userID != s.LeaderUser {
			return errBandNotLeader
		}
		st := &s.State
		if p.Pos != nil {
			if *p.Pos != st.Pos {
				// A new song starts at the top unless the leader says otherwise.
				st.Page, st.Scroll = 0, 0
			}
			st.Pos = *p.Pos
		}
		if p.SongID != nil {
			st.SongID = *p.SongID
		}
		if p.Page != nil {
			st.Page = *p.Page
		}
		if p.Pages != nil {
			st.Pages = *p.Pages
		}
		if p.Scroll != nil {
			st.Scroll = *p.Scroll
		}
		if p.Stage != nil {
			st.Stage = *p.Stage
		}
		if p.Transpose != nil {
			st.Transpose = *p.Transpose
		}
		st.Seq++
		s.Active = clock()
		s.dirty = true
		if m := s.Members[s.leaderID()]; m != nil {
			m.Pos, m.SongID = st.Pos, st.SongID
		}
		out = *st
		h.broadcast(s, sseEvent("state", st))
		return nil
	})
	return out, err
}

func (h *BandHub) Cue(s *bandSession, userID int64, kind string) (BandState, error) {
	var out BandState
	err := h.with(s, func() error {
		if userID != s.LeaderUser {
			return errBandNotLeader
		}
		id := int64(1)
		if s.State.Cue != nil {
			id = s.State.Cue.ID + 1
		}
		cue := &BandCue{ID: id, Kind: kind, At: clock().UnixMilli()}
		if kind == "countin" {
			cue.BPM = defaultCountInBPM
			var bpm sql.NullFloat64
			if s.State.SongID > 0 {
				h.store.db.QueryRow("SELECT bpm FROM songs WHERE id = ?", s.State.SongID).Scan(&bpm)
			}
			if bpm.Valid && validBPM(bpm.Float64) {
				cue.BPM = bpm.Float64
			}
		}
		s.State.Cue = cue
		s.State.Seq++
		s.Active = clock()
		out = s.State
		h.broadcast(s, sseEvent("state", s.State))
		return nil
	})
	return out, err
}

// Presence: a member says whether they follow, and where they are.
func (h *BandHub) Presence(s *bandSession, memberID string, following bool, pos int, songID int64) error {
	return h.with(s, func() error {
		m := s.Members[memberID]
		if m == nil {
			return errBandNotFound
		}
		if m.Following == following && m.Pos == pos && m.SongID == songID {
			return nil
		}
		m.Following, m.Pos, m.SongID = following, pos, songID
		h.broadcastSession(s)
		return nil
	})
}

func (h *BandHub) Handoff(s *bandSession, userID int64, target string) error {
	return h.with(s, func() error {
		if userID != s.LeaderUser {
			return errBandNotLeader
		}
		m := s.Members[target]
		if m == nil || m.Guest || len(m.conns) == 0 {
			return errBandBadHandoff
		}
		h.setLeader(s, m)
		return nil
	})
}

// setLeader makes m the leader. Caller holds h.mu.
func (h *BandHub) setLeader(s *bandSession, m *bandMember) {
	if old := s.Members[s.leaderID()]; old != nil {
		old.Following = true
	}
	s.LeaderUser, s.LeaderName = m.UserID, m.Name
	m.Following = true
	s.leaderGone = time.Time{}
	s.Active = clock()
	s.dirty = true
	h.broadcastSession(s)
}

func (h *BandHub) Settings(s *bandSession, userID int64, allowGuests *bool) error {
	return h.with(s, func() error {
		if userID != s.LeaderUser {
			return errBandNotLeader
		}
		if allowGuests != nil && *allowGuests != s.AllowGuests {
			s.AllowGuests = *allowGuests
			if !s.AllowGuests {
				for _, m := range s.Members {
					if m.Guest {
						h.kick(s, m, "guests_off")
					}
				}
			}
			s.dirty = true
			h.broadcastSession(s)
		}
		return nil
	})
}

func (h *BandHub) Leave(s *bandSession, memberID string) error {
	return h.with(s, func() error {
		m := s.Members[memberID]
		if m == nil {
			return nil
		}
		if memberID == s.leaderID() {
			// The leader leaving hands over if someone can take it, else ends.
			for _, c := range s.sortedMembers() {
				if c != m && !c.Guest && len(c.conns) > 0 {
					h.kick(s, m, "left")
					h.setLeader(s, c)
					return nil
				}
			}
			h.end(s, "ended")
			return nil
		}
		h.kick(s, m, "left")
		h.broadcastSession(s)
		return nil
	})
}

func (h *BandHub) End(s *bandSession, userID int64) error {
	return h.with(s, func() error {
		if userID != s.LeaderUser {
			return errBandNotLeader
		}
		h.end(s, "ended")
		return nil
	})
}

func (s *bandSession) sortedMembers() []*bandMember {
	ms := make([]*bandMember, 0, len(s.Members))
	for _, m := range s.Members {
		ms = append(ms, m)
	}
	sort.Slice(ms, func(i, j int) bool { return ms[i].joinedAt.Before(ms[j].joinedAt) })
	return ms
}

// ---- housekeeping ----

// sweep ends idle sessions, hands over from a vanished leader, drops members
// long gone or who lost access, and saves what changed.
func (h *BandHub) sweep() {
	type check struct {
		s       *bandSession
		users   []int64
		guests  bool
		setlist int64
	}
	var checks []check
	h.mu.Lock()
	now := clock()
	for _, s := range h.sessions {
		if (!s.emptySince.IsZero() && now.Sub(s.emptySince) > bandEmptyTTL) || now.Sub(s.Active) > bandIdleTTL {
			h.end(s, "inactive")
			continue
		}
		changed := false
		for _, m := range s.Members {
			if len(m.conns) == 0 && m.ID != s.leaderID() && now.Sub(m.lastSeen) > bandMemberTTL {
				delete(s.Members, m.ID)
				changed = true
			}
		}
		if !s.leaderGone.IsZero() && now.Sub(s.leaderGone) > bandLeaderGrace {
			for _, c := range s.sortedMembers() {
				if !c.Guest && len(c.conns) > 0 && c.ID != s.leaderID() {
					h.setLeader(s, c)
					changed = false // setLeader broadcast
					break
				}
			}
		}
		if changed {
			h.broadcastSession(s)
		}
		c := check{s: s, setlist: s.SetlistID, users: []int64{s.LeaderUser}}
		for _, m := range s.Members {
			if m.Guest {
				c.guests = true
			} else if m.UserID != s.LeaderUser {
				c.users = append(c.users, m.UserID)
			}
		}
		checks = append(checks, c)
	}
	h.mu.Unlock()

	// Access can change mid-session (unshared, setlist deleted, link revoked).
	for _, c := range checks {
		lost := map[int64]bool{}
		for _, u := range c.users {
			if _, err := h.store.setlistAccess(u, c.setlist); errors.Is(err, ErrNotFound) {
				lost[u] = true
			}
		}
		noLink := false
		if c.guests {
			var n int
			h.store.db.QueryRow("SELECT COUNT(*) FROM share_links WHERE setlist_id = ?", c.setlist).Scan(&n)
			noLink = n == 0
		}
		var exists int
		h.store.db.QueryRow("SELECT COUNT(*) FROM setlists WHERE id = ?", c.setlist).Scan(&exists)
		if len(lost) == 0 && !noLink && exists == 1 {
			continue
		}
		h.with(c.s, func() error {
			if exists == 0 {
				h.end(c.s, "deleted")
				return nil
			}
			if lost[c.s.LeaderUser] {
				var next *bandMember
				for _, m := range c.s.sortedMembers() {
					if !m.Guest && !lost[m.UserID] && len(m.conns) > 0 {
						next = m
						break
					}
				}
				if next == nil {
					h.end(c.s, "access")
					return nil
				}
				if old := c.s.Members[c.s.leaderID()]; old != nil {
					h.kick(c.s, old, "access")
				}
				h.setLeader(c.s, next)
			}
			for _, m := range c.s.Members {
				if (!m.Guest && lost[m.UserID]) || (m.Guest && noLink) {
					h.kick(c.s, m, "access")
				}
			}
			h.broadcastSession(c.s)
			return nil
		})
	}
	h.persist()
}

// ---- persistence ----

type bandRow struct {
	id, code, setlistName, leaderName, state, groups string
	setlist, leader                                  int64
	guests                                           bool
	created, active                                  time.Time
}

func (s *bandSession) row() bandRow {
	st, _ := json.Marshal(s.State)
	gs, _ := json.Marshal(append([]int64{}, s.Groups...))
	return bandRow{id: s.ID, code: s.Code, setlistName: s.SetlistName, leaderName: s.LeaderName, state: string(st), groups: string(gs),
		setlist: s.SetlistID, leader: s.LeaderUser, guests: s.AllowGuests, created: s.CreatedAt, active: s.Active}
}

func (h *BandHub) writeRow(r bandRow) {
	_, err := h.store.db.Exec(`INSERT INTO band_sessions (id, code, setlist_id, leader_id, allow_guests, state, created_at, active_at, groups)
		VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET leader_id = excluded.leader_id,
		allow_guests = excluded.allow_guests, state = excluded.state, active_at = excluded.active_at, groups = excluded.groups`,
		r.id, r.code, r.setlist, r.leader, r.guests, r.state, r.created.UTC().Format(time.RFC3339), r.active.UTC().Format(time.RFC3339), r.groups)
	if err != nil {
		log.Printf("band: save session: %v", err)
	}
}

// saveLocked writes a new session at once (start), so a crash right after
// doesn't lose it. Caller holds h.mu; SQLite is quick for one row.
func (h *BandHub) saveLocked(s *bandSession) {
	s.dirty = false
	h.writeRow(s.row())
}

// persist writes every changed session. Page turns and scrolling are
// frequent, so this is batched: at most one write per session per bandSaveEvery.
func (h *BandHub) persist() {
	var rows []bandRow
	h.mu.Lock()
	for _, s := range h.sessions {
		if s.dirty {
			s.dirty = false
			rows = append(rows, s.row())
		}
	}
	h.mu.Unlock()
	for _, r := range rows {
		h.writeRow(r)
	}
}

func (h *BandHub) load() {
	rows, err := h.store.db.Query(`SELECT b.id, b.code, b.setlist_id, b.leader_id, b.allow_guests, b.state, b.created_at, b.active_at,
		b.groups, l.name, u.display_name, u.username
		FROM band_sessions b JOIN setlists l ON l.id = b.setlist_id JOIN users u ON u.id = b.leader_id`)
	if err != nil {
		log.Printf("band: load sessions: %v", err)
		return
	}
	defer rows.Close()
	now := clock()
	var stale []string
	for rows.Next() {
		var s bandSession
		var st, created, active, groups, display, username string
		if err := rows.Scan(&s.ID, &s.Code, &s.SetlistID, &s.LeaderUser, &s.AllowGuests, &st, &created, &active,
			&groups, &s.SetlistName, &display, &username); err != nil {
			log.Printf("band: load sessions: %v", err)
			return
		}
		s.CreatedAt, _ = time.Parse(time.RFC3339, created)
		s.Active, _ = time.Parse(time.RFC3339, active)
		if now.Sub(s.Active) > bandIdleTTL || h.bySetlist[s.SetlistID] != "" {
			stale = append(stale, s.ID)
			continue
		}
		json.Unmarshal([]byte(st), &s.State)
		json.Unmarshal([]byte(groups), &s.Groups)
		s.LeaderName = display
		if s.LeaderName == "" {
			s.LeaderName = username
		}
		s.Members = map[string]*bandMember{}
		s.emptySince, s.leaderGone = now, now
		h.sessions[s.ID] = &s
		h.byCode[s.Code] = s.ID
		h.bySetlist[s.SetlistID] = s.ID
	}
	rows.Close()
	for _, id := range stale {
		h.store.db.Exec("DELETE FROM band_sessions WHERE id = ?", id)
	}
	if n := len(h.sessions); n > 0 {
		log.Printf("band: resumed %d live session(s)", n)
	}
}

// ---- HTTP ----

func (h *BandHub) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/band/sessions", h.hStart)
	mux.HandleFunc("GET /api/band/setlists/{id}", h.hForSetlist)
	mux.HandleFunc("GET /api/band/code/{code}", h.hCode)
	mux.HandleFunc("GET /api/band/sessions/{sid}", h.hGet)
	mux.HandleFunc("GET /api/band/sessions/{sid}/events", h.hEvents)
	mux.HandleFunc("POST /api/band/sessions/{sid}/state", h.hState)
	mux.HandleFunc("POST /api/band/sessions/{sid}/cue", h.hCue)
	mux.HandleFunc("POST /api/band/sessions/{sid}/me", h.hMe)
	mux.HandleFunc("POST /api/band/sessions/{sid}/leader", h.hLeader)
	mux.HandleFunc("PATCH /api/band/sessions/{sid}", h.hSettings)
	mux.HandleFunc("POST /api/band/sessions/{sid}/leave", h.hLeave)
	mux.HandleFunc("DELETE /api/band/sessions/{sid}", h.hEnd)
	mux.HandleFunc("POST /api/band/sessions/{sid}/groups", h.hInviteGroup)
	mux.HandleFunc("DELETE /api/band/sessions/{sid}/groups/{group}", h.hUninviteGroup)
	mux.HandleFunc("GET /api/band/live", h.hLive)

	// Guests: through the setlist's public link, no account.
	mux.HandleFunc("GET /api/public/{token}/band", h.hGuestInfo)
	mux.HandleFunc("GET /api/public/{token}/band/events", h.hGuestEvents)
	mux.HandleFunc("POST /api/public/{token}/band/me", h.hGuestMe)
	mux.HandleFunc("POST /api/public/{token}/band/leave", h.hGuestLeave)
}

func (h *BandHub) fail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errBandNotFound), errors.Is(err, ErrNotFound):
		writeErr(w, http.StatusNotFound, errBandNotFound.Error())
	case errors.Is(err, errBandNotLeader), errors.Is(err, errBandNoGuests):
		writeErr(w, http.StatusForbidden, err.Error())
	case errors.Is(err, errBandBadHandoff):
		writeErr(w, http.StatusBadRequest, err.Error())
	case errors.As(err, new(userError)):
		writeErr(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, ErrForbidden):
		writeErr(w, http.StatusForbidden, err.Error())
	case errors.Is(err, errBandFull):
		writeErr(w, http.StatusServiceUnavailable, err.Error())
	default:
		log.Printf("band: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
	}
}

func (h *BandHub) hStart(w http.ResponseWriter, r *http.Request) {
	var p struct {
		SetlistID int64 `json:"setlist_id"`
	}
	if !decode(w, r, &p) {
		return
	}
	v, created, err := h.Start(currentUser(r), p.SetlistID)
	if err != nil {
		h.fail(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, v)
}

// hForSetlist: is there a live session on this setlist? (The "Live" banner.)
func (h *BandHub) hForSetlist(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if _, err := h.store.setlistAccess(uid(r), id); err != nil {
		h.fail(w, err)
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	var out struct {
		Session *BandView `json:"session"`
	}
	if s := h.sessions[h.bySetlist[id]]; s != nil {
		v := s.view()
		out.Session = &v
	}
	writeJSON(w, http.StatusOK, out)
}

// hCode resolves a join code. Signed-in people with access join as members;
// anyone else only as a guest, through the public link, if the leader allows.
// Misses count against the caller's IP.
func (h *BandHub) hCode(w http.ResponseWriter, r *http.Request) {
	ip := h.clientIP(r)
	if h.limiter.blocked(ip) {
		writeErr(w, http.StatusTooManyRequests, "too many wrong codes; try again in a few minutes")
		return
	}
	code := normalizeCode(r.PathValue("code"))
	h.mu.Lock()
	s := h.sessions[h.byCode[code]]
	var setlist int64
	var guests bool
	if s != nil {
		setlist, guests = s.SetlistID, s.AllowGuests
	}
	h.mu.Unlock()
	if s == nil {
		h.limiter.fail(ip)
		writeErr(w, http.StatusNotFound, "no live session with that code")
		return
	}
	if u := currentUser(r); u != nil {
		if _, err := h.store.setlistAccess(u.ID, setlist); err == nil {
			writeJSON(w, http.StatusOK, map[string]any{"as": "member", "session_id": s.ID, "setlist_id": setlist})
			return
		}
	}
	if guests {
		var token string
		if err := h.store.db.QueryRow("SELECT token FROM share_links WHERE setlist_id = ?", setlist).Scan(&token); err == nil {
			writeJSON(w, http.StatusOK, map[string]any{"as": "guest", "token": token})
			return
		}
	}
	if currentUser(r) == nil {
		writeErr(w, http.StatusUnauthorized, "sign in to join this session")
		return
	}
	writeErr(w, http.StatusForbidden, "This setlist isn't shared with you. Ask its owner to share it.")
}

func (h *BandHub) sessionFor(w http.ResponseWriter, r *http.Request) (*bandSession, bool) {
	s, err := h.userSession(currentUser(r), r.PathValue("sid"))
	if err != nil {
		h.fail(w, err)
		return nil, false
	}
	return s, true
}

func (h *BandHub) hGet(w http.ResponseWriter, r *http.Request) {
	s, ok := h.sessionFor(w, r)
	if !ok {
		return
	}
	var v BandView
	if err := h.with(s, func() error { v = s.view(); return nil }); err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

func (h *BandHub) hEvents(w http.ResponseWriter, r *http.Request) {
	s, ok := h.sessionFor(w, r)
	if !ok {
		return
	}
	h.stream(w, r, s, userWho(currentUser(r)))
}

// stream serves one SSE connection until the client goes, the session ends,
// or the connection stops taking writes.
func (h *BandHub) stream(w http.ResponseWriter, r *http.Request, s *bandSession, who bandWho) {
	sub, first, err := h.subscribe(s, who)
	if err != nil {
		h.fail(w, err)
		return
	}
	defer h.unsubscribe(s, sub)

	rc := http.NewResponseController(w)
	hd := w.Header()
	hd.Set("Content-Type", "text/event-stream; charset=utf-8")
	hd.Set("Cache-Control", "no-store, no-transform")
	hd.Set("X-Accel-Buffering", "no") // nginx: don't buffer the stream
	hd.Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)

	write := func(b []byte) bool {
		rc.SetWriteDeadline(time.Now().Add(bandWriteTimeout))
		if _, err := w.Write(b); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	// retry: how long the browser's own EventSource waits; the app does its
	// own backoff on top. The padding pushes past proxies that buffer the
	// first couple of KB.
	if !write(append([]byte("retry: 3000\n:"+strings.Repeat(" ", 2048)+"\n\n"), first...)) {
		return
	}
	ping := time.NewTicker(bandHeartbeat)
	defer ping.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-h.stop:
			return
		case <-sub.done:
			// Deliver whatever was queued (e.g. "ended"), then hang up.
			for {
				select {
				case msg := <-sub.ch:
					if !write(msg) {
						return
					}
				default:
					return
				}
			}
		case msg := <-sub.ch:
			if !write(msg) {
				return
			}
		case <-ping.C:
			if !write([]byte("event: ping\ndata: {}\n\n")) {
				return
			}
		}
	}
}

func (h *BandHub) hState(w http.ResponseWriter, r *http.Request) {
	s, ok := h.sessionFor(w, r)
	if !ok {
		return
	}
	var p statePatch
	if !decode(w, r, &p) {
		return
	}
	if !p.valid() {
		writeErr(w, http.StatusBadRequest, "state out of range")
		return
	}
	st, err := h.SetState(s, uid(r), p)
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (h *BandHub) hCue(w http.ResponseWriter, r *http.Request) {
	s, ok := h.sessionFor(w, r)
	if !ok {
		return
	}
	var p struct {
		Kind string `json:"kind"`
	}
	if !decode(w, r, &p) {
		return
	}
	if p.Kind != "countin" && p.Kind != "next" {
		writeErr(w, http.StatusBadRequest, "kind must be countin or next")
		return
	}
	st, err := h.Cue(s, uid(r), p.Kind)
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

type presencePayload struct {
	Key       string `json:"key"` // guests
	Following bool   `json:"following"`
	Pos       int    `json:"pos"`
	SongID    int64  `json:"song_id"`
}

func (h *BandHub) hMe(w http.ResponseWriter, r *http.Request) {
	s, ok := h.sessionFor(w, r)
	if !ok {
		return
	}
	var p presencePayload
	if !decode(w, r, &p) {
		return
	}
	if err := h.Presence(s, memberIDForUser(uid(r)), p.Following, clampPos(p.Pos), p.SongID); err != nil {
		h.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func clampPos(p int) int {
	if p < -1 || p > 10000 {
		return -1
	}
	return p
}

func (h *BandHub) hLeader(w http.ResponseWriter, r *http.Request) {
	s, ok := h.sessionFor(w, r)
	if !ok {
		return
	}
	var p struct {
		Member string `json:"member"`
	}
	if !decode(w, r, &p) {
		return
	}
	if err := h.Handoff(s, uid(r), p.Member); err != nil {
		h.fail(w, err)
		return
	}
	h.hGet(w, r)
}

func (h *BandHub) hSettings(w http.ResponseWriter, r *http.Request) {
	s, ok := h.sessionFor(w, r)
	if !ok {
		return
	}
	var p struct {
		AllowGuests *bool `json:"allow_guests"`
	}
	if !decode(w, r, &p) {
		return
	}
	if err := h.with(s, func() error {
		if uid(r) != s.LeaderUser {
			return errBandNotLeader
		}
		return nil
	}); err != nil {
		h.fail(w, err)
		return
	}
	if p.AllowGuests != nil && *p.AllowGuests {
		var n int
		h.store.db.QueryRow("SELECT COUNT(*) FROM share_links WHERE setlist_id = ?", s.SetlistID).Scan(&n)
		if n == 0 {
			writeErr(w, http.StatusConflict, "guests join through the setlist's public link; the owner has to create one first")
			return
		}
	}
	if err := h.Settings(s, uid(r), p.AllowGuests); err != nil {
		h.fail(w, err)
		return
	}
	h.hGet(w, r)
}

func (h *BandHub) hLeave(w http.ResponseWriter, r *http.Request) {
	s, ok := h.sessionFor(w, r)
	if !ok {
		return
	}
	if err := h.Leave(s, memberIDForUser(uid(r))); err != nil {
		h.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *BandHub) hEnd(w http.ResponseWriter, r *http.Request) {
	s, ok := h.sessionFor(w, r)
	if !ok {
		return
	}
	if err := h.End(s, uid(r)); err != nil {
		h.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---- guests ----

func (h *BandHub) hGuestInfo(w http.ResponseWriter, r *http.Request) {
	var out struct {
		Session *BandView `json:"session"`
	}
	s, err := h.guestSession(r.PathValue("token"))
	if err == nil {
		h.with(s, func() error {
			v := s.view()
			v.SetlistID = 0
			out.Session = &v
			return nil
		})
	} else if errors.Is(err, ErrNotFound) {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func guestKey(w http.ResponseWriter, key string) bool {
	if !bandGuestKeyRE.MatchString(key) {
		writeErr(w, http.StatusBadRequest, "bad guest key")
		return false
	}
	return true
}

func (h *BandHub) hGuestEvents(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if !guestKey(w, q.Get("key")) {
		return
	}
	s, err := h.guestSession(r.PathValue("token"))
	if err != nil {
		h.fail(w, err)
		return
	}
	name := strings.TrimSpace(q.Get("name"))
	if name == "" {
		name = "Guest"
	}
	if len([]rune(name)) > 32 {
		name = string([]rune(name)[:32])
	}
	h.stream(w, r, s, bandWho{Guest: true, Key: q.Get("key"), Name: name + " (guest)"})
}

func (h *BandHub) hGuestMe(w http.ResponseWriter, r *http.Request) {
	var p presencePayload
	if !decode(w, r, &p) || !guestKey(w, p.Key) {
		return
	}
	s, err := h.guestSession(r.PathValue("token"))
	if err != nil {
		h.fail(w, err)
		return
	}
	if err := h.Presence(s, memberIDForGuest(p.Key), p.Following, clampPos(p.Pos), p.SongID); err != nil {
		h.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *BandHub) hGuestLeave(w http.ResponseWriter, r *http.Request) {
	var p presencePayload
	if !decode(w, r, &p) || !guestKey(w, p.Key) {
		return
	}
	s, err := h.guestSession(r.PathValue("token"))
	if err != nil {
		h.fail(w, err)
		return
	}
	if err := h.Leave(s, memberIDForGuest(p.Key)); err != nil {
		h.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
