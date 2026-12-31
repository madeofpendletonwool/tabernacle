package main

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
)

// migrations[i] takes the database from user_version i to i+1. Never edit a
// migration that has shipped; append a new one.
var migrations = []string{
	// 1: the original single-user schema. Uses IF NOT EXISTS because databases
	// created before versioning already have these tables at user_version 0.
	`
CREATE TABLE IF NOT EXISTS songs (
	id             INTEGER PRIMARY KEY,
	ug_id          INTEGER UNIQUE,
	title          TEXT NOT NULL,
	artist         TEXT NOT NULL DEFAULT '',
	type           TEXT NOT NULL DEFAULT '',
	song_key       TEXT NOT NULL DEFAULT '',
	capo           INTEGER NOT NULL DEFAULT 0,
	tuning         TEXT NOT NULL DEFAULT '',
	tuning_name    TEXT NOT NULL DEFAULT '',
	difficulty     TEXT NOT NULL DEFAULT '',
	rating         REAL,
	votes          INTEGER,
	content        TEXT NOT NULL,
	format         TEXT NOT NULL DEFAULT 'ug',
	source_url     TEXT NOT NULL DEFAULT '',
	favorite       INTEGER NOT NULL DEFAULT 0,
	transpose      INTEGER NOT NULL DEFAULT 0,
	scroll_speed   INTEGER NOT NULL DEFAULT 0,
	notes          TEXT NOT NULL DEFAULT '',
	created_at     TEXT NOT NULL,
	updated_at     TEXT NOT NULL,
	last_opened_at TEXT
);
CREATE INDEX IF NOT EXISTS songs_artist ON songs(artist COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS songs_source ON songs(source_url);
CREATE TABLE IF NOT EXISTS setlists (
	id         INTEGER PRIMARY KEY,
	name       TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS setlist_songs (
	setlist_id INTEGER NOT NULL REFERENCES setlists(id) ON DELETE CASCADE,
	song_id    INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	position   INTEGER NOT NULL,
	PRIMARY KEY (setlist_id, position)
);`,

	// 2: accounts. Songs and setlists gain an owner; rows that existed before
	// accounts keep owner_id NULL until the first account is created, which
	// claims them (see Store.CreateUser). The app never creates a NULL-owner
	// row and every query filters by owner, so unclaimed rows are invisible.
	`
CREATE TABLE users (
	id            INTEGER PRIMARY KEY,
	username      TEXT NOT NULL COLLATE NOCASE UNIQUE,
	display_name  TEXT NOT NULL DEFAULT '',
	password_hash TEXT,
	is_admin      INTEGER NOT NULL DEFAULT 0,
	oidc_issuer   TEXT,
	oidc_subject  TEXT,
	created_at    TEXT NOT NULL,
	UNIQUE (oidc_issuer, oidc_subject)
);

CREATE TABLE sessions (
	token_hash   TEXT PRIMARY KEY,
	user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	created_at   TEXT NOT NULL,
	expires_at   TEXT NOT NULL,
	last_seen_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE songs_new (
	id             INTEGER PRIMARY KEY,
	owner_id       INTEGER REFERENCES users(id) ON DELETE CASCADE,
	ug_id          INTEGER,
	title          TEXT NOT NULL,
	artist         TEXT NOT NULL DEFAULT '',
	type           TEXT NOT NULL DEFAULT '',
	song_key       TEXT NOT NULL DEFAULT '',
	capo           INTEGER NOT NULL DEFAULT 0,
	tuning         TEXT NOT NULL DEFAULT '',
	tuning_name    TEXT NOT NULL DEFAULT '',
	difficulty     TEXT NOT NULL DEFAULT '',
	rating         REAL,
	votes          INTEGER,
	content        TEXT NOT NULL,
	format         TEXT NOT NULL DEFAULT 'ug',
	source_url     TEXT NOT NULL DEFAULT '',
	favorite       INTEGER NOT NULL DEFAULT 0,
	transpose      INTEGER NOT NULL DEFAULT 0,
	scroll_speed   INTEGER NOT NULL DEFAULT 0,
	notes          TEXT NOT NULL DEFAULT '',
	created_at     TEXT NOT NULL,
	updated_at     TEXT NOT NULL,
	last_opened_at TEXT,
	UNIQUE (owner_id, ug_id)
);
INSERT INTO songs_new (id, owner_id, ug_id, title, artist, type, song_key, capo, tuning, tuning_name,
	difficulty, rating, votes, content, format, source_url, favorite, transpose, scroll_speed, notes,
	created_at, updated_at, last_opened_at)
SELECT id, NULL, ug_id, title, artist, type, song_key, capo, tuning, tuning_name,
	difficulty, rating, votes, content, format, source_url, favorite, transpose, scroll_speed, notes,
	created_at, updated_at, last_opened_at FROM songs;
DROP TABLE songs;
ALTER TABLE songs_new RENAME TO songs;
CREATE INDEX songs_owner ON songs(owner_id);
CREATE INDEX songs_artist ON songs(artist COLLATE NOCASE);
CREATE INDEX songs_source ON songs(owner_id, source_url);

CREATE TABLE setlists_new (
	id         INTEGER PRIMARY KEY,
	owner_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,
	name       TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
INSERT INTO setlists_new (id, owner_id, name, created_at, updated_at)
SELECT id, NULL, name, created_at, updated_at FROM setlists;
DROP TABLE setlists;
ALTER TABLE setlists_new RENAME TO setlists;
CREATE INDEX setlists_owner ON setlists(owner_id);`,

	// 3: sharing. Each person's own settings for a song move to
	// user_song_prefs, so friends sharing a song keep separate transpose,
	// capo, favorite and notes. The old columns on songs stay (SQLite can't
	// drop them cheaply) but are no longer read or written, except that the
	// first account still claims pre-accounts rows' settings from them (see
	// Store.CreateUser).
	`
CREATE TABLE user_song_prefs (
	user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	song_id        INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	favorite       INTEGER NOT NULL DEFAULT 0,
	transpose      INTEGER NOT NULL DEFAULT 0,
	scroll_speed   INTEGER NOT NULL DEFAULT 0,
	capo           INTEGER,
	notes          TEXT NOT NULL DEFAULT '',
	last_opened_at TEXT,
	PRIMARY KEY (user_id, song_id)
);
CREATE INDEX user_song_prefs_song ON user_song_prefs(song_id);
INSERT INTO user_song_prefs (user_id, song_id, favorite, transpose, scroll_speed, notes, last_opened_at)
SELECT owner_id, id, favorite, transpose, scroll_speed, notes, last_opened_at
FROM songs WHERE owner_id IS NOT NULL;

CREATE TABLE song_shares (
	song_id    INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	permission TEXT NOT NULL CHECK (permission IN ('view', 'edit')),
	created_at TEXT NOT NULL,
	PRIMARY KEY (song_id, user_id)
);
CREATE INDEX song_shares_user ON song_shares(user_id);

CREATE TABLE setlist_shares (
	setlist_id INTEGER NOT NULL REFERENCES setlists(id) ON DELETE CASCADE,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	permission TEXT NOT NULL CHECK (permission IN ('view', 'edit')),
	created_at TEXT NOT NULL,
	PRIMARY KEY (setlist_id, user_id)
);
CREATE INDEX setlist_shares_user ON setlist_shares(user_id);
CREATE INDEX setlist_songs_song ON setlist_songs(song_id);

-- Public read-only links. One per song or setlist; deleting the row revokes it.
CREATE TABLE share_links (
	token      TEXT PRIMARY KEY,
	song_id    INTEGER UNIQUE REFERENCES songs(id) ON DELETE CASCADE,
	setlist_id INTEGER UNIQUE REFERENCES setlists(id) ON DELETE CASCADE,
	created_at TEXT NOT NULL,
	CHECK ((song_id IS NULL) != (setlist_id IS NULL))
);`,

	// 4: which instrument's chord diagrams each person sees for a song
	// (guitar, ukulele, piano). NULL means their default.
	`ALTER TABLE user_song_prefs ADD COLUMN instrument TEXT;`,

	// 5: live band sessions. Members live in memory; this keeps a session
	// (and where the leader was) across a server restart.
	`CREATE TABLE band_sessions (
	id           TEXT PRIMARY KEY,
	code         TEXT NOT NULL UNIQUE,
	setlist_id   INTEGER NOT NULL REFERENCES setlists(id) ON DELETE CASCADE,
	leader_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	allow_guests INTEGER NOT NULL DEFAULT 0,
	state        TEXT NOT NULL DEFAULT '{}',
	created_at   TEXT NOT NULL,
	active_at    TEXT NOT NULL
);`,

	// 6: artists. Public metadata, shared by everyone (not per user): what UG
	// says about an artist, plus what MusicBrainz and Wikipedia add later.
	// Artists imported from UG are keyed by their UG id; any other artist name
	// in someone's library gets a name-only row (ug_artist_id NULL, unique by
	// name), so every song with an artist links to one. Existing songs are
	// linked here the same way.
	`
CREATE TABLE artists (
	id             INTEGER PRIMARY KEY,
	ug_artist_id   INTEGER UNIQUE,
	name           TEXT NOT NULL,
	slug           TEXT NOT NULL DEFAULT '',
	ug_url         TEXT NOT NULL DEFAULT '',
	ug_image_url   TEXT NOT NULL DEFAULT '',
	image_path     TEXT NOT NULL DEFAULT '',
	image_source   TEXT NOT NULL DEFAULT '',
	image_from     TEXT NOT NULL DEFAULT '',
	links          TEXT NOT NULL DEFAULT '[]',
	discogs_id     INTEGER,
	country        TEXT NOT NULL DEFAULT '',
	followers      INTEGER,
	musicbrainz_id TEXT NOT NULL DEFAULT '',
	wikipedia_url  TEXT NOT NULL DEFAULT '',
	bio            TEXT NOT NULL DEFAULT '',
	genres         TEXT NOT NULL DEFAULT '[]',
	kind           TEXT NOT NULL DEFAULT '',
	area           TEXT NOT NULL DEFAULT '',
	life_begin     TEXT NOT NULL DEFAULT '',
	life_end       TEXT NOT NULL DEFAULT '',
	enriched_at    TEXT,
	enrich_next_at TEXT,
	enrich_tries   INTEGER NOT NULL DEFAULT 0,
	enrich_error   TEXT NOT NULL DEFAULT '',
	created_at     TEXT NOT NULL,
	updated_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX artists_name_only ON artists(name COLLATE NOCASE) WHERE ug_artist_id IS NULL;
CREATE INDEX artists_name ON artists(name COLLATE NOCASE);

ALTER TABLE songs ADD COLUMN artist_id INTEGER REFERENCES artists(id) ON DELETE SET NULL;
ALTER TABLE songs ADD COLUMN ug_song_id INTEGER;
ALTER TABLE songs ADD COLUMN version INTEGER;
CREATE INDEX songs_artist_id ON songs(artist_id);
CREATE INDEX songs_ug_song ON songs(ug_song_id);

INSERT INTO artists (name, created_at, updated_at)
SELECT MIN(TRIM(artist)), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
FROM songs WHERE TRIM(artist) != '' GROUP BY TRIM(artist) COLLATE NOCASE;
UPDATE songs SET artist_id = (SELECT a.id FROM artists a WHERE a.ug_artist_id IS NULL AND a.name = TRIM(songs.artist) COLLATE NOCASE)
WHERE TRIM(artist) != '';

-- UG tabs a batch import planned but didn't bring in (failed, cancelled, or
-- the window closed), so the artist page can offer them for a manual import.
-- A row goes away when that tab is imported.
CREATE TABLE import_failures (
	owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	ug_id      INTEGER NOT NULL,
	artist_id  INTEGER REFERENCES artists(id) ON DELETE CASCADE,
	batch_id   TEXT NOT NULL DEFAULT '',
	url        TEXT NOT NULL DEFAULT '',
	song       TEXT NOT NULL DEFAULT '',
	type       TEXT NOT NULL DEFAULT '',
	error      TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	PRIMARY KEY (owner_id, ug_id)
);
CREATE INDEX import_failures_artist ON import_failures(artist_id);`,

	// 7: tempo. A song's BPM, time signature and length, where the BPM came
	// from (ug, getsongbpm, deezer, manual, tap), and when the background
	// lookup last checked it (tempo_next_at/tries/note drive that job).
	// duration_source says who set the length, so a lookup never replaces
	// one typed in by hand. strummings holds UG's raw strumming data as JSON
	// (parsed for display by strum.go). Each person also gets their own scroll mode,
	// pace nudge (percent) and "bars per line" for the song.
	`
ALTER TABLE songs ADD COLUMN bpm REAL;
ALTER TABLE songs ADD COLUMN time_signature TEXT NOT NULL DEFAULT '';
ALTER TABLE songs ADD COLUMN duration_sec INTEGER;
ALTER TABLE songs ADD COLUMN duration_source TEXT NOT NULL DEFAULT '';
ALTER TABLE songs ADD COLUMN bpm_source TEXT NOT NULL DEFAULT '';
ALTER TABLE songs ADD COLUMN bpm_checked_at TEXT;
ALTER TABLE songs ADD COLUMN tempo_next_at TEXT;
ALTER TABLE songs ADD COLUMN tempo_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE songs ADD COLUMN tempo_note TEXT NOT NULL DEFAULT '';
ALTER TABLE songs ADD COLUMN strummings TEXT NOT NULL DEFAULT '';
CREATE INDEX songs_tempo_due ON songs(tempo_next_at);
ALTER TABLE user_song_prefs ADD COLUMN scroll_mode TEXT NOT NULL DEFAULT '';
ALTER TABLE user_song_prefs ADD COLUMN scroll_nudge INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_song_prefs ADD COLUMN bars_per_line REAL;`,

	// 8: strumming patterns written or edited in Tabernacle, as JSON in the
	// app's own shape (see strum.go). '' = never edited, so UG's (strummings)
	// are shown; a re-import replaces strummings but never touches this.
	`ALTER TABLE songs ADD COLUMN patterns TEXT NOT NULL DEFAULT '';`,

	// 9: groups ("Bands" in the app; not to be confused with band mode, the
	// live session). A group has members with a role (exactly one owner,
	// admins, members). Songs and setlists can be shared with a group like
	// with a person, and a member can let the group see their whole library
	// (share_library, view only). Invite links let a signed-in user join.
	// A live band-mode session can invite groups (band_sessions.groups, a
	// JSON list of group ids).
	`
CREATE TABLE groups (
	id          INTEGER PRIMARY KEY,
	name        TEXT NOT NULL,
	description TEXT NOT NULL DEFAULT '',
	color       TEXT NOT NULL DEFAULT '',
	emoji       TEXT NOT NULL DEFAULT '',
	created_at  TEXT NOT NULL,
	updated_at  TEXT NOT NULL
);

CREATE TABLE group_members (
	group_id      INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
	user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
	share_library INTEGER NOT NULL DEFAULT 0,
	joined_at     TEXT NOT NULL,
	PRIMARY KEY (group_id, user_id)
);
CREATE INDEX group_members_user ON group_members(user_id, share_library);

CREATE TABLE group_invites (
	token      TEXT PRIMARY KEY,
	group_id   INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
	created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
	created_at TEXT NOT NULL,
	expires_at TEXT
);
CREATE INDEX group_invites_group ON group_invites(group_id);

CREATE TABLE song_group_shares (
	song_id    INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	group_id   INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
	permission TEXT NOT NULL CHECK (permission IN ('view', 'edit')),
	created_at TEXT NOT NULL,
	PRIMARY KEY (song_id, group_id)
);
CREATE INDEX song_group_shares_group ON song_group_shares(group_id);

CREATE TABLE setlist_group_shares (
	setlist_id INTEGER NOT NULL REFERENCES setlists(id) ON DELETE CASCADE,
	group_id   INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
	permission TEXT NOT NULL CHECK (permission IN ('view', 'edit')),
	created_at TEXT NOT NULL,
	PRIMARY KEY (setlist_id, group_id)
);
CREATE INDEX setlist_group_shares_group ON setlist_group_shares(group_id);

ALTER TABLE band_sessions ADD COLUMN groups TEXT NOT NULL DEFAULT '[]';`,

	// 10: how each person reads a song. simplify: '' (their default), off,
	// easy or easiest; view_mode: '' (their default), full, chords (chords
	// and lyrics, no tab staffs), chart (chords only) or lyrics.
	`
ALTER TABLE user_song_prefs ADD COLUMN simplify TEXT NOT NULL DEFAULT '';
ALTER TABLE user_song_prefs ADD COLUMN view_mode TEXT NOT NULL DEFAULT '';`,

	// 11: play-along. Each song's recording on the music server (Navidrome),
	// shared by everyone who can see the song. track_id '' = no recording:
	// chosen_by 'auto' when a search found nothing confident, 'user' when an
	// editor said there is none. sections: JSON [{line, label, t}], where
	// each section of the sheet starts in the recording (seconds).
	`
CREATE TABLE song_tracks (
	song_id        INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
	provider       TEXT NOT NULL DEFAULT 'navidrome',
	track_id       TEXT NOT NULL DEFAULT '',
	title          TEXT NOT NULL DEFAULT '',
	artist         TEXT NOT NULL DEFAULT '',
	album          TEXT NOT NULL DEFAULT '',
	duration       INTEGER NOT NULL DEFAULT 0,
	cover_id       TEXT NOT NULL DEFAULT '',
	score          REAL NOT NULL DEFAULT 0,
	chosen_by      TEXT NOT NULL DEFAULT 'auto' CHECK (chosen_by IN ('auto', 'user')),
	has_candidates INTEGER NOT NULL DEFAULT 0,
	sections       TEXT NOT NULL DEFAULT '[]',
	checked_at     TEXT NOT NULL
);
CREATE INDEX song_tracks_track ON song_tracks(track_id);
CREATE INDEX song_tracks_cover ON song_tracks(cover_id);`,

	// 12: search. song_fts indexes each song's title, artist, lyrics and
	// chords (see search_text.go for the last two, computed by the Go
	// functions tab_lyrics and tab_chords). It is an external-content index
	// over the view song_fts_src, so the text isn't stored twice; snippets
	// read it back through the view. song_tri is a trigram index of titles
	// and artists (over songs itself), for typo-tolerant suggestions.
	// Triggers keep both in step with every insert, delete (cascades from a
	// deleted account included) and change of title, artist, text or format,
	// whatever code path makes it. Who may see a song is decided when
	// searching, not indexed. search_meta records which version of the text
	// rules built the index (searchTextVersion), so a change rebuilds it.
	`
CREATE VIEW song_fts_src AS
	SELECT id, title, artist, tab_lyrics(content, format) AS lyrics, tab_chords(content, format) AS chords FROM songs;
CREATE VIRTUAL TABLE song_fts USING fts5(title, artist, lyrics, chords,
	content='song_fts_src', content_rowid='id', tokenize='unicode61 remove_diacritics 2', prefix='2 3');
CREATE VIRTUAL TABLE song_tri USING fts5(title, artist,
	content='songs', content_rowid='id', tokenize='trigram remove_diacritics 1');

CREATE TRIGGER songs_search_ai AFTER INSERT ON songs BEGIN
	INSERT INTO song_fts (rowid, title, artist, lyrics, chords)
	VALUES (new.id, new.title, new.artist, tab_lyrics(new.content, new.format), tab_chords(new.content, new.format));
	INSERT INTO song_tri (rowid, title, artist) VALUES (new.id, new.title, new.artist);
END;
CREATE TRIGGER songs_search_ad AFTER DELETE ON songs BEGIN
	INSERT INTO song_fts (song_fts, rowid, title, artist, lyrics, chords)
	VALUES ('delete', old.id, old.title, old.artist, tab_lyrics(old.content, old.format), tab_chords(old.content, old.format));
	INSERT INTO song_tri (song_tri, rowid, title, artist) VALUES ('delete', old.id, old.title, old.artist);
END;
CREATE TRIGGER songs_search_au AFTER UPDATE OF title, artist, content, format ON songs BEGIN
	INSERT INTO song_fts (song_fts, rowid, title, artist, lyrics, chords)
	VALUES ('delete', old.id, old.title, old.artist, tab_lyrics(old.content, old.format), tab_chords(old.content, old.format));
	INSERT INTO song_tri (song_tri, rowid, title, artist) VALUES ('delete', old.id, old.title, old.artist);
	INSERT INTO song_fts (rowid, title, artist, lyrics, chords)
	VALUES (new.id, new.title, new.artist, tab_lyrics(new.content, new.format), tab_chords(new.content, new.format));
	INSERT INTO song_tri (rowid, title, artist) VALUES (new.id, new.title, new.artist);
END;

INSERT INTO song_fts (song_fts) VALUES ('rebuild');
INSERT INTO song_tri (song_tri) VALUES ('rebuild');

CREATE TABLE search_meta (
	id           INTEGER PRIMARY KEY CHECK (id = 1),
	text_version INTEGER NOT NULL
);
INSERT INTO search_meta (id, text_version) VALUES (1, 1);`,

	// 13: home screen. Setlists get an optional gig: gig_date is the wall-clock
	// date ("2026-12-18") or date and time ("2026-12-18T20:30") where it's
	// played, with no time zone (it's when the band is on, wherever that is),
	// plus a venue and notes. group_members.seen_at is when the member last
	// looked at the band's news (songs and setlists shared with it, songs
	// added to libraries shared with it); NULL means since they joined.
	// Existing members start "seen" now, so the first home screen isn't a
	// flood of old news. The indexes serve the home screen's queries.
	`
ALTER TABLE setlists ADD COLUMN gig_date TEXT;
ALTER TABLE setlists ADD COLUMN venue TEXT NOT NULL DEFAULT '';
ALTER TABLE setlists ADD COLUMN gig_notes TEXT NOT NULL DEFAULT '';
CREATE INDEX setlists_gig ON setlists(gig_date) WHERE gig_date IS NOT NULL;
ALTER TABLE group_members ADD COLUMN seen_at TEXT;
UPDATE group_members SET seen_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now');
CREATE INDEX user_song_prefs_opened ON user_song_prefs(user_id, last_opened_at) WHERE last_opened_at IS NOT NULL;
CREATE INDEX user_song_prefs_fav ON user_song_prefs(user_id) WHERE favorite = 1;
CREATE INDEX songs_owner_created ON songs(owner_id, created_at);
CREATE INDEX song_group_shares_recent ON song_group_shares(group_id, created_at);
CREATE INDEX setlist_group_shares_recent ON setlist_group_shares(group_id, created_at);`,

	// 14: admin basics. Account invite links (invites): only the SHA-256 of
	// each token is stored, so a link is shown once, when it's made. max_uses
	// NULL = unlimited; group_id is a band the new account joins. invite_uses
	// records who came in through each (username kept for deleted accounts).
	// settings holds what admins changed on the settings page (a missing key
	// = the environment's or built-in default). admin_events is a short
	// activity log (pruned to the newest 1000). users gain last_seen_at
	// (written at most every few minutes), how the account was made
	// (created_via: setup, signup, admin, oidc, invite; '' = before this
	// version) and the invite's label; user_days says which days each
	// person used the app (for "active users per week"); stat_counters
	// counts things that leave no rows behind (band sessions started).
	`
CREATE TABLE invites (
	id          INTEGER PRIMARY KEY,
	token_hash  TEXT NOT NULL UNIQUE,
	label       TEXT NOT NULL DEFAULT '',
	created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
	created_at  TEXT NOT NULL,
	expires_at  TEXT,
	max_uses    INTEGER CHECK (max_uses IS NULL OR max_uses > 0),
	uses        INTEGER NOT NULL DEFAULT 0,
	group_id    INTEGER REFERENCES groups(id) ON DELETE SET NULL,
	make_admin  INTEGER NOT NULL DEFAULT 0,
	revoked_at  TEXT
);
CREATE INDEX invites_created_by ON invites(created_by);

CREATE TABLE invite_uses (
	invite_id INTEGER NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
	user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
	username  TEXT NOT NULL DEFAULT '',
	kind      TEXT NOT NULL DEFAULT 'signup' CHECK (kind IN ('signup', 'join')),
	used_at   TEXT NOT NULL
);
CREATE INDEX invite_uses_invite ON invite_uses(invite_id);

CREATE TABLE settings (
	key        TEXT PRIMARY KEY,
	value      TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE admin_events (
	id         INTEGER PRIMARY KEY,
	at         TEXT NOT NULL,
	actor_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
	actor_name TEXT NOT NULL DEFAULT '',
	kind       TEXT NOT NULL,
	detail     TEXT NOT NULL DEFAULT ''
);

ALTER TABLE users ADD COLUMN last_seen_at TEXT;
ALTER TABLE users ADD COLUMN created_via TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN invite_id INTEGER REFERENCES invites(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN invite_label TEXT NOT NULL DEFAULT '';
UPDATE users SET last_seen_at = (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = users.id);

CREATE TABLE user_days (
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	day     TEXT NOT NULL,
	PRIMARY KEY (user_id, day)
) WITHOUT ROWID;
CREATE INDEX user_days_day ON user_days(day);
INSERT OR IGNORE INTO user_days (user_id, day) SELECT id, substr(last_seen_at, 1, 10) FROM users WHERE last_seen_at IS NOT NULL;

CREATE TABLE stat_counters (
	name  TEXT PRIMARY KEY,
	value INTEGER NOT NULL DEFAULT 0
);`,

	// 15: the setlist builder. Each entry of a setlist can carry the key it's
	// played in for that set (transpose, semitones from the sheet's key) and
	// the capo for it; NULL = each person's own setting for the song. notes
	// is a cue for the set ("count in slow"); set_break, when not NULL, starts
	// a new set at this entry, with that label ('' = "Set 2", "Set 3"…; e.g.
	// "Encore"). A setlist can have a target length in seconds.
	`
ALTER TABLE setlist_songs ADD COLUMN transpose INTEGER CHECK (transpose IS NULL OR transpose BETWEEN -11 AND 11);
ALTER TABLE setlist_songs ADD COLUMN capo INTEGER CHECK (capo IS NULL OR capo BETWEEN 0 AND 12);
ALTER TABLE setlist_songs ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE setlist_songs ADD COLUMN set_break TEXT;
ALTER TABLE setlists ADD COLUMN target_sec INTEGER CHECK (target_sec IS NULL OR target_sec > 0);`,

	// 16: friends, the friend feed and recommendations (see social.go,
	// feed.go, recs.go). friendships: one row per pair, user_a < user_b,
	// pending until the other accepts. friend_hidden: people someone doesn't
	// want suggested (and won't take requests from). social_prefs: what
	// friends see (a missing row = the defaults in social.go); each *_since
	// is NULL when that kind is hidden, '' when shown for all time (the
	// default), else the moment it was turned on (only later activity
	// shows, so turning something on never reveals the past). activity: what
	// people did, stored minimal and filtered for each viewer when read
	// (pruned after 180 days); other_id is the other person of a friendship.
	// activity_reactions: 🔥 🎸 ❤️ on feed items. rec_dismissals: "not
	// interested" (a song, by its version-group key, or an artist).
	// invites.befriend: whoever signs up with it becomes the inviter's friend.
	// songs_owner_keys covers the per-owner song lookups the feed and
	// recommendations make.
	// songs.forked_from: the song a copy was made from.
	`
CREATE TABLE friendships (
	user_a       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	user_b       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	status       TEXT NOT NULL CHECK (status IN ('pending', 'accepted')),
	requested_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	created_at   TEXT NOT NULL,
	accepted_at  TEXT,
	PRIMARY KEY (user_a, user_b),
	CHECK (user_a < user_b)
) WITHOUT ROWID;
CREATE INDEX friendships_b ON friendships(user_b, status);
CREATE INDEX friendships_requested_by ON friendships(requested_by);

CREATE TABLE friend_hidden (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	hidden_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, hidden_id)
) WITHOUT ROWID;
CREATE INDEX friend_hidden_hidden ON friend_hidden(hidden_id);

CREATE TABLE social_prefs (
	user_id             INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
	activity            INTEGER NOT NULL DEFAULT 1,
	adds_since          TEXT DEFAULT '',
	favorites_since     TEXT DEFAULT '',
	practice_since      TEXT,
	setlists_since      TEXT DEFAULT '',
	show_private_titles INTEGER NOT NULL DEFAULT 0,
	share_library       INTEGER NOT NULL DEFAULT 0,
	feed_seen_at        TEXT,
	updated_at          TEXT NOT NULL
);
CREATE INDEX social_prefs_library ON social_prefs(user_id) WHERE share_library = 1;

CREATE TABLE activity (
	id         INTEGER PRIMARY KEY,
	actor_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	kind       TEXT NOT NULL,
	song_id    INTEGER REFERENCES songs(id) ON DELETE CASCADE,
	setlist_id INTEGER REFERENCES setlists(id) ON DELETE CASCADE,
	group_id   INTEGER REFERENCES groups(id) ON DELETE CASCADE,
	artist_id  INTEGER REFERENCES artists(id) ON DELETE SET NULL,
	other_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,
	meta       TEXT NOT NULL DEFAULT '{}',
	at         TEXT NOT NULL
);
CREATE INDEX activity_actor ON activity(actor_id, at);
CREATE INDEX activity_actor_kind ON activity(actor_id, kind, at, song_id);
CREATE INDEX activity_at ON activity(at);
CREATE INDEX activity_song ON activity(song_id);
CREATE INDEX activity_setlist ON activity(setlist_id);
CREATE INDEX activity_group ON activity(group_id);
CREATE INDEX activity_artist ON activity(artist_id);
CREATE INDEX activity_other ON activity(other_id);

CREATE TABLE activity_reactions (
	activity_id INTEGER NOT NULL REFERENCES activity(id) ON DELETE CASCADE,
	user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	emoji       TEXT NOT NULL CHECK (emoji IN ('fire', 'guitar', 'heart')),
	at          TEXT NOT NULL,
	PRIMARY KEY (activity_id, user_id, emoji)
) WITHOUT ROWID;
CREATE INDEX activity_reactions_user ON activity_reactions(user_id);

CREATE TABLE rec_dismissals (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	item_key   TEXT NOT NULL,
	artist_key TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, item_key)
) WITHOUT ROWID;

-- A song's grouping keys and list fields without reading its text (which
-- sits in the middle of the row): the feed's and recommendations' lookups.
CREATE INDEX songs_owner_keys ON songs(owner_id, title, artist, artist_id, ug_song_id, type, created_at);

ALTER TABLE invites ADD COLUMN befriend INTEGER NOT NULL DEFAULT 0;
ALTER TABLE songs ADD COLUMN forked_from INTEGER REFERENCES songs(id) ON DELETE SET NULL;
CREATE INDEX songs_forked_from ON songs(forked_from);`,

	// 17: YouTube fallback for the practice player (youtube.go).
	// song_videos: each song's video, shared by everyone who can see the
	// song (like song_tracks). video_id '' = no video: chosen_by 'auto' when
	// a search found nothing confident, 'user' when an editor said there is
	// none. chosen_user: who picked it (NULL for automatic). start_sec: where
	// it starts playing (a link's t=). sections: JSON [{line, label, t}] on
	// this video's timeline. user_song_videos: one person's own choice for a
	// song (the source they prefer, and/or a video of their own), which only
	// they see. youtube_searches caches API search results by query (30
	// days); youtube_usage counts searches and quota units per Pacific day.
	`
CREATE TABLE song_videos (
	song_id     INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
	video_id    TEXT NOT NULL DEFAULT '',
	title       TEXT NOT NULL DEFAULT '',
	channel     TEXT NOT NULL DEFAULT '',
	duration    INTEGER NOT NULL DEFAULT 0,
	start_sec   REAL NOT NULL DEFAULT 0,
	score       REAL NOT NULL DEFAULT 0,
	reason      TEXT NOT NULL DEFAULT '',
	chosen_by   TEXT NOT NULL DEFAULT 'auto' CHECK (chosen_by IN ('auto', 'user')),
	chosen_user INTEGER REFERENCES users(id) ON DELETE SET NULL,
	sections    TEXT NOT NULL DEFAULT '[]',
	checked_at  TEXT NOT NULL
);
CREATE INDEX song_videos_video ON song_videos(video_id);
CREATE INDEX song_videos_user ON song_videos(chosen_user);

CREATE TABLE user_song_videos (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	song_id    INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	source     TEXT NOT NULL DEFAULT '' CHECK (source IN ('', 'navidrome', 'youtube')),
	video_id   TEXT NOT NULL DEFAULT '',
	title      TEXT NOT NULL DEFAULT '',
	channel    TEXT NOT NULL DEFAULT '',
	duration   INTEGER NOT NULL DEFAULT 0,
	start_sec  REAL NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (user_id, song_id)
) WITHOUT ROWID;
CREATE INDEX user_song_videos_song ON user_song_videos(song_id);

CREATE TABLE youtube_searches (
	query       TEXT PRIMARY KEY,
	results     TEXT NOT NULL DEFAULT '[]',
	searched_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE youtube_usage (
	day      TEXT PRIMARY KEY,
	searches INTEGER NOT NULL DEFAULT 0,
	units    INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;`,

	// 18: score files (Guitar Pro 3–8, MusicXML, alphaTex). A file song is a
	// songs row (type 'Guitar Pro', 'MusicXML' or 'alphaTex', format 'file',
	// content a searchable summary: tracks, album, lyrics) plus a song_files
	// row naming the original bytes, stored once per content under
	// <data dir>/files/ab/cdef… (see songfiles.go). owner_id is the song's
	// owner (songs never change hands), so (owner_id, sha256) finds
	// duplicates within a library. meta is the extracted metadata (tracks,
	// tunings…) as JSON. file_imports is one bulk import (web upload, the
	// import-files command or a library restore) with its running counts,
	// and file_import_failures what it couldn't read; songs.import_id links
	// a song to the import that brought it, so the home screen and the feed
	// can show one card per import instead of one per file. Deleting a
	// song_files row (directly, or by cascade from its song or owner) queues
	// its hash in file_gc; the file goes once no row uses it.
	`
CREATE TABLE file_imports (
	id         INTEGER PRIMARY KEY,
	owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	source     TEXT NOT NULL CHECK (source IN ('web', 'cli', 'library')),
	label      TEXT NOT NULL DEFAULT '',
	started_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	imported   INTEGER NOT NULL DEFAULT 0,
	duplicates INTEGER NOT NULL DEFAULT 0,
	failed     INTEGER NOT NULL DEFAULT 0,
	finished   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX file_imports_owner ON file_imports(owner_id, updated_at);

CREATE TABLE file_import_failures (
	import_id INTEGER NOT NULL REFERENCES file_imports(id) ON DELETE CASCADE,
	name      TEXT NOT NULL,
	error     TEXT NOT NULL
);
CREATE INDEX file_import_failures_import ON file_import_failures(import_id);

CREATE TABLE song_files (
	song_id       INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
	owner_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	sha256        TEXT NOT NULL,
	format        TEXT NOT NULL,
	size          INTEGER NOT NULL,
	original_name TEXT NOT NULL DEFAULT '',
	meta          TEXT NOT NULL DEFAULT '{}',
	created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX song_files_owner_sha ON song_files(owner_id, sha256);
CREATE INDEX song_files_sha ON song_files(sha256);

CREATE TABLE file_gc (
	sha256 TEXT PRIMARY KEY,
	at     TEXT NOT NULL
) WITHOUT ROWID;
CREATE TRIGGER song_files_gc AFTER DELETE ON song_files BEGIN
	INSERT OR IGNORE INTO file_gc (sha256, at) VALUES (old.sha256, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
END;

ALTER TABLE songs ADD COLUMN import_id INTEGER REFERENCES file_imports(id) ON DELETE SET NULL;
CREATE INDEX songs_owner_import_created ON songs(owner_id, import_id, created_at);
CREATE INDEX songs_import ON songs(import_id);`,

	// 19: the library at scale (libgroup.go, libindex.go). Each song stores
	// its version group (group_key; group_bucket is the artist it's grouped
	// within) and a change number (rev). lib_rev.n counts every change to a
	// song or to someone's settings for it; triggers stamp the changed row
	// with it, whatever code path or process wrote it. Deleted songs leave a
	// tombstone with their rev. lib_rev.access counts changes to who can see
	// what (shares, bands, friends, setlists). Together they let the server
	// and offline copies take only what changed. group_dirty lists buckets
	// whose group keys need working out again (in Go: fixGroups); the Go half
	// of this migration fills group_key for every song there is.
	migration19,

	// 20: the songwriter's notebook (drafts.go, clips.go). A draft is a songs
	// row with draft = 1 (private by default: hidden from friends' and
	// bandmates' shared libraries, the feed, recommendations and Home; shared
	// one by one like any song) plus a song_drafts row with the songwriting
	// data: its status, feel and structure (sections with a chord grid and
	// chord-over-lyric lines, as JSON); the song's text is made from the
	// structure on every save. Title, key, capo, tempo and time signature
	// stay on songs. rev counts saves (the editor's conflict check).
	// draft_revisions keeps the last snapshots (restore). draft_ideas is the
	// inbox of quick captures not yet in a draft. draft_clips are audio
	// memos (riffs, voice) attached to a draft (and a section of it) or an
	// idea, stored by hash in the files store like score files; deleting a
	// row queues its hash in file_gc. A change of the draft flag gives the
	// song a new rev (offline copies, the library index) and regroups it: a
	// draft is a group of its own.
	`
ALTER TABLE songs ADD COLUMN draft INTEGER NOT NULL DEFAULT 0;
CREATE INDEX songs_owner_draft ON songs(owner_id) WHERE draft = 1;
-- The feed's and recommendations' lookups read the flag (songVisible) too:
-- keep them off the row (its text sits in the middle).
DROP INDEX songs_owner_keys;
CREATE INDEX songs_owner_keys ON songs(owner_id, title, artist, artist_id, ug_song_id, type, created_at, draft);

CREATE TABLE song_drafts (
	song_id    INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
	status     TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'writing', 'demo', 'done')),
	feel       TEXT NOT NULL DEFAULT 'straight' CHECK (feel IN ('straight', 'swing', 'shuffle')),
	structure  TEXT NOT NULL DEFAULT '{"v":1,"sections":[]}',
	rev        INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
	snap_at    TEXT
);

CREATE TABLE draft_revisions (
	id       INTEGER PRIMARY KEY,
	song_id  INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	rev      INTEGER NOT NULL,
	snapshot TEXT NOT NULL,
	reason   TEXT NOT NULL DEFAULT 'auto',
	saved_at TEXT NOT NULL,
	saved_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX draft_revisions_song ON draft_revisions(song_id, id);
CREATE INDEX draft_revisions_user ON draft_revisions(saved_by);

CREATE TABLE draft_ideas (
	id         INTEGER PRIMARY KEY,
	owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	kind       TEXT NOT NULL CHECK (kind IN ('text', 'progression', 'audio')),
	title      TEXT NOT NULL DEFAULT '',
	body       TEXT NOT NULL DEFAULT '',
	song_key   TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX draft_ideas_owner ON draft_ideas(owner_id, created_at);

CREATE TABLE draft_clips (
	id          INTEGER PRIMARY KEY,
	owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	song_id     INTEGER REFERENCES songs(id) ON DELETE CASCADE,
	idea_id     INTEGER REFERENCES draft_ideas(id) ON DELETE CASCADE,
	section_id  TEXT NOT NULL DEFAULT '',
	name        TEXT NOT NULL DEFAULT '',
	sha256      TEXT NOT NULL,
	mime        TEXT NOT NULL,
	size        INTEGER NOT NULL,
	duration_ms INTEGER NOT NULL DEFAULT 0,
	created_at  TEXT NOT NULL
);
CREATE INDEX draft_clips_owner ON draft_clips(owner_id);
CREATE INDEX draft_clips_song ON draft_clips(song_id);
CREATE INDEX draft_clips_idea ON draft_clips(idea_id);
CREATE INDEX draft_clips_sha ON draft_clips(sha256);
CREATE TRIGGER draft_clips_gc AFTER DELETE ON draft_clips BEGIN
	INSERT OR IGNORE INTO file_gc (sha256, at) VALUES (old.sha256, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
END;

CREATE TRIGGER songs_lib_draft AFTER UPDATE OF draft ON songs BEGIN
	UPDATE lib_rev SET n = n + 1 WHERE id = 1;
	UPDATE songs SET rev = (SELECT n FROM lib_rev WHERE id = 1) WHERE id = new.id;
	INSERT OR IGNORE INTO group_dirty (bucket) VALUES (new.group_bucket);
END;`,

	// 21: takes: recordings on a draft's audio tracks (takes.go). The tracks
	// and regions are in the draft's structure; a take is one recording they
	// use, by uid (made on the device that recorded it, so a region can name
	// a take still on its way up). owner_id's quota it counts toward; by_id
	// played it (they differ on a copied draft); both outlive the account
	// (a band member leaving mustn't take their part away). kind 'mix' is the
	// draft's attached mixdown. rec is where and how it was recorded, so a
	// take can be put back on the timeline. deleted_at: in the trash (purged
	// after a while; saving a structure that uses it takes it out again).
	// take_uploads are uploads in progress: the bytes so far are in
	// <data dir>/uploads/<id>.part.
	`
CREATE TABLE draft_takes (
	id          INTEGER PRIMARY KEY,
	uid         TEXT NOT NULL,
	song_id     INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	owner_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
	by_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
	kind        TEXT NOT NULL DEFAULT 'take' CHECK (kind IN ('take', 'mix')),
	name        TEXT NOT NULL DEFAULT '',
	sha256      TEXT NOT NULL,
	mime        TEXT NOT NULL,
	size        INTEGER NOT NULL,
	duration_ms INTEGER NOT NULL DEFAULT 0,
	sample_rate INTEGER NOT NULL DEFAULT 0,
	channels    INTEGER NOT NULL DEFAULT 0,
	bits        INTEGER NOT NULL DEFAULT 0,
	rec         TEXT NOT NULL DEFAULT '{}',
	peaks       BLOB,
	created_at  TEXT NOT NULL,
	deleted_at  TEXT,
	UNIQUE (song_id, uid)
);
CREATE INDEX draft_takes_owner ON draft_takes(owner_id);
CREATE INDEX draft_takes_by ON draft_takes(by_id);
CREATE INDEX draft_takes_sha ON draft_takes(sha256);
CREATE INDEX draft_takes_deleted ON draft_takes(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE TRIGGER draft_takes_gc AFTER DELETE ON draft_takes BEGIN
	INSERT OR IGNORE INTO file_gc (sha256, at) VALUES (old.sha256, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
END;

CREATE TABLE take_uploads (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	uid        TEXT NOT NULL,
	song_id    INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	sha256     TEXT NOT NULL,
	size       INTEGER NOT NULL,
	meta       TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	UNIQUE (song_id, uid)
);
CREATE INDEX take_uploads_owner ON take_uploads(owner_id);`,

	// 22: writing with a band (collab.go, history.go).
	migration22,

	// 23: albums and sound templates (albums.go). An album is a running
	// order of tracks: each a song, or a placeholder with a working title
	// and what's planned for it. Nothing here owns a song: taking a track
	// off or deleting an album leaves it, and a song that's deleted leaves a
	// placeholder with its title, key and tempo (the trigger; someone else's
	// song leaves an empty one). A sound template is a draft's tracks (no
	// recordings), master and backing jam, by name.
	//
	// song_drafts.stage takes over from status: '' = worked out from what's
	// in the song, or set by hand. Drafts marked done stay done; a demo with
	// no recorder tracks counts as arranged; idea and writing said less than
	// the song itself does. status stays as it was, unread.
	`
ALTER TABLE song_drafts ADD COLUMN stage TEXT NOT NULL DEFAULT ''
	CHECK (stage IN ('', 'idea', 'written', 'arranged', 'tracked', 'mixed', 'done'));
UPDATE song_drafts SET stage = 'done' WHERE status = 'done';
UPDATE song_drafts SET stage = 'arranged' WHERE status = 'demo' AND COALESCE(json_array_length(structure, '$.tracks'), 0) = 0;

CREATE TABLE sound_templates (
	id         INTEGER PRIMARY KEY,
	owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	name       TEXT NOT NULL,
	setup      TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX sound_templates_owner ON sound_templates(owner_id);

CREATE TABLE albums (
	id          INTEGER PRIMARY KEY,
	owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	title       TEXT NOT NULL,
	artist      TEXT NOT NULL DEFAULT '',
	preset      TEXT NOT NULL DEFAULT 'custom',
	start_date  TEXT,
	deadline    TEXT,
	goal_min    INTEGER,
	goal_max    INTEGER,
	goal_sec    INTEGER,
	theme       TEXT NOT NULL DEFAULT '',
	rules       TEXT NOT NULL DEFAULT '[]',
	words       TEXT NOT NULL DEFAULT '[]',
	dismissed   TEXT NOT NULL DEFAULT '[]',
	template_id INTEGER REFERENCES sound_templates(id) ON DELETE SET NULL,
	archived    INTEGER NOT NULL DEFAULT 0,
	created_at  TEXT NOT NULL,
	updated_at  TEXT NOT NULL
);
CREATE INDEX albums_owner ON albums(owner_id);
CREATE INDEX albums_template ON albums(template_id);

CREATE TABLE album_tracks (
	id       INTEGER PRIMARY KEY,
	album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
	song_id  INTEGER REFERENCES songs(id) ON DELETE SET NULL,
	position INTEGER NOT NULL,
	title    TEXT NOT NULL DEFAULT '',
	note     TEXT NOT NULL DEFAULT '',
	song_key TEXT NOT NULL DEFAULT '',
	bpm      REAL,
	energy   INTEGER,
	mood     TEXT NOT NULL DEFAULT '',
	stage    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX album_tracks_album ON album_tracks(album_id, position);
CREATE INDEX album_tracks_song ON album_tracks(song_id);

CREATE TABLE album_refs (
	id       INTEGER PRIMARY KEY,
	album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
	song_id  INTEGER REFERENCES songs(id) ON DELETE CASCADE,
	position INTEGER NOT NULL,
	text     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX album_refs_album ON album_refs(album_id, position);
CREATE INDEX album_refs_song ON album_refs(song_id);

CREATE TRIGGER album_tracks_song_gone BEFORE DELETE ON songs BEGIN
	UPDATE album_tracks SET title = OLD.title, song_key = OLD.song_key, bpm = OLD.bpm, stage = '', song_id = NULL
		WHERE song_id = OLD.id AND album_id IN (SELECT id FROM albums WHERE owner_id = OLD.owner_id);
	UPDATE album_tracks SET title = '', song_key = '', bpm = NULL, stage = '' WHERE song_id = OLD.id;
END;`,

	// 24: when a recording was played, by the device's clock (takes.go
	// deviceTime); created_at stays when it reached the server. NULL: from
	// before devices said, and created_at stands in for it.
	`
ALTER TABLE draft_takes ADD COLUMN recorded_at TEXT;
ALTER TABLE draft_clips ADD COLUMN recorded_at TEXT;`,

	// 25: working sessions and notes to self (work.go), each person's own.
	// uid is made on the device. units: how many of a step's thing got
	// finished. A note that's been dealt with stays as an empty one.
	`
CREATE TABLE work_sessions (
	id         INTEGER PRIMARY KEY,
	owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	uid        TEXT NOT NULL,
	started_at TEXT NOT NULL,
	ended_at   TEXT NOT NULL,
	minutes    INTEGER NOT NULL,
	quiet      INTEGER NOT NULL DEFAULT 0,
	UNIQUE (owner_id, uid)
);
CREATE INDEX work_sessions_at ON work_sessions(owner_id, started_at);

CREATE TABLE work_steps (
	session_id INTEGER NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
	n          INTEGER NOT NULL,
	song_id    INTEGER REFERENCES songs(id) ON DELETE SET NULL,
	kind       TEXT NOT NULL,
	seconds    INTEGER NOT NULL,
	units      INTEGER NOT NULL,
	PRIMARY KEY (session_id, n)
) WITHOUT ROWID;
CREATE INDEX work_steps_song ON work_steps(song_id);

CREATE TABLE self_notes (
	owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	song_id  INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	body     TEXT NOT NULL,
	at       TEXT NOT NULL,
	PRIMARY KEY (owner_id, song_id)
) WITHOUT ROWID;
CREATE INDEX self_notes_song ON self_notes(song_id);`,

	// 26: finishing an album (albumfinish.go). finish: what the person
	// chose, for the album and for each song; master: what mastering heard
	// and made of a song's mixdown (numbers, no audio). A cover is a file
	// like the recordings, and goes when its album does. print: what a
	// mixdown was made from, as a code (mixprint.go; '' = not known).
	`
ALTER TABLE albums ADD COLUMN finish TEXT NOT NULL DEFAULT '';
ALTER TABLE album_tracks ADD COLUMN finish TEXT NOT NULL DEFAULT '';
ALTER TABLE album_tracks ADD COLUMN master TEXT NOT NULL DEFAULT '';
ALTER TABLE draft_takes ADD COLUMN print TEXT NOT NULL DEFAULT '';

CREATE TABLE album_covers (
	album_id   INTEGER PRIMARY KEY REFERENCES albums(id) ON DELETE CASCADE,
	owner_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,
	sha256     TEXT NOT NULL,
	size       INTEGER NOT NULL,
	created_at TEXT NOT NULL
);
CREATE INDEX album_covers_owner ON album_covers(owner_id);
CREATE INDEX album_covers_sha ON album_covers(sha256);
CREATE TRIGGER album_covers_gc AFTER DELETE ON album_covers BEGIN
	INSERT OR IGNORE INTO file_gc (sha256, at) VALUES (old.sha256, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
END;
CREATE TRIGGER album_covers_gc_change AFTER UPDATE OF sha256 ON album_covers WHEN old.sha256 <> new.sha256 BEGIN
	INSERT OR IGNORE INTO file_gc (sha256, at) VALUES (old.sha256, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
END;`,
}

