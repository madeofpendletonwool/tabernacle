<script lang="ts">
  // Threads, in the order they come in the song (the whole song's first),
  // each with the way to its bars; and a box to write in, about a place.
  import { onMount, tick } from 'svelte';
  import Icon from '../../Icon.svelte';
  import { ago } from '../../../lib/backups';
  import { personName } from '../../../lib/api';
  import type { JamBar } from '../../../lib/write/jam/plan';
  import { pinAt, spotOf, timesThrough, whereLabel } from '../../../lib/write/pins';
  import { kindOf, trackName } from '../../../lib/write/studio/place';
  import type { Thread, Together } from '../../../lib/write/together.svelte';
  import type { DraftComment, Pin, TrackKind } from '../../../lib/write/types';

  let { tg, tl, online, onjump, onrecord }: { tg: Together; tl: JamBar[]; online: boolean; onjump: (from: number, play: boolean) => void; onrecord: (kind: TrackKind, ask?: DraftComment) => void } = $props();

  let st = $derived(tg.doc.fields.structure);
  let done = $state(false);
  let text = $state('');
  let placing = $state(false);
  let replies = $state<Record<number, string>>({});
  let editing = $state<{ id: number; body: string } | null>(null);
  let box = $state<HTMLTextAreaElement | null>(null);

  const at = (t: Thread) => (t.pin ? (spotOf(t.pin, tl)?.from ?? 1e9) : -1);
  let list = $derived([...(done ? tg.threads.filter((t) => t.resolved_at) : tg.open)].sort((a, b) => at(a) - at(b) || a.id - b.id));
  let resolved = $derived(tg.threads.filter((t) => t.resolved_at).length);

  // Asked to write about a place: the box, ready.
  $effect(() => {
    if (tg.compose) void tick().then(() => box?.focus({ preventScroll: true }));
  });
  $effect(() => {
    const id = tg.thread;
    if (id === null) return;
    const t = tg.threads.find((x) => x.id === id);
    if (t) done = !!t.resolved_at;
    void tick().then(() => document.getElementById(`thread-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  });
  onMount(() => () => (tg.compose = 0));

  async function post() {
    if (!text.trim()) return;
    if (await tg.comment({ body: text, ...(tg.pin ? { pin: tg.pin } : {}) })) {
      text = '';
      tg.pin = null;
      placing = false;
    }
  }
  async function reply(t: Thread) {
    const body = replies[t.id] ?? '';
    if (body.trim() && (await tg.comment({ parent: t.id, body }))) replies[t.id] = '';
  }
  async function saveEdit() {
    const e = editing;
    const c = e && tg.data?.comments.find((x) => x.id === e.id);
    if (c && e.body.trim() && (await tg.editComment(c, e.body))) editing = null;
  }
  const send = (e: KeyboardEvent, f: () => void) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      f();
    }
  };

  function go(t: Thread, play: boolean) {
    tg.thread = t.id;
    const s = spotOf(t.pin, tl);
    if (s) onjump(s.from, play);
  }

  // ---- the place being written about ----
  let times = $derived(timesThrough(st).filter((x) => tl.some((b) => b.instId === x.item.id)));
  let spot = $derived(tg.pin ? spotOf(tg.pin, tl) : null);
  let bars = $derived(spot ? tl.filter((b) => b.instId === spot.instId) : []);
  let source = $derived.by(() => {
    const s = st.sections.find((x) => x.id === spot?.sectionId);
    return s?.of ? (st.sections.find((x) => x.id === s.of) ?? s) : s;
  });
  function setTime(id: string) {
    const first = tl.find((b) => b.instId === id);
    const last = tl.filter((b) => b.instId === id).at(-1);
    tg.pin = first && last ? pinAt(st, tl, first.i, last.i + 1) : null;
  }
  function setPin(change: Partial<Pin>) {
    if (!tg.pin || !bars.length) return;
    const p = { ...tg.pin, ...change };
    tg.pin = pinAt(st, tl, bars[0].i + p.bar, bars[0].i + Math.max(p.bar, p.to) + 1, { ...(p.track ? { track: p.track } : {}), ...(p.line !== undefined ? { line: p.line, text: p.text } : {}) });
  }
</script>

{#snippet who(c: DraftComment)}
  <b>{c.by ? personName(c.by) : 'Someone who’s left'}</b>
  <span class="when" title={new Date(c.created_at).toLocaleString()}>{ago(c.created_at)}{c.edited_at && !c.deleted ? ' · edited' : ''}</span>
  {#if tg.isNew(c)}<span class="new">new</span>{/if}
{/snippet}

{#snippet words(c: DraftComment)}
  {#if editing?.id === c.id}
    <textarea rows="2" maxlength="2000" bind:value={editing.body} aria-label="Edit your comment" onkeydown={(e) => send(e, saveEdit)}></textarea>
    <div class="acts">
      <button class="btn primary sm" disabled={!editing.body.trim() || tg.busy} onclick={saveEdit}>Save</button>
      <button class="btn ghost sm" onclick={() => (editing = null)}>Cancel</button>
    </div>
  {:else}
    <p class="body" class:gone={c.deleted}>{c.deleted ? 'Deleted' : c.body}</p>
  {/if}
{/snippet}

{#snippet own(c: DraftComment)}
  {#if online && editing?.id !== c.id}
    {#if c.can_edit}<button class="lnk" onclick={() => (editing = { id: c.id, body: c.body })}>Edit</button>{/if}
    {#if c.can_delete}<button class="lnk" onclick={() => confirm('Delete this comment?') && tg.deleteComment(c)}>Delete</button>{/if}
  {/if}
{/snippet}

<div class="threads">
  {#if resolved}
    <button class="lnk switch" onclick={() => (done = !done)}>{done ? 'Back to open comments' : `${resolved} sorted out`}</button>
  {/if}
  {#each list as t (t.id)}
    {@const s = t.pin ? spotOf(t.pin, tl) : null}
    <article id="thread-{t.id}" class:picked={tg.thread === t.id} class:fresh={tg.isNew(t) || t.replies.some(tg.isNew)}>
      {#if t.pin}
        {#if s}
          <button class="place" title="Play from there" onclick={() => go(t, true)}><Icon name="play" size={11} /> {whereLabel(t.pin, st, tl)}</button>
        {:else}
          <span class="place gone" title="That part of the song isn’t there any more">{whereLabel(t.pin, st, tl)} · not in the song now</span>
        {/if}
      {:else}
        <span class="place all">The whole song</span>
      {/if}
      {#if t.ask}
        <span class="ask"><Icon name={kindOf(t.ask).icon} size={12} /> Wants a part: {kindOf(t.ask).label.toLowerCase()}{t.for ? ` · for ${personName(t.for)}` : ''}</span>
      {/if}
      <div class="who">{@render who(t)}</div>
      {@render words(t)}
      {#each t.replies as r (r.id)}
        <div class="reply">
          <div class="who">{@render who(r)}</div>
          {@render words(r)}
          <div class="acts">{@render own(r)}</div>
        </div>
      {/each}
      {#if tg.canSuggest}
        <div class="acts">
          {#if t.ask && !t.resolved_at && !tg.canEdit}<button class="btn primary sm" onclick={() => onrecord(t.ask!, t)}><Icon name="mic" size={13} /> Record it</button>{/if}
          {#if replies[t.id] === undefined}<button class="lnk" disabled={!online} onclick={() => (replies[t.id] = '')}>Reply</button>{/if}
          <button class="lnk" disabled={!online || tg.busy} onclick={() => tg.resolve(t, !t.resolved_at)}>{t.resolved_at ? 'Open again' : 'Sorted'}</button>
          {@render own(t)}
        </div>
        {#if replies[t.id] !== undefined}
          <!-- svelte-ignore a11y_autofocus -->
          <textarea rows="2" maxlength="2000" autofocus placeholder="Reply…" bind:value={replies[t.id]} aria-label="Reply" onkeydown={(e) => send(e, () => reply(t))}></textarea>
          <div class="acts">
            <button class="btn primary sm" disabled={!replies[t.id].trim() || tg.busy || !online} onclick={() => reply(t)}>Reply</button>
            <button class="btn ghost sm" onclick={() => delete replies[t.id]}>Cancel</button>
          </div>
        {/if}
      {/if}
      {#if t.resolved_at && t.resolved_by}<p class="muted small">Sorted by {personName(t.resolved_by)} {ago(t.resolved_at)}</p>{/if}
    </article>
  {:else}
    <p class="nothing">{done ? 'Nothing sorted out yet.' : tg.canSuggest ? 'No comments yet. Say something about the whole song, or pick a place in it.' : 'No comments yet.'}</p>
  {/each}
</div>

{#if tg.canSuggest}
  <div class="write">
    <button class="about" aria-expanded={placing} onclick={() => (placing = !placing)}>
      <Icon name="pin" size={12} /> <span>{tg.pin ? whereLabel(tg.pin, st, tl) : 'The whole song'}</span> <Icon name={placing ? 'chevron-down' : 'chevron-up'} size={12} />
    </button>
    {#if placing}
      <div class="pick">
        <select aria-label="Where in the song" value={spot?.instId ?? ''} onchange={(e) => setTime(e.currentTarget.value)}>
          <option value="">The whole song</option>
          {#each times as t (t.item.id)}<option value={t.item.id}>{t.name}</option>{/each}
        </select>
        {#if tg.pin && bars.length > 1}
          <label>bars
            <select aria-label="From bar" value={tg.pin.bar} onchange={(e) => setPin({ bar: +e.currentTarget.value, line: undefined })}>{#each bars as b, i (b.i)}<option value={i}>{i + 1}</option>{/each}</select>
            to
            <select aria-label="To bar" value={tg.pin.to} onchange={(e) => setPin({ to: +e.currentTarget.value, line: undefined })}>{#each bars as b, i (b.i)}<option value={i} disabled={i < tg.pin.bar}>{i + 1}</option>{/each}</select>
          </label>
        {/if}
        {#if tg.pin && source?.lyrics.some((l) => l.text.trim())}
          <select
            aria-label="A line of the words"
            value={tg.pin.line ?? -1}
            onchange={(e) => {
              const i = +e.currentTarget.value;
              setPin(i < 0 ? { line: undefined } : { line: i, text: source!.lyrics[i].text, bar: 0, to: bars.length - 1 });
            }}
          >
            <option value={-1}>No line in particular</option>
            {#each source.lyrics as l, i (i)}{#if l.text.trim()}<option value={i}>“{l.text}”</option>{/if}{/each}
          </select>
        {/if}
        {#if tg.pin && st.tracks?.length}
          <select aria-label="A recorded track" value={tg.pin.track ?? ''} onchange={(e) => setPin({ track: e.currentTarget.value || undefined })}>
            <option value="">No track in particular</option>
            {#each st.tracks as t, i (t.id)}<option value={t.id}>{trackName(t, i)}</option>{/each}
          </select>
        {/if}
      </div>
    {/if}
    <div class="row">
      <textarea bind:this={box} rows="2" maxlength="2000" placeholder={tg.pin ? 'About this bit…' : 'About the song…'} bind:value={text} aria-label="New comment" onkeydown={(e) => send(e, post)}></textarea>
      <button class="btn primary" disabled={!text.trim() || !online || tg.busy} onclick={post}>Send</button>
    </div>
  </div>
{:else}
  <p class="nothing small">You can look and listen. Ask {personName(tg.doc.meta.owner)} if you’d like to comment or play on it.</p>
{/if}

<style>
  .threads {
    flex: 1;
    overflow-y: auto;
    padding: 2px 10px 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  article {
    padding: 10px 12px;
    border-radius: 14px;
    background: var(--surface-2);
    font-size: 14px;
  }
  article.fresh {
    background: color-mix(in srgb, var(--accent) 9%, var(--surface-2));
  }
  article.picked {
    box-shadow: 0 0 0 2px var(--accent-soft);
  }
  .place {
    border: 0;
    font: inherit;
    font-size: 12px;
    font-weight: 650;
    background: var(--accent-soft);
    color: var(--accent);
    border-radius: 999px;
    padding: 4px 10px;
    margin-bottom: 6px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    text-align: left;
  }
  button.place {
    cursor: pointer;
  }
  .place.gone,
  .place.all {
    background: transparent;
    color: var(--muted);
    padding-left: 0;
  }
  .ask {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 12.5px;
    font-weight: 600;
    margin-bottom: 4px;
  }
  .who {
    display: flex;
    align-items: baseline;
    gap: 7px;
    font-size: 13px;
  }
  .when,
  .muted {
    color: var(--muted);
    font-size: 12px;
  }
  .new {
    font-size: 11px;
    font-weight: 700;
    color: var(--accent);
  }
  .body {
    margin: 2px 0 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    line-height: 1.45;
  }
  .body.gone {
    color: var(--muted);
    font-style: italic;
  }
  .reply {
    margin: 8px 0 0 4px;
    padding-left: 11px;
    border-left: 2px solid var(--line);
  }
  .acts {
    display: flex;
    align-items: center;
    gap: 4px 12px;
    margin-top: 5px;
    flex-wrap: wrap;
  }
  .acts:empty {
    display: none;
  }
  .lnk {
    border: 0;
    background: none;
    padding: 4px 0;
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--muted);
    cursor: pointer;
  }
  .lnk:hover {
    color: var(--text);
  }
  .switch {
    align-self: flex-end;
    padding-right: 4px;
  }
  :global(.phone) .lnk {
    padding: 9px 2px;
  }
  .sm {
    height: 30px;
    font-size: 12.5px;
  }
  textarea {
    width: 100%;
    border: 0;
    border-radius: 11px;
    background: var(--surface);
    color: var(--text);
    font: inherit;
    font-size: 14px;
    padding: 8px 10px;
    resize: vertical;
    margin-top: 6px;
  }
  :global(.phone) textarea {
    font-size: 16px;
  }
  .write {
    padding: 8px 12px 12px;
  }
  .write textarea {
    background: var(--surface-2);
    margin: 0;
    resize: none;
  }
  .write .row {
    display: flex;
    gap: 8px;
    align-items: flex-end;
  }
  .about {
    border: 0;
    background: none;
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--muted);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 6px 2px;
  }
  .pick {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
    align-items: center;
    padding: 2px 0 8px;
    font-size: 13px;
    color: var(--muted);
  }
  select {
    border: 0;
    border-radius: 9px;
    background: var(--surface-2);
    height: 32px;
    padding: 0 8px;
    font-size: 13px;
    max-width: 100%;
  }
  .nothing {
    color: var(--muted);
    font-size: 13.5px;
    padding: 14px;
    margin: auto 0;
    text-align: center;
  }
  .small {
    font-size: 12.5px;
    margin: 4px 0 0;
  }
</style>
