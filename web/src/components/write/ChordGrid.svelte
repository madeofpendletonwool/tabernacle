<script lang="ts" module>
  // Copied bars, shared by every grid on the page (and written to the
  // clipboard as text, "G D | Em C", to paste anywhere).
  let clip: string[][] | null = null;
</script>

<script lang="ts">
  // A section's chords: bars of beats (the time signature's top number), a
  // chord where it changes. Click a cell to type a chord (or drop the chord
  // picked in the helper); keys: arrows move, Tab goes to the next bar,
  // letters start a chord, Delete clears, Shift+arrows pick bars to copy
  // (Ctrl/Cmd+C, V), Shift+Delete removes bars, 1–7 put the key's chords in.
  import { tick } from 'svelte';
  import { barsText, cleanChord, copyBars, deleteBars, insertBars, parseProgression, pasteBars, setBarCount, setCell, soundingChords } from '../../lib/write/grid';

  let {
    bars,
    beats,
    carry = null,
    readOnly = false,
    brush = null,
    diatonic = [],
    playBar = -1,
    playCell = -1,
    onchange,
    onpick,
    onplay,
  }: {
    bars: string[][];
    beats: number;
    /** The chord ringing in from the section before (shown faint in leading empty cells). */
    carry?: string | null;
    readOnly?: boolean;
    /** The chord picked in the helper: clicking a cell puts it there. */
    brush?: string | null;
    /** The key's chords for the number keys 1–7. */
    diatonic?: string[];
    playBar?: number;
    playCell?: number;
    onchange: (bars: string[][], group?: string) => void;
    /** The chord at the focused cell (for the helper's "what next"). */
    onpick?: (chord: string | null) => void;
    onplay?: (chord: string, el: Element) => void;
  } = $props();

  let focus = $state<{ bar: number; beat: number } | null>(null);
  let anchor = $state<number | null>(null);
  let editing = $state(false);
  let text = $state('');
  let bad = $state(false);
  let root = $state<HTMLElement | null>(null);
  let input = $state<HTMLInputElement | null>(null);

  let sounding = $derived(soundingChords(bars, carry));
  let selFrom = $derived(focus && anchor !== null ? Math.min(anchor, focus.bar) : (focus?.bar ?? -1));
  let selTo = $derived(focus && anchor !== null ? Math.max(anchor, focus.bar) : (focus?.bar ?? -1));

  function cellAt(bar: number, beat: number) {
    return bars[bar]?.[beat] ?? '';
  }

  function moveTo(bar: number, beat: number, extend = false) {
    if (!bars.length) return;
    let b = bar;
    let k = beat;
    while (k < 0) {
      b--;
      k += beats;
    }
    while (k >= beats) {
      b++;
      k -= beats;
    }
    b = Math.max(0, Math.min(bars.length - 1, b));
    if (extend) anchor ??= focus?.bar ?? b;
    else anchor = null;
    focus = { bar: b, beat: k };
    onpick?.(sounding[b]?.[k] ?? null);
  }

  async function startEdit(initial?: string) {
    if (readOnly || !focus) return;
    editing = true;
    bad = false;
    text = initial ?? cellAt(focus.bar, focus.beat);
    await tick();
    input?.focus();
    if (initial === undefined) input?.select();
  }

  function put(chord: string, group = '') {
    if (!focus) return;
    onchange(setCell(bars, focus.bar, focus.beat, chord, beats), group);
  }

  function commit(then: 'stay' | 'next' | 'nextbar' | 'prev' = 'stay'): boolean {
    if (!focus) return true;
    const t = text.trim();
    if (/[\s|,]/.test(t)) {
      // Several chords typed: lay them out from this bar on.
      const p = parseProgression(t, beats);
      if (p.bad.length) {
        bad = true;
        return false;
      }
      onchange(pasteBars(bars, focus.bar, p.bars, beats));
      editing = false;
      moveTo(focus.bar + p.bars.length, 0);
      return true;
    }
    const c = cleanChord(t);
    if (c === null) {
      bad = true;
      return false;
    }
    if (c !== cellAt(focus.bar, focus.beat)) put(c);
    editing = false;
    if (then === 'next') moveTo(focus.bar, focus.beat + 1);
    else if (then === 'prev') moveTo(focus.bar, focus.beat - 1);
    else if (then === 'nextbar') nextBar();
    root?.focus();
    return true;
  }

  function nextBar() {
    if (!focus) return;
    if (focus.bar === bars.length - 1 && !readOnly) onchange(setBarCount(bars, bars.length + 1, beats));
    tick().then(() => moveTo(focus!.bar + 1, 0));
  }

  async function copy() {
    if (selFrom < 0) return;
    clip = copyBars(bars, selFrom, selTo + 1);
    try {
      await navigator.clipboard?.writeText(barsText(clip));
    } catch {}
  }

  function paste(fromText?: string) {
    if (!focus || readOnly) return;
    let src = clip;
    if (fromText !== undefined) {
      const p = parseProgression(fromText, beats);
      if (p.bars.length && !p.bad.length) src = p.bars;
    }
    if (!src) return;
    onchange(pasteBars(bars, focus.bar, src, beats));
  }

  function keydown(e: KeyboardEvent) {
    if (editing) return;
    if (!focus) {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter'].includes(e.key) && bars.length) {
        moveTo(0, 0);
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    const stop = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (mod && e.key === 'c') {
      stop();
      copy();
      return;
    }
    if (mod && e.key === 'x' && !readOnly) {
      stop();
      copy();
      onchange(deleteBars(bars, selFrom, selTo + 1));
      anchor = null;
      return;
    }
    if (mod) return; // ⌘V comes as a paste event; undo is the page's
    switch (e.key) {
      case 'ArrowRight':
        stop();
        return moveTo(focus.bar, focus.beat + 1, e.shiftKey);
      case 'ArrowLeft':
        stop();
        return moveTo(focus.bar, focus.beat - 1, e.shiftKey);
      case 'ArrowDown':
        stop();
        return moveTo(focus.bar + (e.shiftKey ? 1 : 4), focus.beat, e.shiftKey);
      case 'ArrowUp':
        stop();
        return moveTo(focus.bar - (e.shiftKey ? 1 : 4), focus.beat, e.shiftKey);
      case 'Tab':
        if (e.shiftKey) {
          if (focus.bar === 0) return;
          stop();
          return moveTo(focus.bar - 1, 0);
        }
        stop();
        return nextBar();
      case 'Enter':
        stop();
        return void startEdit();
      case 'Escape':
        anchor = null;
        focus = null;
        return;
      case 'Delete':
      case 'Backspace':
        if (readOnly) return;
        stop();
        if (e.shiftKey || anchor !== null) {
          onchange(deleteBars(bars, selFrom, selTo + 1));
          anchor = null;
          moveTo(Math.min(selFrom, bars.length - 2), 0);
        } else put('');
        return;
    }
    if (readOnly) return;
    if (/^[1-7]$/.test(e.key) && diatonic[Number(e.key) - 1]) {
      stop();
      const c = diatonic[Number(e.key) - 1];
      put(c);
      if (root) onplay?.(c, root);
      return moveTo(focus.bar, focus.beat + 1);
    }
    if (/^[A-Ga-g]$/.test(e.key) && !e.altKey) {
      stop();
      return void startEdit(e.key.toUpperCase());
    }
    if (e.key === 'n' || e.key === 'N') {
      stop();
      return void startEdit('N.C.');
    }
  }

  function clickCell(bar: number, beat: number, e: MouseEvent) {
    if (e.shiftKey && focus) return moveTo(bar, beat, true);
    const same = focus?.bar === bar && focus?.beat === beat;
    moveTo(bar, beat);
    root?.focus();
    if (readOnly) return;
    if (brush) {
      put(cellAt(bar, beat) === brush ? '' : brush);
      onplay?.(brush, e.currentTarget as Element);
      return;
    }
    if (same || !cellAt(bar, beat)) startEdit();
    const c = sounding[bar]?.[beat];
    if (c && cellAt(bar, beat)) onplay?.(c, e.currentTarget as Element);
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  class="grid"
  bind:this={root}
  tabindex="0"
  role="grid"
  aria-label="Chords, bar by bar"
  onkeydown={keydown}
  onpaste={(e) => {
    if (editing) return;
    const t = e.clipboardData?.getData('text/plain');
    e.preventDefault();
    paste(t);
  }}
  onfocusout={(e) => {
    if (!root?.contains(e.relatedTarget as Node)) {
      if (editing) commit();
    }
  }}
>
  {#each bars as bar, b (b)}
    <div class="bar" class:sel={b >= selFrom && b <= selTo && anchor !== null} class:playing={b === playBar} style="--n:{beats}" role="row">
      <span class="num">{b + 1}</span>
      {#each { length: beats } as _, k}
        {@const own = bar[k] ?? ''}
        {@const ring = sounding[b]?.[k]}
        {@const isFocus = focus?.bar === b && focus?.beat === k}
        <div
          class="cell"
          class:focus={isFocus}
          class:own={!!own}
          class:beat1={k === 0}
          class:now={b === playBar && k === playCell}
          role="gridcell"
          tabindex="-1"
          aria-label="Bar {b + 1} beat {k + 1}: {own || (ring ? `${ring} rings on` : 'empty')}"
          onclick={(e) => clickCell(b, k, e)}
          onkeydown={() => {}}
        >
          {#if isFocus && editing}
            <input
              bind:this={input}
              data-hold
              bind:value={text}
              class:bad
              spellcheck="false"
              autocomplete="off"
              autocapitalize="off"
              aria-label="Chord"
              oninput={() => (bad = false)}
              onkeydown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commit('next');
                } else if (e.key === 'Tab') {
                  e.preventDefault();
                  commit(e.shiftKey ? 'prev' : 'nextbar');
                } else if (e.key === 'Escape') {
                  editing = false;
                  root?.focus();
                }
              }}
            />
          {:else if own}
            <span class="chord">{own}</span>
          {:else if ring && k === 0}
            <span class="ring">{ring}</span>
          {:else if ring}
            <span class="dot">·</span>
          {/if}
        </div>
      {/each}
    </div>
  {/each}
  {#if !readOnly}
    <button
      class="add"
      title="Add a bar"
      onclick={() => {
        onchange(insertBars(bars, bars.length, [Array.from({ length: beats }, () => '')]));
        tick().then(() => moveTo(bars.length - 1, 0));
      }}>+ bar</button
    >
  {/if}
</div>

<style>
  .grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 6px;
    outline: none;
  }
  .grid:focus-visible {
    outline: 2px solid var(--accent-soft);
    outline-offset: 4px;
    border-radius: 8px;
  }
  .bar {
    position: relative;
    display: grid;
    grid-template-columns: repeat(var(--n), minmax(0, 1fr));
    background: var(--surface-2);
    border-radius: 8px;
    min-height: 44px;
    overflow: hidden;
    transition: background 0.15s;
  }
  .bar.sel {
    background: var(--accent-soft);
  }
  .bar.playing {
    background: color-mix(in srgb, var(--accent) 14%, var(--surface-2));
  }
  .num {
    position: absolute;
    top: 2px;
    left: 6px;
    font-size: 9.5px;
    color: var(--muted);
    opacity: 0.7;
    pointer-events: none;
  }
  .cell {
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    min-width: 0;
    padding: 12px 2px 4px;
    font-weight: 600;
    font-size: 14px;
    color: var(--chord);
    border-radius: 6px;
  }
  .cell:hover {
    background: var(--hover);
  }
  .cell.focus {
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .cell.now {
    background: color-mix(in srgb, var(--accent) 32%, transparent);
  }
  .chord {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ring {
    color: var(--muted);
    font-weight: 500;
    opacity: 0.6;
    font-size: 12.5px;
  }
  .dot {
    color: var(--muted);
    opacity: 0.5;
  }
  input {
    width: 100%;
    min-width: 0;
    border: 0;
    background: var(--surface);
    border-radius: 4px;
    text-align: center;
    font-weight: 600;
    color: var(--chord);
    outline: none;
    padding: 2px 0;
  }
  input.bad {
    color: var(--danger);
  }
  .add {
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    min-height: 44px;
    font-size: 13px;
  }
  .add:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  @media (max-width: 640px) {
    .grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
</style>
