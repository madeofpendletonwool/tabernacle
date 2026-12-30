import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type DraftInput, NetworkError } from '../api';
import { memoryKV } from '../offline/kv';
import type { Draft, Section } from './types';

// One server; each doc has a store of its own (another device).
const h = vi.hoisted(() => ({ server: null as unknown as Draft, online: true, dropped: false, store: null as unknown as import('./store').DraftStore }));
vi.mock('./drafts.svelte', () => ({
  get drafts() {
    return h.store;
  },
  draftSync: { pending: 0 },
}));
const { DraftDoc } = await import('./editor.svelte');
const { DraftStore, fieldsOf } = await import('./store');

const sec = (id: string, words: string[]): Section => ({ id, name: '', kind: 'verse', chords: [['G', '', '', ''], ['C', '', '', '']], lyrics: words.map((text) => ({ text, chords: [] })), repeat: 1 });
const api = {
  getDraft: async () => {
    if (!h.online) throw new NetworkError();
    return structuredClone(h.server);
  },
  saveDraft: async (_: number, p: DraftInput) => {
    if (!h.online) throw new NetworkError();
    if (h.server.access !== 'owner') throw new ApiError('no', h.server.access === 'view' ? 403 : 404);
    if (p.base_rev !== h.server.rev) throw new ApiError('stale', 409, '', { draft: structuredClone(h.server) });
    const { base_rev: _b, keep_other: _k, ...f } = structuredClone(p);
    // (As the server tidies.)
    h.server = { ...h.server, ...(f as Partial<Draft>), title: f.title!.trim(), rev: h.server.rev + 1 };
    return { draft: structuredClone(h.server) };
  },
  notebook: async () => ({}) as never,
};
/** Someone else saves. */
function other(change: (d: Draft) => void) {
  const d = structuredClone(h.server);
  change(d);
  h.server = { ...d, rev: d.rev + 1, updated_by: { id: 2, username: 'sam', display_name: 'Sam' } };
  return structuredClone(h.server);
}
const words = (d: { structure: Draft['structure'] }, i = 0) => d.structure.sections[i].lyrics.map((l) => l.text);

beforeEach(() => {
  h.online = true;
  h.server = {
    id: 7, title: 'Song', artist: '', key: 'G', capo: 0, bpm: 100, time_signature: '4/4', feel: 'straight', stage: '', draft: true,
    structure: { v: 2, sections: [sec('aaaaaa', ['one', 'two', 'three']), sec('bbbbbb', ['four', 'five'])] },
    rev: 3, created_at: '', updated_at: '', updated_by: null, access: 'owner', owner: { id: 1, username: 'a', display_name: 'a' }, share_count: 1, clips: [],
  };
  const kv = memoryKV();
  h.store = new DraftStore(async () => kv, api);
});

