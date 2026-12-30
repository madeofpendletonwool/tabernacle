import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { chunk, importLabel, isJunk, isScoreFile, MAX_FILE, sortDropped, unzipScores, type UploadItem } from './upload';

const item = (name: string, size = 100): UploadItem => ({ name, size, data: new Blob([new Uint8Array(size)]) });

describe('bulk upload', () => {
  it('knows score files and junk', () => {
    expect(isScoreFile('a/b/Song.GP5')).toBe(true);
    expect(isScoreFile('x.gp')).toBe(true);
    expect(isScoreFile('x.mxl')).toBe(true);
    expect(isScoreFile('x.pdf')).toBe(false);
    expect(isJunk('__MACOSX/a/._x.gp5')).toBe(true);
    expect(isJunk('a/.DS_Store')).toBe(true);
    expect(isJunk('a/b.gp5')).toBe(false);
  });
  it('sorts what was dropped', () => {
    const r = sortDropped([item('a.gp5'), item('b.txt'), item('big.gp5', MAX_FILE + 1), item('.hidden.gp5'), item('e.gp4', 0)]);
    expect(r.send.map((x) => x.name)).toEqual(['a.gp5']);
    expect(r.skipped.map((x) => x.name)).toEqual(['b.txt', 'big.gp5', 'e.gp4']);
  });
  it('cuts into requests by size and count', () => {
    const items = Array.from({ length: 10 }, (_, i) => item(`f${i}.gp5`, 40));
    expect(chunk(items, 100, 50).map((c) => c.length)).toEqual([2, 2, 2, 2, 2]);
    expect(chunk(items, 10_000, 3).map((c) => c.length)).toEqual([3, 3, 3, 1]);
    expect(chunk([item('huge.gp5', 500)], 100, 3).length).toBe(1); // one file never splits
    expect(chunk([], 100, 3)).toEqual([]);
  });
  it('labels', () => {
    expect(importLabel(['Tabs/A/b.gp5'])).toBe('Tabs');
    expect(importLabel(['x.zip', 'y.gp5', 'z.gp5'])).toBe('x.zip and 2 more');
  });
  it('unzips score files with their paths', async () => {
    const z = zipSync({
      'Artist/Song.gp5': new Uint8Array([1, 2, 3]),
      'Artist/readme.txt': new Uint8Array([1]),
      '__MACOSX/Artist/._Song.gp5': new Uint8Array([9]),
      'Other/Tune.gp': new Uint8Array([4, 5]),
    });
    const r = await unzipScores('Tabs.zip', z);
    expect(r.items.map((i) => i.name).sort()).toEqual(['Tabs/Artist/Song.gp5', 'Tabs/Other/Tune.gp']);
    expect(r.items.find((i) => i.name.endsWith('Tune.gp'))!.size).toBe(2);
    const bad = await unzipScores('bad.zip', new Uint8Array([1, 2, 3, 4]));
    expect(bad.items).toEqual([]);
    expect(bad.skipped[0].error).toMatch(/couldn't open/);
  });
});
