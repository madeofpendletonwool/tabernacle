package main

// Band mode × groups: the leader of a live session can invite whole bands
// (groups). Every member of an invited group who can open the setlist sees a
// "Live now" banner (GET /api/band/live, polled by the app) and joins with one
// tap, no code needed. Joining itself is the ordinary member join: it still
// needs access to the setlist, which a group share gives.

import (
	"database/sql"
	"errors"
	"net/http"
	"slices"
)

const bandMaxGroups = 10

var errBandGroupSetlist = userError("the setlist isn't shared with that band; ask its owner to share it first")

// InviteGroup invites a group to the session. Leader only, and only a group
// the leader is in. If the setlist isn't shared with the group yet and the
// leader owns it, it's shared (view) so members can join; shared says so.
func (h *BandHub) InviteGroup(s *bandSession, user, gid int64) (shared bool, err error) {
	var setlist int64
	if err := h.with(s, func() error {
		if user != s.LeaderUser {
			return errBandNotLeader
		}
		setlist = s.SetlistID
		return nil
	}); err != nil {
		return false, err
	}
	if _, err := h.store.groupRole(user, gid); err != nil {
		return false, errGroupShareJoin
	}
	var n int
	if err := h.store.db.QueryRow("SELECT COUNT(*) FROM setlist_group_shares WHERE setlist_id = ? AND group_id = ?", setlist, gid).Scan(&n); err != nil {
		return false, err
	}
	if n == 0 {
		access, err := h.store.setlistAccess(user, setlist)
		if err != nil {
			return false, err
		}
		if access != AccessOwner {
			return false, errBandGroupSetlist
		}
		if err := h.store.SetGroupShare(kindSetlist, user, setlist, gid, AccessView); err != nil {
			return false, err
		}
		shared = true
	}
	return shared, h.with(s, func() error {
		if user != s.LeaderUser {
			return errBandNotLeader
		}
		if slices.Contains(s.Groups, gid) {
			return nil
		}
		if len(s.Groups) >= bandMaxGroups {
			return userError("that's as many bands as one session can invite")
		}
		s.Groups = append(s.Groups, gid)
		s.dirty = true
		h.broadcastSession(s)
		return nil
	})
}

// UninviteGroup takes a group's invitation back (members already in stay).
func (h *BandHub) UninviteGroup(s *bandSession, user, gid int64) error {
	return h.with(s, func() error {
		if user != s.LeaderUser {
			return errBandNotLeader
		}
		if i := slices.Index(s.Groups, gid); i >= 0 {
			s.Groups = slices.Delete(s.Groups, i, i+1)
			s.dirty = true
			h.broadcastSession(s)
		}
		return nil
	})
}

// LiveInvite is a running session one of the user's bands is invited to.
type LiveInvite struct {
	SessionID   string   `json:"session_id"`
	SetlistID   int64    `json:"setlist_id"`
	SetlistName string   `json:"setlist_name"`
	LeaderName  string   `json:"leader_name"`
	Group       GroupRef `json:"group"`
	Connected   int      `json:"connected"`
}

// Live lists sessions the user's bands are invited to, that the user can
// join (has access to the setlist) and isn't connected to already.
func (h *BandHub) Live(user int64) ([]LiveInvite, error) {
	out := []LiveInvite{}
	mine, err := h.store.groupIDs(user)
	if err != nil || len(mine) == 0 {
		return out, err
	}
	type cand struct {
		inv   LiveInvite
		group int64
	}
	var cands []cand
	h.mu.Lock()
	me := memberIDForUser(user)
	for _, s := range h.sessions {
		if s.LeaderUser == user {
			continue
		}
		if m := s.Members[me]; m != nil && len(m.conns) > 0 {
			continue
		}
		for _, g := range s.Groups {
			if mine[g] {
				cands = append(cands, cand{LiveInvite{SessionID: s.ID, SetlistID: s.SetlistID, SetlistName: s.SetlistName,
					LeaderName: s.LeaderName, Connected: s.connected()}, g})
				break
			}
		}
	}
	h.mu.Unlock()
	for _, c := range cands {
		if _, err := h.store.setlistAccess(user, c.inv.SetlistID); errors.Is(err, ErrNotFound) {
			continue
		} else if err != nil {
			return nil, err
		}
		c.inv.Group.ID = c.group
		err := h.store.db.QueryRow("SELECT name, emoji, color FROM groups WHERE id = ?", c.group).
			Scan(&c.inv.Group.Name, &c.inv.Group.Emoji, &c.inv.Group.Color)
		if errors.Is(err, sql.ErrNoRows) {
			continue // deleted since
		} else if err != nil {
			return nil, err
		}
		out = append(out, c.inv)
	}
	slices.SortFunc(out, func(a, b LiveInvite) int {
		if a.SetlistName < b.SetlistName {
			return -1
		} else if a.SetlistName > b.SetlistName {
			return 1
		}
		return 0
	})
	return out, nil
}

// ---- HTTP ----

func (h *BandHub) hInviteGroup(w http.ResponseWriter, r *http.Request) {
	s, ok := h.sessionFor(w, r)
	if !ok {
		return
	}
	var p struct {
		GroupID int64 `json:"group_id"`
	}
	if !decode(w, r, &p) {
		return
	}
	shared, err := h.InviteGroup(s, uid(r), p.GroupID)
	if err != nil {
		h.fail(w, err)
		return
	}
	var v BandView
	h.with(s, func() error { v = s.view(); return nil })
	writeJSON(w, http.StatusOK, map[string]any{"session": v, "shared": shared})
}

func (h *BandHub) hUninviteGroup(w http.ResponseWriter, r *http.Request) {
	s, ok := h.sessionFor(w, r)
	if !ok {
		return
	}
	gid, ok := pathInt(w, r, "group")
	if !ok {
		return
	}
	if err := h.UninviteGroup(s, uid(r), gid); err != nil {
		h.fail(w, err)
		return
	}
	h.hGet(w, r)
}

func (h *BandHub) hLive(w http.ResponseWriter, r *http.Request) {
	live, err := h.Live(uid(r))
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, live)
}
