# Sharing, bands and friends

Who sees what.

## Sharing

Use **Share** on a song or setlist (owners only):

- **People on this server.** Pick someone and choose *Can view* or *Can edit* (or *Can
  suggest*, for [a song you're writing](writing.md#writing-with-the-band)). Editors can change
  the song's text and details, or reorder a setlist and add their own songs to it. Only the owner
  can delete, share further, or change who has access. Anyone can **Leave** something shared with
  them.
- **Setlists include their songs.** Sharing a setlist lets people open every song in it for as
  long as the song stays in it. You don't have to share each song.
- **Per-person settings.** Transpose, capo, scroll speed, favorites and **My notes** (under the
  song) belong to each person, so a friend changing the key doesn't change it for you.
- **Shared with me.** Songs shared with you appear under the *Shared with me* chip in the library,
  marked "from <name>". Shared setlists get their own section on the Setlists page. **Save a copy**
  puts a shared song in your own library. Re-importing with the bookmarklet only ever updates your
  own copy.
- **Public link.** Creates `https://<your server>/s/<random token>`, which anyone can open without
  an account. It's read-only: the reader keeps transpose, capo, diagrams, scroll and text size, but
  those settings stay in their browser. A setlist link shows only that setlist's songs. **Turn off
  link** revokes it immediately, and a new link gets a new token. Link pages send
  `X-Robots-Tag: noindex` and `Referrer-Policy: no-referrer`.

Deleting a song or setlist removes it for everyone it was shared with. Deleting a user removes
their shares, settings and songs.

## Bands

A **band** is a group of people on your server you share with all at once (not to be confused
with *band mode*, the live session below). Find them under **Bands**.

- **Make one** with a name, an optional description, and an emoji or initials in a colour. You own
  it. Add people by name, or create an **invite link** (expiring in a day, a week, 30 days, or
  never) that anyone signed in to your server can open to join. Revoke a link at any time.
- **Roles.** The owner can do everything, including deleting the band or making someone else the
  owner. **Admins** can edit the band, add and remove members, and manage invite links. Members can
  leave. You can be in any number of bands.
- **Share with a band.** In **Share**, type a band's name or tap it under *Share with a band*, with
  *Can view* or *Can edit* (a song being written also has *Can suggest*, see
  [Writing with the band](writing.md#writing-with-the-band)). Everyone in the band gets it, including people who join later. If you
  also share with someone directly, they get the higher of the two permissions. Leaving a band (or
  the band being deleted) takes its access away at once. Copies people saved stay theirs.
- **Let band members see songs I import.** On the band's page, each member can choose to let the
  band see their whole library, including songs imported later. It's view-only and off by default.
  This is for practising each other's songs without sharing them one by one.
- **The band's page** shows its members, its **Library** (songs shared with the band plus members'
  shared libraries, which you can search and filter by member, artist or source), and its shared
  **Setlists**. Open any song to practise it with all the usual reader features, or save a copy.
  **Start band mode** on a shared setlist starts a live session and invites the band.
- In your library, songs that come through a band are marked "via The Hounds" and have their own
  **Bands** chip. Bands, their pages and libraries are saved for offline use like the rest.

**Band mode with a band.** The session leader can **Invite a band** from the session panel. Members
of that band then see "Live now: <setlist> · Join" at the top of the app and join with one tap,
with no code needed. If the leader owns the setlist and it isn't shared with the band yet, inviting
the band shares it (view only) so they can get in. Codes, QR codes and guest links work as before.

## Friends

**Friends** (under *More*, `/feed`) has three tabs:
**Feed**, **For you** and **Friends**. Friendship is mutual: ask someone, they accept.

- **Finding people.** *People you play with* suggests your bandmates and the people you invited
  (or who invited you); the **×** stops suggesting someone (and drops their pending request).
  Everyone else on the server is listed below, with a search box. You can also add someone from
  their profile (`/u/<username>`, open it by tapping a name anywhere). **Unfriend** or **Decline**
  from the same places; it takes effect at once, everywhere.
- **Invite links** have *Become friends* (on by default): whoever signs up with one is your friend
  straight away.
- **The feed** shows what friends and bandmates have been up to, newest first, by day: songs
  added (40 imports in a row become one card, "imported 40 songs by Radiohead", with *Show all*),
  favourites, practice, new setlists and gigs, people joining your bands, new friendships. React
  with 🔥, 🎸 or ❤️, open a song, or **Add** it to your library (a copy that remembers where it
  came from). The last six months are kept. A dot on *More* means something
  is new since you last looked; requests show as a number.
- **Profiles** show the bands you're both in, the songs you both know, their favourite artists,
  recent activity, and the songs of theirs you can open.

### Privacy

**Account → Privacy** (or *Privacy* on the Friends page) decides what friends see. Defaults:

| Setting | Default |
| --- | --- |
| Share my activity with friends (the master switch) | on |
| Songs I add, my favorites, setlists and gigs | on |
| What I practice (songs you open, once a day each) | **off** |
| Share my library with friends | **off** |
| Show titles of my private songs | **off** |

The rules the server keeps to, whatever the settings:

- A song never shows up for someone who can't open it. With *Show titles of my private songs* on,
  friends see "added Creep by Radiohead" without a link; otherwise private songs are left out.
- **Share my library with friends** lets friends open, play and copy all your songs (like a
  band's shared library). Their library gets a **Friends** chip.
- Setlists and gigs only appear for people who can already open them.
- Activity inside a band (joining, its setlists) is seen by that band's members only.
- Turning a kind of activity **on** shares it from then on, not what you did before; turning it
  **off** hides what was shared straight away. Unfriending, leaving a band, or unsharing removes
  visibility at once in the feed, profiles, recommendations, search and the song itself.

### For you

Recommendations are worked out on your server from what's shared with you (friends who share
their library, bands, songs and setlists shared directly), never from anywhere else, and each
says why: on an upcoming gig's setlist (strongest), friends who love or are practising it, an
artist you play a lot or a favourite artist, new this week, and "uses only chords you know" or
"just one new chord". At most two songs per artist. **Not interested** hides a song, and
*Less from <artist>* lowers that artist. *Artists you might like* are ones played by people who
also play your artists. The answer is kept for a few minutes.

Offline, the feed, For you and profiles show the last copy saved on the device (with a note);
friend actions need the server.
