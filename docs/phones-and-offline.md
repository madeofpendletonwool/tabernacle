# Phones and offline use

The phone layout, installing the app, and working without a connection.

## On a phone

The song page keeps the song in view and puts the controls where a thumb reaches them.

- **Bottom bar**: auto-scroll (tap to start, the pace beside it), *Key* (transpose, capo and capo
  ideas), *View*, the instrument, and *More*: sharps or flats, text size, **Fit width** (the
  largest text at which every line fits), wrapping, columns, wide tabs (scroll with a fade at
  the edge, or shrink to fit), chord diagrams, left-handed, chord sounds, the tuner and
  metronome, Print and Stage. On a desktop the same things are in the toolbar and its `⋯` menu,
  and every keyboard shortcut still works.
- **Tap the song** to hide everything but the words; tap again to bring the controls back. The
  header hides as you scroll down, and shows the song's title once the big one has scrolled off.
- **Swipe left or right** to go to the next or previous song when you're playing a setlist.
- **Turned sideways**, a song that then fits the screen is set in two columns (*Columns: Auto*).
- The first text size follows your phone's text size setting (Dynamic Type on iPhone).
- The list pages have a tab bar at the bottom (Home, Library, Setlists, Bands, More, which has Write); the song page, the editor and a draft have a back button,
  which also works when it's installed to the home screen.
- The screen stays awake on the song page where the browser allows it.

## Offline use

Tabernacle keeps your library, setlists and settings on each device and syncs them in the
background, so you can play from it with no connection. Changes made offline are sent when you're
back online. If someone else changed the same song in the meantime, your version is saved as a
separate "(offline edit)" copy instead of overwriting theirs. You can also install it to a phone's
home screen.

Score files (Guitar Pro and friends) are kept offline only for songs you've opened, starred or put
in a setlist, never a whole bulk import; the score player itself (~3 MB) is downloaded the first
time you open a score, then kept.

**This needs HTTPS** (or `localhost`). Browsers only allow the offline app shell (a service
worker) on secure origins, so on a plain `http://10.0.0.x:8080` address, songs you've opened stay
readable while the tab is open, but the app won't load after a cold start with no connection and
can't be installed. Put Tabernacle behind a reverse proxy with a certificate (Caddy, Traefik,
nginx; a LAN-only domain with a DNS-challenge certificate works) and set
`TABERNACLE_TRUST_PROXY=true`.