// migrationsGo[i] runs in the same transaction, after migrations[i].
var migrationsGo = map[int]func(*sql.Tx) error{
	18: backfillGroups,
}

// libRevCols are the song columns a library listing or an offline copy
// shows: a change to any of them gives the song a new rev.
// (group_key isn't one: fixBucket stamps the songs it regroups itself.)
const libRevCols = `title, artist, type, song_key, capo, artist_id, ug_song_id, version, rating, votes, format, content,
	owner_id, updated_at`

// accessTables are the tables that decide who sees which songs (and the
// names and badges shown for them), with the columns that matter on update.
var accessTables = []struct{ table, cols string }{
	{"song_shares", "permission"},
	{"song_group_shares", "permission"},
	{"share_links", ""},
	{"group_members", "share_library, group_id, user_id"},
	{"groups", "name, emoji, color"},
	{"friendships", "status"},
	{"social_prefs", "share_library"},
	{"setlist_songs", "song_id, setlist_id"},
	{"setlists", "owner_id"},
	{"setlist_shares", "permission"},
	{"setlist_group_shares", "permission"},
	{"users", "username, display_name"},
}

var migration19 = func() string {
	var b strings.Builder
	b.WriteString(`
ALTER TABLE songs ADD COLUMN group_bucket TEXT NOT NULL DEFAULT '';
ALTER TABLE songs ADD COLUMN group_key TEXT NOT NULL DEFAULT '';
ALTER TABLE songs ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_song_prefs ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
UPDATE songs SET group_bucket = lib_bucket(artist_id, artist);
CREATE INDEX songs_group_bucket ON songs(group_bucket);
CREATE INDEX songs_group_key ON songs(group_key);
CREATE INDEX songs_rev ON songs(rev);
CREATE INDEX user_song_prefs_rev ON user_song_prefs(user_id, rev);

CREATE TABLE lib_rev (
	id     INTEGER PRIMARY KEY CHECK (id = 1),
	n      INTEGER NOT NULL,
	access INTEGER NOT NULL,
	epoch  TEXT NOT NULL,
	floor  INTEGER NOT NULL DEFAULT 0
);
INSERT INTO lib_rev (id, n, access, epoch) VALUES (1, 1, 1, lower(hex(randomblob(8))));

CREATE TABLE song_tombstones (
	song_id  INTEGER PRIMARY KEY,
	owner_id INTEGER,
	rev      INTEGER NOT NULL,
	at       TEXT NOT NULL
);
CREATE INDEX song_tombstones_rev ON song_tombstones(rev);

CREATE TABLE group_dirty (bucket TEXT PRIMARY KEY) WITHOUT ROWID;
INSERT INTO group_dirty (bucket) SELECT DISTINCT group_bucket FROM songs;

CREATE TRIGGER songs_lib_ai AFTER INSERT ON songs BEGIN
	UPDATE lib_rev SET n = n + 1 WHERE id = 1;
	DELETE FROM song_tombstones WHERE song_id = new.id;
	UPDATE songs SET rev = (SELECT n FROM lib_rev WHERE id = 1), group_bucket = lib_bucket(new.artist_id, new.artist) WHERE id = new.id;
	INSERT OR IGNORE INTO group_dirty (bucket) VALUES (lib_bucket(new.artist_id, new.artist));
END;
CREATE TRIGGER songs_lib_group AFTER UPDATE OF title, artist, artist_id, ug_song_id ON songs BEGIN
	UPDATE songs SET group_bucket = lib_bucket(new.artist_id, new.artist) WHERE id = new.id;
	INSERT OR IGNORE INTO group_dirty (bucket) VALUES (old.group_bucket);
	INSERT OR IGNORE INTO group_dirty (bucket) VALUES (lib_bucket(new.artist_id, new.artist));
END;
CREATE TRIGGER songs_lib_au AFTER UPDATE OF ` + libRevCols + ` ON songs BEGIN
	UPDATE lib_rev SET n = n + 1 WHERE id = 1;
	UPDATE songs SET rev = (SELECT n FROM lib_rev WHERE id = 1) WHERE id = new.id;
END;
CREATE TRIGGER songs_lib_ad AFTER DELETE ON songs BEGIN
	UPDATE lib_rev SET n = n + 1 WHERE id = 1;
	INSERT OR REPLACE INTO song_tombstones (song_id, owner_id, rev, at)
	VALUES (old.id, old.owner_id, (SELECT n FROM lib_rev WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
	INSERT OR IGNORE INTO group_dirty (bucket) VALUES (old.group_bucket);
END;

CREATE TRIGGER prefs_lib_ai AFTER INSERT ON user_song_prefs BEGIN
	UPDATE lib_rev SET n = n + 1 WHERE id = 1;
	UPDATE user_song_prefs SET rev = (SELECT n FROM lib_rev WHERE id = 1) WHERE user_id = new.user_id AND song_id = new.song_id;
END;
CREATE TRIGGER prefs_lib_au AFTER UPDATE OF favorite, transpose, scroll_speed, capo, instrument, notes, last_opened_at,
	scroll_mode, scroll_nudge, bars_per_line, simplify, view_mode ON user_song_prefs BEGIN
	UPDATE lib_rev SET n = n + 1 WHERE id = 1;
	UPDATE user_song_prefs SET rev = (SELECT n FROM lib_rev WHERE id = 1) WHERE user_id = new.user_id AND song_id = new.song_id;
END;
`)
	for _, t := range accessTables {
		b.WriteString(accessTriggers(t.table, t.cols))
	}
	return b.String()
}()

