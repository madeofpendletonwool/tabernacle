# Other people's work in Tabernacle

Tabernacle is under the [GPL-3.0](LICENSE). It's built on, and ships with, the work below. The full
list of code dependencies is in `go.mod` and `web/package-lock.json`.

## Data in this repository

| What | Used for | Licence |
| --- | --- | --- |
| [CMU Pronouncing Dictionary](https://github.com/cmusphinx/cmudict) | rhymes, syllables | [BSD-style](web/src/lib/lyrics/data/LICENSE-cmudict.txt) |
| [SCOWL](http://wordlist.aspell.net/) | how common a word is | [permissive](web/src/lib/lyrics/data/LICENSE-scowl.txt) |
| [Moby Thesaurus II](https://www.gutenberg.org/ebooks/3202) | related words | [public domain](web/src/lib/lyrics/data/LICENSE-moby.txt) |

## In the web app

| What | Used for | Licence |
| --- | --- | --- |
| [Svelte](https://svelte.dev) | the interface | MIT |
| [alphaTab](https://alphatab.net) | scores and tab | MPL-2.0 |
| [Bravura](https://github.com/steinbergmedia/bravura) (with alphaTab) | music notation font | OFL-1.1 |
| alphaTab's bundled soundfont | score playback | Apache-2.0, served at `/alphatab/soundfont/LICENSE` |
| [Basic Pitch](https://github.com/spotify/basic-pitch-ts) and its model | recordings to notes | Apache-2.0 |
| [TensorFlow.js](https://www.tensorflow.org/js) | runs Basic Pitch | Apache-2.0 |
| [chords-db](https://github.com/tombatossals/chords-db) | chord shapes | MIT |
| [lamejs](https://github.com/shijinyu/lamejs) (`@breezystack/lamejs`, unmodified) | MP3 export | LGPL-3.0, served at `/licenses/lamejs.txt` |
| [jsPDF](https://github.com/parallax/jsPDF) | PDFs | MIT |
| [DejaVu fonts](https://dejavu-fonts.github.io) | text in PDFs | [Bitstream Vera / DejaVu licence](https://dejavu-fonts.github.io/License.html) |
| [fflate](https://github.com/101arrowz/fflate) | zip files | MIT |

## In the server

| What | Used for | Licence |
| --- | --- | --- |
| [modernc.org/sqlite](https://gitlab.com/cznic/sqlite) | the database | BSD-3-Clause |
| [go-oidc](https://github.com/coreos/go-oidc) and [go-jose](https://github.com/go-jose/go-jose) | single sign-on | Apache-2.0 |
| [golang.org/x](https://pkg.go.dev/golang.org/x) `crypto`, `oauth2`, `sys` | passwords, sign-in | BSD-3-Clause |

## Services it can look things up on

[MusicBrainz](https://musicbrainz.org), [Wikipedia](https://www.wikipedia.org) and Wikidata (text
under CC BY-SA), [Deezer](https://www.deezer.com), [GetSongBPM](https://getsongbpm.com) and
[YouTube](https://www.youtube.com), each under its own terms.
