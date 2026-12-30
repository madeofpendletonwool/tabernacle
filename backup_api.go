package main

import (
	"errors"
	"net/http"
	"os"
	"strconv"
)

// Admin backup endpoints. Middleware already limits /api/backups to admins;
// each handler checks again so a routing change can't open them up.
func (b *Backups) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/backups", b.adminOnly(b.handleStatus))
	mux.HandleFunc("POST /api/backups", b.adminOnly(b.handleRun))
	mux.HandleFunc("GET /api/backups/{name}", b.adminOnly(b.handleDownload))
	mux.HandleFunc("DELETE /api/backups/{name}", b.adminOnly(b.handleDelete))
	mux.HandleFunc("POST /api/backups/{name}/verify", b.adminOnly(b.handleVerify))
	mux.HandleFunc("POST /api/backups/{name}/restore", b.adminOnly(b.handleRestore))
}

func (b *Backups) adminOnly(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if u := currentUser(r); u == nil || !u.IsAdmin {
			writeErr(w, http.StatusForbidden, "admins only")
			return
		}
		h(w, r)
	}
}

func (b *Backups) handleStatus(w http.ResponseWriter, r *http.Request) {
	st, err := b.Status()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "can't read the backup folder: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (b *Backups) handleRun(w http.ResponseWriter, r *http.Request) {
	info, err := b.Run("manual")
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "backup failed: "+err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, info)
}

// handleDownload streams a backup file (with range support).
func (b *Backups) handleDownload(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	p, err := b.Path(name)
	if err != nil {
		writeErr(w, http.StatusNotFound, "no such backup")
		return
	}
	f, err := os.Open(p)
	if err != nil {
		writeErr(w, http.StatusNotFound, "no such backup")
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Length", strconv.FormatInt(st.Size(), 10))
	http.ServeContent(w, r, "", st.ModTime(), f)
}

func (b *Backups) handleDelete(w http.ResponseWriter, r *http.Request) {
	if err := b.Delete(r.PathValue("name")); err != nil {
		if errors.Is(err, ErrNotFound) {
			writeErr(w, http.StatusNotFound, "no such backup")
			return
		}
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (b *Backups) handleVerify(w http.ResponseWriter, r *http.Request) {
	info, err := b.Verify(r.PathValue("name"))
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			writeErr(w, http.StatusNotFound, "no such backup")
			return
		}
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (b *Backups) handleRestore(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	var p struct {
		Confirm string `json:"confirm"`
	}
	if !decode(w, r, &p) {
		return
	}
	// The client sends the name back, so a stray request can't restore.
	if p.Confirm != name {
		writeErr(w, http.StatusBadRequest, "confirm must repeat the backup's name")
		return
	}
	token := ""
	if c, err := r.Cookie(sessionCookie); err == nil {
		token = c.Value
	}
	res, err := b.Restore(name, token, currentUser(r).Username)
	switch {
	case errors.Is(err, ErrNotFound):
		writeErr(w, http.StatusNotFound, "no such backup")
	case errors.Is(err, ErrBadBackup):
		writeErr(w, http.StatusUnprocessableEntity, "can't restore this backup: "+err.Error())
	case err != nil:
		writeErr(w, http.StatusInternalServerError, err.Error())
	default:
		b.store.LogEvent(currentUser(r), "backup.restored", "restored "+name+" (the database before it is in "+res.SafetyCopy+")")
		writeJSON(w, http.StatusOK, res)
	}
}
