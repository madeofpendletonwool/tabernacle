package main

import (
	"database/sql"
	"net/http"
	"strings"
)

// ---- Versions of one song ----
//
// The song page shows every version of a song the viewer can see (chords,
// tab, bass, ukulele, drums), grouped by instrument. Rather than ship the
// whole library to work that out, the client asks for one song's versions.
// They are the songs in its version group (songs.group_key, libgroup.go),
// as the library groups them. A song whose group isn't worked out yet falls
// back to the rule of otherVersions in web/src/lib/artists.ts: the same UG
// song id, or the same versionKey title by the same artist (artist row, or
// artist name).

// SongVersions returns the versions of a song the user can see, the song
// itself included, as list entries (no text). ErrNotFound when the user
// can't see the song.
func (s *Store) SongVersions(user, id int64) ([]Song, error) {
	if _, err := s.FixGroups(); err != nil {
		return nil, err
	}
	song, err := s.GetSong(user, id)
	if err != nil {
		return nil, err
	}
	// The library's groups (libgroup.go): the same versions it counts.
	if song.GroupKey != "" {
		rows, err := s.db.Query(songSelect+songFrom+` WHERE s.group_key = @gk AND `+songVisible+` ORDER BY s.id`,
			sql.Named("u", user), sql.Named("gk", song.GroupKey))
		if err != nil {
			return nil, err
		}
		return scanSongs(rows)
	}
	var ug, aid any
	if song.UGSongID != nil && *song.UGSongID > 0 {
		ug = *song.UGSongID
	}
	if song.ArtistID != nil {
		aid = *song.ArtistID
	}
	artist := strings.TrimSpace(song.Artist)
	// Candidates come through indexes (songs_ug_song, songs_artist_id,
	// songs_artist); access is checked in SQL, the title match in Go.
	rows, err := s.db.Query(songSelect+songFrom+` WHERE (s.id = @id
		OR (@ug IS NOT NULL AND s.ug_song_id = @ug)
		OR (@aid IS NOT NULL AND s.artist_id = @aid)
		OR (@artist != '' AND s.artist = @artist COLLATE NOCASE))
		AND `+songVisible+` ORDER BY s.id`,
		sql.Named("u", user), sql.Named("id", id), sql.Named("ug", ug), sql.Named("aid", aid), sql.Named("artist", artist))
	if err != nil {
		return nil, err
	}
	cands, err := scanSongs(rows)
	if err != nil {
		return nil, err
	}
	title := versionKey(song.Title)
	na := strings.ToLower(artist)
	out := []Song{}
	for _, c := range cands {
		same := c.ID == song.ID ||
			(ug != nil && c.UGSongID != nil && *c.UGSongID == ug.(int64)) ||
			(versionKey(c.Title) == title &&
				((song.ArtistID != nil && c.ArtistID != nil && *c.ArtistID == *song.ArtistID) ||
					(na != "" && strings.ToLower(strings.TrimSpace(c.Artist)) == na)))
		if same {
			out = append(out, c)
		}
	}
	return out, nil
}

func (a *API) songVersions(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	songs, err := a.store.SongVersions(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, songs)
}
