# How it works

For anyone changing the code.

## Development

```sh
make dev    # Go API on :8080 + Vite on :5173 (proxies /api)
make test   # go vet/test, vitest, svelte-check
```

- `main.go`, `api.go`, `store.go`: Go server, JSON API, SQLite (pure Go, no cgo). The built
  frontend is embedded in the binary.
- `migrate.go`: schema migrations (`PRAGMA user_version`); append new ones, never edit old ones.
- `auth.go`, `users.go`, `oidc.go`: sessions, accounts, admin API, CSRF and rate limiting, OIDC.
- `backup.go`, `backup_api.go`: server backups, rotation, restore. `library.go`: per-user export/import.
- `sharing.go`: shares, public links, the people picker. Who can see a song is decided by the
  `songVisible` rule in `store.go`.
- `versions.go`: `GET /api/songs/{id}/versions`, a song's versions over what the viewer can see.
- `drafts.go`, `arrange.go`, `clips.go`: the notebook (drafts, ideas; the arrangement,
  structure v2 and its v1 migration, riff techniques) and its recordings. `collab.go`,
  `history.go`: comments, suggested parts, what's new; versions.
  `web/src/lib/write/`: the editor's model (`types.ts`, `grid.ts`, `lyrics.ts`, `content.ts`,
  `theory.ts` for the chord helper, `store.ts` for offline, `editor.svelte.ts` for autosave and
  undo), `album/` (albums: stage, goal, map, templates; with `albums.go`, `library_albums.go`),
  `capture.svelte.ts` (recording), `jam/` (the backing jam), `arrange/` (tempo map,
  arrangement edits, the timeline's layout), `tab/` (tab editor operations, Guitar Pro track
  import), `export/` (MIDI, Guitar Pro 7 via alphaTex, MusicXML) and `studio/` (the recorder; with
  `takes.go` and `tracks.go`; also pedals and recording the parts), `noodle/` (listening while you play).
- `web/src/lib/tabparse.ts`: parses UG markup (`[ch]`, `[Verse]`, `[tab]`) and plain text.
- `web/src/lib/music.ts`: chord parsing, transposition, key spelling.
- `web/src/lib/chorddb.ts`: chord-name → shape lookup with aliases and fallbacks; `bass.ts`: bass boxes.
- `web/src/lib/parts.ts`: song types → instruments, version picking. `tabplay.ts`: ASCII tab → timed
  notes (played by `audio/tabplayer.svelte.ts`).
- `web/src/lib/bookmarklet.ts`: the bookmarklet and its payload format.

## Drafts, albums and the recorder

- A draft is a `songs` row with `draft = 1` (so sharing, setlists, versions, backups and the
  library work unchanged) plus `song_drafts`: stage, feel, the **structure** JSON and a
  revision counter. Title, key, capo, tempo and time signature stay on `songs`. The song's
  `content` is made from the structure on every save (`draftContent` in `drafts.go`, mirrored
  by `web/src/lib/write/content.ts`; `web/src/lib/testdata/draft-content.json` keeps them in step).
- Structure v2: `sections[]` of `{id, name, kind, chords[bar][beat], lyrics[{text, chords[{at,
  chord}]}], repeat, of, notes, jam, riffs[]}`, an optional `arrangement[]` of `{id, section,
  label, repeat, transpose, tempo, ramp{to, bars}, ts, energy, jam, hold, stop, coda}` and a
  song-level `jam` (`parts`, `count_in`, `click`, `fills`). A riff lane is `{name, inst, tuning,
  capo, cells, den, bars, notes[{start, dur, midi, vel, string, fret, tie, tech[], bend}]}` on a
  12-ticks-a-cell grid (rests are the gaps). A section's (and an item's) `jam` can also set
  `riff` (voice), `filltype`, `crash`, `density` and `mute[]`. The server checks it strictly
  (unknown fields refused, 1 MB, 48 sections, 64 bars, 128 arrangement items, 1024 bars played).
  Section ids are stable: recordings point at them (`draft_clips.section_id`).
