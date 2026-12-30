// One draft open in the editor: its fields, undo/redo (typing coalesced),
// and autosave: debounced, sent with the revision it was based on, kept on
// the device when offline (drafts.svelte.ts). Others' changes come in through
// takeIn(): merged into what's here (merge.ts), without an undo step and
// without undo ever taking them out again.

import { ApiError, type Person } from '../api';
import { drafts, draftSync } from './drafts.svelte';
import { type Clash, mergeFields, mergeUnknown, same, takeTheirs } from './merge';
import { fieldsOf, isRefusal, type LocalDraft, TRIES } from './store';
import type { Draft, DraftFields, Section } from './types';
import { newSectionId } from './types';

const SAVE_DELAY = 1200;
const HISTORY = 200;
const COALESCE_MS = 900;
const MAX_CLASHES = 30;

export type SaveState = 'saved' | 'dirty' | 'saving' | 'offline' | 'error';

/** One step to undo: the draft (JSON) before and after it. */
interface Step {
  before: string;
  after: string;
}

/** Where a merge had to choose: mine is in the song, theirs can be put in instead. */
export type ToldClash = Clash & { by: Person | null };

export class DraftDoc {
  id: number;
  fields = $state<DraftFields>(null as unknown as DraftFields);
  meta = $state<Draft>(null as unknown as Draft);
  save = $state<SaveState>('saved');
  error = $state('');
  /** Changes of others that lost out to mine in a merge (they're in the history too). */
  clashes = $state.raw<ToldClash[]>([]);
  savedAt = $state(0);
  /** Not theirs to see any more, or not to change: the edits here that couldn't be sent. */
  gone = $state(false);
  orphan = $state.raw<DraftFields | null>(null);
  /** Counts others' changes coming in (what shows lines finds them again then). */
  incoming = $state(0);
  canUndo = $state(false);
  canRedo = $state(false);
  /** The song's length in seconds, worked out by the editor (its tempo map), sent with each save. */
  duration: ((f: DraftFields) => number) | null = null;
  /** Someone's in the middle of something that others' changes would upset (recording, dragging, typing a chord): they wait. */
  busy: () => boolean = () => false;
  /** Called around others' changes going in; what it returns runs after. */
  around: (next: DraftFields) => () => void = () => () => {};

  private past: Step[] = [];
  private future: Step[] = [];
  private lastGroup = '';
  private lastAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<void> | null = null;
  /** The last version of the server's that's merged in here: its revision, as it has it, and as it's written here (before the server tidied it). */
  private base: { rev: number; server?: DraftFields; here?: DraftFields };
  /** Sends that got no answer: they may have arrived. */
  private lost: DraftFields[] = [];
  /** The server's newer version, waiting until we're not busy. */
  private held: Draft | null = null;
  /** The next save writes over something of someone's: the server keeps that. */
  private chose = false;
  private disposed = false;

  constructor(d: Draft, local?: LocalDraft) {
    this.id = d.id;
    this.meta = d;
    this.fields = fieldsOf(d);
    const was = local ? local.baseFields : fieldsOf(d);
    this.base = { rev: local?.base ?? d.rev, server: was, here: was };
    this.clashes = (local?.clashes ?? []).map((c) => ({ ...c, by: null }));
    this.lost = local?.lost ?? [];
    this.chose = !!local?.pending && this.clashes.length > 0;
    drafts.open.add(d.id);
    if (local?.pending) {
      this.save = 'offline';
      this.schedule(0);
    }
  }

  get readOnly() {
    return this.gone || (this.meta.access !== 'owner' && this.meta.access !== 'edit');
  }
  /** May comment and record parts. */
  get canSuggest() {
    return !this.gone && this.meta.access !== 'view';
  }
  get rev() {
    return this.base.rev;
  }
  get waiting() {
    return !!this.held;
  }

  private now = () => $state.snapshot(this.fields) as DraftFields;

  /**
   * The server's version, when it's newer: what others changed goes in,
   * what's been written here since stays. While busy() it waits (settle()).
   */
  takeIn(d: Draft) {
    if (d.id !== this.id) return;
    // A save's on its way (this may be what it made): its answer first.
    if (this.save === 'saving') this.wait(d);
    else this.merge(d);
  }

