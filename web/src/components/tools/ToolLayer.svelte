<script lang="ts">
  // The tuner / metronome sheet over the current page (from a song's
  // toolbar or stage mode), and the floating metronome pill that keeps the
  // beat in view while you read, with a stop button.
  import { closeTool, openTool, tools } from '../../lib/tools.svelte';
  import { metro, metroSettings, stopMetronome } from '../../lib/metronome/metronome.svelte';
  import { meterLayout } from '../../lib/metronome/rhythm';
  import { songTuning } from '../../lib/tuner/tunings';
  import { router } from '../../lib/router.svelte';
  import { fmtBpm } from '../../lib/tempo';
  import Icon from '../Icon.svelte';
  import Tuner from './Tuner.svelte';
  import Metronome from './Metronome.svelte';

  let path = $derived(router.path.replace(/\/+$/, ''));
  let pill = $derived(metro.running && tools.sheet !== 'metronome' && path !== '/metronome');
  let fromSong = $derived(tools.song ? songTuning(tools.song.tuning, tools.song.tuningName, tools.song.instrument) : null);

  /** Close; a running metronome keeps going in the pill. */
  function minimise() {
    closeTool();
  }
  function close() {
    if (tools.sheet === 'metronome') stopMetronome();
    closeTool();
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && tools.sheet) {
      e.preventDefault();
      e.stopImmediatePropagation();
      minimise();
    }
  }
  function openPill() {
    if (tools.song) openTool('metronome');
    else router.go('/metronome');
  }
  let beatOne = $derived(metro.beat === 0 && !metro.countIn);
  let unit = $derived(meterLayout(metroSettings.meter, metroSettings.feel).unit);
</script>

<svelte:window onkeydowncapture={onKey} />

