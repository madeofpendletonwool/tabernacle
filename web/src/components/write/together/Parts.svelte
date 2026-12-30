<script lang="ts">
  // Parts people have recorded for the song: hear one with it, then put it on
  // a track or say no thanks. Whoever played it sees what became of it. And
  // asking for one.
  import Icon from '../../Icon.svelte';
  import { ago } from '../../../lib/backups';
  import { personName } from '../../../lib/api';
  import { fmtClock } from '../../../lib/write/capture.svelte';
  import { jam } from '../../../lib/write/jam/engine.svelte';
  import type { JamBar } from '../../../lib/write/jam/plan';
  import { pinAt, timesThrough, whereLabel } from '../../../lib/write/pins';
  import { kindOf, MAX_TRACKS, TRACK_KINDS, takesUsed, trackName } from '../../../lib/write/studio/place';
  import type { Studio } from '../../../lib/write/studio/studio.svelte';
  import type { Together } from '../../../lib/write/together.svelte';
  import type { DraftComment, DraftPart, TrackKind } from '../../../lib/write/types';

  let {
    tg,
    tl,
    studio,
    online,
    onrecord,
    onstudio,
    onplay,
    onstop,
    playing,
  }: {
    tg: Together;
    tl: JamBar[];
    studio: Studio | null;
    online: boolean;
    onrecord: (kind: TrackKind, ask?: DraftComment) => void;
    onstudio: () => Promise<Studio | null>;
    onplay: (from?: number) => void;
    onstop: () => void;
    playing: boolean;
  } = $props();

  let doc = $derived(tg.doc);
  let st = $derived(doc.fields.structure);
  let tracks = $derived(st.tracks ?? []);
  let parts = $derived(tg.data?.parts ?? []);
  let waiting = $derived(parts.filter((p) => p.status === 'new'));
  let answered = $derived(parts.filter((p) => p.status !== 'new'));
  let on = $derived(studio?.audition?.id ?? 0);
  let to = $state<Record<number, string>>({});
  let declining = $state<{ id: number; reply: string } | null>(null);
  let working = $state(0);
  let failed = $state('');

  const by = (p: DraftPart) => (p.by ? personName(p.by) : 'Someone who’s left');
  function where(p: DraftPart): string {
    const r = p.track.regions[0];
    const b = tl.find((x) => x.instId === r?.item);
    if (!b) return 'over a section that’s gone';
    return `from ${timesThrough(st).find((x) => x.item.id === r.item)?.name ?? 'the song'}${r.bar > 0 ? `, bar ${r.bar + 1}` : ''}`;
  }

  async function hear(p: DraftPart) {
    failed = '';
    if (on === p.id && playing) return onstop();
    try {
      const s = await onstudio();
      if (!s) return;
      await s.listen(p);
      if (p.take && s.missing.has(p.take.uid)) {
        failed = 'Its recording can’t be fetched right now.';
        return;
      }
      const at = s.partStart(p);
      onplay(at === null ? 0 : s.place.map.positionAt(at).bar);
    } catch (e) {
      failed = (e as Error).message;
    }
  }

  async function add(p: DraftPart) {
    failed = '';
    working = p.id;
    try {
      const s = await onstudio();
      if (!s) return;
      const target = to[p.id] ?? (tracks.length >= MAX_TRACKS ? tracks[0].id : '');
      const first = p.by ? personName(p.by).split(' ')[0] : '';
      const name = `${kindOf(p.track.kind).label}${first ? ` (${first})` : ''}`.slice(0, 40);
      await s.listen(null);
      if (!s.addPart(p, target || null, name, s.place.map.secondsAt(jam.cursor))) {
        failed = tracks.length >= MAX_TRACKS ? 'All eight tracks are taken: put it on one of them.' : 'There’s nowhere to put it: the song has no bars yet.';
        return;
      }
      await doc.flush();
      if (doc.save !== 'saved') {
        failed = 'It’s on its track, but the song isn’t saved yet. Press Add again once it is, so they hear about it.';
        return;
      }
      await tg.answer(p, 'added');
    } finally {
      working = 0;
    }
  }
  async function decline() {
    const d = declining;
    const p = d && parts.find((x) => x.id === d.id);
    if (!p) return;
    if (on === p.id) {
      onstop();
      await studio?.listen(null);
    }
    if (await tg.answer(p, 'declined', d.reply)) declining = null;
  }

  // ---- asking for one ----
  let asking = $state(false);
  let ask = $state<{ kind: TrackKind; who: string; place: string; body: string }>({ kind: 'bass', who: '', place: '', body: '' });
  let times = $derived(timesThrough(st).filter((x) => tl.some((b) => b.instId === x.item.id)));
  async function sendAsk() {
    const bars = tl.filter((b) => b.instId === ask.place);
    const pin = bars.length ? pinAt(st, tl, bars[0].i, bars[bars.length - 1].i + 1) : null;
    const label = kindOf(ask.kind).label.toLowerCase();
    const body = ask.body.trim() || `Could you play ${label}${pin ? ` on ${whereLabel(pin, st, tl)}` : ''}?`;
    if (await tg.comment({ body, ask: ask.kind, ...(ask.who ? { for: +ask.who } : {}), ...(pin ? { pin } : {}) })) {
      asking = false;
      ask = { ...ask, body: '' };
    }
  }