  private wait(d: Draft) {
    if (!this.held || d.rev >= this.held.rev) this.held = d;
  }

  private merge(d: Draft) {
    if (d.rev < this.base.rev) return;
    if (d.rev === this.base.rev) {
      this.setMeta(d);
      return;
    }
    if (this.busy()) {
      this.wait(d);
      return;
    }
    this.held = null;
    const mine = this.now();
    const theirs = fieldsOf(d);
    const { server, here } = this.base;
    const trim = (x: DraftFields) => ({ ...x, title: x.title.trim(), artist: x.artist.trim() });
    const sent = this.lost.find((x) => same(trim(x), theirs));
    // What the server tidied isn't someone's change.
    const next = sent ?? (server && here && !same(server, here) ? mergeFields(server, theirs, here).fields : theirs);
    const known = sent ?? here;
    const m = known ? mergeFields(known, mine, next) : mergeUnknown(mine, next);
    this.base = { rev: d.rev, server: theirs, here: next };
    this.lost = [];
    if (m.clashes.length) {
      this.chose = true;
      this.clashes = [...this.clashes, ...m.clashes.map((c) => ({ ...c, by: d.updated_by }))].slice(-MAX_CLASHES);
    }
    if (this.setMeta(d)) return;
    if (!same(m.fields, mine)) {
      const after = this.around(m.fields);
      this.fields = JSON.parse(JSON.stringify(m.fields));
      this.lastGroup = '';
      this.incoming++;
      after();
    }
    if (this.readOnly) return;
    if (same(m.fields, next)) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.save = 'saved';
      void drafts.keep(d);
    } else this.schedule();
  }

  /** Not busy any more: what waited goes in. */
  settle() {
    const d = this.held;
    if (d && this.save !== 'saving' && !this.busy()) {
      this.held = null;
      this.merge(d);
    }
  }

  /** True when they may only look (or suggest) from now on: what wasn't sent is put aside. */
  private setMeta(d: Draft): boolean {
    const could = !this.readOnly;
    this.meta = d;
    if (!could || !this.readOnly) return false;
    this.setAside();
    return true;
  }

  /** Edits the server won't take any more; the song shows as others have it. */
  private setAside() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.save !== 'saved') this.orphan = this.now();
    this.save = 'saved';
    this.past = [];
    this.future = [];
    this.canUndo = this.canRedo = false;
    void drafts.refused(this.id);
    if (!this.gone) this.fields = fieldsOf(this.meta);
  }

  /** Deleted, or not shared with this person any more. */
  lock() {
    if (this.gone) return;
    this.gone = true;
    this.setAside();
  }

  /**
   * Changes the draft. `group` merges quick successive edits of the same
   * thing (typing in one line) into one undo step.
   */
  edit(change: (f: DraftFields) => void, group = '') {
    if (this.readOnly) return;
    const now = Date.now();
    const before = JSON.stringify(this.fields);
    const next = JSON.parse(before) as DraftFields;
    change(next);
    const after = JSON.stringify(next);
    const last = this.past[this.past.length - 1];
    if (last && group && group === this.lastGroup && now - this.lastAt <= COALESCE_MS) last.after = after;
    else {
      this.past.push({ before, after });
      if (this.past.length > HISTORY) this.past.shift();
    }
    this.lastGroup = group;
    this.lastAt = now;
    this.future = [];
    this.fields = next;
    this.canUndo = this.past.length > 0;
    this.canRedo = false;
    this.schedule();
  }

  section(id: string): Section | undefined {
    return this.fields.structure.sections.find((s) => s.id === id);
  }

  /** Changes one section. */
  editSection(id: string, change: (s: Section) => void, group = '') {
    this.edit((f) => {
      const s = f.structure.sections.find((x) => x.id === id);
      if (s) change(s);
    }, group);
  }

  newId() {
    return newSectionId(this.fields.structure.sections.map((s) => s.id));
  }

  /** From one side of a step to the other; what others did meanwhile stays. */
  private step(from: string, to: string) {
    const cur = JSON.stringify(this.fields);
    this.fields = cur === from ? JSON.parse(to) : JSON.parse(JSON.stringify(mergeFields(JSON.parse(from), JSON.parse(cur), JSON.parse(to)).fields));
    this.lastGroup = '';
    this.canUndo = this.past.length > 0;
    this.canRedo = this.future.length > 0;
    this.schedule();
  }

  undo() {
    const s = this.readOnly ? undefined : this.past.pop();
    if (!s) return;
    this.future.push(s);
    this.step(s.after, s.before);
  }

  redo() {
    const s = this.readOnly ? undefined : this.future.pop();
    if (!s) return;
    this.past.push(s);
    this.step(s.before, s.after);
  }

  /** Someone else's version of one thing, instead of mine (undo brings mine back). */
  useTheirs(c: ToldClash): boolean {
    let ok = false;
    this.edit((f) => (ok = takeTheirs(f, c)));
    this.dismiss(c);
    return ok;
  }

  dismiss(c?: ToldClash) {
    this.clashes = c ? this.clashes.filter((x) => x !== c) : [];
    if (!this.clashes.length) void drafts.seenClashes(this.id);
  }

  /** A version from the history is the song now (the server put it back): one undo step, like an edit. */
  restored(d: Draft) {
    const before = JSON.stringify(this.fields);
    this.meta = d;
    const f = fieldsOf(d);
    this.fields = f;
    this.base = { rev: d.rev, server: fieldsOf(d), here: fieldsOf(d) };
    this.past.push({ before, after: JSON.stringify(f) });
    this.future = [];
    this.lastGroup = '';
    this.canUndo = true;
    this.canRedo = false;
    this.save = 'saved';
    this.incoming++;
    void drafts.keep(d);
  }

  private schedule(delay = SAVE_DELAY) {
    if (this.save !== 'offline') this.save = 'dirty';
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), delay);
  }

  /** Saves now (leaving the page, or a timer ran out). */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.inflight) {
      await this.inflight;
      if (this.save === 'dirty') return this.flush();
      return;
    }
    if (this.save === 'saved' || this.readOnly) return;
    this.inflight = this.send().catch((e) => {
      if (isRefusal(e)) {
        this.save = 'dirty';
        if ((e as ApiError).status === 404) this.lock();
        else this.setMeta({ ...this.meta, access: 'view' });
        return;
      }
      this.save = 'error';
      this.error = (e as Error).message;
    });
    await this.inflight;
    this.inflight = null;
    this.settle();
    if ((this.save as SaveState) === 'dirty' && !this.held) this.schedule();
  }

  private async send() {
    for (let n = 0; n < TRIES; n++) {
      // Waiting to take in someone's changes: a save now would only be turned away.
      this.save = 'dirty';
      this.settle();
      if (this.held) {
        this.timer = setTimeout(() => this.flush(), SAVE_DELAY);
        return;
      }
      if (this.readOnly || (n > 0 && same(this.now(), this.base.here))) {
        this.save = 'saved';
        this.savedAt = Date.now();
        return;
      }
      const fields = this.now();
      this.save = 'saving';
      let extra: { duration_sec?: number } = {};
      try {
        if (this.duration) extra = { duration_sec: Math.max(0, Math.min(7200, Math.round(this.duration(fields)))) };
      } catch {
        // No length this time.
      }
      const out = await drafts.send(this.id, fields, { rev: this.base.rev, fields: this.base.here }, { extra, clashes: this.chose ? this.clashes.map(({ by: _, ...c }) => c) : [] });
      if (out.state === 'offline') {
        this.lost = [...this.lost, fields].slice(-3);
        this.save = 'offline';
        draftSync.pending = await drafts.pendingCount();
        // Try again in a while (and whenever it's edited, or the connection's back).
        if (!this.disposed) this.timer = setTimeout(() => this.flush(), 15_000);
        return;
      }
      if (out.state === 'stale') {
        this.wait(out.draft);
        continue;
      }
      this.base = { rev: out.draft.rev, server: fieldsOf(out.draft), here: fields };
      this.meta = { ...out.draft };
      this.lost = [];
      this.chose = false;
      this.savedAt = Date.now();
      this.error = '';
      // Edited again while saving: another save follows.
      this.save = same(fields, this.now()) ? 'saved' : 'dirty';
      return;
    }
    this.save = 'dirty'; // others keep saving: again in a moment
  }

  dispose() {
    this.disposed = true;
    this.busy = () => false;
    this.around = () => () => {};
    if (this.timer) clearTimeout(this.timer);
    drafts.open.delete(this.id);
  }
}
