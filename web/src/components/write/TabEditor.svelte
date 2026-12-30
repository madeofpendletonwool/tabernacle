<script lang="ts">
  // The tab editor: a grid of strings and steps, a cursor, and the keyboard
  // as Guitar Pro has it. Type a fret (two digits run together: 1 2 → 12),
  // arrows move (← → along the grid by the note value, ↑ ↓ across strings),
  // Shift+1…6 picks the note value (whole … thirty-second), . dots it,
  // T makes it a triplet; - puts a rest, Delete takes a note out, L ties a
  // note to the one before; h p / \ b r ~ x m < mark techniques (m: palm
  // mute, <: harmonic). Shift+← → selects; + − transpose it, Alt+↑ ↓ move it
  // to another string, F plays a note elsewhere on the neck. ⌘C ⌘V copy and
  // paste a bar, ⌘D duplicates it, ⌘I puts an empty bar in, ⌘⌫ takes one
  // out; ⌘Z / ⇧⌘Z undo and redo. Each note sounds as it's typed.
  import { playNotes as sound, unlockAudio } from '../../lib/audio/engine';
  import { prefs } from '../../lib/settings.svelte';
  import { TECHS, type Riff, type Tech } from '../../lib/write/types';
  import {
    barTicks,
    beatAt,
    combineDigits,
    copyBars,
    cyclePosition,
    deleteAt,
    deleteBars,
    deleteRange,
    duplicateBar,
    enterFret,
    enterRest,
    insertBars,
    moveToString,
    noteAt,
    pasteBars,
    pitchOf,
    riffLength,
    setBend,
    setDuration,
    soundingAt,
    toggleTech,
    toggleTie,
    transposeRange,
    UndoStack,
    VALUE_KEYS,
    valueOf,
    valueTicks,
    type Clip,
    type Cursor,
    type NoteValue,
    type Range,
  } from '../../lib/write/tab/tabedit';
  import Icon from '../Icon.svelte';

  let {
    riff,
    readOnly = false,
    playTick = -1,
    onchange,
    onplay,
  }: {
    riff: Riff;
    readOnly?: boolean;
    /** Where the jam is in this riff (ticks), or -1. */
    playTick?: number;
    onchange: (r: Riff) => void;
    onplay?: () => void;
  } = $props();

  const COL = 22; // px a grid step
  const ROW = 20;
  const LEFT = 26;

  let cursor = $state<Cursor>({ tick: 0, string: 1 });
  let value = $state<NoteValue>({ value: 8 });
  let anchor = $state<number | null>(null);
  let lastDigit: { fret: number; at: number; tick: number; string: number } | null = null;
  let clip: Clip | null = null;
  const undo = new UndoStack<Riff>();
  let canUndo = $state(false);
  let canRedo = $state(false);
  let el = $state<HTMLDivElement | null>(null);

  let strings = $derived(riff.tuning.length);
  let entry = $derived(valueTicks(value, riff.den) ?? 3);
  /** Grid step: sixteenths, or sixteenth triplets when a triplet value is picked. */
  let grid = $derived(Math.max(1, Math.round((12 * riff.den) / (value.triplet ? 24 : 16))));
  let plain = $derived(Math.max(1, Math.round((12 * riff.den) / 16)));
  let px = $derived(COL / plain);
  let total = $derived(riffLength(riff));
  let width = $derived(LEFT + total * px + COL * 2);
  let range = $derived<Range | null>(anchor === null ? null : { from: Math.min(anchor, cursor.tick), to: Math.max(anchor, cursor.tick) + grid });
  let here = $derived(noteAt(riff, cursor));
  let sounding = $derived(here ?? soundingAt(riff, cursor));
  let bar = $derived(Math.floor(cursor.tick / barTicks(riff)));
  const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
  const VALUE_LABEL: Record<number, string> = { 1: 'Whole', 2: 'Half', 4: 'Quarter', 8: 'Eighth', 16: 'Sixteenth', 32: '32nd' };
  let status = $derived.by(() => {
    const v = here ? valueOf(here.dur, riff.den) : value;
    const name = `${VALUE_LABEL[v.value]}${v.dot ? ' dotted' : ''}${v.triplet ? ' triplet' : ''}`;
    const beat = Math.floor((cursor.tick % barTicks(riff)) / 12) + 1;
    return `Bar ${bar + 1} · beat ${beat} · string ${cursor.string} (${NAMES[riff.tuning[strings - cursor.string] % 12]}) · ${here ? `fret ${here.fret ?? '?'}, ${name}` : `${name} next`}`;
  });

  function pluck(midi: number) {
    if (!prefs.sound || !unlockAudio()) return;
    sound([midi], { timbre: riff.inst === 'bass' ? 'bass' : 'guitar', style: 'strum', volume: prefs.volume });
  }

  function apply(next: Riff) {
    if (next === riff) return;
    undo.push(riff);
    canUndo = true;
    canRedo = false;
    onchange(next);
  }

  function history(dir: -1 | 1) {
    const r = dir < 0 ? undo.undo(riff) : undo.redo(riff);
    if (r) onchange(r);
    canUndo = undo.canUndo;
    canRedo = undo.canRedo;
  }

  const snap = (t: number) => Math.max(0, Math.min(total, Math.round(t / grid) * grid));
  function moveTo(tick: number, extend = false) {
    if (extend && anchor === null) anchor = cursor.tick;
    if (!extend) anchor = null;
    cursor = { ...cursor, tick: snap(tick) };
    scrollIntoView();
  }
  function scrollIntoView() {
    if (!el) return;
    const x = LEFT + cursor.tick * px;
    if (x < el.scrollLeft + 30) el.scrollLeft = Math.max(0, x - 60);
    else if (x > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = x - el.clientWidth + 80;
  }

  function typeDigit(d: number) {
    const now = performance.now();
    const prev = lastDigit && now - lastDigit.at < 700 && lastDigit.tick === cursor.tick && lastDigit.string === cursor.string ? lastDigit.fret : null;
    const { fret } = combineDigits(prev, d);
    const next = enterFret(riff, cursor, fret, here && prev !== null ? here.dur : entry);
    apply(next);
    lastDigit = { fret, at: now, tick: cursor.tick, string: cursor.string };
    pluck(pitchOf(next, cursor.string, fret));
  }

  function setValue(v: NoteValue) {
    value = v;
    const t = valueTicks(v, riff.den);
    if (t && beatAt(riff, cursor.tick).length) apply(setDuration(riff, cursor.tick, t));
  }

  const TECH_KEYS: Record<string, Tech> = Object.fromEntries(TECHS.map((t) => [t.key, t.id]));

  function key(e: KeyboardEvent) {
    if (readOnly) return;
    const k = e.key;
    const mod = e.metaKey || e.ctrlKey;
    let done = true;
    if (mod && (k === 'z' || k === 'Z')) history(e.shiftKey ? 1 : -1);
    else if (mod && k === 'y') history(1);
    else if (mod && k === 'c') clip = copyBars(riff, bar, bar + 1);
    else if (mod && k === 'v') clip && apply(pasteBars(riff, bar, clip));
    else if (mod && k === 'd') apply(duplicateBar(riff, bar));
    else if (mod && k === 'i') apply(insertBars(riff, bar));
    else if (mod && (k === 'Backspace' || k === 'Delete')) {
      apply(deleteBars(riff, bar, bar + 1));
      moveTo(Math.min(cursor.tick, riffLength(riff) - barTicks(riff)));
    } else if (mod) done = false;
    else if (e.code.startsWith('Digit') && (e.shiftKey || e.altKey)) {
      const v = VALUE_KEYS[e.code.slice(5)];
      if (v) setValue({ value: v, dot: value.dot, triplet: value.triplet });
      else done = false;
    } else if (/^[0-9]$/.test(k)) typeDigit(+k);
    else if (k === 'ArrowRight') moveTo(cursor.tick + (e.shiftKey ? grid : here ? here.dur : entry), e.shiftKey);
    else if (k === 'ArrowLeft') moveTo(cursor.tick - (e.shiftKey ? grid : entry), e.shiftKey);
    else if ((k === 'ArrowUp' || k === 'ArrowDown') && e.altKey) {
      const r = range ?? { from: cursor.tick, to: cursor.tick + 1 };
      apply(moveToString(riff, r, k === 'ArrowUp' ? -1 : 1));
      cursor = { ...cursor, string: Math.max(1, Math.min(strings, cursor.string + (k === 'ArrowUp' ? -1 : 1))) };
    } else if (k === 'ArrowUp') cursor = { ...cursor, string: Math.max(1, cursor.string - 1) };
    else if (k === 'ArrowDown') cursor = { ...cursor, string: Math.min(strings, cursor.string + 1) };
    else if (k === 'Home') moveTo(bar * barTicks(riff));
    else if (k === 'End') moveTo((bar + 1) * barTicks(riff) - grid);
    else if (k === '.') setValue({ ...value, dot: !value.dot, triplet: false });
    else if (k === 't' || k === 'T') setValue({ ...value, triplet: !value.triplet, dot: false });
    else if (k === '-') {
      apply(enterRest(riff, cursor.tick, entry));
      moveTo(cursor.tick + entry);
    } else if (k === 'Delete' || k === 'Backspace') {
      if (range) apply(deleteRange(riff, range));
      else apply(deleteAt(riff, cursor));
    } else if (k === 'l' || k === 'L') apply(toggleTie(riff, cursor));
    else if (k === '+' || k === '=') apply(transposeRange(riff, range ?? { from: cursor.tick, to: cursor.tick + 1 }, 1));
    else if (k === '_' || (k === '-' && e.altKey)) apply(transposeRange(riff, range ?? { from: cursor.tick, to: cursor.tick + 1 }, -1));
    else if (k === 'f' || k === 'F') {
      const { riff: r, cursor: c } = cyclePosition(riff, cursor);
      apply(r);
      cursor = c;
    } else if (k === 'Enter' || k === ' ') onplay?.();
    else if (k === 'Escape') anchor = null;
    else if (TECH_KEYS[k]) {
      apply(toggleTech(riff, cursor, TECH_KEYS[k]));
      if (TECH_KEYS[k] === 'b' || TECH_KEYS[k] === 'r') {
        const n = noteAt(riff, cursor);
        if (n) pluck(n.midi);
      }
    } else done = false;
    if (done) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function click(e: MouseEvent) {
    const svg = e.currentTarget as SVGSVGElement;
    const r = svg.getBoundingClientRect();
    const x = e.clientX - r.left - LEFT;
    const y = e.clientY - r.top - 6;
    if (x < 0) return;
    const string = Math.max(1, Math.min(strings, Math.floor(y / ROW) + 1));
    const tick = Math.floor(x / px / grid) * grid;
    if (e.shiftKey) {
      if (anchor === null) anchor = cursor.tick;
    } else anchor = null;
    cursor = { tick: Math.max(0, Math.min(total, tick)), string };
    el?.focus();
  }

  const techLabel = (t: Tech, bend?: number) => (t === 'b' || t === 'r' ? `${t}${bend && bend !== 2 ? (bend === 1 ? '½' : bend / 2) : ''}` : t === 'pm' ? 'PM' : t === '<>' ? '◇' : t);
</script>

<div class="tabedit">
  <div class="bar">
    <div class="values" role="group" aria-label="Note value">
      {#each [1, 2, 4, 8, 16] as const as v, i (v)}
        <button class="btn sm" class:on={value.value === v} title="{VALUE_LABEL[v]} (Shift+{i + 1})" disabled={readOnly} onclick={() => setValue({ ...value, value: v })}>{['1', '½', '¼', '⅛', '1/16'][i]}</button>
      {/each}
      <button class="btn sm" class:on={value.dot} title="Dotted (.)" disabled={readOnly} onclick={() => setValue({ ...value, dot: !value.dot, triplet: false })}>·</button>
      <button class="btn sm" class:on={value.triplet} title="Triplet (T)" disabled={readOnly} onclick={() => setValue({ ...value, triplet: !value.triplet, dot: false })}>3</button>
    </div>
    <div class="techs" role="group" aria-label="Techniques">
      {#each TECHS as t (t.id)}
        <button class="btn sm" class:on={here?.tech?.includes(t.id)} title="{t.label} ({t.key})" disabled={readOnly || !here} onclick={() => (apply(toggleTech(riff, cursor, t.id)), el?.focus())}>{t.id === 'pm' ? 'PM' : t.id === '<>' ? '◇' : t.id}</button>
      {/each}
      {#if here?.tech?.some((t) => t === 'b' || t === 'r')}
        <select class="bend" aria-label="Bend" value={String(here.bend ?? 2)} onchange={(e) => apply(setBend(riff, cursor, +(e.currentTarget as HTMLSelectElement).value))}>
          <option value="1">½</option>
          <option value="2">Full</option>
          <option value="3">1½</option>
          <option value="4">2</option>
        </select>
      {/if}
      <button class="btn sm" class:on={here?.tie} title="Tie to the note before (L)" disabled={readOnly || !here} onclick={() => (apply(toggleTie(riff, cursor)), el?.focus())}>⌒</button>
    </div>
    <span class="grow"></span>
    <button class="btn ghost icon sm" title="Undo (⌘Z)" aria-label="Undo" disabled={!canUndo} onclick={() => history(-1)}><Icon name="undo" size={14} /></button>
    <button class="btn ghost icon sm" title="Redo (⇧⌘Z)" aria-label="Redo" disabled={!canRedo} onclick={() => history(1)}><Icon name="redo" size={14} /></button>
  </div>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div class="grid" bind:this={el} tabindex="0" role="application" aria-label="Tab editor. {status}" onkeydown={key}>
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <svg width={width} height={strings * ROW + 12} onclick={click}>
      {#if range}
        <rect class="sel" x={LEFT + range.from * px} y="2" width={(range.to - range.from) * px} height={strings * ROW + 8} rx="4" />
      {/if}
      {#each Array.from({ length: Math.ceil(total / plain) }, (_, i) => i) as c (c)}
        {#if (c * plain) % 12 === 0}
          <rect class="beat" class:odd={Math.floor((c * plain) / 12) % 2 === 1} x={LEFT + c * plain * px} y="4" width={12 * px} height={strings * ROW + 4} />
        {/if}
      {/each}
      {#each Array.from({ length: strings }, (_, s) => s) as s (s)}
        <line x1={LEFT} x2={LEFT + total * px} y1={6 + s * ROW + ROW / 2} y2={6 + s * ROW + ROW / 2} class="str" />
        <text x="4" y={6 + s * ROW + ROW / 2 + 4} class="sname">{NAMES[riff.tuning[strings - 1 - s] % 12]}</text>
      {/each}
      {#each Array.from({ length: riff.bars + 1 }, (_, b) => b) as b (b)}
        <line x1={LEFT + b * barTicks(riff) * px} x2={LEFT + b * barTicks(riff) * px} y1="4" y2={strings * ROW + 8} class="barl" />
        {#if b < riff.bars}<text class="barn" x={LEFT + b * barTicks(riff) * px + 3} y={strings * ROW + 11}>{b + 1}</text>{/if}
      {/each}
      {#if !readOnly}
        <rect class="cursor" class:empty={!here} x={LEFT + cursor.tick * px} y={6 + (cursor.string - 1) * ROW} width={Math.max(COL - 4, (here?.dur ?? entry) * px - 2)} height={ROW} rx="5" />
      {/if}
      {#each riff.notes as n, i (i)}
        {#if n.string !== undefined}
          {@const y = 6 + (n.string - 1) * ROW}
          {@const x = LEFT + n.start * px}
          <rect class="len" x={x + 2} y={y + ROW / 2 - 1} width={Math.max(2, n.dur * px - 6)} height="2" rx="1" />
          <g class="note" class:tie={n.tie} class:dead={n.tech?.includes('x')}>
            <rect x={x + 1} y={y + 3} width={String(n.fret).length > 1 ? 19 : 13} height={ROW - 6} rx="4" />
            <text x={x + 4} y={y + ROW / 2 + 4}>{n.tie ? `(${n.fret})` : n.tech?.includes('x') ? 'x' : n.fret}</text>
          </g>
          {#if n.tech?.some((t) => t !== 'x')}
            <text class="tech" x={x + (String(n.fret).length > 1 ? 21 : 15)} y={y + 8}>{n.tech.filter((t) => t !== 'x').map((t) => techLabel(t, n.bend)).join(' ')}</text>
          {/if}
        {/if}
      {/each}
      {#if playTick >= 0}<line x1={LEFT + playTick * px} x2={LEFT + playTick * px} y1="0" y2={strings * ROW + 10} class="play" />{/if}
    </svg>
  </div>
  <div class="foot">
    <span class="muted small">{status}{range ? ` · ${Math.round(((range.to - range.from) / 12) * 10) / 10} beats picked` : ''}</span>
    <span class="grow"></span>
    {#if !readOnly}
      <button class="btn ghost sm" title="Copy this bar (⌘C)" onclick={() => (clip = copyBars(riff, bar, bar + 1))}><Icon name="copy" size={13} /> Bar</button>
      <button class="btn ghost sm" title="Paste over this bar (⌘V)" onclick={() => clip && apply(pasteBars(riff, bar, clip))}>Paste</button>
      <button class="btn ghost sm" title="Duplicate this bar (⌘D)" onclick={() => apply(duplicateBar(riff, bar))}>Duplicate</button>
      <button class="btn ghost sm" title="An empty bar before this one (⌘I)" onclick={() => apply(insertBars(riff, bar))}><Icon name="plus" size={13} /> Bar</button>
      <button class="btn ghost sm" title="Take this bar out (⌘⌫)" disabled={riff.bars < 2} onclick={() => apply(deleteBars(riff, bar, bar + 1))}><Icon name="minus" size={13} /> Bar</button>
    {/if}
  </div>
  {#if !readOnly}
    <p class="keys muted small">
      Type frets · ← → ↑ ↓ move · Shift+1–5 whole…sixteenth, <kbd>.</kbd> dot, <kbd>T</kbd> triplet · <kbd>-</kbd> rest · <kbd>L</kbd> tie · <kbd>h p / \ b r ~ x m &lt;</kbd> techniques · <kbd>+</kbd>/<kbd>_</kbd> transpose · <kbd>⌥↑↓</kbd> string · <kbd>F</kbd> other position
    </p>
  {/if}
  {#if sounding && !here}<span class="sr">Ringing: fret {sounding.fret}</span>{/if}
</div>

<style>
  .tabedit {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .bar,
  .foot {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .values,
  .techs {
    display: flex;
    gap: 2px;
    background: var(--surface-2);
    border-radius: 10px;
    padding: 2px;
  }
  .values .btn,
  .techs .btn {
    min-width: 28px;
    padding: 0 6px;
    background: transparent;
    font-variant-numeric: tabular-nums;
  }
  .btn.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .bend {
    font-size: 12px;
    border: 0;
    border-radius: 8px;
    background: var(--surface);
    color: var(--text);
  }
  .grow {
    flex: 1;
  }
  .grid {
    overflow-x: auto;
    background: var(--surface-2);
    border-radius: 12px;
    padding: 4px 0;
    outline: none;
  }
  .grid:focus-visible {
    box-shadow: 0 0 0 2px var(--accent-soft);
  }
  svg {
    display: block;
    cursor: text;
  }
  .beat {
    fill: transparent;
  }
  .beat.odd {
    fill: color-mix(in srgb, var(--text) 3%, transparent);
  }
  .sel {
    fill: color-mix(in srgb, var(--accent) 16%, transparent);
  }
  .str {
    stroke: var(--muted);
    stroke-opacity: 0.35;
  }
  .barl {
    stroke: var(--muted);
    stroke-opacity: 0.6;
  }
  .barn {
    font-size: 9px;
    fill: var(--muted);
  }
  .sname {
    font-size: 10px;
    fill: var(--muted);
  }
  .cursor {
    fill: color-mix(in srgb, var(--accent) 22%, transparent);
    stroke: var(--accent);
    stroke-width: 1.5;
  }
  .grid:not(:focus) .cursor {
    stroke-opacity: 0.4;
    fill-opacity: 0.4;
  }
  .len {
    fill: color-mix(in srgb, var(--accent) 45%, transparent);
  }
  .note rect {
    fill: var(--surface);
  }
  .note text {
    font-size: 11px;
    font-weight: 650;
    fill: var(--text);
    font-variant-numeric: tabular-nums;
  }
  .note.tie text {
    fill: var(--muted);
  }
  .note.dead text {
    fill: var(--danger);
  }
  .tech {
    font-size: 9px;
    font-weight: 700;
    fill: var(--accent);
  }
  .play {
    stroke: var(--accent);
    stroke-width: 2;
  }
  .keys {
    margin: 0;
    line-height: 1.6;
  }
  kbd {
    font: inherit;
    font-size: 11px;
    background: var(--surface-2);
    border-radius: 4px;
    padding: 0 4px;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
</style>
