// Everything around an open draft that isn't the song itself: comments,
// suggested parts, who else has it open, what's new. It asks the server
// every few seconds whether anything's moved (rarely when nobody shares the
// draft), fetches what has, and hands others' changes to the DraftDoc.

import { ApiError, isNetworkError, write } from '../api';
import { canReachServer } from '../offline/data.svelte';
import { collabApi } from './collab-api';
import type { DraftDoc } from './editor.svelte';
import { newTakeUid } from './studio/place';
import type { CommentInput, DraftCollab, DraftComment, DraftLive, DraftPart, Pin } from './types';

const WITH_OTHERS = 5_000;
const SHARED = 10_000;
const ALONE = 30_000;

export type Tab = 'comments' | 'parts' | 'history';

export interface Thread extends DraftComment {
  replies: DraftComment[];
}

export class Together {
  readonly doc!: DraftDoc;
  live = $state.raw<DraftLive | null>(null);
  data = $state.raw<DraftCollab | null>(null);
  error = $state('');
  busy = $state(false);
  /** The panel: which page is showing. */
  tab = $state<Tab | null>(null);
  /** The thread picked (from its marker), and the place a new comment's about. */
  thread = $state<number | null>(null);
  pin = $state.raw<Pin | null>(null);
  /** Counts "comment here" being asked for (the box takes the focus). */
  compose = $state(0);
  /** Where "new" starts on this visit, and what's been looked at since. */
  from = $state(Infinity);
  looked = $state(0);
  /** The summary at the top hasn't been put away. */
  summary = $state(true);

  private timer: ReturnType<typeof setTimeout> | null = null;
  private asking: Promise<void> | null = null;
  private stopped = false;
  private told = { n: -1, rev: -1 };

  constructor(doc: DraftDoc) {
    this.doc = doc;
    void this.poll();
  }

  get id() {
    return this.doc.id;
  }
  shared = $derived(!!this.live && (this.live.shared || this.live.access !== 'owner'));
  /** There's something to show, though it isn't shared now (it was). */
  active = $derived(this.shared || !!this.data?.comments.length || !!this.data?.parts.length);
  canSuggest = $derived(!!this.live && this.live.access !== 'view' && !this.doc.gone);
  canEdit = $derived(!!this.live && (this.live.access === 'owner' || this.live.access === 'edit') && !this.doc.gone);
  here = $derived(this.live?.here ?? []);
  threads = $derived.by((): Thread[] => {
    const all = this.data?.comments ?? [];
    return all.filter((c) => c.parent === null).map((c) => ({ ...c, replies: all.filter((x) => x.parent === c.id) }));
  });
  open = $derived(this.threads.filter((t) => !t.resolved_at));
  requests = $derived(this.open.filter((t) => t.ask));
  waitingParts = $derived((this.data?.parts ?? []).filter((p) => p.status === 'new'));

  /** Someone else's, since the last visit. */
  isNew = (c: DraftComment) => c.n > this.from && c.by?.id !== this.meId && !c.deleted;
  isNewPart = (p: DraftPart) => (p.mine ? p.decided_n > this.from : p.status === 'new' && p.n > this.from);
  private meId = 0;
  setMe(id: number) {
    this.meId = id;
  }
  /** Not looked at yet: a dot on the button. */
  unread = $derived.by(() => {
    const d = this.data;
    if (!d) return 0;
    const at = Math.max(this.from, this.looked);
    return (
      d.comments.filter((c) => c.n > at && c.by?.id !== this.meId && !c.deleted).length +
      d.parts.filter((p) => (p.mine ? p.decided_n > at && p.decided_by?.id !== this.meId : this.canEdit && p.status === 'new' && p.n > at)).length
    );
  });

  // ---- asking ----

