<script lang="ts">
  // App-wide band pieces that float over everything, stage mode included:
  // the session panel, the leader's cues, and a note when a session ends.
  import { band } from '../../lib/band/band.svelte';
  import { countInBeatMs } from '../../lib/band/logic';
  // The panel (and its QR encoder) loads the first time it opens.
  const loadPanel = () => import('./BandPanel.svelte');

  // Count-in: four beats at the song's tempo (80 if it has none), then gone.
  let beat = $state(0);
  let beatMs = $derived(countInBeatMs(band.cue));
  $effect(() => {
    const c = band.cue;
    beat = 0;
    if (c?.kind !== 'countin') return;
    beat = 1;
    const ms = countInBeatMs(c);
    const t = setInterval(() => (beat = beat < 4 ? beat + 1 : 4), ms);
    return () => clearInterval(t);
  });
  let nextTitle = $derived.by(() => {
    const pos = band.session?.state.pos ?? -1;
    return band.titles[pos + 1] ?? null;
  });
</script>

{#if band.panel}
  {#await loadPanel() then { default: BandPanel }}<BandPanel />{/await}
{/if}

{#if band.cue}
  <div class="cue" role="status" aria-live="assertive">
    {#if band.cue.kind === 'countin'}
      <span class="lbl">Count in · {Math.round(60000 / beatMs)} bpm</span>
      <span class="beats">
        {#each [1, 2, 3, 4] as b}<span class:on={beat >= b} class:now={beat === b}>{b}</span>{/each}
      </span>
    {:else}
      <span class="lbl">Up next</span>
      <span class="next">{nextTitle ?? 'Next song'}</span>
    {/if}
  </div>
{/if}

{#if band.notice}
  <div class="notice" role="status">{band.notice}</div>
{/if}

<style>
  .cue {
    position: fixed;
    left: 50%;
    top: 22%;
    transform: translateX(-50%);
    z-index: 330;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 18px 30px 20px;
    border-radius: 22px;
    background: rgb(20 22 26 / 0.9);
    color: #fff;
    backdrop-filter: blur(14px);
    box-shadow: 0 20px 60px rgb(0 0 0 / 0.4);
    pointer-events: none;
    animation: pop 0.18s ease-out;
    font-family: var(--font-ui);
  }
  .lbl {
    font: 600 12px var(--font-ui);
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #ffc65c;
  }
  .beats {
    display: flex;
    gap: 18px;
    font: 800 64px/1 var(--font-ui);
    font-variant-numeric: tabular-nums;
  }
  .beats span {
    opacity: 0.18;
    transition: opacity 0.1s, transform 0.1s;
  }
  .beats span.on {
    opacity: 0.55;
  }
  .beats span.now {
    opacity: 1;
    color: #ffc65c;
    transform: scale(1.12);
  }
  .next {
    font: 700 30px/1.2 var(--font-ui);
    max-width: 80vw;
    text-align: center;
  }
  .notice {
    position: fixed;
    left: 50%;
    bottom: calc(16px + var(--dock-h, env(safe-area-inset-bottom)) + var(--player-h, 0px));
    transform: translateX(-50%);
    z-index: 330;
    max-width: calc(100vw - 32px);
    padding: 10px 16px;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--text);
    font-size: 14px;
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.3);
    animation: pop 0.18s ease-out;
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: translate(-50%, 6px);
    }
  }
</style>
