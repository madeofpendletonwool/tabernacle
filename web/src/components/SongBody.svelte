<script lang="ts" module>
  import type { TuningContext } from '../lib/tabplay';
  /** What tab playback needs to know about the song (signed-in and public song pages). */
  export interface TabPlayContext {
    /** Unique to this page: blocks play as `${key}:${line}`. */
    key: string;
    tuning: TuningContext;
    bpm: number | null;
  }
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { layoutTokens, pairToGroups, type Block, type Token } from '../lib/tabparse';
  import { planTab, type TabPlan } from '../lib/tabplay';
  import { playTab, setTabGrid, setTabSpeed, SPEEDS, stopTab, stopTabIf, tabPlayer, toggleTabLoop } from '../lib/audio/tabplayer.svelte';

  let {
    blocks,
    rename,
    wrap,
    fontSize,
    activeChord = null,
    fit = false,
    fitTabs = false,
    columns = 1,
    onchordenter,
    onchordleave,
    onchordclick,
    sectionTimes = null,
    mapping = false,
    onsection,
    tabplay = null,
  }: {
    blocks: Block[];
    rename: (name: string) => string;
    wrap: boolean;
    /** px; leave out to inherit --fs from a parent (stage mode). */
    fontSize?: number;
    activeChord?: string | null;
    /**
     * Shrink monospace lines and tab staffs to fit the column instead of
     * scrolling sideways (stage mode; printing always does this).
     */
    fit?: boolean;
    /** Shrink only tab staffs to fit the column (the reader's "Wide tabs: Shrink"). */
    fitTabs?: boolean;
    /** Two columns on screen (the reader decides when; print has its own setting). */
    columns?: 1 | 2;
    /** Mouse hovered a chord (not fired for touch). */
    onchordenter: (name: string, el: HTMLElement) => void;
    onchordleave: () => void;
    /** Click or tap on a chord (not fired when a touch scrolls). */
    onchordclick: (name: string, el: HTMLElement, e: MouseEvent) => void;
    /** Where each section starts in the recording (section line → seconds), when the practice player has them. */
    sectionTimes?: Map<number, number> | null;
    /** Mapping sections: every header is a button that stamps its start. */
    mapping?: boolean;
    /** A section header was tapped: play from it, loop it, or (mapping) stamp it. */
    onsection?: (line: number, label: string, action: 'seek' | 'loop' | 'stamp') => void;
    /** Tab blocks get a ▶ that plays them, with a moving cursor. */
    tabplay?: TabPlayContext | null;
  } = $props();

  // ---- Tab playback ----
  /** Each playable tab block's notes, by its line. */
  let plans = $derived.by(() => {
    const m = new Map<number, TabPlan>();
    if (!tabplay) return m;
    for (const b of blocks) {
      if (b.kind !== 'tab') continue;
      const plan = planTab(
        b.lines.map((l) => (l.kind === 'staff' ? { kind: 'staff' as const, text: l.text } : { kind: 'chords' as const })),
        tabplay.tuning,
      );
      if (plan) m.set(b.line, plan);
    }
    return m;
  });
  const tabKey = (line: number) => `${tabplay?.key}:${line}`;
  function toggleTab(line: number, plan: TabPlan) {
    if (tabPlayer.key === tabKey(line)) stopTab();
    else playTab(tabKey(line), plan, tabplay?.bpm ?? null);
  }
  function speedStep(dir: 1 | -1) {
    const i = SPEEDS.findIndex((v) => v >= tabPlayer.speed - 1e-6);
    setTabSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, (i < 0 ? SPEEDS.length - 1 : i) + dir))]);
  }
  // A changed sheet (view, transpose…) may not have the block any more.
  $effect(() => {
    const key = tabPlayer.key;
    if (key && tabplay && key.startsWith(tabplay.key + ':') && !plans.has(Number(key.slice(tabplay.key.length + 1)))) stopTab();
  });
  onDestroy(() => tabplay && stopTabIf(tabplay.key + ':'));

  // Keep the cursor in view in a tab that scrolls sideways (phones).
  let bodyEl = $state<HTMLElement>();
  $effect(() => {
    const col = tabPlayer.col;
    void tabPlayer.row;
    if (col < 0 || !bodyEl || !tabPlayer.key) return;
    const tab = bodyEl.querySelector<HTMLElement>('.tabwrap.live .tab');
    const cur = tab?.querySelector<HTMLElement>('.tabcursor');
    if (!tab || !cur || tab.scrollWidth <= tab.clientWidth) return;
    const x = cur.offsetLeft;
    const margin = Math.min(80, tab.clientWidth * 0.25);
    if (x < tab.scrollLeft + margin * 0.5 || x > tab.scrollLeft + tab.clientWidth - margin) {
      tab.scrollTo({ left: Math.max(0, x - tab.clientWidth * 0.3), behavior: 'smooth' });
    }
  });

  // A tab wider than the column scrolls sideways: a soft fade at the edge with more to see.
  function edges(tab: HTMLElement) {
    const more = tab.scrollWidth - tab.clientWidth;
    tab.classList.toggle('more-right', more > 2 && tab.scrollLeft < more - 2);
    tab.classList.toggle('more-left', more > 2 && tab.scrollLeft > 2);
  }
  function onTabScroll(e: Event) {
    const t = e.target as HTMLElement;
    if (t.classList?.contains('tab')) edges(t);
  }
  $effect(() => {
    void [blocks, fontSize, fitTabs, columns, wrap];
    const el = bodyEl;
    if (!el) return;
    const all = () => el.querySelectorAll<HTMLElement>('.tab').forEach(edges);
    const raf = requestAnimationFrame(all);
    const ro = new ResizeObserver(all);
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  });

  const fmtT = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

  // One set of listeners for every chord in the song.
  const chordAt = (e: Event) => (e.target as Element).closest<HTMLElement>('.ch');
  function over(e: PointerEvent) {
    const el = chordAt(e);
    if (el && e.pointerType === 'mouse') onchordenter(el.dataset.chord!, el);
  }
  function out(e: PointerEvent) {
    const el = chordAt(e);
    if (el && e.pointerType === 'mouse' && !el.contains(e.relatedTarget as Node)) onchordleave();
  }
  function click(e: MouseEvent) {
    const sec = (e.target as Element).closest<HTMLElement>('[data-sec-act]');
    if (sec && onsection) {
      const head = sec.closest<HTMLElement>('[data-line]')!;
      onsection(Number(head.dataset.line), head.dataset.label ?? '', sec.dataset.secAct as 'seek' | 'loop' | 'stamp');
      return;
    }
    const el = chordAt(e);
    if (el) onchordclick(el.dataset.chord!, el, e);
  }

  /** Monospace chord line: transposed, re-spaced so chords never collide. */
  function monoLine(tokens: Token[]) {
    const laid = layoutTokens(tokens, rename);
    const parts: { text: string; chord: boolean; t: number }[] = [];
    let pos = 0;
    laid.forEach((t, i) => {
      if (t.col > pos) parts.push({ text: ' '.repeat(t.col - pos), chord: false, t: -1 });
      parts.push({ text: t.text, chord: t.chord, t: i });
      pos = t.col + t.text.length;
    });
    return parts;
  }

  /** Index of the token at a column: lets the editor find a chord in the source. */
  const tokenIndex = (tokens: Token[], col: number) => tokens.findIndex((t) => t.col === col);

  const lineChars = (tokens: Token[]) => Math.max(0, ...layoutTokens(tokens, rename).map((t) => t.col + t.text.length));
  const tabChars = (b: Extract<Block, { kind: 'tab' }>) =>
    Math.max(1, ...b.lines.map((l) => (l.kind === 'staff' ? l.text.length : lineChars(l.tokens))));

  // Widest monospace line, so all of them shrink together when fitting.
  let monoChars = $derived(
    Math.max(
      20,
      ...blocks.map((b) =>
        b.kind === 'chords' ? lineChars(b.tokens) : b.kind === 'pair' && !wrap ? Math.max(b.lyric.length, lineChars(b.tokens)) : 0,
      ),
    ),
  );
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div
  class="body"
  bind:this={bodyEl}
  class:wrap
  class:fit
  class:fittabs={fitTabs}
  class:cols2={columns === 2}
  onscrollcapture={onTabScroll}
  style:--fs={fontSize ? `${fontSize}px` : undefined}
  style:--mono-chars={monoChars}
  onpointerover={over}
  onpointerout={out}
  onclick={click}