{#if tools.sheet}
  <div class="sheet" role="dialog" aria-modal="false" aria-label={tools.sheet === 'tuner' ? 'Tuner' : 'Metronome'}>
    <div class="grip" aria-hidden="true"></div>
    <div class="head">
      <div class="title">
        <b>{tools.sheet === 'tuner' ? 'Tuner' : 'Metronome'}</b>
        {#if tools.song}<span>{tools.song.title}</span>{/if}
      </div>
      <button class="hbtn" onclick={() => openTool(tools.sheet === 'tuner' ? 'metronome' : 'tuner')} title={tools.sheet === 'tuner' ? 'Metronome' : 'Tuner'}
        ><Icon name={tools.sheet === 'tuner' ? 'metronome' : 'fork'} size={17} /><span class="sr">{tools.sheet === 'tuner' ? 'Switch to the metronome' : 'Switch to the tuner'}</span></button
      >
      {#if tools.sheet === 'metronome' && metro.running}
        <button class="hbtn" onclick={minimise} title="Minimise: keeps the beat in a small pill" aria-label="Minimise"><Icon name="chevron-down" size={20} /></button>
      {/if}
      <button class="hbtn" onclick={close} aria-label={tools.sheet === 'metronome' && metro.running ? 'Stop and close' : 'Close'} title="Close"><Icon name="x" size={18} /></button>
    </div>
    <div class="body">
      {#key tools.sheet}
        {#if tools.sheet === 'tuner'}
          <Tuner compact {fromSong} />
        {:else}
          <Metronome compact owner={tools.song ? 'song' : 'page'} song={tools.song} />
        {/if}
      {/key}
    </div>
  </div>
{/if}

{#if pill}
  <div class="pill" class:one={beatOne} role="group" aria-label="Metronome">
    <button class="pill-main" onclick={openPill} aria-label="Metronome at {fmtBpm(metro.bpm)} bpm. Open">
      <span class="beat" class:count={metro.countIn}>
        {#key metro.pulse}<i class="pulse"></i>{/key}
      </span>
      <span class="pill-bpm"><span class="u">{unit}</span>{fmtBpm(metro.bpm)}</span>
      {#if metro.beat >= 0}<span class="pill-beat">{metro.beat + 1}</span>{/if}
    </button>
    <button class="pill-stop" onclick={stopMetronome} aria-label="Stop the metronome" title="Stop"><Icon name="stop" size={14} filled /></button>
  </div>
{/if}

<style>
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
  .sheet {
    position: fixed;
    z-index: 250;
    right: 20px;
    bottom: 20px;
    width: 410px;
    max-height: calc(100dvh - 90px);
    display: flex;
    flex-direction: column;
    background: var(--surface);
    color: var(--text);
    border-radius: 20px;
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.2),
      0 18px 50px rgb(0 0 0 / 0.4);
    animation: rise 0.18s ease-out;
    font-family: var(--font-ui);
  }
  @keyframes rise {
    from {
      transform: translateY(24px);
      opacity: 0;
    }
  }
  .grip {
    display: none;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 12px 10px 6px 18px;
  }
  .title {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.25;
  }
  .title b {
    font-size: 15px;
  }
  .title span {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .hbtn {
    all: unset;
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 10px;
    color: var(--muted);
    cursor: pointer;
    flex: none;
  }
  .hbtn:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  .body {
    padding: 6px 18px 18px;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .pill {
    position: fixed;
    z-index: 240;
    right: max(16px, env(safe-area-inset-right));
    /* Above the bottom dock (a phone's action bar or tab bar) and the practice player's bar. */
    bottom: calc(var(--dock-h, max(8px, env(safe-area-inset-bottom))) + var(--player-h, 0px) + 10px);
    transition: bottom 0.22s ease;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px;
    border-radius: 999px;
    background: var(--surface);
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.25),
      0 10px 30px rgb(0 0 0 / 0.35);
    font-family: var(--font-ui);
    transition: box-shadow 0.08s;
  }
  .pill.one {
    box-shadow:
      0 0 0 3px var(--accent),
      0 10px 30px rgb(0 0 0 / 0.35);
  }
  .pill-main {
    all: unset;
    display: flex;
    align-items: center;
    gap: 9px;
    height: 40px;
    padding: 0 10px 0 8px;
    border-radius: 999px;
    cursor: pointer;
  }
  .pill-main:hover {
    background: var(--surface-2);
  }
  .beat {
    position: relative;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--accent) 30%, transparent);
  }
  .beat.count {
    background: color-mix(in srgb, var(--muted) 40%, transparent);
  }
  .pulse {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    background: var(--accent);
    animation: beat 0.3s ease-out forwards;
  }
  .pill.one .pulse {
    animation-duration: 0.45s;
  }
  @keyframes beat {
    from {
      transform: scale(1.35);
      opacity: 1;
    }
    to {
      transform: scale(1);
      opacity: 0.35;
    }
  }
  .pill-bpm {
    font: 700 16px var(--font-ui);
    font-variant-numeric: tabular-nums;
  }
  .pill-bpm .u {
    color: var(--accent);
    font-size: 14px;
    margin-right: 3px;
  }
  .pill-beat {
    min-width: 12px;
    font: 600 13px var(--font-ui);
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .pill-stop {
    all: unset;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: var(--surface-2);
    cursor: pointer;
  }
  .pill-stop:hover {
    background: var(--hover);
  }

  @media (max-width: 640px) {
    /* One-handed: a sheet from the bottom, full width. */
    .sheet {
      left: 0;
      right: 0;
      bottom: 0;
      width: auto;
      max-height: 90dvh;
      border-radius: 20px 20px 0 0;
      padding-bottom: env(safe-area-inset-bottom);
    }
    .grip {
      display: block;
      align-self: center;
      margin-top: 8px;
      width: 36px;
      height: 4px;
      border-radius: 2px;
      background: var(--line-strong);
    }
    .head {
      padding-top: 4px;
    }
    .body {
      padding: 4px 14px 16px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .sheet {
      animation: none;
    }
    .pulse {
      animation: none;
      opacity: 1;
    }
  }
</style>
