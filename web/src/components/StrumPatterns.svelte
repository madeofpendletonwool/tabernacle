<script lang="ts">
  // A song's strumming patterns: a row of strokes with the count under it,
  // a part switcher, and a play button that loops the pattern on the song's
  // chord at its tempo, lighting up each stroke as it's heard.
  import { onDestroy, untrack } from 'svelte';
  import type { Instrument } from '../lib/chorddb';
  import {
    bars,
    beatStarts,
    countLabels,
    patternSpoken,
    patternText,
    patternTimeSig,
    playBpm,
    slotsPerBar,
    type StrumPattern,
  } from '../lib/strum';
  import { playStrum, stopStrumIf, strumPlayer } from '../lib/audio/strumplayer.svelte';
  import StrokeGlyph from './StrokeGlyph.svelte';
  import Icon from './Icon.svelte';

  let {
    patterns,
    timeSig = '',
    bpm = null,
    chords = [],
    chord = null,
    instrument,
    capo = 0,
    id,
    size = 'normal',
  }: {
    patterns: StrumPattern[];
    /** The song's time signature ('' = 4/4). */
    timeSig?: string;
    /** The song's tempo. */
    bpm?: number | null;
    /** The song's chords as shown (for the chord to strum). */
    chords?: string[];
    /** A chord picked elsewhere (the last one tapped): strummed from then on. */
    chord?: string | null;
    instrument: Instrument;
    capo?: number;
    /** Tells this row's playback apart from others on screen. */
    id: string;
    size?: 'normal' | 'stage';
  } = $props();

  let sel = $state(0);
  let cur = $derived(patterns[Math.min(sel, patterns.length - 1)]);
  let playing = $derived(strumPlayer.key === id);

  // The chord to strum: one picked here (tap the chip to step through the
  // song's chords), else the last one tapped in the song, else the first.
  let ownChord = $state<string | null>(null);
  $effect(() => {
    void chord;
    untrack(() => (ownChord = null));
  });
  let strumChord = $derived(ownChord ?? (chord && chords.includes(chord) ? chord : null) ?? chords[0] ?? null);

  const CLICK_KEY = 'sg.strumClick';
  let click = $state(localStorage.getItem(CLICK_KEY) === '1');

  function cellPx(p: StrumPattern) {
    const n = slotsPerBar(p, patternTimeSig(p, timeSig));
    return n <= 4 ? 36 : n <= 8 ? 27 : n <= 12 ? 22 : n <= 16 ? 18.5 : 13;
  }

  function start() {
    if (!cur) return;
    playStrum({
      key: id,
      pattern: cur,
      ts: patternTimeSig(cur, timeSig),
      bpm: playBpm(cur, bpm),
      instrument,
      capo,
      chord: () => strumChord,
      click,
    });
  }

  function toggle() {
    if (playing) stopStrumIf(id);
    else start();
  }

  // Changing what's playing (part, tempo, tick, instrument) picks up at once.
  $effect(() => {
    void [cur, bpm, click, instrument, capo, timeSig];
    if (untrack(() => playing)) untrack(start);
  });

  function nextChord() {
    if (!chords.length) return;
    const i = strumChord ? chords.indexOf(strumChord) : -1;
    ownChord = chords[(i + 1) % chords.length];
  }

  function toggleClick() {
    click = !click;
    localStorage.setItem(CLICK_KEY, click ? '1' : '0');
  }

  onDestroy(() => stopStrumIf(id));

  const isCount = (s: string) => /^\d+$/.test(s);
</script>

