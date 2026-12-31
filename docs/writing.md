# Writing and recording

The notebook, lyric tools, arranger, tab editor, recorder and albums.

## Write (the songwriter's notebook)

**Write** (in the top bar; on a phone under *More*) is a notebook for songs you're writing:
catch an idea, work it up into a draft, jam over it, and promote it to a song when it's ready.
Everything in it is private until you share it.

- **New idea**, guitar first: pick a key and tap its chords (you hear each one; they build a
  progression a bar each), or type them (`G D Em C`, `G . D . | Em C | %`), record a riff, or jot
  some words. *Start a draft* opens it in the editor; *Keep in the inbox* saves it for later.
- **Noodle**: it listens while you play and keeps the good bits (see [Noodle](#noodle-it-listens-while-you-play)).
- **Inbox**: ideas (progressions, words, recordings). Drag one onto a draft (or *Add to…*) to add
  it as a section, recordings and all, or start a new draft from it.
- **Albums**: the records these songs are for (see [Albums](#albums)).
- **Drafts**: a card each with its stage (idea, written, arranged, tracked, mixed, done), key, tempo, when it was
  last edited, its first chords and its structure in section colours.

### Noodle (it listens while you play)

One click from **Write** or **Home** (`/write/noodle`), then *Start listening* (or Space, or a
pedal). For when your hands are on the guitar and you don't know yet if it's anything.

- It never starts by itself. While it listens, *Microphone on* and a clock are at the top, and the
  tab's title says *Listening*. It stops when you say so, when you leave the page, or after two hours.
- **Keep that** (the big button, Space, Enter, K, or any pedal) saves the last two minutes, from
  where the playing starts. *Reaches back* makes that anything from half a minute to five. It keeps listening.
- **When you stop**, it's split into phrases and sorted: what you **came back to** first, with how
  many times, then what you played once. Play each, pick which time through was the good one, name
  it, *Keep* or discard it (with undo). Key and tempo are shown when they're clear, and "not clear"
  when they aren't.
- **What's kept** goes to your ideas as a recording (on the next connection, if you're offline), and
  from there *Start a draft*, *Add to…* a draft or *Listen* work as for any recording.
- **The rest stays on the device**: nothing is sent until you keep it. A session is deleted three
  days after it ended, or at once with *Delete it now*. If the tab closes or the browser crashes,
  the session is there when you come back, up to about the last second.

An hour takes about 300 MB on the device until it's cleared, and about half a minute to sort (Apple M1 Pro; ten
minutes takes a second or two). It hears *repeats*, not quality. It tells phrases apart by pauses of
a second or so, so a long unbroken jam is one phrase.

How well (`npm run eval:noodle` in `web/`: made-up sessions of riffs, strummed and picked chords and bass
lines, all in one key, played by the app's own voices with uneven time and touch):

| | Played well (39 min) | Played roughly: 12% of notes wrong or missing (25 min) |
| --- | --- | --- |
| Phrases cut in the right place | 157 of 159 | 98 of 102 |
| Two times through one idea, put together | 128 of 128 | 82 of 92 |
| Two different ideas in the same key, wrongly put together | 0 of 1032 | 0 of 664 |
| Ideas that came back, noticed (counted exactly) | 40 (40) of 40 | 24 (18) of 24 |
| Played once, called repeated | 0 of 40 | 1 of 24 |
| Tempo right / wrong / not clear | 56 / 0 / 24 | 25 / 0 / 25 |

A near twin is its weak spot: the same progression with one chord of the four changed is called the
same idea 23 times out of 36. The key is only given when the notes settle it: for common progressions half the
time (21 of 42, all right), and for the made-up ideas above rarely (9 of 80, of which 2 right, 5
the relative major or minor, 2 wrong), so take it as a hint. Real playing in a real room is messier than all of this.

### The draft editor (`/write/{id}`)

- **Song settings**: title, stage (see [Albums](#albums)), key (*chords too* transposes every chord with it), capo
  (with suggestions: the same sound with easier shapes), tempo (type it or *Tap*), time
  signature (the grid follows: 3/4 has three beats a bar, 6/8 six eighths) and feel (straight,
  swing, shuffle). The key is the key the chords are written in; with a capo it sounds higher.
- **Write / Arrange**: two views of the same draft. *Write* is the sections (below); *Arrange*
  is the song as played (see *Arrange*).
- **Structure strip**: every time through a section, in the order played, as wide as it lasts
  (tempo changes included), in its kind's colour, with the total bars and time; click to jump
  there, drag to reorder.
- **Sections**: name, kind, *×N* repeats, bars; duplicate, move, delete, or *plays Chorus again*
  (it follows the chorus as you change it). Each has notes and its own recordings.
- **Chord grid**: bars × beats. Click a cell and type (`Am7`, `D/F#`, `N.C.`; several chords
  lay out from there), Enter/Tab to move on (Tab at the end adds a bar), arrows to move,
  Shift+arrows to pick bars, ⌘C/⌘V to copy them (as text too), Shift+Delete to remove them,
  1–7 for the key's chords. An empty cell lets the chord before ring on.
- **Words**: a line each, chords sitting over letters exactly as the song text will have them.
  Pick a chord in the helper and click a syllable to drop it; drag chords along the line;
  click above a line to type one; type `[G]` before a word; paste a chord sheet ("chords over
  lyrics", or UG markup) and it's read into sections, chords and all.
- **Chord helper**: the key's chords with roman numerals, coloured by what they do (home, away,
  tension) and in any mode (minor, Dorian, Mixolydian, harmonic minor, Lydian, Phrygian); what
  tends to come next after the chord at the cursor; borrowed chords (♭VII, iv, ♭VI…);
  secondary dominants; colour versions (sus, add9, sevenths, inversions) with a diagram for
  guitar, ukulele or piano; and progressions to drop in (I–V–vi–IV, ii–V–I, 12-bar blues,
  Andalusian…). Tap to hear; *Hover to hear* plays them as the pointer passes.
- **Saving**: automatic (a second or so after you stop), with undo/redo (⌘Z, ⇧⌘Z). If the draft
  was changed somewhere else in between, the two are brought together (see
  [Writing with the band](#writing-with-the-band)). *Versions* (the clock button) keeps how it was
  every few minutes of editing: look at any, and put it back.
- **Make it a song**: the draft joins your library as a song (friends' feeds hear about it then).
  Its text is made from the sections, so the reader, stage mode, print and band mode show it
  like any song; *Open in Write* on the song page goes back to editing it.

### Writing with the band

None of this shows until a draft is shared. **Share** it with a person or a band as:

| | look, listen, play along | comment, record parts to suggest | change the song | share, delete |
| --- | --- | --- | --- | --- |
| **Can view** | yes | | | |
| **Can suggest** | yes | yes | | |
| **Can edit** | yes | yes | yes | |
| **Owner** | yes | yes | yes | yes |

*Can suggest* is what the picker starts on for a song you're writing. It's only for those: other
songs and setlists have *Can view* and *Can edit*. What's already shared stays as it was. Someone
in a band that can suggest who's also been given *Can edit* can edit.

- **Two people at once.** Everyone works in their own time; there are no live cursors. Others'
  changes show up within a few seconds without moving your cursor, undo, playback or a recording
  (while you record, they wait). Initials at the top show who else has it open. ⌘Z takes back
  only what you did. If you both changed the very same thing (one line, one chord, the
  key), yours is in the song, a note shows both with *Use theirs*, and theirs is in *Versions*.
- **Suggesting a part.** *Record a part*: pick what you play and where to come in, play along to
  the jam and the tracks, listen back, have another go, *Send*. Nothing leaves the device before
  that. The owner and editors find it under *Parts*: hear it in the song, on its own, or the song
  without it (nothing is saved by listening), then *Add to the song* (a new track, or one more
  take on one that's there) or *No thanks*, with a word if they like. Whoever played it sees which.
  A part counts towards the audio quota of whoever recorded it.
- **Ask for a part**: "bass on the chorus?", to anyone or one person. They get a *Record it* button.
- **Comments** are about the whole song, or pinned to a section's bars, a line of the words or a track.
  They show over the timeline and go where the section goes; tap one's place to play from there. If
  the section is deleted the comment stays and says so. Reply, mark as *Sorted*, open again; edit or delete your
  own (the owner can delete any).
- **Versions** say who changed what ("Sam changed the chords in Chorus, added a bass track"). Look
  at one next to the song now, *Name how it is now* ("Before the bridge rewrite"), or put one
  back, which can itself be undone. Named ones are kept for good, with the recordings
  they play (up to 50 a song). The rest thin out: the newest 20, then one an hour for two days,
  one a day for 60 days, one a week, at most 80. The version that lost in a clash, or that was there
  before a restore, is kept at least 30 days. If a recording was deleted for good, an old unnamed version says how many
  it's missing.
- **What's new**: a dot and a few words on the Write list and the band's page (*Being written*), and
  *Since you last looked* at the top of the draft. In the app only: no email, no push.

### The backing jam

*Jam* plays the draft with a band: guitar strumming (any of the strumming presets), bass (root
and fifth, held roots, driving eighths, walking), drums (rock, half-time, four on the floor,
shuffle, ballad, side-stick, 6/8, waltz, floor-tom pulse; a fill at the end of each section and
a crash into the next), percussion (shaker, tambourine, claps, cowbell) and keys (pad, piano
chords, piano pulse). *Auto* picks patterns to suit the time signature and feel.

- **Mixer**: pattern, volume, mute and solo per part; a count-in; the click; fills on or off.
- **Per section**: the drum button on a section changes what any part plays there (the chorus
  goes four on the floor with a tambourine, the bridge half-time) and can drop its fill.
- **Loop** the section you're on (*L*); tempo, key, feel and the mixer change live. A playhead
  runs along the strip and the grid.
- **Export WAV** renders the jam (the looped section, or the whole draft) faster than real time.
- Keys: *Space* play/stop, *L* loop, *←/→* a bar back or on, *1–7* pick up the key's chords,
  *Esc* put the picked chord down.

Everything is synthesised in the browser, nothing to download: the drums and percussion are
made from sine sweeps, filtered noise and metal-like partials (the whole kit is about a
megabyte of memory once rendered), the guitar, bass and piano are the app's own voices.

### Arrange (the song as played)

The *Arrange* tab lays the song out in time: which sections play in what order, and what's
different each time through. A draft without an arrangement plays its sections once each, in
order (as it always did); the first edit here writes that order down, each time through given
the energy its kind usually has.

- **Timeline**: a ruler (bars, beats, m:ss, and pills where the tempo, time signature or key
  changes, a wedge over a ritardando or accelerando, a fermata, a stop, the coda) over lanes:
  *Form* (a block per time through, with its energy), *Chords*, *Lyrics* (where each line falls),
  and a lane per part: *Guitar, Bass, Drums, Percussion, Keys, Riff* (the pattern each plays
  there, hatched where it's muted, an orange dot where this time has its own; a ✶ for the
  crash, a bar for the fill; the riff lanes' notes). Width follows the tempo map, so a slower
  bar is wider and a held one twice as wide.
- **Editing**: click a block to pick it (shift-click for more), drag it along the Form lane to
  move it. *+ Section* plays a section again or adds a new one. The panel under the timeline
  sets, for that time only: the section it plays, a label ("last" → *Chorus (last)*), how many
  times, the key (±11 semitones), a tempo from here on, a gradual change to another tempo over
  its last bars, a time signature from here on, the energy, the ending (*Hold* the last chord,
  *Stop* on the last downbeat, *Coda*), and per part its pattern and mute; for the drums a
  density (1–5), the fill (down the toms, snare roll, a whole-bar build, kick pickup, toms, none)
  and the crash on the 1. *Split* cuts a time through at the ruler's cursor (between repeats, or
  the section itself in two); *Shape energy* sets every energy from the kinds.
- **Energy** 1–5 moves what the parts play: 1–2 thin out (held roots, an arpeggio, a pad, sparse
  drums), 4–5 fill in (driving eighths, octaves, piano, tambourine, busier drums, a crash).
  Defaults: intro and verse 2, pre-chorus and bridge 3, chorus 4, the last chorus 5. A part
  picked for that time (or the section) wins over the energy.
- **Playing**: *Space* plays (from the loop, the picked block or the cursor), drag on the ruler
  to loop a stretch (snapping to bars or sections), click it to jump; the playhead moves
  smoothly and the view follows. *L* loops the picked blocks, *⌘D* duplicates, *⌫* deletes,
  *S* splits, *1*–*5* set the energy, *←/→* pick the next one, *+/−* or ⌘-scroll zoom.
- **On a phone** the same arrangement is a list: tap one to change it, move it up or down,
  play from it; the jam bar stays at the bottom.

The **tempo map** (`lib/write/arrange/tempo.ts`) is the one place that knows where a bar is in
time: the jam's clock steps cell by cell through it (sample-accurate across changes: tested over
240 bars of tempo, ramp and meter changes), and the playhead, the ruler, the WAV bounce, the
MIDI tempo events, Listen's grid (the tempo and meter the section is first played at) and the
draft's length (saved as the song's duration, so setlists add it up) all read it.

### The tab editor

Each section can have up to four **riff lanes** (*+ Guitar tab*, *+ Bass tab*, *Tab from a
song…*, or *Use as riff* in Listen), each with a name, an instrument and tuning (standard,
drop D, E♭, DADGAD, open G, 7-string, 4- and 5-string bass, drop-D bass) and a capo. *Edit tab*
opens a grid editor; the tab drawn by alphaTab underneath follows every keystroke.

- Type a fret where the cursor is (two digits quickly make 10–24); ←/→ move by the note value,
  ↑/↓ across strings; type on another string at the same spot for a chord.
- *Shift+1…5* whole, half, quarter, eighth, sixteenth (*Shift+6* thirty-second); *.* dots it,
  *T* makes it a triplet (the grid turns to triplets); *-* is a rest; *L* ties a note to the one
  before on its string.
- Techniques: *h* hammer-on, *p* pull-off, */* and *\* slides, *b* bend (½, full, 1½, 2), *r*
  release, *~* vibrato, *x* dead note, *m* palm mute, *<* natural harmonic.
- *Shift+←/→* selects; *+*/*_* transpose it (refingered close by), *⌥↑/↓* move it to another
  string at the same pitch, *F* plays a note elsewhere on the neck.
- ⌘C/⌘V copy and paste a bar, ⌘D duplicates it, ⌘I puts an empty bar in, ⌘⌫ takes one out;
  ⌘Z/⇧⌘Z undo within the editor (the draft's own undo works too). Each note sounds as it's
  typed; *Enter* plays the section with the jam and a playhead runs through the tab.
- *Tab from a song…* picks a song in the library with a score file, one of its guitar or bass
  tracks and a bar range; alphaTab reads it and the bars come in with their techniques.

The jam plays guitar lanes as the *Riff* part (dead notes click, palm mutes are short, bends
bend, hammer-ons land softer, ties ring on, harmonics sound their harmonic) and a bass lane as
the bass line (*Custom*). In the song's text each lane is an ASCII tab block with its name.

### Exporting the arrangement

*Export* in the Arrange view writes the song as played:

- **MIDI** (format 1): a conductor track with the tempo map (a tempo event per beat through a
  gradual change or a hold), the time signatures, section markers and the title; a track per
  part (guitar as strummed or picked, each riff lane, bass, keys) with General MIDI programs;
  drums and percussion on channel 10 with GM drum notes; the words as lyric events.
- **Guitar Pro 7** (`.gp`, through alphaTab's model and its Gp7Exporter): tab and notation per
  part with tunings and capo, chord names, section markers, the words on the guitar track,
  tempo and meter changes, a fermata on a hold, and the techniques.
- **MusicXML** 4.0: chord symbols (`<harmony>`), the words, tab (string, fret, staff tuning),
  techniques, rehearsal marks, tempo and meter changes; drums are left out.
- **WAV**: the jam bounced through the same tempo map (the loop, if one is set).
- **alphaTex**: the score as text.

Each is tested by reading it back: the MIDI with a small reader (bar starts land where the tempo
map puts them, to the millisecond), the Guitar Pro and MusicXML files with alphaTab's importers.
The text of the song follows the arrangement too: sections in the order played, *Chorus x2*, a
section played again collapsed to its heading (UG style), and cues like *(Tempo 80)*, *(In 3/4)*,
*(Up 2 semitones)*, *(To 70 BPM over the last 2 bars)*, *(Hold the last chord)*.

### Recordings

*Record* (on the notebook, on any section, or for the whole draft) records from the microphone
with the browser's own recorder (Opus in WebM or Ogg; AAC in MP4 on Safari), echo cancelling,
noise suppression and auto gain off (they eat a guitar), with a level meter and an optional
count-in and click. Recordings go to the server's file store (in backups, deleted with the draft),
are served only to people who can see the draft, and can be renamed or deleted. Up to 40 MB a
recording; each person has `TABERNACLE_AUDIO_QUOTA_MB` (4096 by default, shared with the
recorder's takes below). The admin dashboard shows how much recordings take.

### The recorder (audio tracks)

*Arrange → + Track* adds an audio track (vocal, acoustic, electric, bass, keys, other; up to 8)
under the part lanes. Arm it (the red dot), press **R** or the record button, and play over the jam.

- **Input**: pick the device, and input 1, input 2 or stereo of an interface; *Check the level*
  shows a meter that warns when it clips. The browser's echo cancelling, noise suppression and
  auto gain are off. *Hear yourself* (off by default) plays the input back through the track's
  effects: headphones only, or it feeds back, and it's late by the output latency.
- **Where it records**: *From the cursor*, *Punch in* (only inside the loop region), or *Loop
  takes* (round and round the loop, a take each pass). A count-in, or 1–2 bars of the song first.
- **Takes**: recording over something keeps what was there as another take of that piece. Click a
  region to see its takes one above the other, and drag along one to use it for those bars;
  joins crossfade by themselves. Nothing edits the audio: trims, splits, fades and picks are
  all in the draft, with undo. A take that's on no track waits under *Recordings not on the
  timeline*; deleted ones can be brought back for two weeks.
- **Editing**: drag a region to move it, its edges to trim, its top corners to fade; *S* splits
  at the cursor, *⌘D* duplicates, *⌫* deletes; snap to bar, beat or off, nudge by 1 or 10 ms.
  Regions belong to a section and move with it. **Audio is never stretched**: change the tempo
  and a region starts in the right bar but keeps its own speed, and is flagged.
- **Mixer**: tracks and jam parts side by side: fader, pan, mute, solo, meter. Each track has an
  amp (Clean, Crunch, Lead, Bass, with a speaker cabinet) for a guitar plugged straight in, EQ,
  compressor, delay in time with the song, and reverb, with presets. The master has a limiter.
- **Rough mix** (in the mixer): a starting mix in one press; see [below](#a-rough-mix-in-one-press).
- **Mix down** (*Export → Mix down*, or *Mix it down* in the mixer): MP3, WAV (16 or 24 bit) or a zip of stems, the song or just
  the loop, up to 12 minutes. *Attach it to the draft* gives everyone who can open the draft a
  play button, and the song page too (one mixdown a song; the next replaces it). It's a small MP3, or in full quality (FLAC, about
  10 MB a minute) to master an album from; that's on by itself for a song on an album.
- **Section recordings** can be put on a track, and a take sent to *Listen*.
- **On a phone**: play, mute, solo, the mixer, and recording a take. Editing regions needs a
  wider screen.

**Calibrate first** (*Input → Measure*). Sound takes 10–300 ms to leave the speakers and come back
in, and the browser can't say exactly how long. The app plays eight chirps, hears them back (the
laptop's own speakers and microphone will do; or hold a headphone to the microphone, or loop a
cable) and moves every take back by the median. It's remembered on the device per input and
output pair. Without it the browser's own figure is used, usually 5–40 ms off, and the panel says
so; *By hand* adjusts it. Bluetooth headphones add a lot of delay that also drifts: use a cable.

**Storage.** A take is written to the device as it's played (the browser's private file system,
or IndexedDB), so a closed tab or a crash loses nothing: the draft offers it back. It's then packed as
24-bit FLAC, about 4.5–5.7 MB a minute in mono, and uploaded in the background in pieces,
carrying on where it stopped. The device keeps a copy to play offline, up to 2 GB or a fifth of
what the browser allows, dropping only audio the server has. Signing out warns about takes not
yet uploaded; they stay on that device until the same person signs in there again. A take can be
`TABERNACLE_TAKE_MAX_MB` (256) and counts towards the `TABERNACLE_AUDIO_QUOTA_MB` of whoever recorded it.
Backups include the audio. A reverse proxy has to let 2 MB request bodies through.

The MP3 encoder is [lamejs](https://github.com/shijinyu/lamejs) (`@breezystack/lamejs`, unmodified,
[LGPL-3.0](https://www.gnu.org/licenses/lgpl-3.0.html), from [LAME](https://lame.sourceforge.net)),
in a file of its own that's fetched the first time an MP3 is made; its notice is served at
`/licenses/lamejs.txt`. Everything else here (FLAC, effects, amps, reverbs) is the app's own code.

### A rough mix in one press

*Mixer → Rough mix* listens to every part and sets the mixer: how loud, where between left and right,
and light effects. It takes 15 to 45 seconds and is one undo step. Only settings change, never a
recording. Then it lists what it did and why, and plays the fullest stretch *before* and *after*,
equally loud, because louder always sounds better.

It goes by fixed rules, the same every time:

- **Levels.** What leads (the vocal, else the tune) sits in front, and everything else a set
  amount under it: drums 2 dB, bass 3.5, acoustic guitar 5.5, other guitars 6, keys 7, a little more when
  there are two of the same. If the lead still doesn't come out on top while it's going, the rest comes
  down by up to 3 dB more. If it was recorded too quietly to come up that far, the rest comes down to it.
- **Places.** The lead, bass and drums in the middle; guitars and keys to the sides, doubles opposite each other.
- **Effects.** A low cut where a part has no business being low, small tone changes (4 dB at most) where it's
  boomier or harsher than its kind usually is, light evening-out if its loud and quiet bits are far apart, and a little
  reverb. Amps and delays are yours: they're never touched.
- **The master** so the song comes out around −16 LUFS (loudness as people hear it), with the limiter on.

**What you set stays.** A fader, pan or effect you've changed by hand is left alone, and the rest is
balanced around it. So are the places and effects of a sound template; its levels do change, as they
were for other recordings. *Do those too* starts over with everything. Muted tracks stay muted, and
solos are turned off (it says so). Making it again after recording more only redoes its own settings.

It also says what a mix can't fix: a take that was recorded too loud and crackles, one that's very
quiet or noisy, a silent one, or the jam's bass playing along with yours. It's a place to start, not
a finished mix: use your ears.

### Recording the parts, one after another

**Record the parts** in a draft with audio tracks (a sound template brings them) fills the
screen with what you need to read from where you're standing: the part, the section and bar, the
count-in, the chords and words coming up, the level. You press one of two things; it works out the rest.

- It starts with the first part that has no take, over the whole song once, or over a section round
  and round (a take each time). When you stop, it plays back.
- **Keep** goes on to the next part that needs a take. **Another go** records again at once; it never
  deletes anything, the earlier takes stay on the track. **Skip for now** comes back to it later.
  **This song doesn't need it** settles a part for good, until you click it back.
- While going round, *Keep take 2* marks the take to hear. In the first moments of a round it means the
  one that's just finished. Afterwards pick any of them, by click or number.
- Leave any time: every take is in the draft as soon as you stop, also offline, and you come back to
  the same part, section and settings (on that device). A take cut short by a crash is offered first.
- It only asks for a latency measurement if this input has none (*Not now* is remembered), and only
  mentions clipping, silence or Bluetooth when it happens.

| | Keys | Two pedals | One pedal |
| --- | --- | --- | --- |
| Ready | R record, N skip, X not needed | first: record, second: skip | press: record, twice: skip |
| Counting in | Space or Esc stops it, nothing's kept | either stops it | press stops it |
| Recording | R stop, K keep this take | first: stop, second: keep this take | press: stop |
| After | K keep, A another go, P play back, 1–9 pick | first: keep and next part, second: another go | press: keep, twice: another go |
| A part of the song done | Space: the next section | first | press |

Space, Enter, → , ↓ and Page Down are the first pedal; Backspace, ←, ↑ and Page Up the second, so a
page-turner pedal works as it is. For any other, *Pedals and input → Change* and press the pedal. With
one pedal, a press where two would mean something else waits half a second; stopping never waits.
Noodle uses the same pedals.

### Lyric tools

*Lyric tools* (in the song settings; remembered) looks at the words as you write. Everything runs
in the browser, in a worker, offline after the first use; nothing is sent anywhere.

- **Syllables** per line in the margin (`?` when a word had to be guessed). A line that's 2
  syllables off the same line in the other verse goes orange, 3 or more gets a soft highlight;
  hover for the other line's count. Words with two ways to sing them ("every", "fire") count
  either way. A section with no twin compares lines that rhyme with each other instead.
- **Rhyme scheme**: a coloured letter per line (A, B, C…), slant rhymes lighter; a grey letter
  rhymes with nothing above it. "hold me" / "told me" rhymes on the stressed word.
- **Stresses**: a dot under each stressed syllable (fainter for secondary stress).
- **Fit**: with the cursor on a line, a strip shows how its syllables might fall on the beat:
  the line gets its share of the section's bars, chords written over the words land on
  downbeats, syllables go an eighth apart with stressed ones moved up to the beat. It warns
  (quietly) when a line is crowded (over 4 syllables a beat, or 7 a second, at the tempo) and
  when a chord change lands on an unstressed syllable next to a stressed one.
- **Hints** (dismissible, remembered per draft on the device): well-worn rhymes (fire/desire,
  heart/apart, baby/maybe…) and stock phrases, a word used 3+ times in a verse, a word rhymed
  with itself, and whether the title is sung in the chorus.

The **Words** tab next to the chord helper (a bottom sheet on a phone):

- **Rhymes** for a word: double-click it in the lyrics (or select a few words). With the
  cursor on a line it shows rhymes for the line above (↑) or this line's end (→); or type
  anything. Grouped as perfect rhymes, near (slant) rhymes, multi-syllable rhymes
  ("fire away" → "higher day", "lonely" → "phone me"), assonance and consonance; then by
  syllables; commonest first (*Common words* hides the rare ones). Click one to put it in: it
  replaces the selection, or goes in at the cursor. `fi*` or `*ight` lists words by spelling.
- The word's **syllables and stresses** (re·mem·ber ○ ● ○) and pronunciation.
- **Related words** (a loose thesaurus) for a single word.
- The draft's **word bank**: words and phrases kept for later (*Save to word bank* keeps the
  one you're looking at). It's saved with the draft but isn't part of the song's text.

On **/write**, *Rhyme lookup* is the same rhyme finder on its own, for when you're fiddling on
the guitar.

How rhymes are worked out: a word's pronunciation comes from the dictionary (or, for words it
doesn't have: a number read out, hyphenated parts, an ending on a known word, two words run
together, and last a guess from the spelling, marked *guessed*). The rhyming part is the
sound from the last stressed vowel on. Same sounds = perfect (identical if the consonant
before matches too: leave/believe); same vowels with consonants that sound alike (T/D, M/N,
one added or dropped at the end) = near; same vowels otherwise = assonance; same consonants
after another vowel = consonance. Multi-syllable rhymes match from the stressed vowel before
the last (one unstressed vowel may differ), as one word or two.

**Data** (all in `web/src/lib/lyrics/data/`, loaded only when lyric tools are used and kept by
the service worker after that):

| File | What | Size (gzip) | Source and licence |
| --- | --- | --- | --- |
| `cmudict.bin` | 126,000 words: pronunciations, how common | 740 KB | [CMU Pronouncing Dictionary](https://github.com/cmusphinx/cmudict) (BSD-style, `LICENSE-cmudict.txt`); commonness from [SCOWL](http://wordlist.aspell.net/) size levels (permissive, `LICENSE-scowl.txt`) |
| `related.bin` | related words for 16,700 common words | 1.2 MB | [Moby Thesaurus II](https://www.gutenberg.org/ebooks/3202) (public domain, `LICENSE-moby.txt`), common words only, ranked by how related they look |

Commonness is SCOWL's size level (10 = the most common words … 95 = rare; not listed = rarer
still); within a level, closer rhymes and shorter words come first. To rebuild the files
(they're committed, so builds stay offline), download the three sources and run
`node scripts/lyricdata.mjs --cmu cmudict.dict --scowl scowl-2020.12.07/final --moby mthesaur.txt`
in `web/`.

### Listen (recording to chords, notes and tab)

*Listen* hears a recording and writes it down: the notes, the tempo and beat, the chords bar by
bar, and tab. It's on every section (next to *Record*), on the draft's own recordings, and on
**/write** (in *Record* mode, and on recordings in the inbox), where *New draft from this* starts
a draft with the tempo, key, chords and riff. Pick one of the draft's recordings, record one
there and then (with the count-in and click on, Listen takes the beat from the click), or open
an audio file. Up to 60 seconds at a time (a *From* control picks where, in longer ones).

- **Single notes / Chords / Auto.** Single notes (a riff, a bass line, humming) go through the
  tuner's pitch detector (fast: under a second for 20 s). Chords use Spotify's
  [Basic Pitch](https://github.com/spotify/basic-pitch) note model (polyphonic) with
  TensorFlow.js in a worker. *Auto* looks at how clean the pitch is and picks.
- **Tempo and grid**: from the click if there was one, else worked out from the attacks
  (it leans to the draft's tempo when the playing could be read twice as fast or slow);
  change it, halve or double it, tap it, or move the downbeat a beat at a time. Notes snap to
  1/8, 1/16 or triplets, straight or swung, as hard as *Snap* says.
- **Chords** are named per beat from the notes (and the audio itself), matched against major,
  minor, 7, maj7, m7, sus2, sus4, dim, aug, add9 and power chords, with slash basses, then
  smoothed over the song so they change on bar lines and half bars (*Any beat* lets them change
  anywhere; *Plain triads* keeps to major, minor and power chords), and spelt for the key.
- **Tab**: each note is given a string and fret for the whole riff at once (a path that keeps
  the hand in one place, uses open strings low down, stays within a four-fret stretch, and
  uses the chord library's shapes when a chord is strummed), for guitar in standard, drop D,
  half step down, DADGAD or open G, with a capo; or a 4-string bass.

The panel shows the notes over the waveform with the chord lane on top, plays the recording or
what was heard (A/B, from where you click), and draws the tab. Then *Use chords* puts a range of
bars into the section (replacing, or only filling bars without chords), *Use as riff* puts the
notes under the section as a **riff lane**, and *Save as* writes MIDI, Guitar Pro 7 or alphaTex.

A section's riff shows as tab under its words, plays in the jam as the **Riff** part (its own
mute, volume and voice: its instrument, guitar, bass or piano; it loops over the section, at
the jam's tempo), and goes into the song's text as an ASCII tab block, so the song page, tab
playback and exports have it. *Edit tab* opens the tab editor (see *The tab editor*). Changing
the draft's key moves riffs too.

**What works well**: clean recordings close to the instrument: an acoustic guitar close-mic'd
or a DI'd electric, single notes, strummed or picked open and barre chords, a bass line,
humming or a sung melody. **What doesn't**: dense, distorted guitars (power chords come through
as roots, palm-muted chugs lose notes), full-band mixes, drums, a room full of reverb. Fast
legato and bends come out as the notes they land on.

How well (`npm run eval:listen` in `web/`: clips synthesized with the app's own guitar, piano
and bass voices and a hummed voice, heard by the real engine; notes count when the pitch is
right and the onset within 50 ms):

| Clip | Notes F1 | Chords per bar | Tempo |
| --- | --- | --- | --- |
| Open chords strummed, G D Em C | 85% | 100% | exact |
| Single-note riff with a slide and a bend | 97% | | exact |
| Power chords in drop D, palm-muted, overdriven | 65% | 75% | 0.2% off |
| Hummed melody with vibrato and glides | 96% | | exact |
| Fingerpicked arpeggios, Am C G E | 63% | 100% | exact |
| Piano chords, half notes | 93% | 100% | heard at half (the chords move in halves) |
| Bass line, root and fifth | 97% | | exact |

Speed (Chrome, Apple M1 Pro): a 22-second strummed clip takes 2.4 s the first time (model load
included) and 2.1 s after; a 9-second riff in single notes 0.2 s. The page never waits on it.
The note model runs on WebAssembly (SIMD); WebGL is used if WebAssembly won't start.

What it downloads, the first time chords are heard (then kept by the service worker, so Listen
works offline): the model (`web/dist/listen/basic-pitch/`, 917 KB: 742 KB of weights, 175 KB of
graph), TensorFlow.js (about 760 KB of script) and its WebAssembly engine (425 KB). The panel
itself is 26 KB. The model is Spotify's Basic Pitch (Apache-2.0, its `LICENSE` is served next to
it), taken from the `@spotify/basic-pitch` npm package at build time; TensorFlow.js is
Apache-2.0. The post-processing (turning the model's output into notes) is a port of Basic
Pitch's own.

### Albums

An album is a home for songs you're making together: what's on it, how far along each one is, how
they sit next to each other, and what they share. Make one in **Write** with *New album*; open it
at `/write/albums/{id}`.

- **Goal and dates.** The *RPM album* preset is for the [RPM Challenge](https://rpmchallenge.com):
  February 1 to the March 1 deadline of the year you pick, met by 10 tracks *or* 35 minutes. There's
  also *RPM EP* (4 to 9 tracks, or 15 minutes), *RPM single* (1 to 3 tracks) and *My own* (any goal
  and dates, or none). RPM closes at 11:59 pm on March 1 in the last time zone to get there
  (UTC−12), which is 11:59 UTC on March 2; you see that moment in your own time. All of it can be
  changed under *Details*.
- **Tracks** are songs (your drafts, songs in your library, ones shared with you) or placeholders:
  a working title and a note for a song that doesn't exist yet ("slow closer"). *Start this song*
  turns a placeholder into a draft with its title, key and tempo and the album's sound. A song can
  be on several albums. Taking a track off, or deleting an album, never deletes a song.
- **The top** has tracks and minutes against the goal (planned, and done), the days left, and how
  many songs are left to finish at what pace. With more planned than the goal needs, it names what
  you could leave out and still meet it (the least finished first). Lengths with a ~ are estimates;
  a song that's only an idea counts as 3:30.
- **Board**: every track by stage, with its key, tempo, length and what it hasn't got yet ("no bass
  take", "2 sections without words"). Change a stage from its menu, or drag the card to a column. If a
  song uses takes played before the album's start date, its card says so (RPM wants recordings made
  in February, though older work may be finished then); nothing is blocked.
- **Map**: the running order, with each track's key, tempo, energy, mood and length, the energy
  drawn as a curve, and the key relation and tempo jump between neighbours, as in setlists. Drag
  the handle to reorder (touch works), or use the arrow keys on it. Placeholders can have a key,
  tempo, energy and mood, so a gap can be planned before there's a song for it. A song's energy
  comes from its arrangement unless you set it.
- **Worth noticing**: plain rules over the map, no more: three neighbours in the same key at a
  similar tempo, a run of quiet or loud songs, no quiet (or loud) song yet, one time signature,
  narrow tempos, all major or all minor, opening and closing in the same key. Dismiss any of them;
  they can be shown again.
- **Brief**: the theme, sound rules ("no cymbals"), reference tracks (typed, or from your library)
  and the album's own words and images. In a draft that's on an album, the album's name opens the
  brief, and *Words* lists the album's words under the song's own; the two are kept apart.

**Stages.** A song has one stage: idea, written, arranged, tracked, mixed or done. Unless you set it,
it follows what's in the song:

| | when |
| --- | --- |
| Written | two sections or more, all with chords (or a riff), and words where they belong |
| Arranged | the same, with an arrangement |
| Tracked | two tracks or more, all with something on them, a vocal among them if there are words. Tracks the song doesn't need don't count, and with one marked like that a single recorded track will do |
| Mixed | the same, with a mixdown of the song as it is now |
| Done | when you say so, or make it a song |

A mixdown is out of date once the song would sound different: a level, an effect, another take, the backing
band, a chord it plays, the tempo. It's said beside the mixdown, on the album and by *I have 25 minutes*, and
undoing the change clears it. Words, notes and names don't count, nor does anything that's muted. A mixdown
made before the app kept track of this only counts as old when something was recorded after it.

It's the same stage in the notebook, the editor and on every album: changing it in one changes it
in all. The first option in the menu goes back to following the song.

**Finishing it.** The *Finish* tab takes the album from mixdowns to files.

- **Master the album** sets the songs against each other, from each one's latest mixdown. A mixdown is
  never changed: a master is a few numbers, applied whenever it's played or exported.
  - *How loud*: **Even** (−14 LUFS) unless you pick another. It's what the big streaming services play
    everything at, so nothing is squashed only to be turned down again. **Gentle** is −16, **Loud** −11, and **As mixed**
    only brings down peaks that would distort.
  - Quiet songs stay quieter, by 1.5 dB for each step of energy under the middle.
  - A song much boomier or brighter than the rest is nudged half the way, by 2 dB at most.
  - Peaks stop at −1 dB, which leaves room for what MP3 adds. They're never held down by more than 5 dB:
    a song that would need that stays quieter, and says so.
- **Song by song** shows what was done, and which songs stick out and why. *Hear the join* plays the end of a
  song into the start of the next, *Hear every join* all of them. The sliders button sets where a song starts and
  ends, its fades, the quiet after it (2 seconds unless you say), and half a dB louder or quieter.
- A master is marked **out of date** when the song's been mixed down again or a setting has changed, and
  *Master 1 song* does just that one. *Do them all again* sets every song against the rest afresh. If the mix itself has
  changed since its mixdown, the song says so here: mix it down again first.
- **Before you export** lists what's worth a look: the goal, songs without a mixdown, old mixdowns and
  masters, takes from before the start date, missing titles. It never stops you.
- **Export the album** makes one zip with numbered files in album order: MP3 (320 kbit/s), FLAC (24 bit) or
  WAV (16 bit), any or all, at 48 kHz, with title, artist, album, number, year and cover in them, and a text file with the track list,
  lengths and lyrics if you like. A cover is a JPEG or PNG; it's kept at up to 1600 pixels, without what else
  was in the file (such as where a photo was taken).
- **One song to send** is an MP3 of at most 10 MB, as the RPM Challenge asks, in the best quality that
  fits. It warns at 7 minutes.

It all happens on your device, a song at a time. Stop, or close the tab, and what's finished is kept:
the same button carries on. Exported files stay on the device for three days, or until you clear them or sign out.
Tabernacle publishes nothing: the public link the challenge asks for is yours to make, on a site you choose.

**Sound templates.** *Sound* in a draft's settings keeps its setup under a name: tracks (name, kind,
volume, pan, effects), the master, and the backing jam (parts, patterns, mixer, count-in, click,
fills). No recordings are in it. Pick one as an album's *Sound for new songs* and every song started
from the album begins with it. You can also put one on a draft you've begun: you see what
changes first, tracks are matched by kind and name (or by kind, if there's only one of it), others are left alone, and
missing ones are added up to the limit of 8. Recordings aren't touched, and it's one undo step.
*Update from this song* brings a template up to date; songs that used it stay as they are.

Albums (their covers too) and templates are private to you, and can't be shared (share the songs). If a song shared
with you is taken back, its track stays in place without its title or anything about it.

### A working session: "I have 25 minutes"

**I have 25 minutes** (on Write, on an album's page and on Home) picks one thing to do with the time
you have. Say how long (10, 25, 45 or anything else) and whether you can be loud. Both are
remembered, so next time it's one press and **Start**, which opens the exact place: recording on the
right part, the section without words, the arranger, a rough mix, the mixer, an album's *Finish* tab or Noodle. From an album's page it
only looks at that album.

**Something else** shows the next best; *See more* lists the others. **Quiet** leaves out singing
and playing out loud. A part whose track has its amp on is plugged straight in, so that can still be
suggested. With only noisy parts left, it offers listening back.

What it goes by:

- What each song is missing, as on the album's board. The nearer a song is to done, the sooner it
  comes up, most of all when one part or one mix finishes a stage.
- The deadline. Early on, starting songs and writing count for more; the later it gets, or the
  further behind, the more finishing counts. In the last four days it starts nothing new. Songs the
  goal can do without wait.
- Before an album's start date it writes and prepares. A take then would count as early.
- What fits your time, what you left half done, and your notes to yourself. After a few sessions
  running on one song with nothing finished, another gets a turn.

Times are **a guess** until you've finished three of the same kind (three parts, three sections of
words); then they go by your own last ones, and say so.

**While it's on**, the header shows the time left. It makes no sound, and doesn't change or open
anything while you're recording. In the last three minutes it says to wrap up. Press it for what's
next in the time that's left, ten more minutes, or **Wrap up**. Reloading or closing the laptop
loses nothing. A session ends by itself 15 minutes after its time if you've stopped, or after 90
minutes of nothing.

**Wrapping up** shows what got done, worked out from the songs, and takes an optional note to
yourself ("capo 2, slower"). The note comes back the next time that song is suggested. Skip it if you
like.

Sessions and notes are only yours: nobody you share a song with sees them. They're in *Download my
library*. Offline it suggests from the drafts saved on this device, leaves out what needs the server
(starting an album's placeholder, using an idea), and sends the session later.

### Privacy and sharing

Drafts are private: they don't show in your library for friends or bands you share it with, in
anyone's search, recommendations or Home, or on the feed. Share one like any song (people, a
band, a link) and it shows for them: the first share puts one "shared a new song idea" card on
the feed of friends and bandmates who can open it. A setlist can include a draft (the band can
open it there). Copying a shared idea puts a copy in your own notebook.

Comments, suggested parts, versions and who's there are only for the owner and the people and bands the draft
itself is shared with. Someone who can open it another way (a setlist, a friend's library, a
public link) sees the song and nothing of these; nor do they show in search, the feed or a copy. Someone
taken out of a band, or no longer shared with, loses all of it at once; parts of theirs that
were added stay in the song. If an account is deleted, its comments and parts stay as
"someone who's left". Everything is in the server's backups.

### Offline

A draft opened once can be edited offline: edits are kept on the device (IndexedDB, a database
per person, deleted on sign-out) and brought together with what others did when the server is
back, by the rules above. If you can't edit it any more by then, what you wrote isn't lost:
*Keep mine as a new draft*. Takes on audio tracks, and parts to suggest, can be recorded offline too, and go up
later. Noodle works offline as well, and sends what you kept later.
Comments, versions, new drafts, ideas and recordings in the Write view need a connection.
Albums and templates you've loaded can be read offline, and a template put on an open draft (it's
an edit like any other); changing an album, starting a song from one and saving a template need a connection, and so does mastering or exporting an album.
