# Reading and practising

Home, search, and everything on the song page.

## Home

The app opens on **Home** (`/`; the library is at `/library`), built to get you playing in one
tap. Each section hides when it's empty:

- **Live now**: a band-mode session one of your bands was invited to, with a big *Join* button
  (it replaces the small banner on this page).
- **Continue**: the last six songs you opened, one per song, with your transpose and capo, the
  instrument, and when you last played it. It opens the exact version you were on.
- **Upcoming** gigs and **setlists**: a setlist can have a gig date (and time), a venue and notes
  (*Add a gig date* on the setlist). Gigs show soonest first with a countdown ("In 3 days") and
  drop off Home once they've passed; then your recently changed setlists, and those shared with
  you or your bands. ▶ plays it, the frame icon opens stage mode, and the radio icon starts band mode.
- **Favorites**, one card per song, opening on your instrument's version.
- **Your album**: the one you're making (see [Albums](writing.md#albums)): tracks and minutes against its
  goal, and the days left. It's the album with the nearest deadline (up to a week past), else the
  one changed last; an album that's put away doesn't show.
- **Your bands**, with what's new since you last looked: songs and setlists shared with the band,
  and songs band-mates added to libraries they share with it. Opening the band marks it seen.
- **Recently added** (the last 60 days, including songs that reach you through a band) and
  **Haven't played in a while**: favourites and songs you haven't opened for 60 days, a
  different few each day.