>
  {#each blocks as b}
    {#if b.kind === 'section'}
      {@const at = sectionTimes?.get(b.line)}
      {#if onsection && (mapping || at !== undefined)}
        <div class="section live" class:mapping data-line={b.line} data-label={b.label}>
          <button class="sec-go" data-sec-act={mapping ? 'stamp' : 'seek'} title={mapping ? 'Starts now' : 'Play from here'}
            >{b.label}{#if at !== undefined}<span class="sec-t">{fmtT(at)}</span>{/if}</button
          >{#if !mapping}<button class="sec-loop" data-sec-act="loop" title="Loop this section" aria-label="Loop {b.label}"
              ><svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"
                ><path d="m17 2 4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3" /></svg
              ></button
            >{/if}
        </div>
      {:else}
        <div class="section" data-line={b.line}>{b.label}</div>
      {/if}
    {:else if b.kind === 'blank'}
      <div class="blank"></div>
    {:else if b.kind === 'text'}
      <div class="line text" data-line={b.line} data-c="0">{b.text}</div>
    {:else if b.kind === 'chords'}
      <div class="fitbox" data-line={b.line}>
        <div class="line mono">
          {#each monoLine(b.tokens) as p}
            {#if p.chord}<button class="ch" class:active={p.text === activeChord} data-chord={p.text} data-t={p.t}>{p.text}</button>{:else}<span class="extra">{p.text}</span>{/if}
          {/each}
        </div>
      </div>
    {:else if b.kind === 'pair'}
      {#if wrap}
        <!-- Kept on one line: whitespace between these spans would show up inside words. -->
        <div class="pair" data-line={b.line}>
          {#each pairToGroups(b.tokens, b.lyric, rename) as group}<span class="word">{#each group as cell}{#if cell.chord !== null || cell.extra !== null}<span class="cell" class:hang={cell.hang}><span class="label">{#if cell.chord !== null}{@const n = rename(cell.chord)}<button class="ch" class:active={n === activeChord} data-chord={n} data-t={tokenIndex(b.tokens, cell.col)}>{n}</button>{:else}<span class="extra">{cell.extra}</span>{/if}</span>{#if cell.hang}<span class="lyric" data-c={cell.col}>{cell.text || ' '}</span>{:else}<span class="lyric"><span data-c={cell.col}>{cell.text || ' '}</span><span class="pad"></span>{#if cell.tail}<span data-c={cell.col + cell.text.length}>{cell.tail}</span>{/if}</span>{/if}</span>{:else}<span data-c={cell.col}>{cell.text}</span>{/if}{/each}</span><wbr />{/each}
        </div>
      {:else}
        <div class="fitbox monopair" data-line={b.line}>
          <div class="line mono">
            {#each monoLine(b.tokens) as p}
              {#if p.chord}<button class="ch" class:active={p.text === activeChord} data-chord={p.text} data-t={p.t}>{p.text}</button>{:else}<span class="extra">{p.text}</span>{/if}
            {/each}
          </div>
          <div class="line mono lyricline" data-c="0">{b.lyric}</div>
        </div>
      {/if}
    {:else if b.kind === 'chart'}
      <!-- Chords only: each source line is one bar-ish group; groups wrap as a whole where they can. -->
      <div class="chart" data-line={b.line}>
        {#each b.rows as r}
          <span class="row" data-line={r.line}
            >{#each r.tokens as t, i}{#if t.chord}{@const n = rename(t.text)}<button class="ch" class:active={n === activeChord} data-chord={n} data-t={i}>{n}</button
                >{:else}<span class="extra">{t.text}</span>{/if}{/each}{#if r.repeat > 1}<span class="rep" title="Played {r.repeat} times">×{r.repeat}</span>{/if}</span
          >
        {/each}
      </div>
    {:else if b.kind === 'tab'}
      {@const plan = plans.get(b.line)}
      {@const live = !!plan && tabPlayer.key === tabKey(b.line)}
      <div class="tabwrap" class:live class:playable={!!plan} data-line={b.line} style:--tab-chars={tabChars(b)}>
        {#if plan}
          <div class="tabbar" class:live>
            {#if live}
              <button class="tb" class:on={tabPlayer.loop} onclick={toggleTabLoop} aria-pressed={tabPlayer.loop} aria-label="Loop this tab" title="Loop"
                ><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"
                  ><path d="m17 2 4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3" /></svg
                ></button
              >
              <div class="seg" role="radiogroup" aria-label="One character of tab is">
                <button role="radio" aria-checked={tabPlayer.grid === 8} class:on={tabPlayer.grid === 8} onclick={() => setTabGrid(8)} title="Each dash is an 8th note"
                  >8ths</button
                ><button role="radio" aria-checked={tabPlayer.grid === 16} class:on={tabPlayer.grid === 16} onclick={() => setTabGrid(16)} title="Each dash is a 16th note"
                  >16ths</button
                >
              </div>
              <div class="spd" aria-label="Speed">
                <button onclick={() => speedStep(-1)} aria-label="Slower" disabled={tabPlayer.speed <= SPEEDS[0]}>−</button>
                <span>{Math.round(tabPlayer.speed * 100)}%</span>
                <button onclick={() => speedStep(1)} aria-label="Faster" disabled={tabPlayer.speed >= 1}>+</button>
              </div>
            {/if}
            <button
              class="tplay"
              class:live
              onclick={() => toggleTab(b.line, plan)}
              aria-label={live ? 'Stop the tab' : 'Play this tab'}
              title={live ? 'Stop' : `Play this tab${tabplay?.bpm ? '' : ' (no tempo set: 90 bpm)'}`}
              >{#if live}<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg
                >{:else}<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>{/if}<span
                >{live ? 'Stop' : 'Play'}</span
              ></button
            >
          </div>
        {/if}
        <div class="tab">
          {#each b.lines as l}
            {#if l.kind === 'staff'}
              <div class="line mono">{l.text}</div>
            {:else}
              <div class="line mono" data-line={l.line}>
                {#each monoLine(l.tokens) as p}
                  {#if p.chord}<button class="ch" class:active={p.text === activeChord} data-chord={p.text} data-t={p.t}>{p.text}</button>{:else}<span class="extra">{p.text}</span>{/if}
                {/each}
              </div>
            {/if}
          {/each}
          {#if live && tabPlayer.row >= 0 && tabPlayer.col >= 0}
            <div class="tabcursor" style:--row={tabPlayer.row} style:--rows={tabPlayer.rows} style:--col={tabPlayer.col} aria-hidden="true"></div>
          {/if}
        </div>
      </div>
    {/if}
  {/each}
</div>

<style>
  .body {
    font-size: var(--fs);
    line-height: 1.45;
  }
  .line {
    white-space: pre;
    min-height: 1.45em;
  }
  .mono,
  .tab {
    font-family: var(--font-mono);
    font-size: 0.9em;
  }
  .text {
    white-space: pre-wrap;
    font-family: var(--font-mono);
    font-size: 0.9em;
  }
  .wrap .text {
    font-family: var(--font-ui);
    font-size: 1em;
  }
  .body:not(.wrap) {
    overflow-x: auto;
  }
  .tab {
    overflow-x: auto;
    padding: 4px 0 8px;
    font-size: 0.85em;
    line-height: 1.3;
  }
  .tab .line {
    min-height: 1.3em;
  }
  .tabwrap {
    position: relative;
  }
  /* As wide as the tab (or the column): the play bar sits at the tab's right end. */
  .tabwrap.playable {
    width: max-content;
    max-width: 100%;
    min-width: min(100%, 300px);
  }
  .tab {
    position: relative;
  }

  /* Tab playback: a slim bar above a playable tab, and a column cursor. */
  .tabbar {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    margin: 0.2em 0 -0.1em;
    font: 500 12px var(--font-ui);
  }
  .tabbar button {
    all: unset;
    box-sizing: border-box;
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  }
  .tabbar button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .tabbar .tplay {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding: 0 10px 0 8px;
    border-radius: 999px;
    color: var(--muted);
    background: var(--surface-2);
    font-weight: 600;
    transition: background 0.15s, color 0.15s;
  }
  .tplay svg {
    fill: currentColor;
  }
  .tabbar .tplay:hover,
  .tabbar .tplay.live {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .tabbar .tb {
    display: grid;
    place-items: center;
    width: 30px;
    height: 26px;
    border-radius: 8px;
    color: var(--muted);
  }
  .tb svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 2.2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .tabbar .tb.on {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .tabbar .seg {
    display: inline-flex;
    padding: 2px;
    gap: 2px;
    border-radius: 9px;
    background: var(--surface-2);
  }
  .tabbar .seg button {
    height: 22px;
    padding: 0 8px;
    border-radius: 7px;
    color: var(--muted);
    font-weight: 600;
  }
  .tabbar .seg button.on {
    background: var(--bg);
    color: var(--text);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.16);
  }
  .spd {
    display: inline-flex;
    align-items: center;
    height: 26px;
    border-radius: 9px;
    background: var(--surface-2);
    font-variant-numeric: tabular-nums;
  }
  .spd span {
    min-width: 38px;
    text-align: center;
    font-weight: 600;
  }
  .spd button {
    display: grid;
    place-items: center;
    width: 28px;
    height: 26px;
    font-size: 15px;
    color: var(--text);
  }
  .spd button:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .tabcursor {
    position: absolute;
    pointer-events: none;
    font-family: var(--font-mono);
    font-size: 0.9em; /* the lines' size: 1ch and 1.3em match theirs */
    top: calc(4px + var(--row) * 1.3em);
    height: calc(var(--rows) * 1.3em);
    left: calc(var(--col) * 1ch);
    width: 1ch;
    border-radius: 3px;
    background: color-mix(in srgb, var(--accent) 26%, transparent);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 55%, transparent);
    transition: left 0.05s linear;
  }
  .section {
    margin: 1.1em 0 0.35em;
    font: 700 0.72em var(--font-ui);
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: var(--section);
  }
  .section.live {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .sec-go,
  .sec-loop {
    all: unset;
    cursor: pointer;
    border-radius: 6px;
  }
  .sec-go {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    padding: 2px 6px;
    margin-left: -6px;
    transition: background 0.15s;
  }
  .sec-go:hover,
  .sec-loop:hover {
    background: var(--surface-2);
  }
  .sec-t {
    font-weight: 500;
    letter-spacing: 0;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .sec-loop {
    display: grid;
    place-items: center;
    width: 22px;
    height: 20px;
    color: var(--muted);
    opacity: 0.7;
  }
  .sec-loop svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 2.2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .section.mapping .sec-go {
    background: var(--accent-soft);
    color: var(--accent);
  }
  /* The line being sung (synced lyrics), set by the reader. */
  .body :global(.sung) {
    background: linear-gradient(90deg, var(--accent-soft), transparent 85%);
    box-shadow: -8px 0 0 var(--accent-soft);
    border-radius: 4px;
    transition: background 0.3s;
  }
  .body :global(.sung .lyric),
  .body :global(.sung.text),
  .body :global(.sung .lyricline) {
    color: var(--text);
  }
  .blank {
    height: 0.8em;
  }
  .ch {
    all: unset;
    cursor: pointer;
    color: var(--chord);
    font-weight: 700;
    border-radius: 4px;
    /* No double-tap zoom wait, no grey flash: taps answer at once. */
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  }
  .ch:hover,
  .ch.active {
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 22%, transparent);
  }
  .extra {
    color: var(--muted);
  }

  /* Wrapping chord-over-lyric layout */
  .pair {
    margin: 0.15em 0 0.25em;
  }
  /* A word never breaks; lines wrap only at the <wbr> between words. Lines
     without chords get no chord row. */
  .word {
    white-space: pre;
  }
  .cell {
    display: inline-block;
    position: relative;
  }
  .label {
    display: block;
    white-space: pre;
    padding-right: 0.4em;
    line-height: 1.25;
    font-size: 0.92em;
  }
  /* A reserving cell is as wide as its label; the spare room goes at its last space. */
  .cell:not(.hang) .lyric {
    display: flex;
  }
  .pad {
    flex: 1;
  }
  /* Overhanging label: takes no width, only the chord row's height. */
  .cell.hang {
    padding-top: 1.15em;
  }
  .cell.hang .label {
    position: absolute;
    top: 0;
    left: 0;
  }

  /* Chords-only chart: soft rows of chords, wrapping as whole rows. */
  .chart {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4em 0.45em;
    margin: 0.2em 0 0.3em;
    font-family: var(--font-ui);
    line-height: 1.3;
  }
  .chart .row {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.2em 0.95em;
    max-width: 100%;
    box-sizing: border-box;
    padding: 0.32em 0.75em;
    border-radius: 0.55em;
    background: color-mix(in srgb, currentColor 7%, transparent);
  }
  .chart .ch {
    font-size: 1.08em;
    padding: 0 0.05em;
  }
  .chart .extra {
    font-size: 0.9em;
  }
  .rep {
    align-self: center;
    margin-left: -0.35em;
    padding: 0.05em 0.45em;
    border-radius: 999px;
    font: 700 0.72em var(--font-ui);
    font-variant-numeric: tabular-nums;
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }

  /* Keep things that belong together on one page / column. */
  .chart .row,
  .pair,
  .fitbox,
  .tabwrap {
    break-inside: avoid;
  }
  .section {
    break-after: avoid;
  }

  /* Fitting: monospace lines and tabs shrink to the column width (each
     monospace char is ~0.6em wide) instead of scrolling or being cut off. */
  .fit .fitbox,
  .fit .tabwrap {
    container-type: inline-size;
  }
  .fit .fitbox .line {
    font-size: min(0.9em, calc(100cqi / (var(--mono-chars) * 0.62)));
  }
  .fit .tabwrap .tab {
    overflow: visible;
    font-size: min(0.85em, calc(100cqi / (var(--tab-chars) * 0.62)));
  }
  .fit .tabwrap .tab .line {
    font-size: 1em;
  }
  .body.fit:not(.wrap) {
    overflow: visible;
  }
  /* The reader's "Wide tabs: Shrink": tab staffs only, never below a legible size (then they scroll). */
  .fittabs .tabwrap {
    container-type: inline-size;
  }
  /* A size container can't be as wide as its content: give a playable tab the column. */
  .fittabs .tabwrap.playable {
    width: 100%;
  }
  .fittabs .tabwrap .tab {
    font-size: max(9px, min(0.85em, calc(100cqi / (var(--tab-chars) * 0.62))));
  }
  .fittabs .tabwrap .tab .line {
    font-size: 1em;
  }
  .tabwrap.playable:has(.tab) {
    min-width: 0;
  }
  /* More tab off to the side: fade that edge. */
  .tab:global(.more-right) {
    mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
  }
  .tab:global(.more-left) {
    mask-image: linear-gradient(to right, transparent, #000 36px);
  }
  .tab:global(.more-left.more-right) {
    mask-image: linear-gradient(to right, transparent, #000 36px, #000 calc(100% - 36px), transparent);
  }
  /* Measuring each line's natural width for Fit width (lib/phone.ts): unwrapped, for one frame. */
  .body:global(.measuring) .pair,
  .body:global(.measuring) .fitbox > .line {
    width: max-content;
    white-space: nowrap;
  }
  .body:global(.measuring) {
    column-count: auto !important;
  }
  @media screen {
    .cols2 {
      column-count: 2;
      column-gap: 32px;
      column-rule: 1px solid var(--line);
    }
    .cols2 .section {
      break-after: avoid;
    }
  }
  @media print {
    .sec-loop,
    .sec-t,
    .tabbar,
    .tabcursor {
      display: none;
    }
    .fitbox,
    .tabwrap {
      container-type: inline-size;
    }
    .fitbox .line {
      font-size: min(0.9em, calc(100cqi / (var(--mono-chars) * 0.62)));
    }
    .tabwrap .tab {
      overflow: visible;
      font-size: min(0.85em, calc(100cqi / (var(--tab-chars) * 0.62)));
    }
    .tabwrap .tab .line {
      font-size: 1em;
    }
    .body:not(.wrap) {
      overflow: visible;
    }
    .ch {
      background: none !important;
      box-shadow: none !important;
    }
    .chart .row {
      background: none;
      padding: 0.1em 0.9em 0.1em 0;
    }
  }
</style>
