import { describe, expect, it } from 'vitest';
import { embedUrl } from './ytengine';
import { extrapolate, parseYouTubeUrl, parseYtTime, pickSource, wrapDue, ytErrorText, ytRate, ytSearchUrl, ytWatchUrl, type SourceInputs } from './youtube';
import { sectionSpan, type Loop } from './practice';

const ID = 'dQw4w9WgXcQ';

describe('parseYouTubeUrl', () => {
  it.each([
    [ID, 0],
    [`  ${ID}\n`, 0],
    [`https://www.youtube.com/watch?v=${ID}`, 0],
    [`http://youtube.com/watch?v=${ID}&list=PL1&index=2`, 0],
    [`youtube.com/watch?v=${ID}`, 0],
    [`www.youtube.com/watch?feature=share&v=${ID}`, 0],
    [`https://m.youtube.com/watch?v=${ID}&t=42`, 42],
    [`https://music.youtube.com/watch?v=${ID}&si=abc`, 0],
    [`https://youtu.be/${ID}`, 0],
    [`https://youtu.be/${ID}?t=1m30s`, 90],
    [`https://youtu.be/${ID}?si=xyz&t=90s`, 90],
    [`youtu.be/${ID}?t=1h2m3s`, 3723],
    [`https://www.youtube.com/shorts/${ID}`, 0],
    [`https://youtube.com/shorts/${ID}?feature=share`, 0],
    [`https://www.youtube.com/embed/${ID}?start=15`, 15],
    [`https://www.youtube-nocookie.com/embed/${ID}`, 0],
    [`https://www.youtube.com/live/${ID}?si=a`, 0],
    [`https://www.youtube.com/watch?v=${ID}#t=2m`, 120],
    [`HTTPS://WWW.YOUTUBE.COM/watch?v=${ID}`, 0],
    [`https://www.youtube.com/watch?v=${ID}&t=junk`, 0],
  ])('%s', (url, start) => {
    expect(parseYouTubeUrl(url)).toEqual({ id: ID, start });
  });

  it.each([
    '',
    '   ',
    'hello',
    'dQw4w9WgXc',
    'dQw4w9WgXcQQ',
    'dQw4w9WgXc!',
    'https://www.youtube.com/',
    'https://www.youtube.com/watch',
    'https://www.youtube.com/watch?v=',
    'https://www.youtube.com/watch?v=short',
    `https://www.youtube.com/watch?v=${ID}_toolong`,
    'https://www.youtube.com/channel/UC123',
    'https://www.youtube.com/@someone',
    'https://www.youtube.com/playlist?list=PL123',
    'https://youtu.be/',
    `https://www.youtube.com.evil.com/watch?v=${ID}`,
    `https://evilyoutube.com/watch?v=${ID}`,
    `https://youtube.com@evil.com/watch?v=${ID}`,
    `https://user:pw@youtube.com/watch?v=${ID}`,
    `javascript:alert(1)//youtube.com/watch?v=${ID}`,
    `ftp://youtube.com/watch?v=${ID}`,
    `https://www.youtube.com:8080/watch?v=${ID}`,
    'https://vimeo.com/123456',
    `https://example.com/?v=${ID}`,
    'x'.repeat(3000),
  ])('refuses %s', (url) => {
    expect(parseYouTubeUrl(url)).toBeNull();
  });

  it('reads times', () => {
    expect(parseYtTime('90')).toBe(90);
    expect(parseYtTime('2m')).toBe(120);
    expect(parseYtTime('1h')).toBe(3600);
    expect(parseYtTime('-5')).toBe(0);
    expect(parseYtTime('99999999')).toBe(0);
    expect(parseYtTime(null)).toBe(0);
  });

  it('builds links', () => {
    expect(ytSearchUrl('Wonderwall', 'Oasis')).toBe('https://www.youtube.com/results?search_query=Oasis+Wonderwall');
    expect(ytSearchUrl('AC/DC & Me', '')).toBe('https://www.youtube.com/results?search_query=AC%2FDC+%26+Me');
    expect(ytWatchUrl(ID, 65.7)).toBe(`https://www.youtube.com/watch?v=${ID}&t=65s`);
    const e = new URL(embedUrl(ID, 12.5, 'https://tab.example.com'));
    expect(e.origin).toBe('https://www.youtube-nocookie.com');
    expect(e.pathname).toBe(`/embed/${ID}`);
    expect(e.searchParams.get('playsinline')).toBe('1');
    expect(e.searchParams.get('enablejsapi')).toBe('1');
    expect(e.searchParams.get('start')).toBe('12');
    expect(e.searchParams.get('origin')).toBe('https://tab.example.com');
  });
});

