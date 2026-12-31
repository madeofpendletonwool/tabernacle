import { describe, expect, it } from 'vitest';
import { AT, plan, rpm, song } from '../session/fixtures';
import { encodeFlac } from '../studio/flac';
import { wavParts } from '../studio/wavout';
import type { DraftStructure } from '../types';
import { audioKey, checklist, fileNameOf, going, lyricsOf, MOST_BYTES, mp3Bytes, ratesThatFit, safeName, sheet } from './export';
import { settingsKey } from './master';
import { concat, flacTagged, id3, type Tags, wavHead, wavTail } from './tags';
import type { AlbumFinish, AlbumTrack, Heard, MasterResult } from './types';
import { crc32, crcOf, zipOf } from './zip';

const f: AlbumFinish = { loudness: 'even', quiet: true, tone: true };
const heard: Heard = { lufs: -18, peak: -3, low: 0, high: 0, seconds: 200, start: 0, end: 199, cut: false, clips: 0 };
const mixed = (title: string, more: Partial<Heard> = {}): AlbumTrack => {
  const t = song(title, AT.mixed, { stage: 'done', mix: { uid: `mix${title.length}xxxxx`, url: '', mime: 'audio/flac', size: 1, duration_ms: 200_000, created_at: '' } });
  t.master = { mix: t.song!.mix!.uid, heard: { ...heard, ...more }, result: { key: settingsKey(f, t), gain: 4, low: 0, high: 0, lufs: -14, peak: -1, limited: 1, share: 0, at: '' } };
  return t;
};

describe('names', () => {
  it('are safe on any system, and in order', () => {
    expect(fileNameOf(3, 12, 'River Lights', 'mp3')).toBe('03 River Lights.mp3');
    expect(fileNameOf(3, 120, 'A/B: “who?”', 'wav')).toBe('003 A B “who ”.wav');
    expect(safeName('..')).toBe('Untitled');
    expect(safeName('Wait...')).toBe('Wait');
    expect(safeName('con')).toBe('con_');
    expect(safeName('a\u0000b\nc')).toBe('a b c');
    expect(safeName('x'.repeat(300))).toHaveLength(100);
  });
  it('a file is made again for anything that changes how it sounds, and nothing else', () => {
    const r = mixed('A').master!.result as MasterResult;
    const s = { from: 0, to: 100, fadeIn: 0, fadeOut: 0, gap: 2 };
    const k = audioKey('mix1', r, s, 'mp3');
    expect(audioKey('mix1', { ...r, at: 'later' }, s, 'mp3')).toBe(k);
    for (const other of [audioKey('mix2', r, s, 'mp3'), audioKey('mix1', { ...r, low: 1 }, s, 'mp3'), audioKey('mix1', r, { ...s, gap: 1 }, 'mp3'), audioKey('mix1', r, s, 'wav')]) expect(other).not.toBe(k);
  });
});

it('the one MP3: the best rate that fits', () => {
  expect(ratesThatFit(200, 1000)[0]).toBe(320);
  expect(ratesThatFit(260, 600_000)[0]).toBe(256);
  expect(ratesThatFit(420, 0)[0]).toBe(160);
  for (const s of [30, 249, 251, 400, 600, 1200]) for (const k of ratesThatFit(s, 50_000)) expect(mp3Bytes(s, k) + 50_000).toBeLessThanOrEqual(MOST_BYTES);
});

describe('the zip', () => {
  it('has the right sums, and opens', async () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const files = [
      { name: 'Álbum/01 One.txt', text: 'hello' },
      { name: 'Álbum/02 Two.txt', text: 'x'.repeat(100_000) },
    ];
    const zip = zipOf(await Promise.all(files.map(async ({ name, text }) => ({ name, blob: new Blob([text]), crc: await crcOf(new Blob([text])) }))), new Date(2027, 1, 28, 23, 58, 30));
    const { unzipSync } = await import('fflate');
    const out = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(out)).toEqual(files.map((x) => x.name));
    expect(new TextDecoder().decode(out['Álbum/01 One.txt'])).toBe('hello');
    expect(out['Álbum/02 Two.txt']).toHaveLength(100_000);
  });
});