- v1 (no `arrangement`, one `riff` per section) is read as v2 in code, both on the server
  (`migrate` in `arrange.go`, on every read and write) and offline (`migrateStructure` in
  `types.ts`); its song text is unchanged (no arrangement: the v1 text exactly). Absent
  `arrangement` means "each section once, in order". No database migration was needed; the
  editor sends `duration_sec` (from the tempo map) with each save, kept as the song's duration
  (`duration_source = 'draft'`, which the tempo lookup never overwrites).
- **The recorder** (`takes.go`, `tracks.go`, `lib/write/studio/`, loaded only in Arrange). The
  structure has `tracks[]` of `{id, name, kind, vol, pan, mute, solo, fx, regions[]}` and `mix`. A region is
  `{id, item, bar, tick, ms, dur, takes[{take, at}], pick, gain, fade_in, fade_out, group, mute}`:
  it starts at a musical position in an arrangement item and plays `dur` seconds of the picked
  take from its second `at`. Takes are rows in `draft_takes`, their files in the
  content-addressed store. `take` is a uid made on the device, so a region can point at a take
  that hasn't been uploaded. Uploads (`take_uploads`) are resumable by offset and checked by
  SHA-256; unfinished ones expire.
- Timing: a take's position is what the player heard, so it's moved back by the calibrated round
  trip plus the mix's own delay. The compressor (6 ms) and each oversampled amp stage (4 ms) delay the
  sound, so every chain's delay is measured with an impulse and the others wait for the slowest.
  The bounce runs the same scheduling and graph on an `OfflineAudioContext`.
- **Saving and merging.** Every draft has a revision number. `PUT /api/drafts/{id}` must send the
  one it started from as `base_rev`; if the draft has moved on (or an old app sends none) the
  answer is `409 {error, draft}` with the draft as it is, and nothing is written. The merge is
  only in the browser (`lib/write/merge.ts`), three ways, from the last version both had; it then
  saves again on top. So there's one implementation, and nothing to keep in step in Go.

  | | result |
  | --- | --- |
  | changed by one of the two | that change |
  | changed by both, the same way | once |
  | changed by both, differently | the one saving now, shown with *Use theirs*; the other stays in the history (`keep_other`) |
  | deleted by one, changed by the other | it stays, with the change |
  | added by both | both |

  Sections, arrangement items, tracks and regions are matched by id; chords by bar and beat; lines
  of words, bars and riffs (which have no ids) by likeness. Undo is a merge as well: a step is taken
  back out of the song as it is now. `merge.test.ts` and `editor.test.ts` check with random edits
  that nothing that doesn't conflict is lost.
- **Around a draft** (`collab.go`, `history.go`, `lib/write/together.svelte.ts`,
  `components/write/together/`): `draft_comments`, `draft_parts` (a take that's kept out of the
  song's takes until it's added) and `draft_seen`. `song_drafts.collab` goes up with each of
  them; the open editor asks `live` every 5 s when others are there, 10 s when it's shared, 30 s
  when it isn't, and only fetches more when a number moved. A comment's pin is `{item, section,
  bar, to, line, text, track}`.

  | | |
  | --- | --- |
  | `GET`, `DELETE /api/drafts/{id}/live` | the revision, who's there; leaving |
  | `GET /api/drafts/{id}/collab` | comments, parts, what's changed since the last visit |
  | `POST /api/drafts/{id}/seen` | looked, up to here |
  | `POST /api/drafts/{id}/comments` | comment, reply, or ask for a part (suggest) |
  | `PATCH`, `DELETE /api/draft-comments/{id}` | edit your own, mark as sorted; delete |
  | `POST /api/drafts/{id}/takes` with `part` | send a part (suggest) |
  | `PATCH`, `DELETE /api/draft-parts/{id}` | added or declined (edit); take back your own |
  | `GET`, `POST /api/drafts/{id}/revisions` | the history; name how it is now (edit) |
  | `GET`, `PATCH /api/drafts/{id}/revisions/{rev}` | one, next to now; rename (edit) |
  | `POST /api/drafts/{id}/revisions/{rev}/restore` | put it back (edit) |
  | `GET /api/groups/{id}/ideas` | what a band is writing |

  Shares take `permission`: `view`, `suggest` (songs being written only) or `edit`.
