<script lang="ts">
  // One section of a draft: its name and kind, how many times it plays, its
  // chord grid and words, notes, what the jam does differently here, and
  // recordings made for it.
  import { untrack } from 'svelte';
  import Icon from '../Icon.svelte';
  import ChordGrid from './ChordGrid.svelte';
  import LyricsEditor from './LyricsEditor.svelte';
  import ClipList from './ClipList.svelte';
  import Recorder from './Recorder.svelte';
  import RiffLane from './RiffLane.svelte';
  import { sectionLabel } from '../../lib/write/content';
  import { setBarCount } from '../../lib/write/grid';
  import type { PastedSection } from '../../lib/write/lyrics';
  import { PART_LABELS, patternsFor, TPC } from '../../lib/write/jam/plan';
  import type { Recording } from '../../lib/write/capture.svelte';
  import { KIND_COLORS, SECTION_KINDS, type Clip, type LyricLine, type Riff, type Section, type SectionJam } from '../../lib/write/types';
  import { emptyRiff } from '../../lib/write/tab/tabedit';

  const MAX_RIFFS = 4;
  import type { Hint, SectionA } from '../../lib/lyrics/analysis';

  let {
    section,
    index,
    count,
    sections,
    beats,
    carry,
    readOnly,
    brush,
    diatonic,
    playBar,
    playCell,
    current,
    clips,
    bpm,
    online,
    onedit,
    onremove,
    onduplicate,
    onmove,
    onpaste,
    onpick,
    onplay,
    onfocus,
    onrecord,
    onclips,
    onlisten,
    onplayriff,
    onimportriff,
    beatDen = 4,
    tools = false,
    analysis,
    hints = [],
    ondismiss,
    comments = 0,
    oncomment,
  }: {
    section: Section;
    index: number;
    count: number;
    sections: Section[];
    beats: number;
    carry: string | null;
    readOnly: boolean;
    brush: string | null;
    diatonic: string[];
    /** Bar (in this section's grid) and cell being heard, or -1. */
    playBar: number;
    playCell: number;
    current: boolean;
    clips: Clip[];
    bpm: number;
    online: boolean;
    onedit: (change: (s: Section) => void, group?: string) => void;
    onremove: () => void;
    onduplicate: () => void;
    onmove: (by: number) => void;
    onpaste: (secs: PastedSection[], line: number) => void;
    onpick: (chord: string | null) => void;
    onplay: (chord: string, el: Element) => void;
    onfocus: () => void;
    onrecord: (r: Recording) => Promise<void>;
    onclips: (clips: Clip[]) => void;
    /** Open Listen on this section (its recordings, or a new one). */
    onlisten?: () => void;
    /** Play this section (the riff editor's Play, Enter or Space). */
    onplayriff?: () => void;
    /** Bring a riff in from a Guitar Pro file in the library. */
    onimportriff?: () => void;
    /** The time signature's beat (4 in 4/4, 8 in 6/8): a riff lane's grid. */
    beatDen?: number;
    /** Lyric tools: on, what the analysis found here, hints not dismissed. */
    tools?: boolean;
    analysis?: SectionA;
    hints?: Hint[];
    ondismiss?: (id: string) => void;
    /** Open comments about this section; and a way to them (absent: nobody to talk to). */
    comments?: number;
    oncomment?: () => void;
  } = $props();

  let menu = $state(false);
  // Open from the start when this section already plays something different.
  let jamOpen = $state(untrack(() => !!section.jam && Object.keys(section.jam).length > 0));
  let source = $derived(section.of ? sections.find((s) => s.id === section.of) : undefined);
  let others = $derived(sections.filter((s) => s.id !== section.id && !s.of));
  let label = $derived(sectionLabel(section));
  let riffs = $derived(section.riffs ?? []);
  // A lane just added opens its editor.
  let fresh = $state(-1);
  // Where the jam is in a riff (it loops over the section).
  const riffTick = (r: Riff) => {
    if (playBar < 0) return -1;
    const len = r.bars * r.cells * TPC;
    return ((playBar * r.cells + Math.max(0, playCell)) * TPC) % len;
  };

  function setRiff(i: number, r: Riff | undefined) {
    onedit((s) => {
      const list = [...(s.riffs ?? [])];
      if (r) list[i] = r;
      else list.splice(i, 1);
      s.riffs = list.length ? list : undefined;
    });
  }

  function moveRiff(i: number, by: -1 | 1) {
    const j = i + by;
    if (j < 0 || j >= riffs.length) return;
    onedit((s) => {
      const list = [...(s.riffs ?? [])];
      [list[i], list[j]] = [list[j], list[i]];
      s.riffs = list;
    });
  }

  function addRiff(inst: Riff['inst']) {
    const n = Math.max(1, Math.min(16, beats));
    const bars = Math.max(1, Math.min(8, section.chords.length || 1));
    const name = inst === 'bass' ? 'Bass' : riffs.some((r) => r.inst === 'guitar') ? `Riff ${riffs.length + 1}` : '';
    fresh = riffs.length;
    onedit((s) => (s.riffs = [...(s.riffs ?? []), emptyRiff(inst, n, beatDen, bars, name)]));
  }

  const JAM_KEYS: { key: keyof SectionJam & string; part: 'drums' | 'guitar' | 'bass' | 'perc' | 'keys' }[] = [
    { key: 'drums', part: 'drums' },
    { key: 'strum', part: 'guitar' },
    { key: 'bass', part: 'bass' },
    { key: 'perc', part: 'perc' },
    { key: 'keys', part: 'keys' },
  ];

  function setJam(k: keyof SectionJam, v: string | boolean | undefined) {
    onedit((s) => {
      const j: SectionJam = { ...(s.jam ?? {}) };
      if (v === undefined || v === '') delete j[k];
      else (j as Record<string, unknown>)[k] = v;
      s.jam = Object.keys(j).length ? j : undefined;
    });
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<section class="sec" class:current style="--k:{KIND_COLORS[section.kind]}" id="sec-{section.id}" onfocusin={onfocus} onpointerdown={onfocus}>
  <header>
    <span class="dot"></span>
    <input
      class="name"
      value={section.name}
      placeholder={label}
      maxlength="40"
      aria-label="Section name"
      readonly={readOnly}
      oninput={(e) => onedit((s) => (s.name = (e.currentTarget as HTMLInputElement).value), 'name')}
    />
    <select aria-label="Kind of section" value={section.kind} disabled={readOnly} onchange={(e) => onedit((s) => (s.kind = (e.currentTarget as HTMLSelectElement).value as Section['kind']))}>
      {#each SECTION_KINDS as k (k.id)}<option value={k.id}>{k.label}</option>{/each}
    </select>
    <span class="rep" title="Plays this many times in a row">
      <button class="btn ghost icon sm" disabled={readOnly || section.repeat <= 1} aria-label="Fewer times" onclick={() => onedit((s) => (s.repeat = Math.max(1, s.repeat - 1)))}>−</button>
      <span>×{section.repeat}</span>
      <button class="btn ghost icon sm" disabled={readOnly || section.repeat >= 16} aria-label="More times" onclick={() => onedit((s) => (s.repeat = Math.min(16, s.repeat + 1)))}>+</button>
    </span>
    {#if !section.of && !readOnly}
      <span class="bars" title="Bars">
        <button class="btn ghost icon sm" disabled={section.chords.length === 0} aria-label="One bar fewer" onclick={() => onedit((s) => (s.chords = setBarCount(s.chords, s.chords.length - 1, beats)))}>−</button>
        <span>{section.chords.length} {section.chords.length === 1 ? 'bar' : 'bars'}</span>
        <button class="btn ghost icon sm" disabled={section.chords.length >= 64} aria-label="One bar more" onclick={() => onedit((s) => (s.chords = setBarCount(s.chords, s.chords.length + 1, beats)))}>+</button>
      </span>
    {/if}
    <span class="grow"></span>
    {#if oncomment}<button class="btn ghost" class:icon={!comments} class:talk={comments} title={comments ? 'Comments on this section' : 'Comment on this section'} aria-label={comments ? `${comments} comments on this section` : 'Comment on this section'} onclick={oncomment}><Icon name="chat" size={15} />{comments || ''}</button>{/if}
    <button class="btn ghost icon" class:on={jamOpen} title="What the jam plays here" aria-pressed={jamOpen} onclick={() => (jamOpen = !jamOpen)}><Icon name="drums" size={15} /></button>
    {#if !readOnly}
      <div class="menu-wrap">
        <button class="btn ghost icon" aria-label="Section menu" aria-expanded={menu} onclick={() => (menu = !menu)}><Icon name="more" size={16} /></button>
        {#if menu}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="menu" onpointerleave={() => (menu = false)}>
            <button onclick={() => ((menu = false), onduplicate())}><Icon name="copy" size={14} /> Duplicate</button>
            <button disabled={index === 0} onclick={() => ((menu = false), onmove(-1))}><Icon name="chevron-up" size={14} /> Move up</button>
            <button disabled={index === count - 1} onclick={() => ((menu = false), onmove(1))}><Icon name="chevron-down" size={14} /> Move down</button>
            <label class="of">
              Plays
              <select
                value={section.of ?? ''}
                onchange={(e) => {
                  const v = (e.currentTarget as HTMLSelectElement).value;
                  onedit((s) => (s.of = v || undefined));
                }}
              >
                <option value="">its own chords</option>
                {#each others as o (o.id)}<option value={o.id}>{sectionLabel(o)} again</option>{/each}
              </select>
            </label>
            <button class="danger" onclick={() => ((menu = false), onremove())}><Icon name="trash" size={14} /> Delete section</button>
          </div>
        {/if}
      </div>
    {/if}
  </header>

  {#if jamOpen}
    <div class="jam">
      {#each JAM_KEYS as j (j.key)}
        <label>
          <span>{PART_LABELS[j.part]}</span>
          <select value={(section.jam?.[j.key] as string) ?? ''} disabled={readOnly} onchange={(e) => setJam(j.key, (e.currentTarget as HTMLSelectElement).value)}>
            <option value="">Song's</option>
            {#each patternsFor(j.part) as p (p.id)}<option value={p.id}>{p.label}</option>{/each}
          </select>
        </label>
      {/each}
      <label class="fill">
        <input type="checkbox" checked={section.jam?.fill !== false} disabled={readOnly} onchange={(e) => setJam('fill', (e.currentTarget as HTMLInputElement).checked ? undefined : false)} />
        Fill at the end
      </label>
    </div>
  {/if}

  {#if section.of}
    <p class="again">
      Plays <b>{source ? sectionLabel(source) : 'another section'}</b> again: its chords and words. Edit them there, or
      {#if !readOnly}<button class="link" onclick={() => onedit((s) => {
            if (source) {
              s.chords = structuredClone($state.snapshot(source.chords));
              s.lyrics = structuredClone($state.snapshot(source.lyrics));
            }
            s.of = undefined;
          })}>make it its own</button>{:else}copy it{/if}.
    </p>
  {:else}
    <ChordGrid
      bars={section.chords}
      {beats}
      {carry}
      {readOnly}
      {brush}
      {diatonic}
      {playBar}
      {playCell}
      onchange={(bars, g) => onedit((s) => (s.chords = bars), g)}
      {onpick}
      {onplay}
    />
    <div class="words">
      <LyricsEditor
        lines={section.lyrics}
        {beats}
        {brush}
        {readOnly}
        onchange={(lines: LyricLine[], g) => onedit((s) => (s.lyrics = lines), g)}
        {onpaste}
        {onplay}
        sectionId={section.id}
        {tools}
        {analysis}
        {hints}
        {ondismiss}
      />
    </div>
  {/if}
  {#each riffs as r, i (i)}
    <RiffLane riff={r} name={label} {bpm} {readOnly} open={i === fresh} playTick={riffTick(r)} onchange={(x) => setRiff(i, x)} onplay={onplayriff} onmove={riffs.length > 1 ? (by) => moveRiff(i, by) : undefined} />
  {/each}
  {#if !readOnly && !section.of && riffs.length < MAX_RIFFS}
    <div class="add-riff">
      <button class="btn ghost sm" onclick={() => addRiff('guitar')}><Icon name="plus" size={13} /> Guitar tab</button>
      <button class="btn ghost sm" onclick={() => addRiff('bass')}><Icon name="plus" size={13} /> Bass tab</button>
      {#if onimportriff}<button class="btn ghost sm" onclick={onimportriff}><Icon name="upload" size={13} /> Tab from a song…</button>{/if}
    </div>
  {/if}
  <input
    class="notes"
    value={section.notes ?? ''}
    placeholder={readOnly ? '' : 'Notes: feel, dynamics, who plays what…'}
    maxlength="200"
    readonly={readOnly}
    aria-label="Section notes"
    oninput={(e) => onedit((s) => (s.notes = (e.currentTarget as HTMLInputElement).value || undefined), 'notes')}
  />
  {#if clips.length || (!readOnly && (online || onlisten))}
    <div class="clips">
      <ClipList {clips} {readOnly} onchange={onclips} />
      {#if !readOnly && (online || onlisten)}
        <div class="rec-row">
          {#if online}<Recorder id="sec-{section.id}" {bpm} beatsPerBar={beats} label="Record {label}" compact onsave={onrecord} />{/if}
          {#if onlisten}
            <button class="btn listen" title="Hear a recording: chords, notes and tab" onclick={onlisten}><Icon name="ear" size={14} /> Listen</button>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</section>

<style>
  .sec {
    background: var(--surface);
    border-radius: 14px;
    padding: 10px 14px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    box-shadow: inset 3px 0 0 color-mix(in srgb, var(--k) 70%, transparent);
    transition: box-shadow 0.15s;
  }
  .sec.current {
    box-shadow:
      inset 3px 0 0 var(--k),
      0 0 0 1.5px color-mix(in srgb, var(--k) 35%, transparent);
  }
  header {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--k);
    flex: none;
  }
  .name {
    border: 0;
    background: transparent;
    font-weight: 650;
    font-size: 16px;
    width: 9em;
    min-width: 5em;
    padding: 3px 6px;
    border-radius: 6px;
    outline: none;
  }
  .name:hover,
  .name:focus {
    background: var(--surface-2);
  }
  header select {
    border: 0;
    background: var(--surface-2);
    border-radius: 8px;
    height: 28px;
    padding: 0 6px;
    font-size: 12.5px;
  }
  .rep,
  .bars {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: 12.5px;
    color: var(--muted);
    background: var(--surface-2);
    border-radius: 8px;
    padding: 0 2px;
    font-variant-numeric: tabular-nums;
  }
  .sm {
    height: 26px !important;
  }
  .sm.icon {
    width: 24px !important;
  }
  .grow {
    flex: 1;
  }
  .menu-wrap {
    position: relative;
  }
  .menu {
    position: absolute;
    right: 0;
    top: 34px;
    z-index: 20;
    display: flex;
    flex-direction: column;
    min-width: 210px;
    padding: 6px;
    border-radius: 12px;
    background: var(--surface);
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.25);
  }
  .menu button {
    display: flex;
    align-items: center;
    gap: 8px;
    border: 0;
    background: transparent;
    text-align: left;
    padding: 7px 8px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 13.5px;
  }
  .menu button:hover:not(:disabled) {
    background: var(--surface-2);
  }
  .menu button:disabled {
    opacity: 0.4;
  }
  .menu .danger {
    color: var(--danger);
  }
  .menu .of {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 6px 8px;
    font-size: 12px;
    color: var(--muted);
  }
  .menu .of select {
    border: 0;
    background: var(--surface-2);
    border-radius: 8px;
    height: 30px;
    font-size: 13px;
  }
  .jam {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 12px;
    padding: 8px 10px;
    border-radius: 10px;
    background: var(--surface-2);
    font-size: 12.5px;
    color: var(--muted);
  }
  .jam label {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .jam select {
    border: 0;
    background: var(--surface);
    border-radius: 7px;
    height: 28px;
    font-size: 12.5px;
  }
  .jam .fill {
    flex-direction: row;
    align-items: center;
    gap: 5px;
    align-self: flex-end;
    padding-bottom: 5px;
  }
  .again {
    margin: 0;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--surface-2);
    color: var(--muted);
    font-size: 13.5px;
  }
  .link {
    border: 0;
    background: none;
    color: var(--accent);
    cursor: pointer;
    padding: 0;
    font: inherit;
  }
  .words {
    margin-top: 2px;
  }
  .notes {
    border: 0;
    background: transparent;
    font-size: 13px;
    color: var(--muted);
    padding: 4px 6px;
    border-radius: 6px;
    outline: none;
    font-style: italic;
  }
  .notes:focus {
    background: var(--surface-2);
    color: var(--text);
  }
  .clips {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .rec-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .listen :global(svg) {
    color: var(--accent);
  }
  .add-riff {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
  }
  .talk {
    color: var(--accent);
    font-weight: 650;
    padding: 0 9px;
  }
</style>
