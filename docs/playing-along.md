# Playing along

Practise with the recording, from Navidrome or YouTube.

## Playing along (Navidrome)

If you run [Navidrome](https://www.navidrome.org) (or another OpenSubsonic server), Tabernacle
finds each song's recording there and puts a practice player at the bottom of the song page.

- **Speed** from 50% to 125% without changing the pitch (quick picks 50 / 60 / 75 / 90 / 100).
- **A–B loop:** set A and B as it plays (or `A` / `B`), drag the handles on the waveform, nudge
  either end by 0.1 s. **Count-in** clicks one bar at the song's tempo (slowed with the speed)
  before each pass.
- **Sections:** *Map sections* (the player's ⋯ menu) — play the song and tap each section as it
  starts. Then tapping a section name in the sheet plays from there, its ⟲ button loops it, and
  auto-scroll's **Recording** pace moves the sheet with the music, section by section.
- **Synced lyrics:** when Navidrome has time-synced lyrics for the track, the line being sung
  shows in the player and is highlighted in the sheet, and the sections are placed from them
  until someone maps them by hand.
- **Wrong recording?** (⋯ menu) lists the likely tracks with a preview, plus a search, and
  *No recording of this song*.
- Keys: `K` play/pause, `J` back 5 s, `A` / `B` loop points, `L` loop on/off, `,` / `.` speed.
  Stage mode has a small play and loop control. The bar collapses to a mini player.

**Who can do what.** Anyone signed in to Tabernacle can play the recording of any song they can
see. People who can edit a song choose its recording and map its sections; that choice is
shared with everyone who sees the song (like its tempo). Public share links never play audio.
The server only streams tracks matched to a song you can see (or ones you just searched for):
it isn't a way to browse the whole music library.

**Matching.** Tabernacle searches Navidrome by artist and title, then by title alone, and scores
each result on title, artist and length (Deezer's length, when known), ignoring "Remastered 2011",
"feat." and the like, and marking down live takes, demos, remixes, karaoke and instrumentals
unless the tab says it's one. A clear winner is used; otherwise the song gets a *Find the
recording* link. Songs are matched in the background, gently, and when opened; a song with no
match is tried again after 30 days, and an automatic match is checked again after 180 days or
when the song is renamed. A recording someone chose is never replaced.

**Setting it up.** Create an ordinary (non-admin) user in Navidrome for Tabernacle, e.g.
`tabernacle`, and set:

```
TABERNACLE_NAVIDROME_URL=https://music.example.com
TABERNACLE_NAVIDROME_USER=tabernacle
TABERNACLE_NAVIDROME_PASSWORD=…
```

The password stays on the server: Tabernacle signs each request with a salted token (Subsonic
token auth), and the browser only ever talks to Tabernacle, which passes the audio through
(seeking works; nothing is transcoded). The log says `navidrome: <url> as <user>` at startup
and whether it could connect. Without these settings the player doesn't appear. Audio isn't
kept for offline use: offline, the player hides.

## Playing along (YouTube)

When Navidrome has no recording of a song (or isn't set up), the practice player can play a
YouTube video instead. On a song with nothing to play, press **Play along on YouTube**. With a
recording too, the expanded player has a **Navidrome · YouTube** switcher.

- **Without an API key** (the default), *Find on YouTube* opens YouTube's own search in a new tab;
  copy the video's link and paste it into **Paste a YouTube link**. Watch, `youtu.be`, YouTube Music,
  Shorts, embed and live links all work, and a `t=` in the link (`?t=1m30s`) sets where the video
  starts. Tabernacle checks the link through YouTube's public oEmbed endpoint (no key needed).
- **With an API key** Tabernacle searches for you the first time someone opens the player on a song,
  picks the best match (official uploads and "Artist - Topic" channels first; covers, lessons,
  live takes, karaoke and reactions last, unless the song's own title says it's one), and lists
  the others under **⋯ → Change video**, each with why it ranked ("Official audio · Length
  matches"). Nothing is ever searched in the background.

**Who chooses:** everyone who can see a song plays its video. People who can edit the song choose
it for everyone (*Use*), map its sections, or say there's no video; anyone can pick a video
*just for me*, and the source switcher is always personal. A song's default is the most recent
hand-picked choice (recording or video), else the Navidrome recording, else a video found
automatically.

**What works with a video:** play/pause, seeking, ±5 s, speed (50–125 %), the A–B loop, count-in,
section map (jump to or loop a section, *Map sections to the video*) and the sheet following
along. The waveform, synced lyrics and lock-screen controls need a Navidrome recording.

**Privacy:** nothing loads from YouTube until you press play (until then the player shows a
placeholder, not a thumbnail). Videos play in YouTube's privacy-enhanced player
(`youtube-nocookie.com`) straight from YouTube: Tabernacle never downloads or passes through
YouTube audio. Thumbnails load only in the *Change video* list. Offline, the player says the video
needs a connection.

Notes:
- Open Tabernacle by a host name (`tab.example.com`, `localhost`), not a bare IP address: many
  music videos refuse to play on pages served from an IP.
- On an iPhone the very first video may need a tap on the video itself to start (Safari's rule
  for sound in embedded players); after that the player's own buttons work.

### Getting a YouTube API key

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (or pick one).
2. *APIs & Services → Library*: enable **YouTube Data API v3**.
3. *APIs & Services → Credentials → Create credentials → API key*. Restrict it to the YouTube Data
   API v3 (and, if your server has a fixed address, to that IP).
4. Set `TABERNACLE_YOUTUBE_API_KEY` and restart. The log says `youtube: searching with an API key`.

The free quota is 10,000 units a day (reset at midnight Pacific). A search costs 100 units and
looking up the results' lengths 1, so Tabernacle allows **90 searches a day**
(`TABERNACLE_YOUTUBE_DAILY_SEARCHES`) and 20 an hour per person, and keeps every search's results
for 30 days (a song, its copies and anyone searching the same words reuse them). When the day's
searches are used up, pasting a link still works. The admin dashboard shows *YouTube: key set, N of
90 searches today*. The key stays on the server: it isn't sent to browsers or written to the log.