- **Albums** (`albums.go`, `lib/write/album/`, `components/write/album/`; migration 23): `albums`,
  `album_tracks` (`song_id` null: a placeholder), `album_refs` and `sound_templates`. Every change to an
  album answers with the whole album. Deleting your own song leaves a placeholder with its title,
  key and tempo (a trigger); someone else's leaves an empty one.

  | | |
  | --- | --- |
  | `GET`, `POST /api/albums` | yours, tracks and all; a new one |
  | `GET`, `PATCH`, `DELETE /api/albums/{id}` | one; details, brief, `add_words`, `dismiss`; delete |
  | `PUT /api/albums/{id}/order` | `{tracks: [ids]}`, the running order |
  | `POST /api/albums/{id}/tracks` | a song (`song_id`) or a placeholder |
  | `PATCH`, `DELETE /api/albums/{id}/tracks/{track}` | plan, note, energy, mood; take it off |
  | `POST /api/albums/{id}/tracks/{track}/start` | the placeholder becomes a draft |
  | `GET`, `PUT`, `DELETE /api/albums/{id}/cover` | its picture |
  | `GET`, `POST /api/templates`, `PATCH`, `DELETE /api/templates/{id}` | sound templates |

- **Stage, not status.** Drafts used to have a status (idea, writing, demo, done) that only the
  person could change. A second scale for albums would have contradicted it, so `song_drafts.stage`
  replaced it everywhere: empty means "follow the song", anything else was set by hand. *Done* was
  carried over, and *demo* became *arranged* if the draft had no audio tracks; idea and writing now
  follow the song. The old `status` column is still in the table, unread. A stage is saved as an
  ordinary draft edit. A track whose song wasn't written here has no draft, so its stage is on the track.
- The server only counts what's in a song (`songFacts` in `albums.go`, the same as `facts.ts` for a
  draft that's open; `facts.fixture.json` keeps them in step). Everything that's an opinion is pure
  TypeScript over those facts and has tests: `stage.ts` (the stage, `missing()` with a code and
  the stage each thing holds back), `goal.ts` (goals, pace, what could be cut), `cohesion.ts` (the
  map's rules, on the setlist builder's `transition`) and `template.ts` (`setupOf`,
  `applyTemplate`, which changes a structure in place inside one `doc.edit`).
- **Rough mix** (`lib/write/studio/roughmix.ts`, pure). `roughrun.ts` renders each part by itself through the
  studio's own graph (`renderMix` with `only`), hands it to `sound.worker.ts` and lets go of it: dry first, to pick effects,
  then through them, to set levels, then a short stretch of the whole both ways. Parts render two or three
  side by side where there's memory. They're rendered `bare`, without the master's limiter: it's a worklet, a browser
  runs every render's worklets on one thread, and side by side they took longer than in turn.
  - `rough` in the draft's structure is what it last set (level, pan, a hash of its effects, by track). A
    setting that still equals that, or was never touched, may be set again; anything else is the person's (`whose()`).
    It's additive, so `v` stays 2: an older cached app carries it through a merge untouched.
  - `loudness.ts` is ITU-R BS.1770-4 with EBU R128's gates, true peak (four times oversampled) and the limiter,
    tested on the standard's reference tones. `sound.ts` hears tone by octave, noise, spread and clipping.
- **Finishing an album** (`albumfinish.go`, `album/master.ts`, `export.ts`, `finishing.svelte.ts`; migration 26).
  `albums.finish`, `album_tracks.finish` (what the person set) and `album_tracks.master` (what was heard in which mixdown,
  and what was made of it) are JSON, checked strictly in Go and mirrored in `album/types.ts`; sending `null` clears one.
  - **A master isn't stored as audio.** It's the mixdown plus a recipe (target, two shelves, limiter), and `makeMaster`
    gives the same samples each time. So there's no second copy of an album in anyone's storage, and nothing to
    clean up. `settingsKey` and the mixdown's uid say when it's out of date; trims, fades and gaps don't count,
    as they're applied after.
  - Every song is heard before any is mastered, as the tone rule needs the album's median. Each is sent as
    it's done, so a closed tab carries on. Mastering one again doesn't make the others stale.
  - One song is decoded at a time. An export encodes to a folder of its own in `TakeFiles`, without labels, named by a
    hash of everything that changes the audio, so a new title or cover costs nothing. `zip.ts` stores rather than
    packs, and is made of those files, not of copies. `tags.ts` writes ID3v2.3, FLAC comments and picture, and WAV's `LIST`.
  - `PUT`, `GET`, `DELETE /api/albums/{id}/cover`: decoded, drawn at up to 1600 px and encoded again as JPEG; the size is
    checked before it's unpacked. It's in `album_covers`, one of `fileTables`: collected, backed up, and counted in its owner's storage.
  - The library export has the settings and cover, not the masters.
