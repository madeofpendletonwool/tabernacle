<script lang="ts">
  // Words with chords over them, a line at a time, in a monospaced font so a
  // chord sits over a letter exactly as the song text will have it. Pick a
  // chord in the helper and click a syllable to drop it there; drag chords
  // along the line; click the space above a line to type one. Typing
  // "[G]word" works too. Pasting a chord sheet ("chords over lyrics") reads
  // it, chords and all.
  import { tick } from 'svelte';
  import { attachChord, editText, inlineChords, joinLines, moveChord, parsePasted, rekey, removeChord, splitLine, type PastedSection } from '../../lib/write/lyrics';
  import { cleanChord } from '../../lib/write/grid';
  import type { LyricLine } from '../../lib/write/types';
  import type { Hint, LineA, SectionA } from '../../lib/lyrics/analysis';
  import { lyricTools, pointAt } from '../../lib/lyrics/tools.svelte';
  import Icon from '../Icon.svelte';

  let {
    lines,
    beats,
    brush = null,
    readOnly = false,
    placeholder = 'Words… (paste a chord sheet, or type [G] before a word)',
    sectionId = '',
    tools = false,
    analysis,
    hints = [],
    onchange: onlines,
    onpaste,
    onplay,
    ondismiss,
  }: {
    lines: LyricLine[];
    beats: number;
    brush?: string | null;
    readOnly?: boolean;
    placeholder?: string;
    /** For the lyric tools: which section this is, whether they're on, what they found. */
    sectionId?: string;
    tools?: boolean;
    analysis?: SectionA;
    hints?: Hint[];
    ondismiss?: (id: string) => void;
    onchange: (lines: LyricLine[], group?: string) => void;
    /** A pasted chord sheet with several sections (or bars of chords). */
    onpaste?: (sections: PastedSection[], at: number) => void;
    onplay?: (chord: string, el: Element) => void;
  } = $props();

  let view = $derived(lines.length ? lines : [{ text: '', chords: [] }]);
  // Each line keeps its input (and the focus in it) when others' changes put
  // lines in above it. One's own edits go by position, as they're made.
  let ours = false;
  let was: string[] = [];
  let ids: number[] = [];
  let nextId = 0;
  let keys = $derived.by(() => {
    const now = view.map((l) => l.text);
    ids = rekey(was, ids, now, ours, () => nextId++);
    was = now;
    ours = false;
    return ids;
  });
  function onchange(l: LyricLine[], group?: string) {
    ours = true;
    onlines(l, group);
  }
  let inputs: HTMLInputElement[] = $state([]);
  let probe = $state<HTMLElement | null>(null);
  let chordEdit = $state<{ line: number; at: number; text: string; i: number } | null>(null);
  let drag = $state<{ line: number; i: number; at: number; x0: number; moved: boolean } | null>(null);
  let picked = $state<{ line: number; i: number } | null>(null);

  const PAD = 10; // px, the text's left padding (and the chords')

  // Rhyme letters get a colour each (A orange, B blue…).
  const RHYME_COLORS = ['#ec8a4c', '#4fa3c7', '#4fb889', '#b07cd9', '#d4a93c', '#c97a9c', '#5fb3ad', '#7c8cd9'];
  const rhymeColor = (letter: string) => RHYME_COLORS[(letter.charCodeAt(0) - 65) % RHYME_COLORS.length];

  function info(i: number): LineA | undefined {
    const a = analysis?.lines[i];
    // Stale while the worker catches up with an edit: only when the text still has its words.
    return a && !a.blank && a.words.length && (view[i]?.text.length ?? 0) >= a.words[a.words.length - 1].end ? a : undefined;
  }
  function countTip(l: LineA): string {
    let t = `${l.syl} ${l.syl === 1 ? 'syllable' : 'syllables'}`;
    if (l.min !== l.max) t += ` (${l.min}–${l.max}, as sung)`;
    if (l.guessed) t += ' · some words guessed';
    if (l.match) t += l.match.partner ? `\nIts rhyme, line ${l.match.line}, has ${l.match.syl}` : `\n${l.match.label}, line ${l.match.line}: ${l.match.syl}`;
    return t;
  }

  function report(i: number, el: HTMLInputElement, reveal = false) {
    if (!sectionId) return;
    pointAt(sectionId, view, i, el.selectionStart ?? 0, el.selectionEnd ?? 0, reveal);
  }

  // A word went in from the words panel: back to the line, caret after it.
  $effect(() => {
    const f = lyricTools.focus;
    if (!f || f.section !== sectionId) return;
    focusLine(f.line, f.caret);
  });

  function charWidth() {
    return probe ? probe.getBoundingClientRect().width / 20 : 9;
  }

  function set(i: number, l: LyricLine, group = '') {
    const next = view.slice();
    next[i] = l;
    onchange(next, group);
  }

  function atX(el: Element, clientX: number) {
    const r = el.getBoundingClientRect();
    return Math.max(0, Math.round((clientX - r.left - PAD) / charWidth() - 0.25));
  }

  async function focusLine(i: number, caret: number) {
    await tick();
    const el = inputs[i];
    if (!el) return;
    el.focus();
    el.setSelectionRange(caret, caret);
  }

  function keydown(i: number, e: KeyboardEvent) {
    const el = e.currentTarget as HTMLInputElement;
    const caret = el.selectionStart ?? 0;
    if (e.key === 'Enter') {
      e.preventDefault();
      const [a, b] = splitLine(inlineChords(view[i]), caret);
      const next = view.slice();
      next.splice(i, 1, a, b);
      onchange(next);
      focusLine(i + 1, 0);
    } else if (e.key === 'Backspace' && caret === 0 && el.selectionEnd === 0 && i > 0) {
      e.preventDefault();
      const joined = joinLines(view[i - 1], view[i]);
      const next = view.slice();
      next.splice(i - 1, 2, joined);
      onchange(next);
      focusLine(i - 1, view[i - 1].text.length + (view[i - 1].text && view[i].text ? 1 : 0));
    } else if (e.key === 'ArrowUp' && i > 0) {
      e.preventDefault();
      focusLine(i - 1, caret);
    } else if (e.key === 'ArrowDown' && i < view.length - 1) {
      e.preventDefault();
      focusLine(i + 1, caret);
    } else if (e.key === 'Escape') {
      el.blur();
    }
    e.stopPropagation();
  }

  function clickText(i: number, e: MouseEvent) {
    if (!brush || readOnly) return;
    const el = e.currentTarget as HTMLInputElement;
    const at = el.selectionStart ?? atX(el, e.clientX);
    set(i, attachChord(view[i], at, brush));
    onplay?.(brush, el);
  }

  function clickAbove(i: number, e: MouseEvent) {
    if (readOnly || drag) return;
    const at = atX(e.currentTarget as Element, e.clientX);
    if (brush) {
      set(i, attachChord(view[i], at, brush));
      onplay?.(brush, e.currentTarget as Element);
      return;
    }
    chordEdit = { line: i, at, text: '', i: -1 };
  }

  function commitChord() {
    const c = chordEdit;
    if (!c) return;
    chordEdit = null;
    const name = cleanChord(c.text);
    const l = view[c.line];
    if (name === null) return;
    if (c.i >= 0) {
      const removed = removeChord(l, c.i);
      set(c.line, name ? attachChord(removed, l.chords[c.i].at, name) : removed);
    } else if (name) set(c.line, attachChord(l, c.at, name));
  }

  function pointerDown(line: number, i: number, e: PointerEvent) {
    if (readOnly) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag = { line, i, at: view[line].chords[i].at, x0: e.clientX, moved: false };
    picked = { line, i };
  }
  function pointerMove(e: PointerEvent) {
    if (!drag) return;
    const dx = e.clientX - drag.x0;
    if (Math.abs(dx) > 3) drag.moved = true;
    drag.at = Math.max(0, view[drag.line].chords[drag.i].at + Math.round(dx / charWidth()));
  }
  function pointerUp(e: PointerEvent) {
    const d = drag;
    drag = null;
    if (!d) return;
    e.stopPropagation();
    if (d.moved) set(d.line, moveChord(view[d.line], d.i, d.at));
    else onplay?.(view[d.line].chords[d.i].chord, e.currentTarget as Element);
  }

  function pasted(i: number, e: ClipboardEvent) {
    const t = e.clipboardData?.getData('text/plain') ?? '';
    if (!t.includes('\n')) return;
    e.preventDefault();
    const secs = parsePasted(t, beats);
    if (!secs.length) return;
    if (secs.length > 1 || secs[0].name || secs[0].chords.length) {
      onpaste?.(secs, i);
      return;
    }
    const next = view.slice();
    const empty = !view[i].text && !view[i].chords.length;
    next.splice(i, empty ? 1 : 0, ...secs[0].lyrics);
    onchange(next);
  }
