package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// putAt puts a value at a path ("structure.tracks.0.vol") of decoded JSON;
// nil takes what's there away. print.test.ts does the same.
func putAt(at any, keys []string, v any) any {
	k := keys[0]
	switch o := at.(type) {
	case []any:
		i, _ := strconv.Atoi(k)
		switch {
		case len(keys) > 1:
			o[i] = putAt(o[i], keys[1:], v)
		case v == nil:
			return slices.Delete(o, i, i+1)
		case i == len(o):
			return append(o, v)
		default:
			o[i] = v
		}
		return o
	case map[string]any:
		switch {
		case len(keys) > 1:
			o[k] = putAt(o[k], keys[1:], v)
		case v == nil:
			delete(o, k)
		default:
			o[k] = v
		}
		return o
	}
	return putAt(map[string]any{}, keys, v)
}

type printSong struct {
	playedAs
	Structure json.RawMessage `json:"structure"`
}

// Every kind of change that's heard, and those that aren't: the browser is
// tested on the same file.
func TestMixPrint(t *testing.T) {
	raw, err := os.ReadFile("web/src/lib/write/album/print.fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	type variant struct {
		Name, Mixed, Print string
		Set                [][2]any
	}
	var cases []struct {
		variant
		Song     json.RawMessage
		Variants []variant
	}
	if err := json.Unmarshal(raw, &cases); err != nil || len(cases) < 4 {
		t.Fatal(err, len(cases))
	}
	read := func(name string, sets ...[][2]any) (*DraftStructure, playedAs) {
		var song any
		if err := json.Unmarshal(cases[0].Song, &song); err != nil {
			t.Fatal(err)
		}
		for _, set := range sets {
			for _, p := range set {
				song = putAt(song, strings.Split(p[0].(string), "."), p[1])
			}
		}
		b, _ := json.Marshal(song)
		var s printSong
		if err := json.Unmarshal(b, &s); err != nil {
			t.Fatal(name, err)
		}
		// As it's checked and stored, then read again.
		st, err := parseDraftStructure(s.Structure)
		if err != nil {
			t.Fatal(name, err)
		}
		b, _ = json.Marshal(st)
		if st, err = readStoredStructure(string(b)); err != nil {
			t.Fatal(name, err)
		}
		return &st, s.playedAs
	}
	n := 0
	for _, c := range cases {
		st, as := read(c.Name, c.Set)
		if got := mixPrint(st, as); got != c.Print || !mixPrintRe.MatchString(got) {
			t.Errorf("%s: %s, the browser has %s, of\n%s", c.Name, got, c.Print, printText(st, as))
		}
		for _, v := range c.Variants {
			n++
			st, as := read(v.Name, c.Set, v.Set)
			if got := mixPrint(st, as); got != v.Print {
				t.Errorf("%s, %s: %s, the browser has %s, of\n%s", c.Name, v.Name, got, v.Print, printText(st, as))
			}
			if got := mixedAs(c.Print, st, as); got != v.Mixed {
				t.Errorf("%s, %s: %s", c.Name, v.Name, got)
			}
		}
	}
	if n < 70 {
		t.Fatal("only", n, "variants")
	}
}

// A mixdown's code goes in with it, and says when the song has moved on.
func TestMixdownGoesStale(t *testing.T) {
	e := newEnv(t, AuthConfig{})
	alice, _ := e.adminAndUser()
	d := alice.newDraft("One")
	a := alice.newAlbum(map[string]any{"title": "Kitchen Songs"})
	alice.onAlbum(200, "POST", a.ID, "/tracks", map[string]any{"song_id": d.ID})
	structure := func(vol float64, words string) string {
		return fmt.Sprintf(`{"v":2,"sections":[{"id":"v1","name":"","kind":"verse","repeat":1,"chords":[["G","","",""]],"lyrics":[{"text":%q,"chords":[]}]}],"mix":{"vol":%g,"limiter":true}}`, words, vol)
	}
	save := func(vol float64, words string) {
		t.Helper()
		var was Draft
		at := fmt.Sprintf("/api/drafts/%d", d.ID)
		alice.mustDo(200, "GET", at, nil, &was)
		alice.mustDo(200, "PUT", at, map[string]any{"base_rev": was.Rev, "structure": json.RawMessage(structure(vol, words)), "bpm": 100}, nil)
	}
	state := func(want string) {
		t.Helper()
		f := alice.onAlbum(200, "GET", a.ID, "", nil).Tracks[0].Song.Facts
		var nb Notebook
		alice.mustDo(200, "GET", "/api/drafts", nil, &nb)
		if f.Mixed != want || nb.Drafts[0].Facts.Mixed != want {
			t.Fatalf("%q and %q, want %q", f.Mixed, nb.Drafts[0].Facts.Mixed, want)
		}
	}
	save(1, "The kettle hums")
	st, _ := parseDraftStructure([]byte(structure(1, "")))
	bpm := 100.0
	var now Draft
	alice.mustDo(200, "GET", fmt.Sprintf("/api/drafts/%d", d.ID), nil, &now)
	print := mixPrint(&st, playedAs{BPM: &bpm, TimeSignature: now.TimeSignature, Feel: now.Feel, Capo: now.Capo})

	path := fmt.Sprintf("/api/drafts/%d/takes", d.ID)
	send := func(uid, print string) TakeUpload {
		t.Helper()
		data := bytes.Clone(fakeFlac(1, 3, 4000))
		data[len(data)-1] = uid[len(uid)-1]
		meta := takeMeta(uid, data)
		meta["kind"] = "mix"
		delete(meta, "rec")
		if print != "" {
			meta["print"] = print
		}
		var u TakeUpload
		alice.mustDo(200, "POST", path, meta, &u)
		alice.putChunk(u.ID, 0, data)
		alice.mustDo(200, "POST", path, meta, &u)
		return u
	}
	if u := send("mix00001", print); u.Take == nil || u.Take.Print != print {
		t.Fatalf("%+v", u.Take)
	}
	state("same")
	save(1, "The kettle sings")
	state("same")
	save(0.8, "The kettle sings")
	state("changed")
	save(1, "The kettle sings")
	state("same")
	// One from an app that doesn't say: no claims.
	send("mix00002", "")
	save(0.8, "The kettle sings")
	state("")

	for _, bad := range []any{"x", "1-0123", "1-0123456789ABCDEF", "1-0123456789abcdef0", 7} {
		meta := takeMeta("mix00003", fakeFlac(1, 3, 4000))
		meta["kind"], meta["print"] = "mix", bad
		alice.mustDo(400, "POST", path, meta, nil)
	}
	meta := takeMeta("take0003", fakeFlac(1, 3, 4000))
	meta["print"] = print
	alice.mustDo(400, "POST", path, meta, nil)
}