- **Whether a mixdown is still the song** (`album/print.ts`, `mixprint.go`; `draft_takes.print`, migration 26). A
  mixdown carries a code for everything that decides how the song sounds, taken from exactly what was
  rendered, without recordings that couldn't be fetched. `mixedAs` compares it with the draft as it is: `SongFacts.mixed`
  is `same`, `changed`, or absent when there's no telling (no code, or another version's), and then the time the last take arrived decides, as
  it did before. `staleMix` in `stage.ts` is the one place that reads it.
  - Both sides turn the song into the same short text (`printText`) and hash it. It's made of what's heard, not of the
    JSON: defaults are filled in, muted and empty things left out, chords only while a part of the band plays them, numbers rounded to
    thousandths. So undo, key order or an older app saving the same song don't make a mixdown old.
    Cutting a region in two without changing anything else does.
  - `print.fixture.json` is one song with a list of changes, each marked as heard or not, and the code both sides must
    get. Whatever changes the text also raises `PRINT_V` (and `mixPrintV`).
- **When a take was made** (migration 24): `draft_takes.recorded_at` and `draft_clips.recorded_at`
  are when it was played, by the device (`recorded_at`, with `sent_at`: what its clock shows now).
  `deviceTime` in `takes.go`: a clock more than 10 minutes off is corrected by as much, the future
  becomes now, and nonsense is dropped, never refused. Empty (older takes, older apps) means
  `created_at` stands in. It's kept by a copy, a suggested part and a memo put on a track. The early-take
  note uses it.
- **Tracks a song doesn't need**: `unused: true` on the track. It means something only while there's
  nothing to hear on it, so a take settles any contradiction, and recording on it clears it. A field on
  the track (not a deleted track, nor a list elsewhere) keeps its sound, is an ordinary edit with undo,
  merging and history, and comes through apps from before it. `songFacts` in Go and TypeScript both
  report it; templates leave it out.
- **Noodle** (`lib/write/noodle/`, `pages/Noodle.svelte`): the recorder's input and storage worker, writing
  30-second pieces to a folder of its own, FLAC once done. `book.ts` is the journal (sessions, what's
  kept, sending exactly once, clearing), `noodle.worker.ts` the analysis. It hears a copy of the
  sound, so falling behind can't touch the recording. `features.ts` makes 24 numbers a frame (bass and
  treble chroma, overtones taken out); `phrases.ts` splits at pauses and
  compares phrases by dynamic time warping, up to a third faster or slower. All pure and seeded in tests.
- **Recording the parts** (`components/write/studio/Tracking.svelte`): a face on the recorder, not another one.
  `studio/tracking.ts` is what's next, what a press does and which pass a mark means;
  `studio/pedals.ts` is the pedals, on `pedalAction` from stage mode. What needs a take comes from
  `songFacts`. `/write/{id}?tracking=1&part={track}` opens it on a part.
- **Working sessions** (migration 25, `work.go`): `work_sessions` and `work_steps` (what was worked
  on, seconds at it, how many of it got finished) and `self_notes` (one a song and person, the
  newest wins, an empty one is a tombstone). They're outside the draft's structure and belong to one
  person. `GET /api/work`, `PUT /api/work/sessions/{uid}` (whole, once it's over; the uid is made on
  the device, so sending it again is safe) and `PUT /api/work/notes/{song}`.
