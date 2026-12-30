# Installing Tabernacle

Docker or a single binary, and every setting.

## Docker

There's no published image yet, so build it from the source:

```sh
git clone https://github.com/madeofpendletonwool/tabernacle && cd tabernacle
mkdir -p data && sudo chown 10001 data   # on Linux: the container runs as uid 10001
docker compose up -d --build             # http://localhost:8080, data in ./data
```

To use another host port or set any option below, put it in a `.env` file next to
the repository's `docker-compose.yml` ([an example](../.env.example)), e.g. `TABERNACLE_PORT=8201` and `TABERNACLE_PUBLIC_URL=https://tab.example.com`.
If the container keeps restarting with "unable to open database file", the `data` folder isn't
writable by uid 10001 (Docker creates a missing one as root); fix it with the `chown` above.

## A single binary

With Go 1.27+ and Node 24+:

```sh
make build
TABERNACLE_ADDR=:8080 TABERNACLE_DB=data/tabernacle.db ./bin/tabernacle
```

## Settings

| Env var                         | Default              | |
|---------------------------------|----------------------|-|
| `TABERNACLE_ADDR`               | `:8080`              | Listen address |
| `TABERNACLE_DB`                 | `data/tabernacle.db` | SQLite file |
| `TABERNACLE_ALLOW_SIGNUP`       | `false`              | Let anyone with the URL create an account. The default for **Admin → Settings → Open sign-up**, which wins once changed there (see [Server settings](administration.md#server-settings)) |
| `TABERNACLE_TRUST_PROXY`        | `false`              | Trust `X-Forwarded-Proto/Host/For` from a reverse proxy (secure cookies, client IP, redirect URL) |
| `TABERNACLE_PUBLIC_URL`         | *(from request)*     | External URL, e.g. `https://guitar.example.com`. Used to build the SSO redirect URL |
| `TABERNACLE_OIDC_ISSUER`        | *(none)*             | Turns on single sign-on, e.g. `https://auth.example.com/application/o/tabernacle/` |
| `TABERNACLE_OIDC_CLIENT_ID`     | *(none)*             | |
| `TABERNACLE_OIDC_CLIENT_SECRET` | *(none)*             | |
| `TABERNACLE_OIDC_NAME`          | `Single sign-on`     | Button label, e.g. `Authentik` |
| `TABERNACLE_OIDC_AUTO_CREATE`   | `true`               | Create an account on someone's first SSO sign-in. If `false`, an admin creates the account and the user links SSO from their account menu |
| `TABERNACLE_OIDC_ADMIN_GROUP`   | *(none)*             | Members of this group (`groups` claim) are made admins when they sign in |
| `TABERNACLE_ENRICH`             | `true`               | Look up artist photos, bios and genres on MusicBrainz and Wikipedia (see [Artist pages](importing.md#artist-pages)) |
| `TABERNACLE_TEMPO_LOOKUP`       | `true`               | Look up song tempos and lengths on Deezer (and GetSongBPM with a key); see [Tempo and auto-scroll](reading.md#tempo-and-auto-scroll) |
| `TABERNACLE_GETSONGBPM_KEY`     | *(none)*             | GetSongBPM API key. Without one, only Deezer is used |
| `TABERNACLE_GETSONGBPM_URL`     | `https://api.getsong.co` | GetSongBPM API base URL, in case it moves (it was `https://api.getsongbpm.com`) |
| `TABERNACLE_DEEZER_URL`         | `https://api.deezer.com` | Deezer API base URL (for testing) |
| `TABERNACLE_BACKUP`             | `true`               | Nightly backups (see [Backups](administration.md#backups)). `false` turns off the schedule; the admin page still makes backups by hand |
| `TABERNACLE_BACKUP_DIR`         | `<data dir>/backups` | Where backups go |
| `TABERNACLE_BACKUP_TIME`        | `03:30`              | When, as `HH:MM` in the server's local time (set `TZ`, e.g. `TZ=America/Chicago`; the default is UTC in Docker) |
| `TABERNACLE_BACKUP_KEEP_DAILY`  | `7`                  | How many daily backups to keep |
| `TABERNACLE_BACKUP_KEEP_WEEKLY` | `4`                  | How many weekly backups to keep |
| `TABERNACLE_BACKUP_KEEP_MONTHLY`| `6`                  | How many monthly backups to keep |
| `TABERNACLE_BACKUP_COPY_DIR`    | *(none)*             | Also copy each backup here, e.g. a NAS mount, with the same rotation |
| `TABERNACLE_NAVIDROME_URL`      | *(none)*             | Navidrome (OpenSubsonic) server for the practice player, e.g. `https://music.example.com` (see [Playing along](playing-along.md)) |
| `TABERNACLE_NAVIDROME_USER`     | *(none)*             | A Navidrome user for Tabernacle (a non-admin one is enough) |
| `TABERNACLE_NAVIDROME_PASSWORD` | *(none)*             | Its password. Never sent to browsers or logged |
| `TABERNACLE_YOUTUBE_API_KEY`    | *(none)*             | YouTube Data API v3 key: the player searches YouTube itself (see [Playing along (YouTube)](playing-along.md#playing-along-youtube)). Never sent to browsers or logged |
| `TABERNACLE_YOUTUBE_DAILY_SEARCHES` | `90`             | Searches a day (100 quota units each, of 10,000) |
| `TABERNACLE_YOUTUBE_REGION`     | `US`                 | Leave out videos blocked in this country (`none` to not check) |
| `TABERNACLE_AUDIO_QUOTA_MB`    | `4096`               | Recordings, takes and mixdowns each person may keep, in MB (see [Write](writing.md)) |
| `TABERNACLE_TAKE_MAX_MB`       | `256`                | The largest single take or mixdown, in MB (see [The recorder](writing.md#the-recorder-audio-tracks)) |

Settings from before the rename still work: each `TABERNACLE_*` variable falls back to the old
`SG_*` name, and an existing `super-guitar.db` next to the configured `tabernacle.db` is used as is.
