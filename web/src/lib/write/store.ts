// Drafts offline: every edit is kept on the device first (IndexedDB, a
// database per person) and sent when the server can be reached; a draft
// opened once can be written in on a plane. The server turns away a save
// that started from an older version than it has, with the draft as it is
// now; the two are merged here (merge.ts) and sent again, so nobody's
// changes are written over unseen.

import { ApiError, isNetworkError, type DraftInput } from '../api';
import type { KV } from '../offline/kv';
import type { Clash, Merged } from './merge';
import { factsOfDraft } from './album/facts';
import { migrateStructure, type Draft, type DraftFields, type Notebook, type SaveResult, type Stage } from './types';

export const draftsDbName = (uid: number) => `tabernacle-drafts-u${uid}`;

/** What edits started from: the server's revision, and the song at that point (unknown for edits kept by an older app). */
export interface Base {
  rev: number;
  fields?: DraftFields;
}

export interface LocalDraft {
  draft: Draft;
  /** Edits not on the server yet. */
  pending: boolean;
  /** The server revision these edits started from, and the song then. */
  base: number;
  baseFields?: DraftFields;
  /** When it was last edited here (ms). */
  at: number;
  /** Saves that went out and got no answer: they may have arrived. */
  lost?: DraftFields[];
  /** Where a merge had to choose, not looked at yet. */
  clashes?: Clash[];
  /** The server won't take these edits (no access any more): kept to be made into a draft of one's own. */
  refused?: boolean;
}

export interface DraftsApi {
  getDraft(id: number): Promise<Draft>;
  saveDraft(id: number, p: DraftInput): Promise<SaveResult>;
  notebook(): Promise<Notebook>;
}

/** What came of sending: saved; stale (the server's moved on: here's how it is); or kept here only. */
export type Sent = { state: 'saved' | 'stale'; draft: Draft } | { state: 'offline' };

export interface SendOptions {
  /** For the server only (the length worked out from the tempo map). */
  extra?: { duration_sec?: number };
  /** Told about, or not yet: with any, the server keeps what this replaces in the history. */
  clashes?: Clash[];
}

export interface SaveOutcome {
  draft: Draft | null;
  /** Kept here only: the server couldn't be reached. */
  offline: boolean;
  clashes: Clash[];
}

/** A copy as kept on the device, with its stage. */
async function read(kv: KV | null | undefined, k: string): Promise<LocalDraft | undefined> {
  const l = await kv?.get<LocalDraft>(k);
  if (!l) return l;
  const up = <T extends DraftFields>(f: T): T => {
    if (f.stage !== undefined) return f;
    const { status: _, ...rest } = f as T & { status?: string };
    return { ...(rest as unknown as T), stage: stageIn(f) };
  };
  return { ...l, draft: up(l.draft), baseFields: l.baseFields && up(l.baseFields), lost: l.lost?.map(up) };
}

const key = (id: number) => `d:${id}`;
const MAX_LOST = 3;
/** Merging and sending again, when others keep saving in between. */
export const TRIES = 6;

let last = 0;
/** A strictly increasing edit time (two saves in one millisecond stay in order). */
const stamp = () => (last = Math.max(Date.now(), last + 1));

/** The stage of a copy kept from before stages: only its status "done" says more than its contents do. */
const stageIn = (d: { stage?: Stage; status?: string }): Stage => d.stage ?? (d.status === 'done' ? 'done' : '');

export const fieldsOf = (d: Draft): DraftFields => ({
  title: d.title,
  artist: d.artist,
  key: d.key,
  capo: d.capo,
  bpm: d.bpm,
  time_signature: d.time_signature,
  feel: d.feel,
  stage: stageIn(d),
  // Copies kept offline from before the arrangement (structure v1) read as v2.
  structure: migrateStructure(d.structure),
});

/** No access (or gone), as opposed to trouble that may pass. */
export const isRefusal = (e: unknown) => e instanceof ApiError && (e.status === 403 || e.status === 404);

/** The song's changes here (since `base`) and the server's version, together. */
export async function rebase(base: Base, mine: DraftFields, theirs: DraftFields, lost: DraftFields[] = []): Promise<Merged> {
  const m = await import('./merge');
  // The server has what was sent from here, though no answer came: only what was written since is new.
  const sent = lost.find((x) => m.same({ ...x, title: x.title.trim(), artist: x.artist.trim() }, theirs));
  if (sent) return m.mergeFields(sent, mine, theirs);
  return base.fields ? m.mergeFields(base.fields, mine, theirs) : m.mergeUnknown(mine, theirs);
}

export class DraftStore {
  /** Open in an editor here: it sends its own edits. */
  readonly open = new Set<number>();

  constructor(
    private kv: () => Promise<KV | null>,
    private api: DraftsApi,
  ) {}

  async local(id: number): Promise<LocalDraft | undefined> {
    return read(await this.kv(), key(id));
  }

  /**
   * A draft: the copy here first (with any edits not sent yet), then the
   * server's. Bringing the two together is up to whoever has it open.
   */
  async load(id: number, onLocal: (l: LocalDraft) => void, onServer: (d: Draft, l: LocalDraft | undefined) => void): Promise<void> {
    const kv = await this.kv();
    const mine = await read(kv, key(id));
    if (mine && !mine.refused) onLocal(mine);
    let server: Draft;
    try {
      server = await this.api.getDraft(id);
    } catch (e) {
      if (isNetworkError(e) && mine) return;
      if (isRefusal(e)) await this.refused(id);
      throw e;
    }
    if (!mine?.pending) await kv?.put(key(id), this.settled(server, mine?.clashes));
    onServer(server, mine);
  }

  private settled = (d: Draft, clashes?: Clash[]): LocalDraft => ({ draft: d, pending: false, base: d.rev, baseFields: fieldsOf(d), at: stamp(), ...(clashes?.length ? { clashes } : {}) });

