# Importing songs

From Ultimate Guitar in your own browser, and from Guitar Pro, MusicXML and alphaTex files.

## Importing from Ultimate Guitar

Ultimate Guitar blocks server-side downloads (Cloudflare), so importing runs in **your own browser**:
open *Import* in the app and drag the **Send to Tabernacle** button to your bookmarks bar. On any
UG chords/tab page, click it. It reads the tab data already loaded on the page and opens a tab
in Tabernacle with the song saved. Re-importing the same tab refreshes it and keeps your settings.

The data goes to the app in the URL fragment of a new window, not via `fetch`. So it works from
UG's HTTPS page to a plain-HTTP LAN server, and UG's Content-Security-Policy doesn't block it. Allow pop-ups
for ultimate-guitar.com if nothing opens.

### A whole artist

The same bookmark imports an artist. On the artist's UG page, click it: it reads the artist's
tab list (every page), and you choose what to bring in, by default the best-rated chords and
tab version of each song, or **All instruments** (chords, tab, bass, ukulele and drums). Press **Continue** and the first tab opens. **Click the bookmark again
there** and press **Start import**. UG keeps artist pages and tabs on separate sites, and a
bookmark can only read the site it's clicked on, so it takes the two clicks.

The UG tab then fetches the tabs one at a time, a couple of seconds apart, backing off if UG
asks it to slow down. A small Tabernacle window opens alongside and stores each batch as it
arrives (it asks you to sign in first if you need to). Keep the UG tab open until it's done.
Running it again updates the songs you have, never duplicates them, and can skip the ones you
already imported. Tabs that couldn't be fetched are listed on the artist's page.

### Artist pages

*Artists* lists everyone in your library. An artist's page groups the versions of each song, and
for artists imported from UG it shows a photo, a short bio, genres and links. Tabernacle looks
these up on [MusicBrainz](https://musicbrainz.org) and [Wikipedia](https://en.wikipedia.org)
from the server, at most one MusicBrainz request a second, and refreshes them every 30 days
(admins can refresh an artist by hand). Bios are shown under Wikipedia's CC BY-SA licence, with
a link back. Photos come from Wikimedia Commons, or the artist's UG picture when Wikipedia has none, and are saved in an `artist-images/` folder next to the database. Set
`TABERNACLE_ENRICH=false` to turn this off: nothing is looked up, and artists show their initials.

The box above an artist's songs filters them by title as you type (offline too) and also finds
their lyrics and chords; a lyric match shows the line under the song and opens it there.

## Guitar Pro, MusicXML and alphaTex files

Score files become songs like any other: they sit in the library (with a *Guitar Pro* or
*MusicXML* chip), group with the Ultimate Guitar versions of the same song (a **Score** tab next
to *Chords* and *Tab*), and can be shared, put in setlists and bands, favourited and searched.

**Formats:** Guitar Pro 3, 4 and 5 (`.gp3` `.gp4` `.gp5`), Guitar Pro 6 (`.gpx`), Guitar Pro 7 and 8
(`.gp`), MusicXML (`.musicxml` `.xml` `.mxl`) and alphaTex (`.alphatex` `.atex` `.tex`). Up to 10 MB a file.

**The song page** draws and plays the score with [alphaTab](https://alphatab.net) (MPL-2.0; it
loads only when a score is opened, and its music and sound fonts come from this server). Pick
tracks (with their tuning and capo; *Several at once* shows more than one), choose *Tab*,
*Notes* or *Both*, zoom, wrap to the page or read one long line, and transpose. The player has
play/pause with a cursor that follows the music, 50–125% speed, a loop over bars you tap, count-in,
metronome click, and mute/solo per track. Starting it pauses a recording or video playing along,
and the other way round. *Print* makes a printable copy (or a PDF); *Download* gives the original
file. On a phone the page opens on tab only, one track, at a size you can read without pinching.
The track choice is remembered per person per song, and the view per device type.

What the server reads from each file (title, artist, album, who transcribed it, tempo, time
signature, key, capo, tracks with their instruments and tunings, lyrics, and a length estimate)
fills in the song's details and makes it searchable by title, artist, track names and lyrics
(`type:gp` and `type:musicxml` filter search). A file whose title or artist is missing or junk
("Untitled", a web address) takes them from its path: `Artist/Title.gp5`, `Artist/Album/Title.gp5`
or `Artist - Title.gp5`.

### Importing them

**In the app:** *Import* → *Guitar Pro, MusicXML and alphaTex files*. Drop files, folders or
`.zip` files (zips are unpacked in the browser) or choose them. They go up in batches with
progress per file; a file you already have (the very same bytes) is skipped, and the summary
lists anything that failed and why. A bulk import shows on Home as one *Imported N scores* card
and to your friends as one update, not hundreds.

**On the server, for big collections:** the `import-files` command reads folders and zips
directly into someone's library. It's safe to run while the server is up.

```sh
tabernacle import-files --user robin [--dry-run] [--workers 8] ~/tabs/guitar-pro tabs.zip

# In Docker: mount the folder read-only (see docker-compose.yml), then
docker compose exec tabernacle tabernacle import-files --user robin /import
```

`--dry-run` reads and checks everything and changes nothing. Running it again skips what's already
in (so a run that was stopped picks up where it was, in the same import). It prints a summary and
writes the files that failed, with why, to `import-failures-*.txt` next to the database (or
`--failures FILE`). On a laptop it imports about 1,500–1,700 files a second (50,000 in ~30 s).

### Storage

Each file is stored once, by its SHA-256, under `data/files/ab/cdef…` (two people importing the
same file share it). Files are only served through the app, to people who may see the song (or
through its public link). A file no song uses any more is removed an hour or more later.
