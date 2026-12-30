# Setlists and band mode

Build a set that works on stage, then play it together.

## Building a set

A setlist knows what each song sounds like on stage. Every row shows the key it **sounds in**, the
capo and the shapes under it ("Sounds A · Capo 2 · G shapes"), the tempo, the length and any
alternative tuning; between two songs a thin strip says how the keys relate (same, relative, a
fifth away, a step, or distant, coloured green / orange / red) and flags capo moves, retunes and
big tempo jumps. A summary adds up the length (the recording's length, else an estimate from the
sheet and its tempo, marked `~`), the keys, capo changes, retunes and the average tempo, against
an optional **target length**.

People who can edit the setlist (its owner, and anyone or any band it's shared with to edit) can:

- **Add songs** from a search picker (titles, artists, lyrics, chords), and **drag** them into
  order by the handle (touch or mouse; arrow keys on the handle move a song too).
- Tap a song's key to set the **key and capo for this set**: −/+ semitones, a capo strip showing
  the shapes at each fret with the easiest positions suggested, **Match the previous song**, a
  cue ("count in slow"), and **Start a new set here** (Set 2, Encore…, each with its own length).
  *Let each player choose* clears it. The set's key and capo come first wherever the song is opened
  from the setlist (reader, stage mode, band mode, print, PDF, public link); otherwise each
  person's own setting for the song, otherwise the sheet. In band mode everyone sees the same
  sounding key, so a pianist and a capo'd guitarist agree.
- **Suggest order**: proposes a running order (within each set) with fewer retunes and capo moves,
  smoother key changes and an energy curve that opens strong, dips and builds; keep the opener,
  the closer or any song in place, see what it saves, then Apply (and Undo). **Group by tuning**
  puts songs in the same tuning together.
- **Set keys**: transpose the whole set, pick the easiest capo for every song, move songs to
  capo-friendly keys (at most 2 semitones), or clear the set's keys.

**Run sheet** (on the setlist, or *Run sheet* on the print page) is a one-page stage sheet: the
order with sounding key, capo and shapes, tempo, length, retunes and cues, set breaks and the total.
Printing the whole setlist starts with it too. In stage mode the last page of a song shows what's
next ("Next: Creep · G · capo 0 → 3"). Changing a setlist needs a connection; playing and printing
it work offline. Library exports carry each song's set key, capo, cue and set breaks.

## Band mode

Play one setlist together, with one person's device driving everyone else's.

- **Start.** Anyone who can open a setlist taps **Band** on it (or in stage mode). They lead.
- **Join.** Others see "Live · Alex is leading · Join" on the setlist, enter the 6-character code
  under Setlists, or scan the QR code in the session panel (it opens `/join/<code>`).
- **What follows the leader:** which song is up, the page in paged stage mode (mapped onto your
  own page count), the scroll position in the reading view, the key (switch off "Play in the
  leader's key" to keep your own), and the leader's *Count in* / *Next song* cues. Instrument,
  capo, diagrams, text size and layout stay yours; your capo still gives the same sounding key.
- **Follow / Re-sync.** Turning a page or opening another song yourself pauses following;
  **Re-sync** jumps back to the leader. The panel shows who is connected and where anyone not
  following is.
- **Guests.** If the setlist has a public link, the leader can let people join read-only without
  an account. Turning guests off removes them.
- **Leaving.** The leader can hand over to anyone signed in and connected, or end the session.
  If the leader's device disappears for 3 minutes, the longest-connected member takes over. A
  session ends 15 minutes after everyone has gone, or after 4 hours without a move.

Live updates use Server-Sent Events at `/api/band/sessions/<id>/events` with a heartbeat every 15
seconds. Behind a reverse proxy, make sure responses aren't buffered: the server sends
`X-Accel-Buffering: no`, which nginx honours; for others, turn off response buffering for
`/api/` and allow idle reads of at least 60 seconds. HTTP/1.1 browsers allow about six
connections per server, so keep band mode to a tab or two per device unless the proxy speaks
HTTP/2. Sessions survive a server restart; devices reconnect by themselves.
