# Accounts, admin and backups

For whoever runs the server.

## Accounts

On first start, open the app and create the **admin account**. Songs and setlists from before
accounts existed (v0.1, single-user) are moved into that account automatically. Admins add people
under **account menu → Admin → Users**, or send them an **invite link** (below). Everyone can change
their password from the account menu.

`SG_PASSWORD` (the old shared password) is no longer used; remove it from your config.

Sessions last 30 days from the last visit. Changing or resetting a password signs that person out
everywhere else.

### Invite links

**Account menu → Invite people** (or **Admin → Invites**) makes a link like
`https://tab.example.com/invite/…` that lets someone create an account, **even with open sign-up
off**. Pick a label only you see ("For Sam"), how long it works (1 day, 7 days, 30 days, never) and
how many people can use it (once, 5, unlimited), and optionally a **band** the new account joins
straight away. The link comes with a **QR code** to show across the room, Copy, and on a phone
**Share…** (the system share sheet).

- Opening the link shows who invited you (and the band). The visitor makes a username, display
  name and password (the usual rules), or uses **Continue with *SSO*** when single sign-on is set
  up: the invite travels through the sign-in, so the SSO account is created and joins the band
  even when `TABERNACLE_OIDC_AUTO_CREATE=false`.
- Someone already signed in who opens a link with a band gets **Join *band*** instead; without a
  band it just says they already have an account.
- Expired, used-up, revoked and unknown links get a clear page saying so.
- The invites list shows each link's status (active, expired, used up, revoked), who joined with
  it, and lets you revoke or delete it. Accounts made with a link remember it (*Admin → Users*
  shows "Invite "For Sam" from Robin").
- **Only admins** make links by default. *Admin → Settings → Members can invite people* lets
  everyone do it; members see and manage only their own links, can't make admin invites, and can
  only add people to bands they own or run. Turning the setting off again stops new links; links
  already out keep working until they expire or an admin revokes them.
- An admin can make a link that makes the new account an **admin**.

Security: the token is 32 random bytes. The server stores only its SHA-256, so **a link is shown
once**, when it's made; a database or backup doesn't contain working links. Lost one? Make a new
link and revoke the old. Each use is counted with one conditional update inside the transaction
that creates the account, so a "once" link can't be used twice even by simultaneous sign-ups, and
a failed sign-up (username taken) doesn't use it up. Sign-up attempts and lookups of unknown
links are limited to 20 per IP per 15 minutes. Band invite links (on a band's page) are a
different thing: they only work for people who already have an account.

### Single sign-on (OIDC)

Create an OAuth2/OpenID provider for Tabernacle in your identity provider:

- **Redirect URI:** `https://<your Tabernacle URL>/api/auth/oidc/callback`
- **Client type:** confidential, scopes `openid profile email` (plus `groups` if you use `TABERNACLE_OIDC_ADMIN_GROUP`)
- PKCE (S256) is used automatically.

**Authentik:** Applications → Providers → *OAuth2/OpenID Provider*. Set the redirect URI above. The
issuer is `https://auth.example.com/application/o/<application-slug>/`.

**Authelia:**

```yaml
identity_providers:
  oidc:
    clients:
      - client_id: tabernacle
        client_name: Tabernacle
        client_secret: '$pbkdf2-sha512$...'   # hash of TABERNACLE_OIDC_CLIENT_SECRET
        authorization_policy: two_factor
        redirect_uris:
          - https://guitar.example.com/api/auth/oidc/callback
        scopes: [openid, profile, email, groups]
        token_endpoint_auth_method: client_secret_basic
```

The issuer is your Authelia URL, e.g. `https://auth.example.com`.

Then set `TABERNACLE_OIDC_ISSUER`, `TABERNACLE_OIDC_CLIENT_ID`, `TABERNACLE_OIDC_CLIENT_SECRET` and `TABERNACLE_PUBLIC_URL`, and
`TABERNACLE_TRUST_PROXY=true` if Tabernacle is behind a reverse proxy that terminates HTTPS.

SSO identities never match up to existing accounts by username or email, so an account at the
provider can't take over someone's Tabernacle account. To use SSO with an existing
account, sign in with your password and choose **Link …** in the account menu.

## Admin dashboard

Admins get **account menu → Admin** (`/admin`), with tabs that work on a phone too:

- **Overview**: people (total, active in the last 7/30 days), songs (total, this week, by
  instrument), artists, setlists, bands and live band sessions, active invites, imports from
  Ultimate Guitar and tabs that didn't come in, backup health (last good backup, next run,
  failures), storage (database with its WAL, artist pictures, backups, free disk), integrations
  (Navidrome reachable and version, % of songs with a recording; tempo lookups and % of songs with
  a BPM/length; search index complete; artist details; SSO), and the build (version, commit,
  uptime, schema). Two small charts: songs added and active people per week, for 12 weeks.
- **Users**: everyone with their songs, setlists, bands, when they were last seen, and how the
  account was made (first account, sign-up, added by an admin, SSO, or which invite). Add, reset
  passwords, make admin, delete.
- **Invites**: see above. **Backups**: see below. (`/users` and `/backups` still work and land here.)
- **Settings**: see below.
- **Activity**: a log of accounts created and deleted, invites made, used, revoked and deleted,
  admin and password changes, setting changes and restores (newest first, last 1000 kept).

