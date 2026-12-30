<script lang="ts">
  // Edits a song's strumming patterns: parts (add, rename, remove), the grid
  // (eighths, sixteenths, triplets, time signature, bars), strokes (tap a
  // cell: down → up → muted → none; accent mode taps accents) and presets.
  import { onDestroy, untrack } from 'svelte';
  import type { Instrument } from '../lib/chorddb';
  import {
    barCount,
    bars,
    beatStarts,
    blankPattern,
    countLabels,
    cycleBeat,
    fromPreset,
    MAX_PATTERNS,
    nextPartName,
    patternTimeSig,
    playBpm,
    PRESETS,
    regrid,
    setBarCount,
    slotsPerBeat,
    toggleAccent,
    type StrumPattern,
    type Subdivision,
  } from '../lib/strum';
  import { playStrum, stopStrumIf, strumPlayer } from '../lib/audio/strumplayer.svelte';
  import StrokeGlyph from './StrokeGlyph.svelte';
  import Icon from './Icon.svelte';

  let {
    patterns = $bindable(),
    timeSig = '',
    bpm = null,
    chords = [],
    instrument,
  }: {
    patterns: StrumPattern[];
    /** The song's time signature, as typed in the form. */
    timeSig?: string;
    bpm?: number | null;
    chords?: string[];
    instrument: Instrument;
  } = $props();

  const PLAYER = 'editor';
  const TIME_CHOICES = ['', '4/4', '3/4', '6/8', '2/4', '12/8'];
  const GRIDS: { sub: Subdivision; triplet: boolean; label: string; title: string }[] = [
    { sub: 4, triplet: false, label: '♩', title: 'Quarter notes' },
    { sub: 8, triplet: false, label: '♪', title: 'Eighth notes' },
    { sub: 16, triplet: false, label: '16', title: 'Sixteenth notes' },
    { sub: 8, triplet: true, label: '3', title: 'Eighth-note triplets (shuffle, 6/8 feel)' },
  ];

  let sel = $state(0);
  let accentMode = $state(false);
  let presetsOpen = $state(false);
  let cur = $derived(patterns[sel] as StrumPattern | undefined);
  let ts = $derived(cur ? patternTimeSig(cur, timeSig) : null);
  let playing = $derived(strumPlayer.key === PLAYER);

  $effect(() => {
    if (sel >= patterns.length) sel = Math.max(0, patterns.length - 1);
  });

  function update(p: StrumPattern) {
    patterns = patterns.map((x, i) => (i === sel ? p : x));
  }

  function add(p?: StrumPattern) {
    if (patterns.length >= MAX_PATTERNS) return;
    const name = nextPartName(patterns.map((x) => x.name));
    patterns = [...patterns, p ? { ...p, name } : blankPattern(name, 8, timeSig)];
    sel = patterns.length - 1;
  }

  function remove() {
    if (!cur) return;
    stopStrumIf(PLAYER);
    patterns = patterns.filter((_, i) => i !== sel);
    sel = Math.max(0, sel - 1);
  }

  function move(dir: -1 | 1) {
    const j = sel + dir;
    if (!cur || j < 0 || j >= patterns.length) return;
    const next = [...patterns];
    [next[sel], next[j]] = [next[j], next[sel]];
    patterns = next;
    sel = j;
  }

  function tap(i: number) {
    if (!cur) return;
    const beats = cur.beats.map((b, j) => (j === i ? (accentMode ? toggleAccent(b) : cycleBeat(b, i)) : b));
    update({ ...cur, beats });
  }

  function applyPreset(id: string) {
    presetsOpen = false;
    const pr = PRESETS.find((x) => x.id === id);
    if (!pr) return;
    if (!cur) {
      add(fromPreset(pr, ''));
      return;
    }
    update(fromPreset(pr, cur.name));
  }

  function setGrid(sub: Subdivision, triplet: boolean) {
    if (cur) update(regrid(cur, { subdivision: sub, triplet }, timeSig));
  }

  function run() {
    if (!cur || !ts) return stopStrumIf(PLAYER);
    playStrum({ key: PLAYER, pattern: cur, ts, bpm: playBpm(cur, bpm), instrument, capo: 0, chord: () => chords[0] ?? 'G' });
  }
  function play() {
    if (playing) stopStrumIf(PLAYER);
    else run();
  }
  // Edits while playing are heard straight away.
  $effect(() => {
    void [cur, bpm, timeSig];
    if (untrack(() => playing)) untrack(run);
  });
  onDestroy(() => stopStrumIf(PLAYER));

  const isCount = (s: string) => /^\d+$/.test(s);
</script>