describe('pickSource', () => {
  const base: SourceInputs = { navidrome: false, youtube: false, pref: '', def: '' };
  it.each<[string, Partial<SourceInputs>, ReturnType<typeof pickSource>]>([
    ['nothing', {}, null],
    ['only a recording', { navidrome: true, def: 'navidrome' }, 'navidrome'],
    ['only a video', { youtube: true, def: 'youtube' }, 'youtube'],
    ['the default when both', { navidrome: true, youtube: true, def: 'navidrome' }, 'navidrome'],
    ['a hand-picked video is the default', { navidrome: true, youtube: true, def: 'youtube' }, 'youtube'],
    ['my preference wins', { navidrome: true, youtube: true, def: 'navidrome', pref: 'youtube' }, 'youtube'],
    ['a preference with nothing behind it falls back', { navidrome: true, def: 'navidrome', pref: 'youtube' }, 'navidrome'],
    ['a default with nothing behind it falls back', { youtube: true, def: 'navidrome' }, 'youtube'],
    ['no default: the recording first', { navidrome: true, youtube: true }, 'navidrome'],
  ])('%s', (_, inp, want) => {
    expect(pickSource({ ...base, ...inp })).toBe(want);
  });
});

describe('loop timing through an iframe', () => {
  const loop: Loop = { a: 10, b: 20, on: true };
  it('wraps a little before B so a 10×/s poll never overshoots', () => {
    expect(wrapDue(loop, 19.9, 1)).toBe(false);
    expect(wrapDue(loop, 19.96, 1)).toBe(true);
    expect(wrapDue(loop, 20.5, 1)).toBe(true);
    // Faster playback looks further ahead.
    expect(wrapDue(loop, 19.91, 2)).toBe(true);
  });
  it('not when the loop is off or unset', () => {
    expect(wrapDue({ ...loop, on: false }, 25)).toBe(false);
    expect(wrapDue({ a: 10, b: null, on: true }, 25)).toBe(false);
  });
  it('lets a very short loop play', () => {
    const short: Loop = { a: 10, b: 10.5, on: true };
    expect(wrapDue(short, 10.2, 2, 500)).toBe(false);
    expect(wrapDue(short, 10.26, 2, 500)).toBe(true);
  });
  it('smooths the time between polls', () => {
    expect(extrapolate(30, 1000, 1050, 1, true, 200)).toBeCloseTo(30.05);
    expect(extrapolate(30, 1000, 1100, 0.5, true, 200)).toBeCloseTo(30.05);
    expect(extrapolate(30, 1000, 5000, 1, true, 200)).toBeCloseTo(30.5); // a stalled player doesn't run away
    expect(extrapolate(30, 1000, 1100, 1, false, 200)).toBe(30);
    expect(extrapolate(199.95, 1000, 1200, 1, true, 200)).toBe(200);
  });
  it('a mapped section loops to the next mark', () => {
    const marks = [
      { t: 5, line: 1 },
      { t: 31.5, line: 8 },
      { t: 60, line: 15 },
    ];
    expect(sectionSpan(marks, 8, 240)).toEqual({ a: 31.5, b: 60 });
    expect(sectionSpan(marks, 15, 240)).toEqual({ a: 60, b: 240 });
  });
});

describe('speed and errors', () => {
  it('keeps to the practice range', () => {
    expect(ytRate(0.1)).toBe(0.5);
    expect(ytRate(3)).toBe(1.25);
    expect(ytRate(0.75)).toBe(0.75);
    expect(ytRate(NaN)).toBe(1);
  });
  it('says what went wrong', () => {
    expect(ytErrorText(150)).toMatch(/outside YouTube/);
    expect(ytErrorText(100)).toMatch(/removed/);
    expect(ytErrorText(999)).toMatch(/Couldn't play/);
  });
});