{#snippet grid(p: StrumPattern, live: boolean)}
  {@const ts = patternTimeSig(p, timeSig)}
  {@const labels = countLabels(p, ts)}
  {@const starts = beatStarts(p, ts)}
  <div class="grid" style:--cell={cellPx(p)} role="img" aria-label="{p.name || 'Pattern'}: {patternSpoken(p)}" title={patternText(p, ts)}>
    {#each bars(p, ts) as bar, bi (bi)}
      <div class="bar">
        {#each bar as i (i)}
          {@const b = p.beats[i]}
          <div class="cell" class:gap={starts[i] && i !== bar[0]} class:now={live && strumPlayer.index === i} class:acc={b.accent}>
            <StrokeGlyph beat={b} />
            <span class="count" class:n={isCount(labels[i])}>{labels[i]}</span>
          </div>
        {/each}
      </div>
    {/each}
  </div>
{/snippet}

{#if cur}
  <section class="sp" class:stage={size === 'stage'} class:playing aria-label="Strumming pattern">
    <div class="head">
      <button class="play" onclick={toggle} aria-label={playing ? 'Stop the strumming pattern' : 'Play the strumming pattern'} title={playing ? 'Stop' : 'Hear the pattern'}
        ><Icon name={playing ? 'stop' : 'play'} size={size === 'stage' ? 18 : 13} filled={playing} /></button
      >
      {#if patterns.length > 1}
        <div class="parts" role="tablist" aria-label="Song part">
          {#each patterns as p, i (i)}
            <button role="tab" aria-selected={i === sel} class:on={i === sel} onclick={() => (sel = i)}>{p.name || `Pattern ${i + 1}`}</button>
          {/each}
        </div>
      {:else}
        <span class="name"><span class="cap">Strum</span>{#if cur.name}<span class="pname">{cur.name}</span>{/if}</span>
      {/if}
      <span class="tools">
        {#if strumChord}
          <button class="chord" onclick={nextChord} title="Chord to strum: tap for the next one, or tap a chord in the song" aria-label="Strumming {strumChord}. Next chord"
            >{strumChord}</button
          >
        {/if}
        <button class="tick" class:on={click} onclick={toggleClick} aria-pressed={click} aria-label="Metronome tick" title="Tick on each beat"
          ><Icon name="metronome" size={size === 'stage' ? 18 : 15} /></button
        >
      </span>
    </div>
    {@render grid(cur, playing)}
  </section>

  <!-- Paper gets every part, labelled. -->
  <section class="sp-print" aria-hidden="true">
    {#each patterns as p, i (i)}
      <div class="print-part">
        <span class="print-name">{p.name || (patterns.length > 1 ? `Pattern ${i + 1}` : 'Strum')}</span>
        {@render grid(p, false)}
      </div>
    {/each}
  </section>
{/if}

<style>
  .sp {
    --u: 1px;
    margin: 4px 0 16px;
    padding: 10px 12px 8px;
    border-radius: 14px;
    background: var(--surface);
    max-width: 100%;
  }
  .sp.stage {
    --u: 0.055em;
    --text: var(--s-text);
    --muted: var(--s-muted);
    --chord: var(--s-chord);
    margin: 0 0 0.6em;
    padding: 0.35em 0.5em 0.3em;
    background: transparent;
    break-inside: avoid;
  }
  .head {
    display: flex;
    align-items: center;
    gap: calc(var(--u) * 8);
    min-width: 0;
    margin-bottom: calc(var(--u) * 6);
  }
  .play {
    flex: none;
    display: grid;
    place-items: center;
    width: calc(var(--u) * 30);
    height: calc(var(--u) * 30);
    border-radius: 50%;
    border: 0;
    padding: 0;
    padding-left: 2px;
    background: var(--accent-soft);
    color: var(--accent);
    cursor: pointer;
    transition:
      background 0.15s,
      transform 0.1s;
  }
  .playing .play {
    padding-left: 0;
    background: var(--accent);
    color: var(--accent-ink);
  }
  .play:active {
    transform: scale(0.94);
  }
  .stage .play {
    width: 1.6em;
    height: 1.6em;
  }
  .name {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
    font-size: 13px;
  }
  .stage .name {
    font-size: 0.7em;
  }
  .cap {
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .stage .cap {
    font-size: 0.85em;
  }
  .pname {
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .parts {
    display: flex;
    gap: 2px;
    flex: 1 1 auto;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 2px;
    margin: -2px;
  }
  .parts::-webkit-scrollbar {
    display: none;
  }
  .parts button {
    flex: none;
    border: 0;
    background: none;
    color: var(--muted);
    font-size: 13px;
    font-weight: 500;
    padding: 4px 10px;
    border-radius: 999px;
    cursor: pointer;
    white-space: nowrap;
    max-width: 16em;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .stage .parts button {
    font-size: 0.7em;
  }
  .parts button:hover {
    color: var(--text);
  }
  .parts button.on {
    background: var(--surface-2);
    color: var(--text);
    font-weight: 600;
  }
  .tools {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
    flex: none;
  }
  .chord {
    border: 0;
    background: none;
    color: var(--chord);
    font-weight: 700;
    font-size: 14px;
    padding: 3px 8px;
    border-radius: 8px;
    cursor: pointer;
  }
  .stage .chord {
    font-size: 0.75em;
  }
  .chord:hover {
    background: var(--hover);
  }
  .tick {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--muted);
    cursor: pointer;
    opacity: 0.7;
  }
  .stage .tick {
    width: 1.5em;
    height: 1.5em;
  }
  .tick:hover {
    opacity: 1;
    background: var(--hover);
  }
  .tick.on {
    color: var(--accent);
    opacity: 1;
  }

  .grid {
    display: flex;
    flex-wrap: wrap;
    gap: calc(var(--u) * 4) calc(var(--u) * 16);
  }
  .bar {
    display: flex;
  }
  .cell {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: calc(var(--u) * var(--cell));
    padding: calc(var(--u) * 3) 0 calc(var(--u) * 2);
    border-radius: calc(var(--u) * 7);
    color: color-mix(in srgb, var(--text) 82%, transparent);
    transition:
      background 0.08s,
      color 0.08s;
  }
  .cell.gap {
    margin-left: calc(var(--u) * 5);
  }
  .cell.acc {
    color: var(--accent);
  }
  .cell.now {
    background: color-mix(in srgb, var(--accent) 24%, transparent);
    color: var(--accent);
  }
  .cell :global(svg) {
    width: calc(var(--u) * min(18, var(--cell) - 2));
    height: calc(var(--u) * 26);
  }
  .count {
    margin-top: calc(var(--u) * 2);
    height: calc(var(--u) * 14);
    font-size: calc(var(--u) * 11);
    line-height: calc(var(--u) * 14);
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    opacity: 0.75;
  }
  .count.n {
    color: var(--text);
    font-weight: 600;
    opacity: 0.9;
  }
  .cell.now .count {
    color: var(--accent);
    opacity: 1;
  }

  .sp-print {
    display: none;
  }

  @media (max-width: 400px) {
    .sp {
      padding: 8px 8px 6px;
      margin-left: -4px;
      margin-right: -4px;
    }
    .grid {
      column-gap: calc(var(--u) * 12);
    }
  }

  @media print {
    .sp {
      display: none !important;
    }
    .sp-print {
      display: flex;
      flex-wrap: wrap;
      gap: 6pt 22pt;
      margin: 0 0 10pt;
      break-inside: avoid;
      --u: 0.8px;
    }
    .print-part {
      display: flex;
      flex-direction: column;
      gap: 2pt;
    }
    .print-name {
      font-size: 8.5pt;
      font-weight: 600;
      color: var(--muted);
    }
    .sp-print .cell.acc {
      color: #000;
    }
  }
</style>