<div class="pe">
  {#if !patterns.length}
    <div class="empty">
      <p>No strumming pattern yet. Start from scratch or from a common one:</p>
      <div class="chips">
        <button class="btn" onclick={() => add()}><Icon name="plus" size={14} /> Blank pattern</button>
        {#each PRESETS.slice(0, 6) as pr (pr.id)}
          <button class="btn ghost chip" onclick={() => applyPreset(pr.id)} title={pr.hint}>{pr.label}</button>
        {/each}
      </div>
    </div>
  {:else}
    <div class="parts" role="tablist" aria-label="Song parts">
      {#each patterns as p, i (i)}
        <button role="tab" aria-selected={i === sel} class:on={i === sel} onclick={() => (sel = i)}>{p.name || `Pattern ${i + 1}`}</button>
      {/each}
      {#if patterns.length < MAX_PATTERNS}
        <button class="add" onclick={() => add(cur ? { ...cur } : undefined)} title="Add a part (starts as a copy of this one)"><Icon name="plus" size={14} /> Part</button>
      {/if}
    </div>

    {#if cur && ts}
      <div class="row">
        <label class="name">
          <span class="sr">Part name</span>
          <input class="input" value={cur.name} maxlength="40" placeholder="Part name (Verse, Chorus…)" oninput={(e) => update({ ...cur!, name: e.currentTarget.value })} />
        </label>
        <div class="seg" role="radiogroup" aria-label="Grid">
          {#each GRIDS as g (g.label)}
            <button
              role="radio"
              aria-checked={cur.subdivision === g.sub && cur.triplet === g.triplet}
              class:on={cur.subdivision === g.sub && cur.triplet === g.triplet}
              title={g.title}
              onclick={() => setGrid(g.sub, g.triplet)}>{g.label}</button
            >
          {/each}
        </div>
        <label class="time" title="Time signature (Song = the song's)">
          <span class="sr">Time signature</span>
          <select class="input" value={cur.time_sig} onchange={(e) => update(regrid(cur!, { time_sig: e.currentTarget.value }, timeSig))}>
            {#each TIME_CHOICES as t (t)}<option value={t}>{t || `Song (${timeSig || '4/4'})`}</option>{/each}
          </select>
        </label>
        <div class="seg bars" aria-label="Bars">
          <button onclick={() => update(setBarCount(cur!, barCount(cur!, timeSig) - 1, timeSig))} aria-label="Fewer bars" disabled={barCount(cur, timeSig) <= 1}
            ><Icon name="minus" size={14} /></button
          >
          <span class="seg-val">{barCount(cur, timeSig)} bar{barCount(cur, timeSig) === 1 ? '' : 's'}</span>
          <button onclick={() => update(setBarCount(cur!, barCount(cur!, timeSig) + 1, timeSig))} aria-label="More bars" disabled={barCount(cur, timeSig) >= 4}
            ><Icon name="plus" size={14} /></button
          >
        </div>
      </div>

      {@const labels = countLabels(cur, ts)}
      {@const starts = beatStarts(cur, ts)}
      {@const per = Number.isInteger(slotsPerBeat(cur, ts)) ? slotsPerBeat(cur, ts) : 3}
      <div class="cells" class:accenting={accentMode}>
        {#each bars(cur, ts) as bar, bi (bi)}
          <div class="bar">
            {#each Array.from({ length: Math.ceil(bar.length / per) }, (_, g) => bar.slice(g * per, g * per + per)) as group, gi (gi)}
              <div class="beat">
                {#each group as i (i)}
                  {@const b = cur.beats[i]}
                  <button
                    class="cell"
                    class:acc={b.accent}
                    class:down={starts[i]}
                    class:now={playing && strumPlayer.index === i}
                    onclick={() => tap(i)}
                    aria-label="{labels[i] || 'slot'}: {b.stroke === '-' ? 'no strum' : b.stroke}{b.mute ? ' muted' : ''}{b.accent ? ' accented' : ''}"
                  >
                    <StrokeGlyph beat={b} />
                    <span class="count" class:n={isCount(labels[i])}>{labels[i]}</span>
                  </button>
                {/each}
              </div>
            {/each}
          </div>
        {/each}
      </div>

      <div class="row actions">
        <button class="btn play" class:on={playing} onclick={play} title="Hear it on {chords[0] ?? 'G'}"
          ><Icon name={playing ? 'stop' : 'play'} size={13} filled={playing} /> {playing ? 'Stop' : 'Play'}</button
        >
        <button class="btn" class:on={accentMode} onclick={() => (accentMode = !accentMode)} aria-pressed={accentMode} title="Tap cells to accent them">
          <b>&gt;</b> Accents
        </button>
        <div class="menuwrap">
          <button class="btn" onclick={() => (presetsOpen = !presetsOpen)} aria-expanded={presetsOpen}>Presets</button>
          {#if presetsOpen}
            <div class="menu" role="menu">
              {#each PRESETS as pr (pr.id)}
                <button role="menuitem" onclick={() => applyPreset(pr.id)}><span>{pr.label}</span><span class="muted mono">{pr.hint}</span></button>
              {/each}
            </div>
          {/if}
        </div>
        <span class="spacer"></span>
        <span class="part-actions">
          {#if patterns.length > 1}
            <button class="btn ghost icon" onclick={() => move(-1)} disabled={sel === 0} aria-label="Move part left"><Icon name="chevron-left" size={15} /></button>
            <button class="btn ghost icon" onclick={() => move(1)} disabled={sel === patterns.length - 1} aria-label="Move part right"
              ><Icon name="chevron-right" size={15} /></button
            >
          {/if}
          <button class="btn ghost danger" onclick={remove}>Remove part</button>
        </span>
      </div>
      <p class="help muted">Tap a cell: down, up, muted (chuck), none.{accentMode ? ' Accent mode: taps add or remove accents.' : ''}</p>
    {/if}
  {/if}
</div>

<style>
  .pe {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .empty p {
    margin: 0 0 8px;
    color: var(--muted);
    font-size: 14px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    background: var(--surface-2);
  }
  .parts {
    display: flex;
    gap: 4px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .parts button {
    flex: none;
    border: 0;
    background: none;
    color: var(--muted);
    font: 500 13px var(--font-ui);
    padding: 5px 12px;
    border-radius: 999px;
    cursor: pointer;
    white-space: nowrap;
  }
  .parts button.on {
    background: var(--surface-2);
    color: var(--text);
    font-weight: 600;
  }
  .parts .add {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--accent);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .name {
    flex: 1 1 180px;
    display: flex;
  }
  .name .input {
    width: 100%;
    height: 34px;
  }
  .time .input {
    height: 34px;
    padding: 0 8px;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .seg {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    gap: 2px;
    border-radius: 10px;
    background: var(--surface-2);
  }
  .seg button {
    all: unset;
    display: grid;
    place-items: center;
    min-width: 30px;
    height: 28px;
    padding: 0 6px;
    box-sizing: border-box;
    border-radius: 7px;
    font: 600 13px var(--font-ui);
    color: var(--muted);
    cursor: pointer;
  }
  .seg button:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .seg button.on {
    background: var(--bg);
    color: var(--text);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  }
  .seg-val {
    font: 600 12.5px var(--font-ui);
    padding: 0 4px;
    min-width: 44px;
    text-align: center;
  }

  .cells {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 18px;
    padding: 4px 0;
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 8px;
  }
  .beat {
    display: flex;
    gap: 2px;
  }
  .cell {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 56px;
    padding: 4px 0 2px;
    border: 0;
    border-radius: 9px;
    background: var(--surface-2);
    color: color-mix(in srgb, var(--text) 85%, transparent);
    cursor: pointer;
    transition:
      background 0.1s,
      transform 0.08s;
    -webkit-tap-highlight-color: transparent;
  }
  .cell:hover {
    background: var(--hover);
  }
  .cell:active {
    transform: scale(0.94);
  }
  .cell.acc {
    color: var(--accent);
  }
  .cell.now {
    color: var(--accent);
  }
  .accenting .cell {
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 35%, transparent);
  }
  .cell :global(svg) {
    width: 18px;
    height: 26px;
  }
  .count {
    font-size: 11px;
    line-height: 14px;
    height: 14px;
    color: var(--muted);
  }
  .count.n {
    color: var(--text);
    font-weight: 600;
  }
  .actions .spacer {
    flex: 1;
  }
  .part-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-left: auto;
  }
  .cell.now {
    background: color-mix(in srgb, var(--accent) 24%, transparent);
  }
  .play {
    min-width: 76px;
  }
  .menuwrap {
    position: relative;
  }
  .menu {
    position: absolute;
    z-index: 30;
    bottom: calc(100% + 6px);
    left: 0;
    display: flex;
    flex-direction: column;
    min-width: 250px;
    padding: 6px;
    border-radius: 12px;
    background: var(--surface);
    box-shadow:
      0 0 0 1px var(--line),
      0 12px 32px rgb(0 0 0 / 0.3);
  }
  .menu button {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    border: 0;
    background: none;
    padding: 7px 10px;
    border-radius: 8px;
    font-size: 14px;
    text-align: left;
    cursor: pointer;
  }
  .menu button:hover {
    background: var(--hover);
  }
  .mono {
    font-family: var(--font-mono);
    font-size: 11.5px;
  }
  .help {
    margin: 0;
    font-size: 12.5px;
  }
  @media (max-width: 480px) {
    .cell {
      width: 34px;
      height: 54px;
    }
    .bar {
      gap: 6px;
    }
  }
</style>