"Last seen" is written at most every 5 minutes per person. The version and commit come from the
build: `make server` and the Docker image set them with `-ldflags` (`docker build --build-arg
VERSION=… --build-arg COMMIT=$(git rev-parse --short HEAD)`); a plain `go build` in a git checkout
picks up the commit by itself.

### Server settings

**Admin → Settings** changes, without a restart:

- **Open sign-up** (anyone can create an account from the sign-in screen).
- **Members can invite people** (default off).

Precedence: a value saved on the settings page wins; **Use the default** removes it, and then
`TABERNACLE_ALLOW_SIGNUP` applies if it's set, else the built-in default (off). The page says
which one is in effect. Secrets and connections (SSO, Navidrome, GetSongBPM, backup folders) stay
in the environment, so they're never in the database or its backups; the page only shows whether
each is configured.

## Backups

The server backs itself up every night (03:30 server time by default) and once at startup if the
newest backup is more than a day old. Each backup is a consistent snapshot of the live database,
taken with `VACUUM INTO` on a separate connection so the app keeps working meanwhile, then
checked with `PRAGMA integrity_check`, gzipped, read back to make sure it matches, and only then
moved into place as `backups/tabernacle-YYYYMMDD-HHMMSS.db.gz`. If the disk doesn't have twice the
database's size plus 64 MB free, the backup is skipped with an error rather than filling it.

**Rotation:** the newest backup of each of the last 7 days, 4 weeks and 6 months is kept (change
with `TABERNACLE_BACKUP_KEEP_*`), plus everything from the last 24 hours, so a manual backup
doesn't push out the nightly one. Only files named like backups are ever deleted.

**Score files** (Guitar Pro and friends) are backed up too, incrementally: they go into a shared
folder, `backups/files/`, stored by hash like `data/files/`, so a file is copied once however many
backups include it (hard-linked from the live folder when it's on the same disk, so it takes no
extra space there). Each backup lists its files in `tabernacle-YYYYMMDD-HHMMSS.files` next to it.
*Check* verifies every listed file's hash; rotation removes files no remaining backup lists;
*Restore* puts back the files that backup needs. The copy folder (`TABERNACLE_BACKUP_COPY_DIR`)
gets its own `files/` the same way. Backups made before score files existed restore as before.
To restore by hand, also copy `backups/files/*` into `data/files/` (copying everything is fine).

**Artist pictures aren't backed up.** They're public and are fetched again: after a restore,
artists whose picture file is missing are queued for a fresh lookup.

**Admin page:** account menu → *Backups* lists every backup with its size and whether it passed its
check, and has *Back up now*, *Download*, *Check* (verify again), *Restore* and *Delete*. It shows
the schedule and rotation (read-only: they come from the environment), the folder, free space and
when the last backup ran. If backups fail, the page says why, and admins see a red dot on their
account menu. Failures are also logged as `backup FAILED`.

**Keep a copy somewhere else.** Backups sit on the same disk as the database, so a dead disk takes
both. Set `TABERNACLE_BACKUP_COPY_DIR` to a folder on another disk or a NAS mount (in Docker, mount
it as a volume first) and each backup is copied there too, with the same rotation. You can also
download backups from the admin page, or sync `data/backups` with whatever you already use.

### Restoring

**From the admin page:** *Restore* on a backup. Tabernacle checks the backup first (it must pass
`integrity_check`, come from this version or an older one, and have an admin account), then makes
a fresh backup of the current database, then copies the backup into the live database in a single
SQLite transaction (with SQLite's backup API, so a crash halfway leaves the old data), and runs
any migrations. Live band sessions end. You stay signed in if your account is an admin in the
backup; anyone who signed in after the backup was taken signs in again. Changes since the backup
are gone for everyone, including edits devices made offline afterwards. To undo a restore,
restore the *Before restore* backup it made.

**By hand** (e.g. the server won't start):

```sh
docker compose stop
cd data
mkdir -p broken && mv tabernacle.db* broken/        # keep the old files (.db, -wal, -shm) until you're sure
gunzip -c backups/tabernacle-20261209-033000.db.gz > tabernacle.db
sudo chown 10001 tabernacle.db                      # on Linux
cd .. && docker compose start
```

Remove the `-wal` and `-shm` files along with the old database (moving `tabernacle.db*` does
that): a leftover WAL file must never be paired with a different database. Migrations run at
startup.

### Your own library

Everyone can choose **Download my library** in the account menu. It's a zip with a text file per
song (exactly as stored: Ultimate Guitar's markup, `[ch]G[/ch]` for chords and `[Verse]` for
sections, or plain text), the original file of each Guitar Pro / MusicXML song in `originals/`, and a `manifest.json` with each song's details, your settings for it
(transpose, capo, diagrams, scroll speed, notes, favorite), your setlists, your
[albums](writing.md#albums) and sound templates, your writing sessions and notes to yourself, the artists your songs
link to, and your settings on songs others share with you (those songs' text isn't included).

**Restore from export** in the same menu reads that zip back into your account, on this server or
another one. Songs are matched by Ultimate Guitar id, then source URL, then title, artist and
creation date (score files by their hash), so importing twice changes nothing; a song you already have is only replaced if
the file's copy is newer, and your current settings win. An album comes back with its running
order, placeholders and brief, but drafts come back as plain songs, as they always have. Both need a connection.
