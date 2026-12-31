<script lang="ts">
  // One press to a rough mix: it listens to every part, sets the mixer (one
  // undo step), and says what it did and why. Before and after play equally
  // loud. The recordings are never touched.
  import { onDestroy, onMount } from 'svelte';
  import Icon from '../../Icon.svelte';
  import Modal from '../../Modal.svelte';
  import { unlockAudio } from '../../../lib/audio/engine';
  import { albums } from '../../../lib/write/album/albums.svelte';
  import type { JamSource } from '../../../lib/write/jam/engine.svelte';
  import { stopJam } from '../../../lib/write/jam/engine.svelte';
  import { Cancelled } from '../../../lib/write/studio/listener';
  import { aspectText } from '../../../lib/write/studio/roughmix';
  import { type Rough, roughMix } from '../../../lib/write/studio/roughrun';
  import type { Studio } from '../../../lib/write/studio/studio.svelte';

  let { studio, source, onclose, onmixdown }: { studio: Studio; source: () => JamSource; onclose: () => void; onmixdown: () => void } = $props();

  let what = $state('Getting ready');
  let share = $state(0);
  let error = $state('');
  let made = $state.raw<Rough | null>(null);
  let took = $state(0);
  let abort: AbortController | null = null;

  async function go(all: boolean) {
    stop();
    // Done over: from how it was before, so it's still one step to undo.
    if (made && !made.result.nothing) studio.doc.undo();
    made = null;
    error = '';
    share = 0;
    what = 'Getting ready';
    const mine = (abort = new AbortController());
    const t0 = performance.now();
    try {
      if (!albums.templates) await albums.loadTemplates().catch(() => {});
      const r = await roughMix({
        source: $state.snapshot(source()) as JamSource,
        place: studio.place,
        audio: (u) => studio.asRecorded(u),
        templates: (albums.templates ?? []).map((t) => t.setup),
        all,
        signal: mine.signal,
        progress: (w, x) => {
          if (w) what = w;
          share = x;
        },
      });
      if (mine.signal.aborted) return;
      if (!r.result.nothing) studio.edit((st) => r.result.apply(st));
      took = (performance.now() - t0) / 1000;
      made = r;
    } catch (e) {
      if (!(e instanceof Cancelled)) error = (e as Error).message;
    }
  }
  onMount(() => {
    stopJam();
    void go(false);
  });
  onDestroy(() => {
    abort?.abort();
    stop();
  });

  function close() {
    abort?.abort();
    onclose();
  }
  function undo() {
    studio.doc.undo();
    close();
  }

  // ---- before and after ----
  let which = $state<'before' | 'after'>('after');
  let playing = $state(false);
  let gains: Record<'before' | 'after', GainNode> | null = null;
  let sources: AudioBufferSourceNode[] = [];
  function play() {
    const ctx = unlockAudio();
    const c = made?.compare;
    if (!ctx || !c) return;
    stop();
    const start = ctx.currentTime + 0.05;
    const one = (k: 'before' | 'after') => {
      const b = ctx.createBuffer(2, c[k][0].length, c.rate);
      c[k].forEach((x, i) => b.copyToChannel(x, i));
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.loop = true;
      const g = ctx.createGain();
      g.gain.value = which === k ? 1 : 0;
      s.connect(g).connect(ctx.destination);
      s.start(start);
      sources.push(s);
      return g;
    };
    gains = { before: one('before'), after: one('after') };
    playing = true;
  }
  function stop() {
    for (const s of sources) s.stop();
    for (const g of Object.values(gains ?? {})) g.disconnect();
    sources = [];
    gains = null;
    playing = false;
  }
  function hear(k: 'before' | 'after') {
    which = k;
    if (!gains) return play();
    for (const [n, g] of Object.entries(gains)) g.gain.setTargetAtTime(n === k ? 1 : 0, g.context.currentTime, 0.008);
  }
  let r = $derived(made?.result);
</script>