describe('labels', () => {
  const t: Tags = { title: 'Señor Coat', artist: 'The Example Band', album: 'Kitchen Songs', track: 3, of: 10, year: 2027, cover: Uint8Array.of(0xff, 0xd8, 1, 2, 3, 0xff, 0xd9), coverSize: [30, 20] };
  const text = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
  it('MP3: a tag whose size is its size', () => {
    const b = id3(t);
    expect(text(b.subarray(0, 5))).toBe('ID3\x03\x00');
    expect(((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]) + 10).toBe(b.length);
    const names: string[] = [];
    for (let i = 10; i < b.length; ) {
      names.push(text(b.subarray(i, i + 4)));
      i += 10 + new DataView(b.buffer).getUint32(i + 4);
      if (i >= b.length) expect(i).toBe(b.length);
    }
    expect(names).toEqual(['TIT2', 'TPE1', 'TPE2', 'TALB', 'TRCK', 'TYER', 'APIC']);
  });
  it('FLAC: every block found, the last marked, the audio untouched', () => {
    const parts = encodeFlac([Float32Array.from({ length: 5000 }, (_, i) => Math.sin(i / 20) / 2)], 48000, 24).map((p) => Uint8Array.from(p));
    const whole = concat(parts);
    const head = flacTagged(whole.subarray(0, 42), t);
    const types: number[] = [];
    let at = 4;
    for (let last = false; !last; ) {
      last = !!(head[at] & 0x80);
      types.push(head[at] & 0x7f);
      at += 4 + ((head[at + 1] << 16) | (head[at + 2] << 8) | head[at + 3]);
    }
    expect(types).toEqual([0, 4, 6]);
    expect(at).toBe(head.length);
    // The audio's own first frame follows.
    expect([whole[42], whole[43] & 0xfc]).toEqual([0xff, 0xf8]);
  });
  it('WAV: the size covers what follows the samples', () => {
    const w = concat(wavParts([new Float32Array(101)], 48000, 16));
    const tail = wavTail(t);
    const h = wavHead(w.subarray(0, 44), tail.length);
    expect(new DataView(h.buffer).getUint32(4, true) + 8).toBe(w.length + tail.length);
    expect(tail.length % 2).toBe(0);
  });
});

describe('before exporting', () => {
  const texts = (a: Parameters<typeof checklist>[0]) => checklist(a).map((c) => `${c.ok ? 'ok' : '! '} ${c.text}${c.songs ? ` [${c.songs.join(', ')}]` : ''}`);
  it('says what’s left, and what’s wrong', () => {
    const early = mixed('Old Coat');
    early.song!.facts = { ...early.song!.facts!, takes: ['2027-01-20T10:00:00Z'] };
    const stale = mixed('Low Tide!');
    stale.song!.facts = { ...stale.song!.facts!, last: '2027-02-20T10:00:00Z' };
    const moved = mixed('Night Bus 2');
    moved.song!.facts = { ...moved.song!.facts!, mixed: 'changed' };
    const again = mixed('Tin Roof Tin');
    again.master!.mix = 'before';
    const a = rpm([early, stale, again, song('Night Bus', AT.recorded), plan('Waltz'), mixed(''), moved]);
    expect(going(a).map((x) => [x.n, x.t.song!.title])).toEqual([[1, 'Old Coat'], [2, 'Low Tide!'], [3, 'Tin Roof Tin'], [4, ''], [5, 'Night Bus 2']]);
    const l = texts(a);
    expect(l[0]).toMatch(/^! {2}It doesn’t meet the goal yet: .* It has 5 songs, 1\d:\d\d\.$/);
    expect(l).toContain('!  No mixdown, so left out: 2 songs. Mix them down in the editor. [Night Bus, Waltz]');
    expect(l.find((x) => x.includes('Recorded on since'))).toMatch(/\[Low Tide!\]$/);
    expect(l).toContain('!  The mix has changed since the last mixdown. The older mixdown goes in unless you mix down again. [Night Bus 2]');
    expect(l.find((x) => x.includes('out of date'))).toMatch(/\[Tin Roof Tin\]$/);
    expect(l.find((x) => x.includes('before the album’s start'))).toMatch(/\[Old Coat\]$/);
    expect(l).toContain('!  No title: track 4.');
    expect(l).toContain('!  Pick the one song to send as an MP3.');
  });
  it('all well', () => {
    const tracks = Array.from({ length: 10 }, (_, i) => mixed('Song ' + 'x'.repeat(i + 1)));
    const a = rpm(tracks, { artist: 'The Example Band', finish: { ...f, pick: tracks[2].id } });
    expect(checklist(a).filter((c) => !c.ok)).toEqual([]);
    tracks[2].master!.heard.seconds = tracks[2].master!.heard.end = 430;
    expect(checklist(a).filter((c) => !c.ok).map((c) => c.text)).toEqual([expect.stringMatching(/runs 7:10\. The song you send should be under about 7 minutes\.$/)]);
  });
});

it('the text beside them', () => {
  const st = {
    v: 2,
    sections: [
      { id: 'a', name: 'Verse', kind: 'verse', chords: [], repeat: 1, lyrics: [{ text: 'kettle on', chords: [] }, { text: ' ', chords: [] }] },
      { id: 'b', name: 'Chorus', kind: 'chorus', chords: [], repeat: 1, lyrics: [{ text: 'come on in', chords: [] }] },
      { id: 'c', name: 'Solo', kind: 'solo', chords: [], repeat: 1, lyrics: [] },
    ],
    arrangement: ['b', 'a', 'c', 'b'].map((section, i) => ({ id: `i${i}`, section })),
  } as unknown as DraftStructure;
  const lyrics = lyricsOf(st);
  expect(lyrics).toBe('[Chorus]\ncome on in\n\n[Verse]\nkettle on\n\n[Chorus]\ncome on in');
  expect(sheet({ title: 'Kitchen Songs', artist: 'The Example Band' }, 2027, [{ n: 1, title: 'One', seconds: 185.4, lyrics }, { n: 2, title: 'Two', seconds: 3600 }])).toBe(
    `Kitchen Songs\nThe Example Band\n2027\n\n\n 1. One (3:05)\n 2. Two (1:00:00)\n\n2 songs, 1:03:05\n\n\n1. One\n\n${lyrics}\n`,
  );
});
