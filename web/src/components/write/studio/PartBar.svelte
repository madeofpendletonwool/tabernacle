<script lang="ts">
  // Recording a part for someone else's song: pick what you play and where to
  // come in, play along, listen back, send. Nothing here changes the song.
  import Icon from '../../Icon.svelte';
  import { personName } from '../../../lib/api';
  import { fmtClock } from '../../../lib/write/capture.svelte';
  import { jam } from '../../../lib/write/jam/engine.svelte';
  import { timesThrough } from '../../../lib/write/pins';
  import { secondsOf, TRACK_KINDS } from '../../../lib/write/studio/place';
  import type { Studio } from '../../../lib/write/studio/studio.svelte';

  let { studio, playing, online, onplay, onstop, onsent }: { studio: Studio; playing: boolean; online: boolean; onplay: (from: number) => void; onstop: () => void; onsent: () => void } = $props();
  let p = $derived(studio.part!);
  let note = $state('');
  let busy = $state(false);
  let error = $state('');
  let times = $derived(timesThrough(studio.structure).filter((x) => studio.tl.some((b) => b.instId === x.item.id)));
  let cur = $derived(p.tries[p.pick]);
  const bar = (id: string) => studio.tl.find((b) => b.instId === id)?.i ?? 0;
  /** The time through the cursor's in. */
  let start = $derived(studio.tl[Math.min(jam.cursor, studio.tl.length - 1)]?.instId ?? '');

  function hear() {
    if (playing) return onstop();
    const at = cur?.regions[0] ? secondsOf(studio.place, cur.regions[0]) : null;
    onplay(at === null ? 0 : studio.place.map.positionAt(at).bar);
  }
  async function send() {
    busy = true;
    error = '';
    onstop();
    try {
      await studio.sendPart(note);
      onsent();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }
  function cancel() {
    if (p.tries.length && !confirm('Throw away what you’ve recorded?')) return;
    onstop();
    void studio.dropPart();
  }
</script>

{#if !studio.rec}
  <div class="part">
    <div class="head">
      <b>{p.tries.length ? 'Listen back, then send it' : `A part for ${personName(studio.doc.meta.owner)}’s song`}</b>
      <span class="grow"></span>
      <button class="btn ghost sm" onclick={cancel}>Cancel</button>
    </div>
    {#if !p.tries.length}
      <div class="kinds" role="radiogroup" aria-label="What are you playing?">
        {#each TRACK_KINDS as k (k.id)}
          <button role="radio" aria-checked={p.track.kind === k.id} class:on={p.track.kind === k.id} onclick={() => studio.setPartKind(k.id)}><Icon name={k.icon} size={14} /> {k.label.replace(/ guitar$/, '')}</button>
        {/each}
      </div>
      <label class="from">Come in at
        <select value={start} onchange={(e) => (jam.cursor = bar(e.currentTarget.value))}>
          {#each times as t (t.item.id)}<option value={t.item.id}>{t.name}</option>{/each}
        </select>
      </label>
      <p class="hint">Wear headphones, so the song doesn’t end up in your recording.</p>
    {:else}
      <div class="row">
        <button class="btn" class:on={playing} onclick={hear}><Icon name={playing ? 'stop' : 'play'} size={13} /> {playing ? 'Stop' : 'Listen'}</button>
        <button class="btn ghost" class:on={p.track.solo} aria-pressed={!!p.track.solo} onclick={() => studio.setPartTrack((t) => (t.solo = !t.solo || undefined))}>Just mine</button>
        {#if p.tries.length > 1}
          <select aria-label="Which go" value={p.pick} onchange={(e) => studio.pickTry(+e.currentTarget.value)}>
            {#each p.tries as t, i (t.uid)}<option value={i}>Go {i + 1} · {fmtClock(studio.length(t.uid) ?? 0)}</option>{/each}
          </select>
        {/if}
      </div>
      <div class="row">
        <input maxlength="500" placeholder="A word with it (optional)" bind:value={note} aria-label="A word with it" />
        <button class="btn primary" disabled={busy || !cur} onclick={send}><Icon name="upload" size={14} /> Send</button>
      </div>
      <p class="hint">{online ? 'Not quite? Press record to have another go.' : 'You’re offline: it goes up when you’re back.'}</p>
    {/if}
    {#if error}<p class="err">{error}</p>{/if}
  </div>
{/if}

<style>
  .part {
    padding: 4px 6px 10px;
    font-size: 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .head,
  .row {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .row {
    flex-wrap: wrap;
  }
  .grow {
    flex: 1;
  }
  .sm {
    height: 30px;
  }
  .kinds {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .kinds button {
    border: 0;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    padding: 0 12px;
    height: 34px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
  }
  .kinds button.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .from {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--muted);
    font-size: 13px;
  }
  select,
  input {
    border: 0;
    border-radius: 10px;
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    font-size: 14px;
    height: 36px;
    padding: 0 10px;
    min-width: 0;
  }
  input {
    flex: 1 1 150px;
  }
  :global(.phone) input,
  :global(.phone) select {
    font-size: 16px;
  }
  .hint {
    margin: 0;
    font-size: 12.5px;
    color: var(--muted);
  }
  .err {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
</style>