describe('others saving while a draft is open', () => {
  it('takes in their change with mine not saved yet, and sends both', async () => {
    const doc = new DraftDoc(structuredClone(h.server));
    doc.editSection('aaaaaa', (s) => (s.lyrics[1].text = 'two, mine'));
    other((d) => (d.structure.sections[1].lyrics[0].text = 'four, theirs'));
    await doc.flush();
    expect(doc.save).toBe('saved');
    expect(doc.clashes).toEqual([]);
    for (const d of [h.server, doc.fields]) {
      expect(words(d)).toEqual(['one', 'two, mine', 'three']);
      expect(words(d, 1)).toEqual(['four, theirs', 'five']);
    }
    doc.dispose();
  });

  it('undoes my step and not their change', async () => {
    const doc = new DraftDoc(structuredClone(h.server));
    doc.editSection('aaaaaa', (s) => (s.lyrics[0].text = 'ONE'));
    await doc.flush();
    doc.takeIn(other((d) => d.structure.sections[0].lyrics.push({ text: 'theirs', chords: [] })));
    expect(words(doc.fields)).toEqual(['ONE', 'two', 'three', 'theirs']);
    expect(doc.save).toBe('saved');
    doc.undo();
    expect(words(doc.fields)).toEqual(['one', 'two', 'three', 'theirs']);
    doc.redo();
    expect(words(doc.fields)).toEqual(['ONE', 'two', 'three', 'theirs']);
    doc.dispose();
  });

  it('typing on after their change makes a step of its own', () => {
    const doc = new DraftDoc(structuredClone(h.server));
    doc.editSection('aaaaaa', (s) => (s.lyrics[0].text = 'o'), 'l0');
    doc.takeIn(other((d) => (d.key = 'A')));
    doc.editSection('aaaaaa', (s) => (s.lyrics[0].text = 'oh'), 'l0');
    doc.undo();
    doc.undo();
    expect(words(doc.fields)[0]).toBe('one');
    expect(doc.fields.key).toBe('A');
    doc.dispose();
  });

  it('waits while busy, and neither side loses anything', async () => {
    const doc = new DraftDoc(structuredClone(h.server));
    let busy = true;
    doc.busy = () => busy;
    doc.edit((f) => (f.key = 'E'));
    doc.takeIn(other((d) => (d.bpm = 140)));
    await doc.flush();
    expect(doc.fields.bpm).toBe(100);
    expect(doc.save).toBe('dirty');
    expect(h.server.key).toBe('G');
    busy = false;
    doc.settle();
    expect(doc.fields.bpm).toBe(140);
    await doc.flush();
    expect([h.server.key, h.server.bpm]).toEqual(['E', 140]);
    doc.dispose();
  });

  it('tells when both changed one line, and can put theirs in', async () => {
    const doc = new DraftDoc(structuredClone(h.server));
    doc.editSection('aaaaaa', (s) => (s.lyrics[0].text = 'one of mine'));
    other((d) => (d.structure.sections[0].lyrics[0].text = 'one of theirs'));
    await doc.flush();
    expect(words(h.server)[0]).toBe('one of mine');
    expect(doc.clashes).toMatchObject([{ mine: 'one of mine', theirs: 'one of theirs', by: { username: 'sam' } }]);
    expect(doc.useTheirs(doc.clashes[0])).toBe(true);
    expect(words(doc.fields)[0]).toBe('one of theirs');
    expect(doc.clashes).toEqual([]);
    doc.undo();
    expect(words(doc.fields)[0]).toBe('one of mine');
    doc.dispose();
  });

  it("doesn't take the server's tidying for a change, nor save for ever", async () => {
    const doc = new DraftDoc(structuredClone(h.server));
    doc.edit((f) => (f.title = 'Song '));
    await doc.flush();
    const { rev } = h.server;
    expect(doc.save).toBe('saved');
    doc.takeIn(other((d) => (d.key = 'D')));
    expect(doc.fields.title).toBe('Song ');
    expect(doc.save).toBe('saved');
    expect(h.server.rev).toBe(rev + 1);
    doc.dispose();
  });

  it('puts unsent edits aside when access goes', async () => {
    const doc = new DraftDoc(structuredClone(h.server));
    doc.edit((f) => (f.title = 'Mine'));
    h.server.access = 'view';
    await doc.flush();
    expect(doc.readOnly).toBe(true);
    expect(doc.orphan?.title).toBe('Mine');
    expect(doc.fields.title).toBe('Song');
    doc.edit((f) => (f.title = 'No'));
    expect(doc.fields.title).toBe('Song');
    doc.dispose();
  });

  it('two people writing at random both see everything', async () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 40; round++) {
      h.server = { ...h.server, structure: { v: 2, sections: [sec('aaaaaa', ['one', 'two', 'three']), sec('bbbbbb', ['four', 'five'])] } };
      const stores = [0, 1].map(() => {
        const kv = memoryKV();
        return new DraftStore(async () => kv, api);
      });
      const docs = stores.map((s) => {
        h.store = s;
        return new DraftDoc(structuredClone(h.server));
      });
      const wrote: string[] = [];
      for (let k = 0; k < 12; k++) {
        const w = rnd(2);
        h.store = stores[w];
        if (rnd(3)) {
          const t = `line ${round}.${k} by ${w} ${rnd(1e6)}`;
          wrote.push(t);
          const at = rnd(100);
          docs[w].editSection(rnd(2) ? 'aaaaaa' : 'bbbbbb', (s) => s.lyrics.splice(at % (s.lyrics.length + 1), 0, { text: t, chords: [] }));
        } else if (rnd(2)) await docs[w].flush();
        else docs[w].takeIn(await api.getDraft());
      }
      for (const w of [0, 1, 0]) {
        h.store = stores[w];
        docs[w].takeIn(await api.getDraft());
        await docs[w].flush();
      }
      const all = fieldsOf(h.server).structure.sections.flatMap((s) => s.lyrics.map((l) => l.text));
      expect(all.slice().sort()).toEqual([...wrote, 'one', 'two', 'three', 'four', 'five'].sort());
      for (const d of docs) d.dispose();
    }
  });
});
