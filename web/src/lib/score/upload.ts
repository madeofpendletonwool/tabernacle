// Bulk upload of score files from the Import page: which of the dropped
// files to send, unpacking .zip files here (so a big zip goes up in
// pieces, with progress), and cutting the lot into requests the server
// takes (each under its size limit). Pure, but for unzip (fflate).

export const SCORE_EXTS = ['.gp3', '.gp4', '.gp5', '.gpx', '.gp', '.musicxml', '.xml', '.mxl', '.alphatex', '.atex', '.tex'];
/** Per file, as the server: 10 MB. */
export const MAX_FILE = 10 << 20;
/** Per request: under the server's 64 MB, with room for the form's overhead. */
export const MAX_REQUEST = 24 << 20;
/** Files per request: small enough for steady progress. */
export const MAX_PER_REQUEST = 100;
/** A zip unpacked here: at most this much in all. */
export const MAX_ZIP_UNPACKED = 2 * 1024 ** 3;

export interface UploadItem {
  /** With its folders ("Artist/Album/Song.gp5"), which name the song when the file doesn't. */
  name: string;
  size: number;
  /** The bytes, when known (a file or an unpacked zip entry). */
  data: Blob;
}

export interface Skipped {
  name: string;
  error: string;
}

const ext = (name: string) => (name.match(/\.[^./\\]+$/)?.[0] ?? '').toLowerCase();
export const isScoreFile = (name: string) => SCORE_EXTS.includes(ext(name));
export const isZip = (name: string) => ext(name) === '.zip';

/** Junk every collection carries: macOS forks, hidden files. */
export function isJunk(path: string): boolean {
  return path.split(/[\\/]/).some((p) => p.startsWith('.') || p === '__MACOSX' || p === 'Thumbs.db');
}

/** Splits what was dropped into files to send and files to skip (with why). */
export function sortDropped(items: UploadItem[]): { send: UploadItem[]; skipped: Skipped[] } {
  const send: UploadItem[] = [];
  const skipped: Skipped[] = [];
  for (const it of items) {
    if (isJunk(it.name)) continue;
    if (!isScoreFile(it.name)) skipped.push({ name: it.name, error: 'not a Guitar Pro, MusicXML or alphaTex file' });
    else if (it.size > MAX_FILE) skipped.push({ name: it.name, error: 'too large (at most 10 MB)' });
    else if (it.size === 0) skipped.push({ name: it.name, error: 'empty file' });
    else send.push(it);
  }
  return { send, skipped };
}

/** Requests to send: each at most MAX_REQUEST bytes and MAX_PER_REQUEST files, in order. */
export function chunk<T extends { size: number }>(items: T[], maxBytes = MAX_REQUEST, maxCount = MAX_PER_REQUEST): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let bytes = 0;
  for (const it of items) {
    if (cur.length && (bytes + it.size > maxBytes || cur.length >= maxCount)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(it);
    bytes += it.size;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** A label for the import ("3 files", "Tabs.zip and 2 more"). */
export function importLabel(names: string[]): string {
  if (!names.length) return 'Upload';
  const first = names[0].split(/[\\/]/).filter(Boolean)[0] ?? names[0];
  return names.length === 1 ? first : `${first} and ${names.length - 1} more`;
}

/**
 * Unpacks a zip's score files (with their paths inside it). Entries are read
 * one by one, so memory holds the zip and what's been taken from it.
 */
export async function unzipScores(name: string, data: Uint8Array): Promise<{ items: UploadItem[]; skipped: Skipped[] }> {
  const { unzipSync } = await import('fflate');
  const items: UploadItem[] = [];
  const skipped: Skipped[] = [];
  let total = 0;
  const base = name.replace(/\.zip$/i, '');
  let out: Record<string, Uint8Array>;
  try {
    out = unzipSync(data, {
      filter: (f) => {
        if (f.name.endsWith('/') || isJunk(f.name) || !isScoreFile(f.name)) return false;
        if (f.originalSize > MAX_FILE) {
          skipped.push({ name: `${base}/${f.name}`, error: 'too large (at most 10 MB)' });
          return false;
        }
        total += f.originalSize;
        if (total > MAX_ZIP_UNPACKED) {
          skipped.push({ name: `${base}/${f.name}`, error: 'the zip unpacks to more than 2 GB' });
          return false;
        }
        return true;
      },
    });
  } catch (e) {
    return { items: [], skipped: [{ name, error: "couldn't open the zip: " + (e as Error).message }] };
  }
  for (const [path, bytes] of Object.entries(out)) {
    items.push({ name: `${base}/${path}`, size: bytes.length, data: new Blob([bytes as BlobPart]) });
  }
  return { items, skipped };
}