// accessTriggers: any change to a table that decides who sees which songs
// bumps lib_rev.access.
func accessTriggers(table, cols string) string {
	var b strings.Builder
	events := []string{"INSERT", "DELETE"}
	if cols != "" {
		events = append(events, "UPDATE OF "+cols)
	}
	for i, ev := range events {
		fmt.Fprintf(&b, "CREATE TRIGGER %s_lib_access%d AFTER %s ON %s BEGIN\n\tUPDATE lib_rev SET access = access + 1 WHERE id = 1;\n", table, i, ev, table)
		// A song shared or unshared shows (or loses) its "shared" badge:
		// it changes too.
		if table == "song_shares" || table == "song_group_shares" || table == "share_links" {
			row := "new"
			if ev == "DELETE" {
				row = "old"
			}
			fmt.Fprintf(&b, "\tUPDATE lib_rev SET n = n + 1 WHERE id = 1;\n\tUPDATE songs SET rev = (SELECT n FROM lib_rev WHERE id = 1) WHERE id = %s.song_id;\n", row)
		}
		b.WriteString("END;\n")
	}
	return b.String()
}

// migration22: a third way to share a song, 'suggest' (comment and record
// parts, not change it): both tables' CHECKs are widened by rebuilding them
// as they were, existing shares keep what they had. History entries get
// names and authors. draft_comments are threads pinned to the arrangement
// (or to nothing: the whole draft); a request for a part is a thread with
// ask set. draft_parts are recordings suggested for the song: track is the
// track as recorded (a DraftTrack, tracks.go), the audio is in draft_takes.
// song_drafts.collab counts everything that happens around the draft, and
// draft_seen is how far each person has looked (n of collab, rev of the
// song). People leaving or deleting their account leave what they said.
var migration22 = func() string {
	var b strings.Builder
	for _, t := range []struct{ name, who, ref, idx string }{
		{"song_shares", "user_id", "users", "CREATE INDEX song_shares_user ON song_shares(user_id);\n"},
		{"song_group_shares", "group_id", "groups", "CREATE INDEX song_group_shares_group ON song_group_shares(group_id);\n" +
			"CREATE INDEX song_group_shares_recent ON song_group_shares(group_id, created_at);\n"},
	} {
		fmt.Fprintf(&b, `
CREATE TABLE %[1]s_new (
	song_id    INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	%[2]s INTEGER NOT NULL REFERENCES %[3]s(id) ON DELETE CASCADE,
	permission TEXT NOT NULL CHECK (permission IN ('view', 'suggest', 'edit')),
	created_at TEXT NOT NULL,
	PRIMARY KEY (song_id, %[2]s)
);
INSERT INTO %[1]s_new SELECT song_id, %[2]s, permission, created_at FROM %[1]s;
DROP TABLE %[1]s;
ALTER TABLE %[1]s_new RENAME TO %[1]s;
`, t.name, t.who, t.ref)
		b.WriteString(t.idx)
		b.WriteString(accessTriggers(t.name, "permission"))
	}
	b.WriteString(`
ALTER TABLE draft_revisions ADD COLUMN name TEXT NOT NULL DEFAULT '';
ALTER TABLE draft_revisions ADD COLUMN authors TEXT NOT NULL DEFAULT '[]';
UPDATE draft_revisions SET authors = '[' || saved_by || ']' WHERE saved_by IS NOT NULL;
ALTER TABLE song_drafts ADD COLUMN editors TEXT NOT NULL DEFAULT '[]';
ALTER TABLE song_drafts ADD COLUMN collab INTEGER NOT NULL DEFAULT 0;

CREATE TABLE draft_comments (
	id          INTEGER PRIMARY KEY,
	song_id     INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	parent_id   INTEGER REFERENCES draft_comments(id) ON DELETE CASCADE,
	by_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
	uid         TEXT NOT NULL,
	n           INTEGER NOT NULL,
	body        TEXT NOT NULL,
	pin         TEXT NOT NULL DEFAULT '',
	ask         TEXT NOT NULL DEFAULT '',
	for_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
	created_at  TEXT NOT NULL,
	edited_at   TEXT,
	deleted_at  TEXT,
	resolved_at TEXT,
	resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
	UNIQUE (song_id, uid)
);
CREATE INDEX draft_comments_parent ON draft_comments(parent_id);
CREATE INDEX draft_comments_by ON draft_comments(by_id);
CREATE INDEX draft_comments_for ON draft_comments(for_id);
CREATE INDEX draft_comments_resolved ON draft_comments(resolved_by);

CREATE TABLE draft_parts (
	id         INTEGER PRIMARY KEY,
	song_id    INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	take_uid   TEXT NOT NULL,
	by_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
	n          INTEGER NOT NULL,
	track      TEXT NOT NULL,
	note       TEXT NOT NULL DEFAULT '',
	ask_id     INTEGER REFERENCES draft_comments(id) ON DELETE SET NULL,
	status     TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'added', 'declined')),
	reply      TEXT NOT NULL DEFAULT '',
	decided_n  INTEGER NOT NULL DEFAULT 0,
	decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
	decided_at TEXT,
	created_at TEXT NOT NULL,
	UNIQUE (song_id, take_uid)
);
CREATE INDEX draft_parts_by ON draft_parts(by_id);
CREATE INDEX draft_parts_ask ON draft_parts(ask_id);
CREATE INDEX draft_parts_decided ON draft_parts(decided_by);

CREATE TABLE draft_seen (
	song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	n       INTEGER NOT NULL DEFAULT 0,
	rev     INTEGER NOT NULL DEFAULT 0,
	at      TEXT NOT NULL,
	PRIMARY KEY (song_id, user_id)
) WITHOUT ROWID;
CREATE INDEX draft_seen_user ON draft_seen(user_id);
-- What's shared already isn't news.
INSERT OR IGNORE INTO draft_seen (song_id, user_id, rev, at)
SELECT d.song_id, w.user_id, d.rev, strftime('%Y-%m-%dT%H:%M:%SZ', 'now') FROM song_drafts d JOIN (
	SELECT song_id, user_id FROM song_shares
	UNION SELECT gs.song_id, gm.user_id FROM song_group_shares gs JOIN group_members gm ON gm.group_id = gs.group_id
	UNION SELECT id, owner_id FROM songs WHERE owner_id IS NOT NULL) w ON w.song_id = d.song_id;
`)
	return b.String()
}()