  /** Asks now (coming back to the page, back online, after a change). */
  poke() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    return this.poll();
  }

  private poll(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return (this.asking ??= this.ask()
      .catch((e) => {
        if (e instanceof ApiError && e.status === 404) this.lost();
        else if (!isNetworkError(e)) console.warn(e);
      })
      .finally(() => {
        this.asking = null;
        if (this.stopped) return;
        const wait = !this.live ? SHARED : this.live.here.length ? WITH_OTHERS : this.shared ? SHARED : ALONE;
        this.timer = setTimeout(() => void this.poll(), wait);
      }));
  }

  private async ask() {
    if (document.visibilityState !== 'visible' || !canReachServer()) return;
    const l = await collabApi.live(this.id);
    if (this.stopped) return;
    const changed = !this.live || l.n !== this.live.n || l.access !== this.live.access || l.shared !== this.live.shared || l.here.map((p) => p.id).join() !== this.live.here.map((p) => p.id).join();
    if (changed) this.live = l;
    if (l.rev > this.doc.rev || l.access !== this.doc.meta.access) this.doc.takeIn(await write.getDraft(this.id));
    else this.doc.settle();
    if ((l.shared || l.access !== 'owner' || l.n > 0) && (!this.data || this.data.n !== l.n || this.data.access !== l.access)) this.take(await collabApi.all(this.id));
    await this.tell();
  }

  private take(d: DraftCollab) {
    if (this.stopped || (this.data && d.n < this.data.n)) return;
    if (this.from === Infinity) this.from = d.seen_n;
    // What was new stays listed for this visit.
    this.data = this.data ? { ...d, since: this.data.since, seen_at: this.data.seen_at } : d;
    this.live = { rev: d.rev, n: d.n, access: d.access, shared: d.shared, here: d.here };
    if (this.tab) this.looked = d.n;
    else if (!this.looked) this.looked = this.from;
  }

  /** Remembers, for next time, that this much has been seen. */
  private async tell() {
    const d = this.data;
    if (!d) return;
    // The summary lists what was there on opening; later things count once the panel's been open.
    const n = Math.max(this.told.n, this.tab ? d.n : 0);
    const first = this.told.n < 0;
    const next = { n: first ? d.n : n, rev: this.doc.rev };
    if (next.n === this.told.n && next.rev === this.told.rev) return;
    await collabApi.seen(this.id, next.n, next.rev);
    this.told = next;
  }

  private lost() {
    this.stopped = true;
    this.live = null;
    this.data = null;
    this.tab = null;
    this.doc.lock();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    collabApi.leave(this.id);
  }

  // ---- the panel ----

  show(tab: Tab) {
    this.tab = tab;
    if (this.data) this.looked = this.data.n;
    void this.poke();
  }
  showThread(id: number) {
    this.thread = id;
    this.show('comments');
  }
  /** Write a comment about this place (null: the whole song). */
  commentOn(pin: Pin | null) {
    this.pin = pin;
    this.thread = null;
    this.compose++;
    this.show('comments');
  }

  // ---- changes ----

  /** True when it went through. */
  private async run(f: () => Promise<DraftCollab>): Promise<boolean> {
    this.error = '';
    this.busy = true;
    try {
      this.take(await f());
      return true;
    } catch (e) {
      this.error = isNetworkError(e) ? 'That needs a connection. Try again when you’re online.' : (e as Error).message;
      return false;
    } finally {
      this.busy = false;
    }
  }

  private uid = newTakeUid();
  async comment(c: CommentInput) {
    // The same uid until it's through: sent twice, it's there once.
    const ok = await this.run(() => collabApi.comment(this.id, { ...c, uid: this.uid }));
    if (ok) this.uid = newTakeUid();
    return ok;
  }
  editComment = (c: DraftComment, body: string) => this.run(() => collabApi.patchComment(c.id, { body }));
  resolve = (c: DraftComment, on: boolean) => this.run(() => collabApi.patchComment(c.id, { resolved: on }));
  deleteComment = (c: DraftComment) => this.run(() => collabApi.deleteComment(c.id));
  answer = (p: DraftPart, status: 'new' | 'added' | 'declined', reply = '') => this.run(() => collabApi.answerPart(p.id, status, reply));
  withdraw = (p: DraftPart) => this.run(() => collabApi.withdrawPart(p.id));
  refresh = () => this.run(() => collabApi.all(this.id));
}
