<p align="center"><img src="web/public/logo-192.png" width="128" height="128" alt=""></p>

<h1 align="center">Tabernacle</h1>

<p align="center">A self-hosted home for the songs you play and the ones you're writing.<br>
Chords, tabs, setlists, bands, and a songwriting studio, in one small server.</p>

<p align="center">
  <a href="https://github.com/madeofpendletonwool/tabernacle/actions/workflows/ci.yml"><img src="https://github.com/madeofpendletonwool/tabernacle/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-GPL--3.0-blue" alt="Licence: GPL-3.0"></a>
</p>

![A song open in the reader](docs/images/reader.png)

## Play

- **A clean reader** that works on a laptop, a phone or a music stand: transpose, capo, chord
  diagrams for guitar, bass, ukulele and piano, simplified chords, auto-scroll, stage mode, PDF.
- **Tap a chord to hear it.** Play ASCII tabs and Guitar Pro files with a moving cursor, slowed down or looped.
- **Play along** with the recording from your Navidrome server, or a YouTube video.
- **Setlists that know about keys**: capo changes, retunes, running order, a one-page run sheet.
- **Bands**: share songs and setlists, and keep everyone's screen in step in band mode.
- **Search everything**, lyrics and chord progressions included. Tuner and metronome built in.
- **Works offline** as an installed app.

## Write

- **A notebook** for ideas, with a chord helper, rhymes and syllable counts, and a backing band to jam with.
- **Noodle**: it listens while you play and shows you the ideas you kept coming back to.
- **"I have 25 minutes"**: say how long you have and it picks the one thing to work on, and opens it.
- **Play a riff, get the tab**: recordings become notes, chords and tab, in your browser.
- **An arranger, a tab editor and an 8-track recorder**, with takes, comping, a mixer, amps and
  effects. Export MIDI, Guitar Pro, MusicXML, stems, WAV and MP3.
- **Record the parts** hands-free, from a foot pedal.
- **Rough mix and mastering**: one press for a starting mix, one for songs that sound like one record,
  and one for the album's files. Plain rules, on your own device.
- **Albums**: a board of what's left to do, a map of the running order, and sound templates.
  Made for finishing a record in a month, like the [RPM Challenge](https://rpmchallenge.com).

Nothing here writes music or lyrics for you. It listens, measures and keeps things in order.

| | |
| --- | --- |
| ![The arranger](docs/images/arranger.png) | ![An album's board](docs/images/album.png) |

## Install

You need Docker. There's no release yet, so for now you build it from the source:

```sh
git clone https://github.com/madeofpendletonwool/tabernacle && cd tabernacle
mkdir -p data && sudo chown 10001 data   # on Linux: the container runs as uid 10001
docker compose up -d --build
```

Open <http://localhost:8080> and create the first account, which is the admin.

Recording, the tuner and offline use need **HTTPS** (or `localhost`): browsers don't allow the
microphone or service workers on a plain `http://` address. Put it behind a reverse proxy such as
Traefik, Caddy or nginx, and set `TABERNACLE_TRUST_PROXY=true` and `TABERNACLE_PUBLIC_URL`.

[Every setting, and running it without Docker](docs/installation.md)

## Documentation

- [Installing](docs/installation.md)
- [Importing songs](docs/importing.md)
- [Reading and practising](docs/reading.md), [playing along](docs/playing-along.md)
- [Setlists and band mode](docs/setlists.md)
- [Writing and recording](docs/writing.md)
- [Sharing, bands and friends](docs/sharing.md)
- [Phones and offline use](docs/phones-and-offline.md)
- [Accounts, admin and backups](docs/administration.md)
- [How it works](docs/architecture.md)

## What it talks to

Your songs and recordings stay on your server. By default it looks up artists on MusicBrainz and
Wikipedia, and tempos on Deezer; [settings](docs/installation.md) turn both off. Navidrome, YouTube
and single sign-on are used only if you use them. There's no telemetry.

## State of things

It's a young project, used daily by its author. Recording is the newest part and has been tried on
little hardware, mostly in Chrome. Back up your data (it does so nightly by itself), and please
[report what breaks](https://github.com/madeofpendletonwool/tabernacle/issues).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## Licence

[GPL-3.0](LICENSE). It includes other people's work under their own licences: see
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

Tabernacle comes with no songs. It isn't affiliated with Ultimate Guitar or any other service named
here. Lyrics and tabs are often under copyright: what you import and share is up to you, and so are
the terms of the sites you use.
