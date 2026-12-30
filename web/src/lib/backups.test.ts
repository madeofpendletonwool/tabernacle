import { describe, expect, it } from 'vitest';
import { ago, backupDate, describeRetention, dispositionName, formatBytes, importSummary, type LibraryImportResult } from './backups';

const empty: LibraryImportResult = {
  songs_created: 0,
  songs_updated: 0,
  songs_unchanged: 0,
  setlists_created: 0,
  setlists_updated: 0,
  setlists_unchanged: 0,
  settings_applied: 0,
  skipped: [],
};

describe('backups helpers', () => {
  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(58 * 1024)).toBe('58 KB');
    expect(formatBytes(3.25 * 1024 * 1024)).toBe('3.3 MB');
    expect(formatBytes(2 * 1024 ** 3)).toBe('2.0 GB');
  });

  it('describes retention', () => {
    expect(describeRetention({ keep_daily: 7, keep_weekly: 4, keep_monthly: 6 })).toBe('7 daily, 4 weekly and 6 monthly');
    expect(describeRetention({ keep_daily: 14, keep_weekly: 0, keep_monthly: 3 })).toBe('14 daily and 3 monthly');
    expect(describeRetention({ keep_daily: 0, keep_weekly: 2, keep_monthly: 0 })).toBe('2 weekly');
    expect(describeRetention({ keep_daily: 0, keep_weekly: 0, keep_monthly: 0 })).toBe('only the last 24 hours');
  });

  it('dates backups relative to today', () => {
    const now = new Date(2026, 11, 9, 12, 0);
    expect(backupDate(new Date(2026, 11, 9, 3, 30).toISOString(), now)).toMatch(/^Today, /);
    expect(backupDate(new Date(2026, 11, 8, 3, 30).toISOString(), now)).toMatch(/^Yesterday, /);
    expect(backupDate(new Date(2026, 11, 1, 3, 30).toISOString(), now)).not.toMatch(/2026/);
    expect(backupDate(new Date(2025, 11, 1, 3, 30).toISOString(), now)).toMatch(/2025/);
    expect(backupDate('nonsense', now)).toBe('nonsense');
  });

  it('says how long ago', () => {
    const now = new Date('2026-12-09T12:00:00Z');
    expect(ago('2026-12-09T11:59:50Z', now)).toBe('just now');
    expect(ago('2026-12-09T11:59:00Z', now)).toBe('1 minute ago');
    expect(ago('2026-12-09T09:00:00Z', now)).toBe('3 hours ago');
    expect(ago('2026-12-06T12:00:00Z', now)).toBe('3 days ago');
  });

  it('reads file names from Content-Disposition, never a path', () => {
    expect(dispositionName('attachment; filename="tabernacle-library-bob-20261209.zip"', 'x.zip')).toBe('tabernacle-library-bob-20261209.zip');
    expect(dispositionName("attachment; filename*=UTF-8''my%20library.zip", 'x.zip')).toBe('my library.zip');
    expect(dispositionName('attachment; filename="../../evil.zip"', 'x.zip')).toBe('evil.zip');
    expect(dispositionName(null, 'x.zip')).toBe('x.zip');
    expect(dispositionName('attachment', 'x.zip')).toBe('x.zip');
  });

  it('summarises an import', () => {
    expect(importSummary({ ...empty, songs_created: 12, setlists_created: 1, settings_applied: 2 })).toBe(
      '12 songs added, 1 setlist added, settings for 2 shared songs.',
    );
    expect(importSummary({ ...empty, songs_updated: 1, songs_unchanged: 40, setlists_unchanged: 2 })).toBe('1 song updated. 42 already up to date.');
    expect(importSummary({ ...empty, albums_created: 1, templates_added: 2 })).toBe('1 album added, 2 sound templates added.');
    expect(importSummary({ ...empty, songs_unchanged: 3 })).toBe('Everything in that file was already here. Nothing changed.');
    expect(importSummary(empty)).toBe('That file had nothing to import.');
  });
});