</script>

<div class="list">
  {#if !tg.canEdit && tg.canSuggest}
    <button class="btn primary big" onclick={() => onrecord('other')}><Icon name="mic" size={15} /> Record a part</button>
    <p class="muted small">You play along, listen back, and send it. {personName(doc.meta.owner)} decides whether it goes in the song.</p>
  {/if}
  {#if failed}<p class="err">{failed}</p>{/if}

  {#if tg.requests.length}
    <h4>Asked for</h4>
    {#each tg.requests as r (r.id)}
      <div class="req">
        <Icon name={kindOf(r.ask!).icon} size={14} />
        <div>
          <b>{kindOf(r.ask!).label}</b>{#if r.pin}{' '}· {whereLabel(r.pin, st, tl)}{/if}{#if r.for}<span class="muted">{' '}· for {personName(r.for)}</span>{/if}
          <div class="muted small">{r.body}</div>
        </div>
        <span class="grow"></span>
        {#if !tg.canEdit && tg.canSuggest}<button class="btn" onclick={() => onrecord(r.ask!, r)}>Record it</button>{:else if tg.canSuggest}<button class="btn ghost" onclick={() => tg.showThread(r.id)}>Open</button>{/if}
      </div>
    {/each}
  {/if}

  {#each studio?.sending ?? [] as t (t.uid)}
    <article>
      <div class="head"><Icon name={kindOf(t.part!.track.kind).icon} size={14} /> <b>Your {kindOf(t.part!.track.kind).label.toLowerCase()} part</b></div>
      <p class="muted small">{t.stuck ? `Couldn’t be sent: ${t.error}. It’s safe on this device.` : online ? `On its way${t.enc && t.sent ? ` · ${Math.round((t.sent / t.enc.size) * 100)}%` : ''}` : 'Goes up when you’re online. It’s safe on this device.'}</p>
      {#if t.stuck}
        <div class="acts">
          <button class="btn sm" onclick={() => studio!.retry()}>Try again</button>
          <button class="btn ghost sm" onclick={() => confirm('Throw this recording away?') && studio!.cancelSending(t.uid)}>Throw it away</button>
        </div>
      {/if}
    </article>
  {/each}

  {#if waiting.length}<h4>Waiting to be heard</h4>{/if}
  {#each waiting as p (p.id)}
    {@const mineOnly = p.mine && !tg.canEdit}
    <article class:on={on === p.id} class:fresh={tg.isNewPart(p)}>
      <div class="head">
        <Icon name={kindOf(p.track.kind).icon} size={14} />
        <b>{p.track.name || kindOf(p.track.kind).label}</b>
        <span class="muted small">{p.mine ? 'yours' : by(p)} · {ago(p.created_at)}</span>
        {#if tg.isNewPart(p) && !p.mine}<span class="new">new</span>{/if}
      </div>
      <p class="muted small">{p.take ? fmtClock(p.take.duration_ms / 1000) : 'deleted'} · {where(p)}</p>
      {#if p.note}<p class="body">“{p.note}”</p>{/if}
      {#if p.take}
        <div class="acts">
          <button class="btn" class:on={on === p.id && playing} onclick={() => hear(p)}><Icon name={on === p.id && playing ? 'stop' : 'play'} size={13} /> {on === p.id && playing ? 'Stop' : 'Hear it in the song'}</button>
          {#if on === p.id && studio?.audition}
            {@const a = studio.audition.track}
            <button class="btn ghost" class:on={a.solo} aria-pressed={!!a.solo} onclick={() => studio!.setAudition((t) => ((t.solo = !t.solo || undefined), (t.mute = undefined)))}>On its own</button>
            <button class="btn ghost" class:on={a.mute} aria-pressed={!!a.mute} onclick={() => studio!.setAudition((t) => ((t.mute = !t.mute || undefined), (t.solo = undefined)))}>Without it</button>
          {/if}
        </div>
      {/if}
      {#if tg.canEdit}
        {#if declining?.id === p.id}
          <textarea rows="2" maxlength="500" placeholder="A word about why (or thanks)…" bind:value={declining.reply} aria-label="A word to them"></textarea>
          <div class="acts">
            <button class="btn sm" disabled={!online || tg.busy} onclick={decline}>Don’t use it</button>
            <button class="btn ghost sm" onclick={() => (declining = null)}>Back</button>
          </div>
        {:else}
          <div class="acts">
            {#if p.take}
              <button class="btn primary" disabled={!online || tg.busy || working === p.id} onclick={() => add(p)}><Icon name="plus" size={13} /> {takesUsed(st).has(p.take.uid) ? 'It’s in: tell them' : 'Add to the song'}</button>
              {#if tracks.length && !takesUsed(st).has(p.take.uid)}
                <select aria-label="On which track" value={to[p.id] ?? (tracks.length >= MAX_TRACKS ? tracks[0].id : '')} onchange={(e) => (to[p.id] = e.currentTarget.value)}>
                  {#if tracks.length < MAX_TRACKS}<option value="">on a new track</option>{/if}
                  {#each tracks as t, i (t.id)}<option value={t.id}>as a take on {trackName(t, i)}</option>{/each}
                </select>
              {/if}
            {/if}
            <button class="btn ghost" disabled={!online} onclick={() => (declining = { id: p.id, reply: '' })}>No thanks</button>
          </div>
        {/if}
      {/if}
      {#if mineOnly}
        <div class="acts"><button class="lnk" disabled={!online || tg.busy} onclick={() => confirm('Take this part back? The recording is deleted.') && tg.withdraw(p)}>Take it back</button></div>
      {/if}
    </article>
  {/each}

  {#if answered.length}
    <h4>Before</h4>
    {#each answered as p (p.id)}
      <article class="past" class:fresh={p.mine && tg.isNewPart(p)}>
        <div class="head">
          <Icon name={p.status === 'added' ? 'check' : 'minus'} size={14} />
          <span><b>{p.mine ? `Your ${kindOf(p.track.kind).label.toLowerCase()} part` : `${by(p)}’s ${kindOf(p.track.kind).label.toLowerCase()} part`}</b>
            <span class="muted small">{p.status === 'added' ? 'is in the song' : 'wasn’t used'}{p.decided_by ? ` · ${personName(p.decided_by)}` : ''}{p.decided_at ? ` · ${ago(p.decided_at)}` : ''}</span></span>
        </div>
        {#if p.reply}<p class="body">“{p.reply}”</p>{/if}
        {#if p.status === 'declined' && tg.canEdit && p.take}<div class="acts"><button class="lnk" disabled={!online || tg.busy} onclick={() => tg.answer(p, 'new')}>Listen again after all</button></div>{/if}
      </article>
    {/each}
  {/if}
  {#if !parts.length && !tg.requests.length && !(studio?.sending.length) && tg.canEdit}
    <p class="nothing">Nobody’s sent a part yet. People who “can suggest” can play along on their own phone or laptop and send you what they played.</p>
  {/if}
</div>

{#if tg.canEdit && tg.data?.people.length}
  <div class="ask">
    {#if asking}
      <div class="form">
        <select aria-label="What" bind:value={ask.kind}>{#each TRACK_KINDS as k (k.id)}<option value={k.id}>{k.label}</option>{/each}</select>
        <select aria-label="Where" bind:value={ask.place}>
          <option value="">on the whole song</option>
          {#each times as t (t.item.id)}<option value={t.item.id}>on {t.name}</option>{/each}
        </select>
        <select aria-label="Who" bind:value={ask.who}>
          <option value="">from anyone</option>
          {#each tg.data.people as p (p.id)}<option value={String(p.id)}>from {personName(p)}</option>{/each}
        </select>
        <textarea rows="2" maxlength="2000" placeholder="Anything they should know (optional)" bind:value={ask.body} aria-label="What you'd like"></textarea>
      </div>
      <div class="acts">
        <button class="btn primary" disabled={!online || tg.busy} onclick={sendAsk}>Ask</button>
        <button class="btn ghost" onclick={() => (asking = false)}>Cancel</button>
      </div>
    {:else}
      <button class="btn big" onclick={() => (asking = true)}><Icon name="mic" size={14} /> Ask for a part</button>
    {/if}
  </div>
{/if}

<style>
  .list {
    flex: 1;
    overflow-y: auto;
    padding: 2px 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  h4 {
    margin: 10px 4px 2px;
    font-size: 12px;
    color: var(--muted);
  }
  article,
  .req {
    padding: 10px 12px;
    border-radius: 14px;
    background: var(--surface-2);
    font-size: 14px;
  }
  .req {
    display: flex;
    gap: 9px;
    align-items: center;
  }
  article.fresh {
    background: color-mix(in srgb, var(--accent) 9%, var(--surface-2));
  }
  article.on {
    box-shadow: 0 0 0 2px var(--accent-soft);
  }
  .past {
    background: transparent;
    padding: 6px 12px;
  }
  .past.fresh {
    padding: 10px 12px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
  }
  p {
    margin: 3px 0 0;
  }
  .body {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .muted {
    color: var(--muted);
  }
  .small {
    font-size: 12.5px;
  }
  .new {
    font-size: 11px;
    font-weight: 700;
    color: var(--accent);
  }
  .grow {
    flex: 1;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
    margin-top: 8px;
  }
  .big {
    width: 100%;
    justify-content: center;
    height: 40px;
  }
  .sm {
    height: 30px;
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
  select {
    border: 0;
    border-radius: 9px;
    background: var(--surface);
    height: 32px;
    padding: 0 8px;
    font-size: 13px;
    max-width: 100%;
    min-width: 0;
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
    margin-top: 6px;
    resize: none;
  }
  .ask {
    padding: 8px 12px 12px;
  }
  .form {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .form select,
  .form textarea {
    background: var(--surface-2);
    margin: 0;
  }
  :global(.phone) textarea,
  :global(.phone) select {
    font-size: 16px;
    height: auto;
    min-height: 38px;
  }
  .err {
    color: var(--danger);
    font-size: 13px;
    padding: 0 4px;
  }
  .nothing {
    color: var(--muted);
    font-size: 13.5px;
    text-align: center;
    padding: 14px;
    margin: auto 0;
  }
</style>