</script>

<span class="probe" bind:this={probe} aria-hidden="true">00000000000000000000</span>
<div class="lyrics" class:brush={!!brush}>
  {#each view as l, i (keys[i])}
    {@const a = tools ? info(i) : undefined}
    <div class="line" class:tools>
      {#if tools}
        <div class="gut" aria-hidden={!a}>
          {#if a}
            <span class="count m{a.match?.level ?? 0}" title={countTip(a)}>{a.syl}{a.guessed ? '?' : ''}</span>
            {#if a.rhyme}
              <span
                class="rl"
                class:shared={a.rhyme.shared}
                class:slant={a.rhyme.slant}
                style="--rc:{rhymeColor(a.rhyme.letter)}"
                title={a.rhyme.shared ? `Rhyme ${a.rhyme.letter}${a.rhyme.slant ? ' (a slant rhyme)' : ''}` : 'Rhymes with nothing above'}>{a.rhyme.letter}</span
              >
            {/if}
          {/if}
        </div>
      {/if}
      <div class="lc">
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div class="chords" role="presentation" onclick={(e) => clickAbove(i, e)} title={readOnly ? '' : brush ? `Click to put ${brush} here` : 'Click to add a chord here'}>
        {#each l.chords as c, k (k)}
          {@const at = drag && drag.line === i && drag.i === k ? drag.at : c.at}
          <button
            class="chip"
            class:picked={picked?.line === i && picked?.i === k}
            class:dragging={drag?.line === i && drag?.i === k && drag.moved}
            style="left: calc({PAD}px + {at}ch)"
            onpointerdown={(e) => pointerDown(i, k, e)}
            onpointermove={pointerMove}
            onpointerup={pointerUp}
            onclick={(e) => e.stopPropagation()}
            ondblclick={(e) => {
              e.stopPropagation();
              if (!readOnly) chordEdit = { line: i, at: c.at, text: c.chord, i: k };
            }}
            onkeydown={(e) => {
              if (readOnly) return;
              if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault();
                e.stopPropagation();
                set(i, removeChord(l, k));
              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault();
                e.stopPropagation();
                set(i, moveChord(l, k, Math.max(0, c.at + (e.key === 'ArrowLeft' ? -1 : 1))), `mv${i}`);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                chordEdit = { line: i, at: c.at, text: c.chord, i: k };
              }
            }}
            title="Drag along the line; double-click to change; Delete to remove">{c.chord}</button
          >
        {/each}
        {#if chordEdit && chordEdit.line === i}
          <!-- svelte-ignore a11y_autofocus -->
          <input
            class="chord-in"
            data-hold
            style="left: calc({PAD}px + {chordEdit.at}ch)"
            bind:value={chordEdit.text}
            autofocus
            spellcheck="false"
            autocomplete="off"
            aria-label="Chord"
            placeholder="G"
            onclick={(e) => e.stopPropagation()}
            onkeydown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') commitChord();
              if (e.key === 'Escape') chordEdit = null;
            }}
            onblur={commitChord}
          />
        {/if}
      </div>
      <div class="tw">
      <input
        class="text"
        bind:this={inputs[i]}
        value={l.text}
        readonly={readOnly}
        placeholder={i === 0 && view.length === 1 ? placeholder : ''}
        spellcheck="true"
        aria-label="Lyric line {i + 1}"
        oninput={(e) => set(i, editText(l, (e.currentTarget as HTMLInputElement).value), `t${i}`)}
        onblur={() => {
          const n = inlineChords(view[i]);
          if (n !== view[i]) set(i, n);
        }}
        onfocus={(e) => report(i, e.currentTarget as HTMLInputElement)}
        onselect={(e) => report(i, e.currentTarget as HTMLInputElement)}
        onkeyup={(e) => report(i, e.currentTarget as HTMLInputElement)}
        onmouseup={(e) => report(i, e.currentTarget as HTMLInputElement)}
        ondblclick={(e) => report(i, e.currentTarget as HTMLInputElement, true)}
        onkeydown={(e) => keydown(i, e)}
        onclick={(e) => clickText(i, e)}
        onpaste={(e) => pasted(i, e)}
      />
      {#if a}
        <div class="dots" aria-hidden="true">
          {#each a.syls as s, k (k)}
            {#if s.stress > 0}<span class="dot" class:second={s.stress === 2} style="left: calc({PAD}px + {s.col}ch + 0.5ch)"></span>{/if}
          {/each}
        </div>
      {/if}
      </div>
      {#if a?.fit && lyricTools.target?.section === sectionId && lyricTools.target.line === i}
        {@const fit = a.fit}
        {@const lo = Math.min(0, ...fit.pos)}
        {@const span = fit.cells - lo}
        {@const x = (p: number) => ((p - lo) / span) * 100}
        <div class="fit" aria-label="How the syllables might fall on the beat">
          <div class="track">
            {#each { length: fit.cells + 1 } as _, c (c)}
              <span class="tick" class:bar={c % fit.barCells === 0} class:strong={fit.strong.includes(c % fit.barCells)} style="left:{x(c)}%"></span>
            {/each}
            {#each fit.pos as p, k (k)}
              {@const s = a.syls[k]}
              {#if s && s.stress > 0}
                <span class="fs" class:warn={fit.warnings.some((w) => w.syl === k)} style="left:{x(p)}%">{s.text}</span>
              {:else if s}
                <span class="fu" class:warn={fit.warnings.some((w) => w.syl === k)} style="left:{x(p)}%" title={s.text}></span>
              {/if}
            {/each}
          </div>
          {#each fit.warnings as w, k (k)}<p class="fw">{w.text}</p>{/each}
        </div>
      {/if}
      </div>
    </div>
  {/each}
  {#if tools && hints.length}
    <ul class="hints">
      {#each hints as h (h.id)}
        <li>
          <Icon name="bulb" size={13} />
          <span>{h.text}</span>
          {#if ondismiss}<button class="hx" aria-label="Dismiss" title="Dismiss" onclick={() => ondismiss(h.id)}><Icon name="x" size={12} /></button>{/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  /* One size for the words and the chords over them (a chord's place is in
     characters); phones get 16 px (iOS zooms into smaller fields). */
  .probe,
  .lyrics {
    --fs: 15px;
  }
  @media (pointer: coarse) {
    .probe,
    .lyrics {
      --fs: 16px;
    }
  }
  .probe {
    position: absolute;
    visibility: hidden;
    font: var(--fs) var(--font-mono);
    white-space: pre;
    pointer-events: none;
  }
  .lyrics {
    font: var(--fs) var(--font-mono);
  }
  .line {
    margin-bottom: 2px;
  }
  .line.tools {
    display: grid;
    grid-template-columns: 38px minmax(0, 1fr);
  }
  .lc {
    min-width: 0;
  }
  .gut {
    display: flex;
    align-items: flex-start;
    justify-content: flex-end;
    gap: 3px;
    padding: 28px 4px 0 0;
    font: 600 11px var(--font-ui);
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    user-select: none;
  }
  .count {
    min-width: 16px;
    text-align: right;
    border-radius: 5px;
    padding: 0 2px;
    cursor: default;
  }
  .count.m1 {
    color: var(--accent);
  }
  .count.m2 {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .rl {
    width: 15px;
    height: 15px;
    border-radius: 50%;
    display: inline-grid;
    place-items: center;
    font-size: 9.5px;
    color: var(--muted);
    cursor: default;
  }
  .rl.shared {
    background: var(--rc);
    color: #fff;
  }
  .rl.shared.slant {
    background: color-mix(in srgb, var(--rc) 40%, transparent);
    color: var(--text);
  }
  .tw {
    position: relative;
  }
  .tools .text {
    padding-bottom: 7px;
  }
  .dots {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 2px;
    height: 4px;
    pointer-events: none;
    overflow: hidden;
    font: var(--fs) var(--font-mono);
  }
  .dot {
    position: absolute;
    top: 0;
    width: 4px;
    height: 4px;
    margin-left: -2px;
    border-radius: 50%;
    background: var(--accent);
    opacity: 0.85;
  }
  .dot.second {
    opacity: 0.35;
  }
  .fit {
    margin: 2px 10px 6px;
    font-family: var(--font-ui);
  }
  .track {
    position: relative;
    height: 26px;
    max-width: 520px;
    margin: 0 8px;
  }
  .tick {
    position: absolute;
    bottom: 0;
    width: 1px;
    height: 4px;
    background: color-mix(in srgb, var(--muted) 45%, transparent);
  }
  .tick.strong {
    height: 7px;
  }
  .tick.bar {
    height: 11px;
    background: var(--muted);
  }
  .fs,
  .fu {
    position: absolute;
    transform: translateX(-50%);
  }
  .fs {
    top: 0;
    font-size: 10.5px;
    font-weight: 650;
    color: var(--text);
    white-space: nowrap;
  }
  .fu {
    top: 6px;
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--muted);
  }
  .fs.warn {
    color: var(--accent);
  }
  .fu.warn {
    background: var(--accent);
  }
  .fw {
    margin: 3px 0 0;
    font-size: 11.5px;
    color: var(--accent);
  }
  .hints {
    list-style: none;
    margin: 6px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    font: 12.5px var(--font-ui);
  }
  .hints li {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px 4px 10px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    color: var(--muted);
  }
  .hints li span {
    flex: 1;
  }
  .hx {
    border: 0;
    background: none;
    color: var(--muted);
    cursor: pointer;
    display: inline-flex;
    padding: 2px;
    border-radius: 5px;
  }
  .hx:hover {
    color: var(--text);
  }
  .chords {
    position: relative;
    height: 22px;
    cursor: text;
    font: 600 var(--fs) var(--font-mono);
    border-radius: 6px;
  }
  .chords:hover {
    background: color-mix(in srgb, var(--surface-2) 60%, transparent);
  }
  .brush .chords,
  .brush .text {
    cursor: copy;
  }
  .chip {
    position: absolute;
    top: 1px;
    height: 20px;
    padding: 0 3px;
    margin-left: -3px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--chord);
    font: 700 var(--fs) var(--font-mono);
    cursor: grab;
    touch-action: none;
    white-space: nowrap;
  }
  .chip:hover,
  .chip.picked {
    background: var(--accent-soft);
  }
  .chip.dragging {
    cursor: grabbing;
    background: var(--accent-soft);
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.2);
  }
  .chord-in {
    position: absolute;
    top: 0;
    width: 8ch;
    height: 22px;
    border: 0;
    border-radius: 5px;
    background: var(--surface);
    box-shadow: 0 0 0 1.5px var(--accent);
    color: var(--chord);
    font: 700 var(--fs) var(--font-mono);
    padding: 0 3px;
    margin-left: -3px;
    outline: none;
    z-index: 2;
  }
  .text {
    display: block;
    width: 100%;
    border: 0;
    background: transparent;
    font: var(--fs) var(--font-mono);
    padding: 3px 10px;
    border-radius: 6px;
    outline: none;
  }
  .text:hover {
    background: color-mix(in srgb, var(--surface-2) 60%, transparent);
  }
  .text:focus {
    background: var(--surface-2);
  }
</style>
