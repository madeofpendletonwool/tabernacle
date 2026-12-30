<script lang="ts">
  // Tap tempo and manual BPM: a big tap pad, a ± stepper and half/double.
  // Used in the song view's tempo sheet and in the editor. Read-only for
  // people who can't edit the song.
  import type { BpmSource } from '../lib/api';
  import { clampBpm, fmtBpm, GETSONGBPM_URL, scaleBpm, SOURCE_LABELS, TapTempo, TAP_RESET_MS } from '../lib/tempo';
  import Icon from './Icon.svelte';

  let {
    bpm,
    source,
    canEdit,
    onset,
    onclear,
  }: {
    bpm: number | null;
    source: BpmSource;
    canEdit: boolean;
    /** A new BPM: tapped, or set by hand (stepper, half/double). */
    onset?: (bpm: number, source: 'tap' | 'manual') => void;
    onclear?: () => void;
  } = $props();

  const tapper = new TapTempo();
  let taps = $state(0);
  let pulse = $state(0);
  let idleTimer: ReturnType<typeof setTimeout>;

  function tap(e: Event) {
    e.preventDefault();
    const v = tapper.tap(performance.now());
    taps = tapper.count;
    pulse++;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => (taps = 0), TAP_RESET_MS);
    // Whole beats per minute: taps aren't more precise than that.
    if (v !== null) onset?.(Math.round(v), 'tap');
  }

  function step(d: number) {
    const base = bpm ?? 100;
    onset?.(clampBpm(Math.round(base) + d), 'manual');
  }

  function scale(f: 0.5 | 2) {
    if (bpm === null) return;
    const v = scaleBpm(bpm, f);
    if (v !== null) onset?.(v, 'manual');
  }

  // Holding ± repeats.
  let repeat: ReturnType<typeof setInterval> | undefined;
  let repeatDelay: ReturnType<typeof setTimeout> | undefined;
  function holdStart(d: number) {
    step(d);
    repeatDelay = setTimeout(() => (repeat = setInterval(() => step(d), 90)), 400);
  }
  function holdEnd() {
    clearTimeout(repeatDelay);
    clearInterval(repeat);
  }
</script>

<div class="pad">
  <div class="readout">
    <span class="note">♩</span>
    <span class="val" class:none={bpm === null}>{bpm === null ? '–' : fmtBpm(bpm)}</span>
    <span class="unit">bpm</span>
  </div>
  <div class="src">
    {#if bpm !== null && source === 'getsongbpm'}
      Tempo data: <a href={GETSONGBPM_URL} target="_blank" rel="noreferrer external">GetSongBPM</a>
    {:else if bpm !== null && source}
      {SOURCE_LABELS[source]}
    {:else if bpm === null}
      Unknown{canEdit ? ': tap along to set it' : ''}
    {/if}
  </div>

  {#if canEdit}
    <button class="tap" onpointerdown={tap} aria-label="Tap tempo">
      {#key pulse}<span class="ring" class:go={pulse > 0}></span>{/key}
      <span class="tap-label">Tap</span>
      <span class="dots" aria-hidden="true">
        {#each [0, 1, 2, 3] as i}<span class:on={taps > i}></span>{/each}
      </span>
    </button>
    <div class="row">
      <div class="seg">
        <button onpointerdown={() => holdStart(-1)} onpointerup={holdEnd} onpointerleave={holdEnd} aria-label="Slower"
          ><Icon name="minus" size={16} /></button
        >
        <button onpointerdown={() => holdStart(1)} onpointerup={holdEnd} onpointerleave={holdEnd} aria-label="Faster"
          ><Icon name="plus" size={16} /></button
        >
      </div>
      <div class="seg">
        <button onclick={() => scale(0.5)} disabled={bpm === null || scaleBpm(bpm, 0.5) === null} title="Half time">½×</button>
        <button onclick={() => scale(2)} disabled={bpm === null || scaleBpm(bpm, 2) === null} title="Double time">2×</button>
      </div>
      {#if onclear && bpm !== null}
        <button class="clear" onclick={onclear}>Clear</button>
      {/if}
    </div>
  {:else}
    <p class="ro">Only people who can edit this song can change its tempo.</p>
  {/if}
</div>

<style>
  .pad {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .readout {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .note {
    font-size: 22px;
    color: var(--accent);
  }
  .val {
    font: 700 34px/1 var(--font-ui);
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.02em;
  }
  .val.none {
    color: var(--muted);
  }
  .unit {
    font-size: 13px;
    color: var(--muted);
  }
  .src {
    margin-top: -6px;
    font-size: 12.5px;
    color: var(--muted);
    min-height: 1em;
  }
  .src a {
    color: var(--accent);
    text-decoration: none;
  }
  .tap {
    all: unset;
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    height: 84px;
    border-radius: 14px;
    background: var(--accent-soft);
    color: var(--accent);
    cursor: pointer;
    overflow: hidden;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    -webkit-tap-highlight-color: transparent;
  }
  .tap:active {
    filter: brightness(1.15);
  }
  .tap-label {
    font: 700 18px var(--font-ui);
    letter-spacing: 0.02em;
  }
  .ring {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--accent);
    opacity: 0;
    pointer-events: none;
  }
  .ring.go {
    animation: flash 0.28s ease-out;
  }
  @keyframes flash {
    from {
      opacity: 0.28;
    }
    to {
      opacity: 0;
    }
  }
  .dots {
    display: flex;
    gap: 6px;
  }
  .dots span {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.25;
    transition: opacity 0.1s;
  }
  .dots span.on {
    opacity: 1;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .seg {
    display: inline-flex;
    padding: 3px;
    gap: 2px;
    border-radius: 10px;
    background: var(--surface-2);
  }
  .seg button {
    all: unset;
    display: grid;
    place-items: center;
    min-width: 44px;
    height: 36px;
    padding: 0 6px;
    box-sizing: border-box;
    border-radius: 7px;
    font: 600 14px var(--font-ui);
    color: var(--text);
    cursor: pointer;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
  }
  .seg button:hover {
    background: var(--hover);
  }
  .seg button:disabled {
    opacity: 0.35;
    cursor: default;
    background: none;
  }
  .clear {
    all: unset;
    margin-left: auto;
    padding: 0 8px;
    height: 36px;
    font-size: 13px;
    color: var(--muted);
    cursor: pointer;
  }
  .clear:hover {
    color: var(--text);
  }
  .ro {
    margin: 0;
    font-size: 12.5px;
    color: var(--muted);
  }
</style>