- **For you**: a few songs picked for you from what friends and bandmates share (see
  [Friends](sharing.md#friends)), each with why.
- **Friends**: the latest five things from the [friend feed](sharing.md#friends), a dot when there's
  something new, and friend requests waiting for you.
- Quick buttons for search, the tuner, the metronome, importing and a new song.

Cards show the recording's album art when [Navidrome](playing-along.md#playing-along-navidrome) has the song,
otherwise the artist's picture, otherwise a soft colour. The server sends all of it in one
request (`GET /api/home`), and the app keeps the last answer on the device, so Home opens
instantly and works offline (put together from the saved library if it has never loaded).
Gig dates go into library exports.

On a desktop the top bar has **Home · Library · Write · Setlists · Bands · More**; *More* holds
Friends, Artists, Import, the tuner and the metronome, and takes the name of the page you're on.
Light or dark is in the account menu. On a phone the tab bar has **Home · Library · Setlists · Bands · More**; *More* holds Friends,
Artists, Import, the tuner and the metronome (and shows a dot when there's a friend request or
something new in the feed).

## Search

Press `⌘K` / `Ctrl+K` or `/` anywhere, or tap the magnifier in the header, to search every song
you can see (yours, songs shared with you, your bands' songs and band-mates' shared libraries) by
title, artist, **lyrics** and **chords**, plus your setlists, artists, bands and your own notes.
Results come in sections; `↑` `↓` and `Enter` pick one, and a lyric match opens the song scrolled
to that line. The library's *Search lyrics & everything →* link opens the same search.

| Type | Finds |
| --- | --- |
| `wonder wall` | every word, as a prefix (`wond` works) |
| `"bring it home"` | that exact phrase |
| `G D Em C` | songs with those chords in that order; `Cadd9` finds a chord anywhere |
| `-live` | songs without that word |
| `artist:` `title:` `lyrics:` `chords:` | one field only, e.g. `lyrics:"na na"`, `chords:"Am F C G"` |
| `type:bass` `key:Am` | an instrument (chords, tab, bass, ukulele, drums, piano…) or a key |
| `in:mine` `in:shared` `in:band` `is:fav` | where the song comes from; favourites |

Title matches rank above artist, then chords, then lyrics, and your own songs, favourites and
songs you've opened lately come first. A typo with no matches offers the closest title or artist
("Did you mean…"). Offline, the same search runs over the songs saved on the device, with a note
saying so. On a phone the search fills the screen and its button sits in the top bar, so the tab
bar keeps its five tabs.

## Instruments on one song page

The versions of a song (the same UG song, or the same title by the same artist) show as tabs at
the top of its page: **Guitar · Bass · Ukulele · Drums**, only the ones you have, each with its
number of versions and best rating. Guitar covers chords and tabs, with a *Chords / Tab* toggle
when there are both. Inside a tab, **v1 ★4.8 · v2 …** picks a version (best rated first, by a
vote-weighted rating). Both spellings of a type count the same (UG's "Bass Tabs", the editor's "Bass").
The server works out a song's versions over everything you can see (your songs, shares, bands),
so nothing private shows up; offline, the saved library stands in. In the library and on artist
pages, songs with several versions show an icon per instrument.

The instrument tab you pick last is remembered (on this device). Opening a song from the library,
a band's library or an artist's song title then lands on that instrument's version when the song
has one, with a "Showing the Bass version · switch to Guitar" note: a bassist opening *Come
Together* gets the bass tab. A specific version (a version chip, a setlist, a link) always opens
as it is. With no tab picked yet, a default instrument of Bass or Ukulele counts.

For songs from UG, **Missing: Bass · Drums** links to a search for the song on Ultimate Guitar:
import the version you want there with the bookmark and it joins the song by itself.

**Bass mode** (*Bass* in the instrument switch, or the default for bass tabs): the diagram strip
shows each chord's bass note (the root, or the slash bass) on a 4-string box, on the E or A string
whichever is lower, with its fifth and octave as rings; the note's name is under it. Tapping a chord
plays the note and its octave on a bass synth, strumming patterns play the root on each beat, and
the tuner opens on bass tuning.

**Playing tabs.** A tab (guitar, bass or ukulele) has a **▶ Play** button: it plays the tab at the
song's tempo (90 bpm when it has none) with a cursor moving along it, keeping it in view on a phone.
While it plays: loop, *8ths / 16ths* (what one dash is; 16ths by default) and speed (50–100%).
Tabs are read as a fixed character grid: every column is one step, bar lines take none, two-digit
frets are one note, `h p / \ s r` play legato (no new pick), `7b9` bends, `x` is a dead note,
`(7)` a ghost note. Strings come from the line names (`e B G D A E`, bass `G D A E`, ukulele
`A E C G`, so a `D` at the bottom is drop D), else the song's tuning; frets are under the song's
capo. Systems written one after another play in order. Lyrics or chord lines between staffs, ragged
lines and trailing `x4` are skipped over rather than failing. Drum tabs (`HH|x-x-x-x-|`) show as
tabs but don't play.

## View and simplified chords

The **View** button in a song's toolbar (a bottom sheet on a phone) has two settings, saved per song
for you, with a default for every song (*Use for all songs*; the account menu also has *Always
simplify chords*). Public-link viewers keep theirs in the browser.

- **View.** *Full* shows everything. *Chords + lyrics* hides tab staffs (chord names written above
  a tab stay). *Chords only* is a compact chart for gigging: each section's chord lines as rows, no
  lyrics, with identical lines in a row merged into "×2" (a written "x2" counts too). *Lyrics only*
  is for singers. Stage mode, printing, PDFs and setlist printing follow the view. Auto-scroll still
  paces by the song's length or tempo, so a shorter chart scrolls more slowly, in time.
- **Simplify.** *Easy* keeps each chord's job but drops the colour: maj7, add9, 6, sus2/sus4, aug
  become major; m7, m9, m6, madd9 become minor; 9, 11, 13, 7sus4, 7♯9, 7♭9 become plain 7;
  m7♭5 becomes minor; dim7 becomes dim; power chords stay; slash chords lose their bass (G/B → G).
  *Easiest* also turns 7ths into triads unless they're open shapes (E7 A7 D7 G7 B7), turns dim into
  minor, and on guitar picks the capo (0–7) that gives the most open "cowboy" chords, keeping the
  key the song sounds in ("Capo 3 · shapes simplified"). Transposing happens first, then
  simplifying. Diagrams, the chord popover (which says what a chord was originally), tap-to-hear,
  strumming, stage mode and print/PDF all use the simplified chords.

## Tempo and auto-scroll

Each song can have a tempo (BPM), a time signature and a length. They come from, in order of trust:

- **You.** Tap along on the **♩** button in the song's toolbar (it averages your last taps and
  starts over after a 2-second pause), or set it with ±, ½× and 2× (detected tempos are often
  off by half or double). The editor has the same fields. Anyone who can edit the song can
  change these; others see them read-only.
- **Ultimate Guitar.** The bookmarklet sends a tab's strumming patterns, and their BPM is used
  (see *Strumming patterns*).
- **[GetSongBPM](https://getsongbpm.com)**, if you set `TABERNACLE_GETSONGBPM_KEY` (a free API
  key from their site). Their terms ask for a visible link back, which is shown wherever their
  tempo is.
- **[Deezer](https://developers.deezer.com/api)**'s public API (no key). It gives the length of
  the recording, and sometimes a BPM.

The server looks songs up in the background: new imports soon after they arrive, and existing
songs as a slow backfill, one request a second, retrying with backoff. A lookup never replaces a
tempo you set or tapped, nor one from UG, and Deezer never replaces GetSongBPM's. Songs whose
tempo is still unknown are tried again after 30 days. Copies of the same song (same title and
artist) share one lookup. `TABERNACLE_TEMPO_LOOKUP=false` turns this off; nothing is sent anywhere.

**Auto-scroll** (the ▶ button, or Space) has these paces, picked per song in the pace menu next
to it, and remembered for you:

- **Song length:** the song scrolls evenly over the recording's length, starting at the first
  section and finishing a little before the end.
- **Tempo:** each chord/lyric line counts as a number of bars (2 by default; 1 or 4 in the
  menu), at the song's BPM and time signature.
- **Manual:** a fixed speed, as before.
- **Recording:** with a [Navidrome](playing-along.md#playing-along-navidrome) recording playing, the sheet follows
  it (see below).

*Auto* follows the recording while one plays and its sections are mapped; otherwise it uses the
song's length if known, else its tempo, else manual. **Pace** nudges the timed
modes faster or slower (↑ / ↓ while scrolling). Scrolling pauses while you scroll or touch the
page and picks up again from where you leave it. In stage mode, the play button turns pages at
the same pace. In band mode the leader's *Count in* follows the song's BPM (80 when unknown).

## Strumming patterns

Songs can have strumming patterns, one per part (Intro, Verse, Chorus…). They appear under the
song's details as a row of ↓ ↑ strokes with the count under them (1 & 2 &, or 1 e & a for
sixteenths, 1 & a for triplets). Accents are bold and orange, a cross marks a muted "chuck", a
dot means no strum. Parts get a switcher. They're also shown in stage mode, printed, and in PDFs.

- **From Ultimate Guitar:** tabs imported with the bookmarklet bring UG's patterns along. Tabs
  imported before this feature have none; import them again to get them.
- **▶ plays the pattern** on a loop at the song's tempo (else the pattern's own, else 80 bpm).
  It strums the song's first chord, or the last chord you tapped in the song, or the chord you
  pick by tapping the chord chip. Down-strokes go low to high, up-strokes are lighter and catch the
  top strings, and chucks are short and muted. The metronome button adds a tick on each beat.
  Playback stops when you leave the song.
- **Edit them** in the song editor under *Strumming*: add, rename, reorder and remove parts, pick
  the grid (quarters, eighths, sixteenths, triplets), time signature and length in bars, then tap
  cells to cycle down → up → muted → none. *Accents* mode taps accents on and off, and *Presets*
  has common patterns (down down-up up-down-up, folk, reggae offbeat, 6/8, waltz…). Songs without
  UG data can have patterns added by hand.

Patterns you edit are stored separately from UG's, so importing the tab again never overwrites
them. *Use Ultimate Guitar's patterns instead* in the editor switches back. Patterns are included
in library export/import, copies of shared songs and public links.

## Hearing chords

Tap or click any chord, in the song, the diagram strip or the popover (which also has a ▶
button), and it plays. It plays the voicing the diagram shows, so the **‹ ›** voicing buttons
change what you hear (and play the new one). On guitar, shapes under a capo sound higher by the
capo's fret, as they would on your guitar. Ukulele plays GCEA shapes with a high G. Bass plays the
chord's root (or slash bass) and its octave, on a darker plucked string with a sine underneath. Piano plays
the keys shown, including the inversion. If a chord has no shape, it's built from the chord's
notes. Guitar and ukulele use a plucked-string synth (Karplus–Strong) with a small body filter.
Piano uses a soft synthesized keys sound. Nothing is downloaded, so it works offline.

The speaker button in the song toolbar turns the sound off. The account menu has the same switch,
plus volume and **Strum** (a quick low-to-high strum) or **Arpeggio** (one string at a time). In
stage mode, tapping a diagram plays it. A chord in the middle third of the screen plays too, but a
chord near the left or right edge still turns the page. Sound starts on your first tap, because
browsers only allow that. On iPhone, the ring/silent switch mutes it like other web sounds. This is
deliberate: it lets a backing track keep playing in another app.

## Tuner and metronome

Both are under *More* in the header (on a phone, *More* in the tab bar), at `/tuner` and
`/metronome`. On a song, the tuning-fork button in the toolbar (and in stage mode's controls)
opens them as a sheet over the song. Everything runs in the browser and works offline.

- **Tuner.** It listens through the microphone with the browser's voice processing turned off.
  The pitch detector uses the McLeod method (normalised autocorrelation, parabolic interpolation,
  refined over several periods) with a median filter and a guard against octave jumps. In tests
  it reads within 2 cents from a bass's low B to the 24th fret. It shows the note, a ±50-cent
  needle that turns green when you're in tune, and the tuning's strings: the string you're
  tuning lights up. Tap a string to tune only that one and hear its note. Tunings: guitar
  standard, Drop D, E♭, D standard, Drop C, DADGAD, open G/D/E, ukulele (high or low G), bass,
  or chromatic. A4 can be set from 432 to 446 Hz. Opened from a song, it picks the song's
  tuning, and says so when it can't read it. The microphone only works over HTTPS (or
  localhost). It closes when the tuner closes or the app goes to the background. Nothing is
  recorded or sent.
- **Metronome.** Clicks are scheduled on the audio clock, so the timing stays exact even when
  the page is busy. You get 30–300 BPM (±, drag or scroll the number, or tap), time signatures
  2/4 to 12/8 (compound time counted in dotted quarters or eighths), subdivisions (eighths,
  triplets, sixteenths), and per-beat accents: tap a beat dot to cycle accent, normal and
  silent. There are three click sounds, a volume control, an optional 1–2 bar count-in and a
  speed trainer (+N BPM every N bars, up to a target). The first beat flashes the panel, so the
  metronome works with the sound off on stage. Opened from a song, it starts at the song's BPM
  and time signature. If you change the tempo, *Save … BPM to song* appears for people who can
  edit the song. Minimise the sheet and a small pill keeps the beat while you scroll. Leaving
  the song stops it, unless it was started from the Metronome page. The screen stays awake while
  the tuner is open or the metronome is playing.