  /** The server's version, seen while open and with nothing of mine to send. */
  async keep(d: Draft) {
    await (await this.kv())?.put(key(d.id), this.settled(d));
  }

  /** Not mine to see or change any more: the copy goes; edits that never went up are put aside. */
  async refused(id: number) {
    const kv = await this.kv();
    const l = await read(kv, key(id));
    if (l?.pending) await kv?.put(key(id), { ...l, refused: true });
    else await kv?.del(key(id));
  }

  /** Sends edits once: kept here at once, then to the server if it can be reached. */
  async send(id: number, fields: DraftFields, base: Base, o: SendOptions = {}): Promise<Sent> {
    const kv = await this.kv();
    const prev = await read(kv, key(id));
    const at = stamp();
    const l: LocalDraft = {
      draft: { ...(prev?.draft ?? ({ id } as Draft)), ...fields },
      pending: true,
      base: base.rev,
      baseFields: base.fields,
      at,
      lost: prev?.pending ? prev.lost : undefined,
      clashes: o.clashes?.length ? o.clashes : undefined,
    };
    await kv?.put(key(id), l);
    let res: SaveResult;
    try {
      res = await this.api.saveDraft(id, { base_rev: base.rev, ...(o.clashes?.length ? { keep_other: true } : {}), ...fields, ...o.extra });
    } catch (e) {
      const now = await read(kv, key(id));
      if (isNetworkError(e)) {
        if (now?.pending) await kv?.put(key(id), { ...now, lost: [...(now.lost ?? []), fields].slice(-MAX_LOST) });
        return { state: 'offline' };
      }
      const stale = e instanceof ApiError && e.status === 409 ? (e.data as { draft?: Draft } | null)?.draft : undefined;
      if (stale) return { state: 'stale', draft: stale };
      throw e;
    }
    // (Edits written here by another tab meanwhile stay, with what they started from.)
    const now = await read(kv, key(id));
    if (!now || now.at <= at) await kv?.put(key(id), this.settled(res.draft, o.clashes));
    return { state: 'saved', draft: res.draft };
  }

  /** Sends the edits kept for a draft nobody has open, merging as often as it takes. */
  async save(id: number, fields: DraftFields, base: Base): Promise<SaveOutcome> {
    const { same } = await import('./merge');
    const before = await this.local(id);
    const lost = before?.lost;
    let clashes: Clash[] = before?.clashes ?? [];
    for (let n = 0; n < TRIES; n++) {
      const r = await this.send(id, fields, base, { clashes });
      if (r.state === 'offline') return { draft: null, offline: true, clashes };
      if (r.state === 'saved') return { draft: r.draft, offline: false, clashes };
      const theirs = fieldsOf(r.draft);
      const m = await rebase(base, fields, theirs, lost);
      clashes = [...clashes, ...m.clashes];
      fields = m.fields;
      base = { rev: r.draft.rev, fields: theirs };
      if (same(fields, theirs)) {
        // It's all there already.
        await (await this.kv())?.put(key(id), this.settled(r.draft, clashes));
        return { draft: r.draft, offline: false, clashes };
      }
    }
    throw new Error('Others are saving this song right now: trying again soon');
  }

  /** The person has seen where a merge had to choose. */
  async seenClashes(id: number) {
    const kv = await this.kv();
    const l = await read(kv, key(id));
    if (l?.clashes) await kv?.put(key(id), { ...l, clashes: undefined });
  }

  /** Sends every draft edited offline. Returns how many went. */
  async flush(): Promise<number> {
    const kv = await this.kv();
    if (!kv) return 0;
    let sent = 0;
    for (const k of await kv.keys()) {
      if (!k.startsWith('d:')) continue;
      const l = await read(kv, k);
      if (!l?.pending || l.refused || this.open.has(l.draft.id)) continue;
      try {
        const out = await this.save(l.draft.id, fieldsOf(l.draft), { rev: l.base, fields: l.baseFields });
        if (out.offline) break;
        sent++;
      } catch (e) {
        if (isRefusal(e)) await this.refused(l.draft.id);
      }
    }
    return sent;
  }

  async pendingCount(): Promise<number> {
    const kv = await this.kv();
    if (!kv) return 0;
    let n = 0;
    for (const k of await kv.keys()) {
      if (!k.startsWith('d:')) continue;
      const l = await read(kv, k);
      if (l?.pending && !l.refused) n++;
    }
    return n;
  }

  /** The notebook: the server's, kept for offline; drafts edited here show their edits. */
  async notebook(onData: (nb: Notebook, from: 'local' | 'server') => void): Promise<void> {
    const kv = await this.kv();
    const cached = await kv?.get<Notebook>('nb');
    if (cached) onData(await this.overlay(cached), 'local');
    try {
      const nb = await this.api.notebook();
      await kv?.put('nb', nb);
      onData(await this.overlay(nb), 'server');
    } catch (e) {
      if (!(isNetworkError(e) && cached)) throw e;
    }
  }

  private async overlay(nb: Notebook): Promise<Notebook> {
    const kv = await this.kv();
    if (!kv) return nb;
    const drafts = await Promise.all(
      nb.drafts.map(async (s) => {
        const l = await read(kv, key(s.id));
        return l?.pending
          ? {
              ...s,
              title: l.draft.title,
              key: l.draft.key,
              stage: l.draft.stage,
              // What's in it has changed since: the server says when it's been sent.
              facts: factsOfDraft(l.draft, l.draft.structure),
              updated_at: new Date(l.at).toISOString(),
            }
          : s;
      }),
    );
    return { ...nb, drafts };
  }

  async forget(id: number) {
    await (await this.kv())?.del(key(id));
  }
}