<Modal title="Rough mix" onclose={close} width={560}>
  <div class="rm">
    {#if error}
      <p class="err">{error}</p>
      <div class="acts"><button class="btn" onclick={close}>Close</button><button class="btn primary" onclick={() => go(false)}>Try again</button></div>
    {:else if !made || !r}
      <p class="now" role="status">{what}…</p>
      <div class="prog" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(share * 100)} aria-label="Progress"><i style:width="{Math.max(3, share * 100)}%"></i></div>
      <p class="muted small">Only the mixer’s settings change. Your recordings stay as they are.</p>
      <div class="acts"><button class="btn" onclick={close}>Stop</button></div>
    {:else if r.nothing}
      <p>There’s nothing to mix yet: every track is empty, muted or silent.</p>
      {#each r.warn as w, i (i)}<p class="warn"><Icon name="alert" size={14} /><span>{#if w.name}<b>{w.name}</b> {/if}{w.text}</span></p>{/each}
      <div class="acts"><button class="btn" onclick={close}>Close</button></div>
    {:else}
      {#if made.compare}
        <div class="ab">
          <button class="btn primary icon" aria-label={playing ? 'Stop' : 'Play before and after'} onclick={() => (playing ? stop() : play())}><Icon name={playing ? 'stop' : 'play'} size={15} /></button>
          <div class="seg" role="radiogroup" aria-label="Hear it">
            <button role="radio" aria-checked={which === 'before'} class:on={which === 'before'} onclick={() => hear('before')}>Before</button>
            <button role="radio" aria-checked={which === 'after'} class:on={which === 'after'} onclick={() => hear('after')}>After</button>
          </div>
          <span class="muted small">Its fullest stretch, both equally loud</span>
        </div>
      {/if}
      {#if r.warn.length}
        <div class="warns">
          {#each r.warn as w, i (i)}<p class="warn"><Icon name="alert" size={14} /><span>{#if w.name}<b>{w.name}</b>{' '}{/if}{w.text}</span></p>{/each}
        </div>
      {/if}
      <ul class="did">
        {#each r.did as d, i (i)}<li>{#if d.name}<b>{d.name}</b> {d.text}{:else}{d.text}{/if}</li>{/each}
      </ul>
      {#if r.kept.length}
        <div class="kept">
          <span><b>Left as you set them:</b> {r.kept.map((k) => `${k.name} (${aspectText(k.what)})`).join(', ')}. The rest is balanced around them.</span>
          <button class="btn" onclick={() => go(true)}>Do those too</button>
        </div>
      {/if}
      <p class="muted small">A starting point: every setting is in the mixer to change. Made in {took < 10 ? took.toFixed(1) : Math.round(took)} s.</p>
      <div class="acts">
        <button class="btn" onclick={undo}><Icon name="undo" size={14} /> Undo</button>
        <span class="grow"></span>
        <button class="btn" onclick={close}>Keep it</button>
        <button class="btn primary" onclick={onmixdown}>Mix it down</button>
      </div>
    {/if}
  </div>
</Modal>

<style>
  .rm {
    display: flex;
    flex-direction: column;
    gap: 12px;
    font-size: 14px;
  }
  p,
  ul {
    margin: 0;
  }
  .small {
    font-size: 12.5px;
  }
  .now {
    font-weight: 600;
  }
  .prog {
    height: 6px;
    border-radius: 3px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .prog i {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--accent);
    transition: width 0.2s;
  }
  .ab {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 14px;
    background: var(--surface-2);
  }
  .ab .primary {
    border-radius: 50%;
    width: 36px;
    height: 36px;
  }
  .seg {
    display: inline-flex;
    padding: 2px;
    border-radius: 10px;
    background: var(--hover);
  }
  .seg button {
    border: 0;
    min-height: 32px;
    padding: 0 14px;
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
  .seg button.on {
    background: var(--surface);
    color: var(--text);
  }
  .did {
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .did b {
    margin-right: 3px;
  }
  .warns {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 14px;
    background: var(--accent-soft);
  }
  .warn {
    display: flex;
    gap: 8px;
    font-size: 13.5px;
  }
  .warn > :global(svg) {
    flex: none;
    margin-top: 3px;
    color: var(--accent);
  }
  .kept {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 12px;
    border-radius: 14px;
    background: var(--surface-2);
    font-size: 13.5px;
  }
  .kept span {
    flex: 1;
  }
  .kept .btn {
    background: var(--surface);
  }
  .err {
    color: var(--danger);
  }
  .acts {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  .grow {
    flex: 1;
  }
</style>