// migrate brings the database up to the latest schema. Each step runs in its
// own transaction with foreign keys off, as SQLite requires for table rebuilds.
func migrate(db *sql.DB) error {
	ctx := context.Background()
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	return migrateConn(ctx, conn)
}

// migrateConn is migrate on a connection the caller holds (a restore does).
func migrateConn(ctx context.Context, conn *sql.Conn) error {
	var version int
	if err := conn.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version > len(migrations) {
		return fmt.Errorf("database schema v%d is newer than this build supports (v%d)", version, len(migrations))
	}
	if version == len(migrations) {
		return ensureSearchIndex(ctx, conn)
	}

	if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys = OFF"); err != nil {
		return err
	}
	defer conn.ExecContext(ctx, "PRAGMA foreign_keys = ON")

	for v := version; v < len(migrations); v++ {
		tx, err := conn.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, migrations[v]); err != nil {
			tx.Rollback()
			return fmt.Errorf("migration %d: %w", v+1, err)
		}
		if f := migrationsGo[v]; f != nil {
			if err := f(tx); err != nil {
				tx.Rollback()
				return fmt.Errorf("migration %d: %w", v+1, err)
			}
		}
		rows, err := tx.QueryContext(ctx, "PRAGMA foreign_key_check")
		if err != nil {
			tx.Rollback()
			return err
		}
		bad := rows.Next()
		rows.Close()
		if bad {
			tx.Rollback()
			return fmt.Errorf("migration %d: foreign key check failed", v+1)
		}
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", v+1)); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("migration %d: %w", v+1, err)
		}
	}
	return ensureSearchIndex(ctx, conn)
}

// ensureSearchIndex rebuilds the search index when it was built by other
// text rules than this build's (searchTextVersion): the index removes a
// song's old entry by recomputing it, so the rules must match what's there.
func ensureSearchIndex(ctx context.Context, conn *sql.Conn) error {
	var v int
	if err := conn.QueryRowContext(ctx, "SELECT text_version FROM search_meta WHERE id = 1").Scan(&v); err != nil {
		return fmt.Errorf("search index: %w", err)
	}
	if v == searchTextVersion {
		return nil
	}
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, q := range []string{
		"INSERT INTO song_fts (song_fts) VALUES ('rebuild')",
		"INSERT INTO song_tri (song_tri) VALUES ('rebuild')",
	} {
		if _, err := tx.ExecContext(ctx, q); err != nil {
			return fmt.Errorf("search index rebuild: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx, "UPDATE search_meta SET text_version = ? WHERE id = 1", searchTextVersion); err != nil {
		return err
	}
	return tx.Commit()
}
