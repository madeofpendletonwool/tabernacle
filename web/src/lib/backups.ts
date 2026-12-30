// Types and formatting for the admin backups page and the library export.

export interface BackupInfo {
  name: string;
  size: number;
  /** RFC 3339 with the server's offset. */
  created_at: string;
  kind: '' | 'scheduled' | 'startup' | 'manual' | 'pre-restore';
  status: 'verified' | 'unverified' | 'damaged';
  verified_at: string;
  error?: string;
  copied: boolean;
}

export interface BackupRun {
  at: string;
  kind: string;
  ok: boolean;
  name?: string;
  error?: string;
  duration_ms: number;
}

export interface BackupStatus {
  enabled: boolean;
  dir: string;
  copy_dir: string;
  time: string;
  time_zone: string;
  keep_daily: number;
  keep_weekly: number;
  keep_monthly: number;
  next_run?: string;
  last_run: BackupRun | null;
  last_success: string;
  consecutive_failures: number;
  copy_error: string;
  free_bytes: number | null;
  backups: BackupInfo[];
}

export interface RestoreResult {
  restored: string;
  safety_copy: string;
  signed_out: boolean;
}

export interface LibraryImportResult {
  songs_created: number;
  songs_updated: number;
  songs_unchanged: number;
  setlists_created: number;
  setlists_updated: number;
  setlists_unchanged: number;
  settings_applied: number;
  albums_created?: number;
  albums_updated?: number;
  templates_added?: number;
  skipped: string[];
}

export function formatBytes(n: number): string {
  if (n >= 1 << 30) return (n / (1 << 30)).toFixed(1) + ' GB';
  if (n >= 1 << 20) return (n / (1 << 20)).toFixed(1) + ' MB';
  if (n >= 1 << 10) return Math.round(n / (1 << 10)) + ' KB';
  return n + ' B';
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** "7 daily, 4 weekly and 6 monthly" (zeros left out). */
export function describeRetention(s: Pick<BackupStatus, 'keep_daily' | 'keep_weekly' | 'keep_monthly'>): string {
  const parts = [
    s.keep_daily ? `${s.keep_daily} daily` : '',
    s.keep_weekly ? `${s.keep_weekly} weekly` : '',
    s.keep_monthly ? `${s.keep_monthly} monthly` : '',
  ].filter(Boolean);
  if (!parts.length) return 'only the last 24 hours';
  return parts.length === 1 ? parts[0] : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
}

export const kindLabel: Record<string, string> = {
  scheduled: 'Nightly',
  startup: 'At startup',
  manual: 'Manual',
  'pre-restore': 'Before restore',
};

/** "Today, 03:30", "Yesterday, 03:30", or "Mon 7 Dec, 03:30" ("…2025" for another year). */
export function backupDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  const opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return `${d.toLocaleDateString(undefined, opts)}, ${time}`;
}

/** "3 hours ago", "2 days ago", "just now". */
export function ago(iso: string, now = new Date()): string {
  const ms = now.getTime() - new Date(iso).getTime();
  if (isNaN(ms)) return '';
  const min = Math.round(ms / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return plural(min, 'minute') + ' ago';
  const h = Math.round(min / 60);
  if (h < 48) return plural(h, 'hour') + ' ago';
  return plural(Math.round(h / 24), 'day') + ' ago';
}

/** The file name from a Content-Disposition header, or the fallback. */
export function dispositionName(header: string | null, fallback: string): string {
  const m = header?.match(/filename\*=UTF-8''([^;]+)/i) ?? header?.match(/filename="?([^";]+)"?/i);
  if (!m) return fallback;
  let name = m[1];
  try {
    name = decodeURIComponent(name);
  } catch {}
  // Never a path.
  name = name.split(/[\\/]/).pop()!.trim();
  return name || fallback;
}

/** One line saying what an import did. */
export function importSummary(r: LibraryImportResult): string {
  const parts: string[] = [];
  if (r.songs_created) parts.push(plural(r.songs_created, 'song') + ' added');
  if (r.songs_updated) parts.push(plural(r.songs_updated, 'song') + ' updated');
  if (r.setlists_created) parts.push(plural(r.setlists_created, 'setlist') + ' added');
  if (r.setlists_updated) parts.push(plural(r.setlists_updated, 'setlist') + ' updated');
  if (r.albums_created) parts.push(plural(r.albums_created, 'album') + ' added');
  if (r.albums_updated) parts.push(plural(r.albums_updated, 'album') + ' updated');
  if (r.templates_added) parts.push(plural(r.templates_added, 'sound template') + ' added');
  if (r.settings_applied) parts.push(`settings for ${plural(r.settings_applied, 'shared song')}`);
  const unchanged = r.songs_unchanged + r.setlists_unchanged;
  if (!parts.length) return unchanged ? 'Everything in that file was already here. Nothing changed.' : 'That file had nothing to import.';
  let s = parts.join(', ');
  s = s.charAt(0).toUpperCase() + s.slice(1) + '.';
  if (unchanged) s += ` ${unchanged} already up to date.`;
  return s;
}

/** Save a Blob as a file through a temporary link. */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
