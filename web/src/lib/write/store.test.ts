import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError, type DraftInput } from '../api';
import { memoryKV } from '../offline/kv';
import { DraftStore, fieldsOf, type LocalDraft } from './store';
import type { Draft, Notebook, SaveResult } from './types';

function fakeServer() {
  let online = true;
  let dropAnswer = false;
  const d: Draft = {
    id: 7,
    title: 'Idea',
    artist: '',
    key: 'G',
    capo: 0,
    bpm: 100,
    time_signature: '4/4',
    feel: 'straight',
    stage: '',
    draft: true,
    structure: { v: 2, sections: [] },
    rev: 3,
    created_at: '',
    updated_at: '',
    updated_by: null,
    access: 'owner',
    owner: { id: 1, username: 'a', display_name: 'a' },
    share_count: 0,
    clips: [],
  };
  let server = { ...d };
  const saves: DraftInput[] = [];
  const api = {
    getDraft: async () => {
      if (!online) throw new NetworkError();
      return structuredClone(server);
    },
    saveDraft: async (_id: number, p: DraftInput): Promise<SaveResult> => {
      if (!online) throw new NetworkError();
      saves.push(p);
      if (p.base_rev !== server.rev) throw new ApiError('stale', 409, '', { error: 'stale', draft: structuredClone(server) });
      const { base_rev: _, keep_other: _k, ...f } = p;
      server = { ...server, ...(structuredClone(f) as Partial<Draft>), rev: server.rev + 1 };
      if (dropAnswer) {
        dropAnswer = false;
        throw new NetworkError();
      }
      return { draft: structuredClone(server) };
    },
    notebook: async (): Promise<Notebook> => {
      if (!online) throw new NetworkError();
      return {
        drafts: [
          {
            ...server,
            preview: [],
            strip: '',
            bars: 0,
            lines: 0,
            clips: 0,
            shared: false,
            mine: true,
          } as never,
        ],
        shared: [],
        ideas: [],
        usage: { bytes: 0, quota: 1, count: 0 },
      };
    },
  };
  return {
    api,
    saves,
    get server() {
      return server;
    },
    set online(v: boolean) {
      online = v;
    },
    /** The next save arrives, but its answer doesn't. */
    dropAnswer() {
      dropAnswer = true;
    },
  };
}

const base = (d: Draft) => ({ rev: d.rev, fields: fieldsOf(d) });

describe('drafts offline', () => {
  it('keeps edits made offline and sends them when back', async () => {
    const kv = memoryKV();
    const s = fakeServer();
    const store = new DraftStore(async () => kv, s.api);
    let got: Draft | null = null;
    await store.load(7, () => {}, (d) => (got = d));
    expect(got!.rev).toBe(3);

    s.online = false;
    const out = await store.send(7, { ...fieldsOf(got!), title: 'On a plane' }, base(got!));
    expect(out.state).toBe('offline');
    expect(await store.pendingCount()).toBe(1);
    // Reopened offline: the edit is there.
    const seen: string[] = [];
    await store.load(7, (l) => seen.push(`local:${l.draft.title}:${l.pending}`), (d) => seen.push(d.title));
    expect(seen).toEqual(['local:On a plane:true']);
    // The notebook shows it too.
    s.online = true;
    await store.notebook(() => {});
    s.online = false;
    let title = '';
    await store.notebook((nb) => (title = nb.drafts[0].title));
    expect(title).toBe('On a plane');

    s.online = true;
    expect(await store.flush()).toBe(1);
    expect(s.server.title).toBe('On a plane');
    expect(s.saves.at(-1)!.base_rev).toBe(3);
    expect(await store.pendingCount()).toBe(0);
    expect(((await kv.get('d:7')) as LocalDraft).base).toBe(4);
  });

  it('merges edits made offline with what others did meanwhile', async () => {
    const kv = memoryKV();
    const s = fakeServer();
    const store = new DraftStore(async () => kv, s.api);
    const old = structuredClone(s.server);
    await store.load(7, () => {}, () => {});
    s.online = false;
    await store.send(7, { ...fieldsOf(old), key: 'A' }, base(old));
    s.online = true;
    await s.api.saveDraft(7, { base_rev: 3, title: 'Elsewhere' });
    expect(await store.flush()).toBe(1);
    expect(s.server.key).toBe('A');
    expect(s.server.title).toBe('Elsewhere');
    expect(s.saves.at(-1)!.keep_other).toBeUndefined();
    expect(((await kv.get('d:7')) as LocalDraft).clashes).toBeUndefined();
  });

  it('keeps mine, tells, and has the server keep theirs when both changed the same thing', async () => {
    const kv = memoryKV();
    const s = fakeServer();
    const store = new DraftStore(async () => kv, s.api);
    const old = structuredClone(s.server);
    s.online = false;
    await store.send(7, { ...fieldsOf(old), title: 'Mine' }, base(old));
    s.online = true;
    await s.api.saveDraft(7, { base_rev: 3, title: 'Theirs' });
    await store.flush();
    expect(s.server.title).toBe('Mine');
    expect(s.saves.at(-1)!.keep_other).toBe(true);
    const l = (await kv.get('d:7')) as LocalDraft;
    expect(l.pending).toBe(false);
    expect(l.clashes).toMatchObject([{ what: 'the title', mine: 'Mine', theirs: 'Theirs' }]);
    // Still there when it's opened, until it's been seen.
    await store.load(7, () => {}, () => {});
    expect(((await kv.get('d:7')) as LocalDraft).clashes).toHaveLength(1);
    await store.seenClashes(7);
    expect(((await kv.get('d:7')) as LocalDraft).clashes).toBeUndefined();
  });

  it('knows its own save again when the answer was lost', async () => {
    const kv = memoryKV();
    const s = fakeServer();
    const store = new DraftStore(async () => kv, s.api);
    const old = structuredClone(s.server);
    s.dropAnswer();
    expect((await store.send(7, { ...fieldsOf(old), title: 'One' }, base(old))).state).toBe('offline');
    // Written on since: the same thing again.
    s.online = false;
    await store.send(7, { ...fieldsOf(old), title: 'One two' }, base(old));
    s.online = true;
    await store.flush();
    expect(s.server.title).toBe('One two');
    expect(((await kv.get('d:7')) as LocalDraft).clashes).toBeUndefined();
  });

  it('puts aside edits the server refuses, and leaves alone what an editor has open', async () => {
    const kv = memoryKV();
    const s = fakeServer();
    const old = structuredClone(s.server);
    let refuse = false;
    const store = new DraftStore(async () => kv, {
      ...s.api,
      saveDraft: async (id, p) => {
        if (refuse) throw new ApiError('no', 404);
        return s.api.saveDraft(id, p);
      },
    });
    s.online = false;
    await store.send(7, { ...fieldsOf(old), title: 'Mine' }, base(old));
    s.online = true;
    store.open.add(7);
    expect(await store.flush()).toBe(0);
    expect(await store.pendingCount()).toBe(1);
    store.open.delete(7);
    refuse = true;
    expect(await store.flush()).toBe(0);
    expect(await store.pendingCount()).toBe(0);
    expect((await store.local(7))!.refused).toBe(true);
    expect((await store.local(7))!.draft.title).toBe('Mine');
  });
});