- `web/src/lib/write/session/` is the browser's side. `choose.ts` is pure and decides: `steps()`
  turns a song's `songMissing()` into what can be done next, rules add or take points, the most
  wins, and `points` on a suggestion names them. After a song's been listed, its other steps lose 12.

  | Rule | Points |
  | --- | --- |
  | Stages behind it, from idea to mixed (0 to 4) | 6 each, up to double as the deadline nears |
  | Only one part missing / every part recorded / only to say it's done | +12 / +10 / +16 |
  | A rough mix, being one press | +4 |
  | Mastering or exporting: later is better / every song is mixed / some aren't | up to +30 / +25 / -25 |
  | On an album: with a deadline, starting soon, without a deadline | +20, +15, +10 |
  | Loud session: needs noise / a part plugged straight in | +24 / +16 |
  | Recording, writing, chords before words | +12, +8, +4 |
  | The vocal waits for words / last section missing them | +14 / +6 |
  | Fits the time / longer than the time | +6 to 8 / up to -30 |
  | Half done last time / has a note to self | +16 / +6 |
  | Before the start date: a take, a mix, writing | -100, -30, +10 |
  | Starting a song the goal needs | +12 falling to -12; -80 in the last four days; -20 if enough are begun |
  | The goal can do without it (second half) / the goal is met | -25 / -15 |
  | Sessions running on it, after the first (after the third if something got finished) | -10 each, up to -40 |
  | Turned down with *Something else* in the last 36 hours | -30 |

  The list is these in order, with two exceptions: a song already in it steps back 12, and after four
  of a kind (a rough mix and a mixdown are one kind) the best of the other work comes first, so ten
  songs to listen to don't hide mastering the album.

  `pace.ts` is the time a step takes (`from: 'guess'` or `'you'`), `done.ts` what changed between two
  `SongFacts`, `clock.ts` when a session is over. `session.svelte.ts` is the running session, all of
  it in `localStorage` (`tbn-session-{user}`) so a reload picks it up; the draft editor reports its
  facts with `saw()`. `/write/{id}?go=words|chords|sections|arrange|tracks|rough|mix|listen|practise|decide`
  lands in the editor at that place, and
  `/write/albums/{id}?go=finish` on the album's last tab. A new kind of step needs a `StepKind`, a
  guess in `pace.ts`, a line in `steps()` and a place to land.
- Extending it: Bump `v` and migrate in `migrate` (Go) and `migrateStructure` (TS) when a change
  isn't additive.
- The jam is pure planning (`lib/write/jam/plan.ts`, `grooves.ts`: events on a 12-ticks-a-beat
  grid) plus a lookahead clock (`clock.ts`) and a graph (`engine.svelte.ts`), so new parts and
  patterns are data, and tests cover the music without audio.

## The library at scale

The library is built for 100,000 songs and more. The server keeps a compact index of every song in
memory and answers the library a page at a time (`GET /api/library`), a song (every version of it)
a row; the page only draws the rows on screen, so scrolling a huge library is as smooth as a small
one, on a phone too. Sorting by title or artist adds an A–Z strip at the right edge to drag
through, and the list comes back where you left it when you return from a song. On a computer,
`/` searches, ↑/↓ (or j/k) move, Enter opens and `f` stars.

Versions are grouped once, on the server (each song has a `group_key`, kept up to date as songs
are added, renamed or re-filed), so the library, artist pages and "other versions" agree.

Offline, each device keeps a small index of everything you can see (about 95 bytes a song, under
10 MB for 100,000) and brings it up to date with only what changed (`GET /api/library/sync`). The
full text is kept for the songs you're likely to want: setlists, your own and shared songs you've
opened or starred, up to 2,000.

For scripts: `GET /api/library?scope=mine|shared|groups|friends|all&favorite=1&type=&instrument=&artist=&q=&sort=recent|opened|played|title|artist&limit=&cursor=|offset=`
answers `{rows, total, versions, start, next, snap, sections}`; pass `next` back as `cursor` for
the following page. `GET /api/library/facets` has the counts per filter. `GET /api/songs` still
lists whole songs (add `limit=` on a big library).
