<script lang="ts">
  // The Arrange view: the song as played. A timeline (ruler, form, chords,
  // words, a lane per part) to put sections in order, play them again, give
  // each time its own energy, tempo, key, meter, ending and parts; loop a
  // stretch; and export it. On a phone: the same as a list.
  //   Space plays · L loops the picked sections · ⌘D duplicates · ⌫ deletes
  //   · S splits at the ruler's cursor · 1–5 energy · ← → pick · + − zoom.
  import { untrack } from 'svelte';
  import Icon from '../../Icon.svelte';
  import Timeline, { type Lane } from './Timeline.svelte';
  import Inspector from './Inspector.svelte';
  import { chrome } from '../../../lib/chrome.svelte';
  import { jam, jamPosition, seekJam, setJamLoop } from '../../../lib/write/jam/engine.svelte';
  import type { JamBar } from '../../../lib/write/jam/plan';
  import type { TempoMap } from '../../../lib/write/arrange/tempo';
  import { clockLabel } from '../../../lib/write/arrange/tempo';
  import { arrangeLayout, type ItemBlock } from '../../../lib/write/arrange/layout';
  import { duplicateItems, editItem, insertItem, materialize, moveItem, removeItems, shapeEnergy, splitItem } from '../../../lib/write/arrange/arrangement';
  import { sectionLabel } from '../../../lib/write/content';
  import { download, exportArrangement, EXPORTS, type ExportKind } from '../../../lib/write/export/files';
  import { pinAt, spotOf } from '../../../lib/write/pins';
  import type { Together } from '../../../lib/write/together.svelte';
  import type { DraftDoc } from '../../../lib/write/editor.svelte';
  import type { Studio, TakeInfo } from '../../../lib/write/studio/studio.svelte';
  import { deleteRegions, duplicateRegion, findRegion, MAX_TRACKS, nudgeRegion, secondsOf, type Snap, splitRegion, TRACK_KINDS } from '../../../lib/write/studio/place';
  import RegionPanel from '../studio/RegionPanel.svelte';
  import TakesPool from '../studio/TakesPool.svelte';
  import PhoneTracks from '../studio/PhoneTracks.svelte';
  import { KIND_COLORS, SECTION_KINDS, type ArrangeItem, type Section, type SectionKind } from '../../../lib/write/types';

  let {
    doc,
    tl,
    map,
    playing,
    readOnly,
    active,
    exporting,
    onplay,
    onstop,
    onwav,
    onwrite,
    onnewsection,
    studio = null,
    online = true,
    onmixdown,
    onlistentake,
    together = null,
    onjump,
  }: {
    doc: DraftDoc;
    tl: JamBar[];
    map: TempoMap;
    playing: boolean;
    readOnly: boolean;
    /** The view is showing (its keys are live). */
    active: boolean;
    exporting: boolean;
    onplay: (from?: number) => void;
    onstop: () => void;
    onwav: () => void;
    /** Show a section in the Write view. */
    onwrite: (sectionId: string) => void;
    /** A new empty section of a kind (made by the editor); returns its id. */
    onnewsection: (kind: SectionKind) => Section;
    /** The recorder, once it's loaded. */
    studio?: Studio | null;
    online?: boolean;
    onmixdown?: () => void;
    onlistentake?: (t: TakeInfo) => void;
    /** Comments and all (null: nobody shares the draft). */
    together?: Together | null;
    onjump?: (bar: number, play: boolean) => void;
  } = $props();

  let regions = $state(new Set<string>());
  let grid = $state<Snap>('beat');
  let cursorSec = $state(-1);
  let addingTrack = $state(false);
  let region = $derived(studio && regions.size === 1 && findRegion(doc.fields.structure, [...regions][0]) ? [...regions][0] : null);
  // Regions that are gone (undone, deleted) aren't picked.
  $effect(() => {
    const st = doc.fields.structure;
    if ([...regions].some((id) => !findRegion(st, id))) regions = new Set([...regions].filter((id) => findRegion(st, id)));
  });

  function pickRegion(id: string | null, extend: boolean) {
    if (id) selected = new Set();
    if (!id) regions = new Set();
    else if (extend) {
      const next = new Set(regions);
      if (!next.delete(id)) next.add(id);
      regions = next;
    } else regions = new Set([id]);
    if (cursorSec >= 0 && !playing) {
      const b = cursorSec >= map.total ? tl.length - 1 : map.positionAt(cursorSec).bar;
      jam.cursor = Math.max(0, b);
    }
  }
  /** Keys that act on picked regions. True when it was one. */
  function regionKey(k: string, mod: boolean, shift: boolean): boolean {
    if (!studio || !regions.size || readOnly) return false;
    const ids = [...regions];
    if (k === 'Delete' || k === 'Backspace') {
      studio.edit((st) => deleteRegions(st, ids));
      regions = new Set();
    } else if (mod && k.toLowerCase() === 'd') {
      const made: string[] = [];
      studio.edit((st, p) => {
        for (const id of ids) {
          const n = duplicateRegion(st, p, id);
          if (n) made.push(n);
        }
      });
      regions = new Set(made);
    } else if (!mod && k.toLowerCase() === 's') studio.edit((st, p) => ids.forEach((id) => splitRegion(st, p, id, cursorSec)));
    else if (!mod && (k === 'ArrowLeft' || k === 'ArrowRight')) {
      const by = (k === 'ArrowLeft' ? -1 : 1) * (shift ? 0.001 : 0.01);
      studio.edit((st, p) => ids.forEach((id) => nudgeRegion(st, p, id, by)), 'nudge');
    } else return false;
    return true;
  }

  // ---- comments ----

  let marks = $derived.by(() => {
    if (!together) return [];
    return together.open.flatMap((t) => {
      const s = spotOf(t.pin, tl);
      const last = t.replies.filter((r) => !r.deleted).at(-1);
      return s ? [{ id: t.id, from: s.from, to: s.to, title: (t.deleted ? last?.body : t.body) ?? '', n: 1 + t.replies.length, fresh: together.isNew(t) || t.replies.some(together.isNew), on: together.thread === t.id }] : [];
    });
  });
  function openMark(id: number) {
    const m = marks.find((x) => x.id === id);
    together?.showThread(id);
    if (m) onjump?.(m.from, true);
  }
  /** About what's picked: a recording, a stretch looped, sections, or the bar the cursor's at. */
  function commentHere() {
    const g = region && studio ? findRegion(f.structure, region) : null;
    if (g) {
      const a = secondsOf(studio!.place, g.r) ?? 0;
      const from = map.positionAt(a).bar;
      const to = map.positionAt(Math.min(map.total - 0.001, a + g.r.dur - 0.01)).bar + 1;
      together?.commentOn(pinAt(f.structure, tl, from, to, { track: g.t.id }));
    } else if (jam.loop) together?.commentOn(pinAt(f.structure, tl, jam.loop[0], jam.loop[1]));
    else if (pick && pick.to > pick.from) together?.commentOn(pinAt(f.structure, tl, pick.from, pick.to));
    else together?.commentOn(pinAt(f.structure, tl, playing && jam.bar >= 0 ? jam.bar : jam.cursor));
  }

  let f = $derived(doc.fields);
  let layout = $derived(arrangeLayout(f.structure, tl, map, f.structure.jam, f.feel));
  let selected = $state(new Set<number>());
  let focusPart = $state<Lane | null>(null);
  let zoom = $state(untrack(() => (chrome.phone ? 12 : 22)));
  let snap = $state<'bar' | 'section'>('bar');
  let follow = $state(true);
  let cursorBar = $state(0);
  let adding = $state(false);
  let exportOpen = $state(false);
  let busy = $state('');
  let error = $state('');
  let timeline = $state<Timeline | null>(null);
  let pick = $derived(layout.blocks.find((b) => selected.has(b.index)) ?? null);
  let playingInst = $derived(playing && jam.bar >= 0 ? (tl[jam.bar]?.inst ?? -1) : -1);
  let explicit = $derived(!!f.structure.arrangement?.length);

  // Selections past the end (after a delete) go.
  $effect(() => {
    const n = layout.blocks.length;
    if ([...selected].some((i) => i >= n)) selected = new Set([...selected].filter((i) => i < n));
  });

  function edit(change: (st: typeof f.structure) => void, group = '') {
    if (readOnly) return;
    doc.edit((x) => change(x.structure), group);
  }
  function editPicked(change: (it: ArrangeItem) => void, group = '') {
    const it = pick?.item;
    if (!it) return;
    edit((st) => {
      materialize(st);
      editItem(st, it.id, change);
    }, group ? `arr:${it.id}:${group}` : '');
  }

  function select(index: number, lane: Lane, extend: boolean) {
    regions = new Set();
    if (extend && selected.size) {
      const all = [...selected, index];
      const a = Math.min(...all);
      const b = Math.max(...all);
      selected = new Set(Array.from({ length: b - a + 1 }, (_, k) => a + k));
    } else selected = new Set([index]);
    focusPart = lane === 'form' || lane === 'chords' || lane === 'lyrics' ? null : lane;
  }

  function reorder(from: number, to: number) {
    edit((st) => moveItem(st, from, to));
    selected = new Set([to]);
  }

  function duplicate() {
    if (!selected.size) return;
    let made: number[] = [];
    edit((st) => (made = duplicateItems(st, [...selected])));
    selected = new Set(made);
  }

  function remove() {
    if (!selected.size) return;
    if (selected.size >= layout.blocks.length) {
      error = 'An arrangement keeps at least one section.';
      return;
    }
    const drop = [...selected];
    edit((st) => removeItems(st, drop));
    selected = new Set([Math.max(0, Math.min(...drop) - 1)]);
  }

  function split() {
    const b = pick;
    if (!b) return;
    const at = cursorBar > b.from && cursorBar < b.to ? cursorBar - b.from : Math.floor((b.to - b.from) / 2);
    let ok = false;
    edit((st) => (ok = splitItem(st, b.index, at)));
    if (!ok) error = 'Split needs a bar inside the section (click the ruler there), and a section with its own chords.';
  }

  function add(sectionId: string) {
    const at = pick ? Math.max(...selected) + 1 : layout.blocks.length;
    edit((st) => insertItem(st, at, sectionId));
    selected = new Set([at]);
    adding = false;
  }
  function addNew(kind: SectionKind) {
    const s = onnewsection(kind);
    add(s.id);
  }

  function setLoop(r: [number, number] | null) {
    setJamLoop(r);
    if (r && !playing) jam.cursor = r[0];
  }
  function loopPicked() {
    if (jam.loop) return setLoop(null);
    const bs = layout.blocks.filter((b) => selected.has(b.index) && b.to > b.from);
    if (!bs.length) return;
    setLoop([Math.min(...bs.map((b) => b.from)), Math.max(...bs.map((b) => b.to))]);
  }
  function playFrom() {
    if (playing) return onstop();
    const from = jam.loop ? jam.loop[0] : pick && pick.to > pick.from ? pick.from : jam.cursor;
    onplay(from);
  }
  function seek(bar: number) {
    cursorBar = bar;
    seekJam(bar);
    if (!playing) jam.cursor = bar;
  }

  async function exportAs(kind: ExportKind | 'wav') {
    exportOpen = false;
    error = '';
    if (kind === 'wav') return onwav();
    busy = kind;
    try {
      const { blob, name } = await exportArrangement({ title: f.title, artist: f.artist, capo: f.capo, bpm: f.bpm ?? 90, timeSig: f.time_signature, feel: f.feel, structure: $state.snapshot(f.structure) as typeof f.structure }, kind);
      download(blob, name);
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = '';
    }
  }

  function typing(t: EventTarget | null) {
    return !!(t as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable], [role="application"]');
  }
  function onkey(e: KeyboardEvent) {
    if (!active || typing(e.target) || e.altKey) return;
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key;
    let done = true;
    if (regionKey(k, mod, e.shiftKey)) done = true;
    else if ((k === 'r' || k === 'R') && !mod && studio && (!readOnly || studio.part)) {
      if (studio.rec) studio.stop();
      else void studio.record(playing ? Math.max(0, jam.bar) : jam.cursor);
    } else if (k === ' ' && !mod) playFrom();
    else if ((k === 'l' || k === 'L') && !mod) loopPicked();
    else if (mod && (k === 'd' || k === 'D')) duplicate();
    else if ((k === 'Delete' || k === 'Backspace') && !mod) remove();
    else if ((k === 's' || k === 'S') && !mod) split();
    else if (!mod && /^[0-5]$/.test(k) && pick) editPicked((x) => (k === '0' ? delete x.energy : (x.energy = +k)));
    else if (!mod && (k === 'ArrowRight' || k === 'ArrowLeft') && layout.blocks.length) {
      const cur = pick ? pick.inst : -1;
      const next = Math.max(0, Math.min(layout.blocks.length - 1, cur + (k === 'ArrowRight' ? 1 : -1)));
      const b = layout.blocks[next];
      if (e.shiftKey) select(b.index, 'form', true);
      else selected = new Set([b.index]);
      timeline?.reveal(b.t0);
    } else if (!mod && (k === '+' || k === '=')) zoom = Math.min(160, zoom * 1.25);
    else if (!mod && (k === '-' || k === '_')) zoom = Math.max(3, zoom / 1.25);
    else if (k === 'Escape') {
      selected = new Set();
      regions = new Set();
      addingTrack = false;
      adding = false;
      exportOpen = false;
    } else done = false;
    if (done) e.preventDefault();
  }

  // A part's own pattern or mute, from the phone list's quick toggles too.
  const energyDots = (b: ItemBlock) => Array.from({ length: 5 }, (_, k) => k < b.energy);
</script>

<svelte:window onkeydown={onkey} />

<div class="arrange" class:phone={chrome.phone}>
  <div class="toolbar">
    <div class="stat">
      <b>{clockLabel(layout.total)}</b>
      <span class="muted small">{tl.length} bars · {layout.blocks.length} {layout.blocks.length === 1 ? 'section' : 'sections'}{explicit ? '' : ' · in written order'}</span>
    </div>
    <span class="grow"></span>
    {#if !readOnly}
      <div class="menu-wrap">
        <button class="btn" onclick={() => (adding = !adding)} aria-expanded={adding}><Icon name="plus" size={14} /> Section</button>
        {#if adding}
          <div class="menu" role="menu">
            <div class="mh muted small">Play again</div>
            {#each f.structure.sections as s (s.id)}
              <button role="menuitem" onclick={() => add(s.id)}><span class="sw" style="background:{KIND_COLORS[s.kind]}"></span>{sectionLabel(s)}</button>
            {/each}
            <div class="mh muted small">New</div>
            <div class="kinds">
              {#each SECTION_KINDS.filter((k) => k.id !== 'other') as k (k.id)}
                <button role="menuitem" onclick={() => addNew(k.id)}><span class="sw" style="background:{KIND_COLORS[k.id]}"></span>{k.label}</button>
              {/each}
            </div>
          </div>
        {/if}
      </div>
      {#if studio && studio.tracks.length < MAX_TRACKS}
        <div class="menu-wrap">
          <button class="btn" onclick={() => (addingTrack = !addingTrack)} aria-expanded={addingTrack} title="A track to record on ({studio.tracks.length} of {MAX_TRACKS})"><Icon name="mic" size={14} /> Track</button>
          {#if addingTrack}
            <div class="menu" role="menu">
              {#each TRACK_KINDS as k (k.id)}
                <button role="menuitem" onclick={() => (studio.addTrack(k.id), (addingTrack = false))}><span class="sw" style="background:{k.color}"></span>{k.label}</button>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
      <button class="btn ghost" title="Give each section the energy its kind usually has (verse 2, chorus 4, bridge 3, the last chorus 5)" onclick={() => edit((st) => (materialize(st), shapeEnergy(st, true)))}><Icon name="wand" size={14} /> Shape energy</button>
    {/if}
    {#if !chrome.phone}
      <div class="seg" role="radiogroup" aria-label="Snap the loop to">
        <button role="radio" aria-checked={snap === 'bar'} class:on={snap === 'bar'} onclick={() => (snap = 'bar')} title="Loop region snaps to bars">Bars</button>
        <button role="radio" aria-checked={snap === 'section'} class:on={snap === 'section'} onclick={() => (snap = 'section')} title="Loop region snaps to sections">Sections</button>
      </div>
      {#if studio?.tracks.length}
        <div class="seg" role="radiogroup" aria-label="Snap recordings to">
          {#each [['bar', 'Bar'], ['beat', 'Beat'], ['off', 'Off']] as const as [id, label] (id)}
            <button role="radio" aria-checked={grid === id} class:on={grid === id} title={id === 'off' ? 'Recordings move freely' : `Recordings snap to ${id}s (hold ⌥ to move freely)`} onclick={() => (grid = id)}>{label}</button>
          {/each}
        </div>
      {/if}
      <div class="zoom">
        <button class="btn ghost icon sm" aria-label="Zoom out (−)" onclick={() => (zoom = Math.max(3, zoom / 1.25))}><Icon name="zoom-out" size={15} /></button>
        <button class="btn ghost icon sm" aria-label="Zoom in (+)" onclick={() => (zoom = Math.min(160, zoom * 1.25))}><Icon name="zoom-in" size={15} /></button>
      </div>
      <button class="btn ghost sm" class:on={follow} aria-pressed={follow} onclick={() => (follow = !follow)} title="The view follows the playhead">Follow</button>
    {/if}
    {#if together?.canSuggest && !chrome.phone}<button class="btn ghost" title="Comment on what’s picked, or the bar the cursor’s at" onclick={commentHere}><Icon name="chat" size={14} /> Comment</button>{/if}
    <button class="btn ghost" class:on={!!jam.loop} aria-pressed={!!jam.loop} disabled={!jam.loop && !selected.size} onclick={loopPicked} title="Loop the picked sections (L); or drag on the ruler">
      <Icon name="repeat" size={14} />{jam.loop ? ` ${jam.loop[0] + 1}–${jam.loop[1]}` : ' Loop'}
    </button>
    <div class="menu-wrap">
      <button class="btn" onclick={() => (exportOpen = !exportOpen)} aria-expanded={exportOpen} disabled={!tl.length || !!busy || exporting}><Icon name="download" size={14} /> {busy || exporting ? 'Exporting…' : 'Export'}</button>
      {#if exportOpen}
        <div class="menu right" role="menu">
          {#each EXPORTS as x (x.kind)}
            <button role="menuitem" onclick={() => exportAs(x.kind)}><b>{x.label}</b><span class="muted small">{x.note}</span></button>
          {/each}
          {#if onmixdown}
            <button role="menuitem" onclick={() => ((exportOpen = false), onmixdown())}><b>Mix down</b><span class="muted small">Everything you hear, as MP3, WAV or stems</span></button>
          {:else}
            <button role="menuitem" onclick={() => exportAs('wav')}><b>WAV audio</b><span class="muted small">The jam, bounced{jam.loop ? ' (the loop)' : ''}</span></button>
          {/if}
        </div>
      {/if}
    </div>
  </div>
  {#if error}<p class="note">{error} <button class="btn ghost icon sm" aria-label="Dismiss" onclick={() => (error = '')}><Icon name="x" size={13} /></button></p>{/if}

  {#if chrome.phone}
    {#if studio}<PhoneTracks {studio} total={Math.max(0.01, layout.total)} {readOnly} />{/if}
    <ol class="list">
      {#each layout.blocks as b (b.item.id + ':' + b.index)}
        {@const open = selected.has(b.index)}
        <li class:open class:now={playingInst === b.inst} style="--k:{KIND_COLORS[b.sec.kind]}">
          <button class="row" onclick={() => (selected = open ? new Set() : new Set([b.index]))}>
            <span class="bar"></span>
            <span class="name"><b>{sectionLabel(b.sec)}{b.item.label ? ` (${b.item.label})` : ''}</b>{b.repeat > 1 ? ` ×${b.repeat}` : ''}</span>
            <span class="dots" aria-label="Energy {b.energy || 'as written'}">{#each energyDots(b) as on, k (k)}<i class:on></i>{/each}</span>
            <span class="muted small">{b.to - b.from} bars · {clockLabel(b.t1 - b.t0)}</span>
          </button>
          <div class="quick">
            <span class="muted small">{[b.item.tempo ? `♩=${b.item.tempo}` : '', b.item.ts ?? '', b.item.transpose ? `${b.item.transpose > 0 ? '+' : ''}${b.item.transpose}` : '', b.item.ramp ? `→ ${b.item.ramp.to}` : '', b.item.hold ? 'hold' : '', b.item.stop ? 'stop' : ''].filter(Boolean).join(' · ')}</span>
            <span class="grow"></span>
            {#if together && b.to > b.from}
              {@const n = marks.filter((m) => m.from >= b.from && m.from < b.to)}
              {#if n.length || together.canSuggest}<button class="btn ghost sm" class:icon={!n.length} class:talk={n.length} aria-label={n.length ? `${n.length} comments here` : 'Comment here'} onclick={() => (n.length ? openMark(n[0].id) : together!.commentOn(pinAt(f.structure, tl, b.from, b.to)))}><Icon name="chat" size={14} />{n.length || ''}</button>{/if}
            {/if}
            <button class="btn ghost icon sm" aria-label="Play from here" onclick={() => onplay(b.from)}><Icon name="music" size={14} /></button>
            {#if !readOnly}
              <button class="btn ghost icon sm" aria-label="Move up" disabled={b.inst === 0} onclick={() => reorder(b.index, b.index - 1)}><Icon name="chevron-up" size={14} /></button>
              <button class="btn ghost icon sm" aria-label="Move down" disabled={b.inst === layout.blocks.length - 1} onclick={() => reorder(b.index, b.index + 1)}><Icon name="chevron-down" size={14} /></button>
            {/if}
          </div>
          {#if open}
            <Inspector block={b} sections={f.structure.sections} {readOnly} {focusPart} compact onedit={editPicked} onwrite={() => onwrite(b.sec.id)} onduplicate={duplicate} onsplit={split} onremove={remove} />
          {/if}
        </li>
      {/each}
    </ol>
  {:else}
    <Timeline
      bind:this={timeline}
      bind:zoom
      {layout}
      {map}
      {tl}
      {snap}
      {selected}
      {focusPart}
      loop={jam.loop}
      {playing}
      {follow}
      position={jamPosition}
      {readOnly}
      onselect={select}
      onreorder={reorder}
      onloop={setLoop}
      onseek={seek}
      oncursor={(b) => (cursorBar = b)}
      {studio}
      {regions}
      {grid}
      bind:cursorSec
      onregion={pickRegion}
      {marks}
      onmark={openMark}
    />
    {#if studio && region}
      <RegionPanel {studio} id={region} cursor={cursorSec} {grid} {readOnly} onselect={(id) => (regions = new Set(id ? [id] : []))} onlisten={onlistentake} />
    {:else if regions.size > 1}
      <p class="hint muted small">{regions.size} recordings picked: drag to move them together · <kbd>⌫</kbd> takes them off the timeline · <kbd>←</kbd><kbd>→</kbd> nudge 10 ms (<kbd>⇧</kbd> 1 ms)</p>
    {:else if pick}
      <Inspector block={pick} sections={f.structure.sections} {readOnly} {focusPart} onedit={editPicked} onwrite={() => onwrite(pick.sec.id)} onduplicate={duplicate} onsplit={split} onremove={remove} />
    {:else}
      <p class="hint muted small">
        Click a section to change it; drag it to move it. Drag on the ruler to loop, click it to jump. <kbd>Space</kbd> play · <kbd>L</kbd> loop · <kbd>⌘D</kbd> duplicate · <kbd>⌫</kbd> delete · <kbd>S</kbd> split · <kbd>1</kbd>–<kbd>5</kbd> energy · <kbd>⌘</kbd>+scroll zoom{#if studio && !readOnly}{' · '}<kbd>R</kbd> record{/if}
      </p>
    {/if}
  {/if}
  {#if studio}<TakesPool {studio} cursor={cursorSec >= 0 ? cursorSec : map.secondsAt(jam.cursor)} {readOnly} {online} onlisten={onlistentake} />{/if}
</div>

<style>
  .arrange {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .stat {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  .stat b {
    font-size: 20px;
    font-variant-numeric: tabular-nums;
  }
  .grow {
    flex: 1;
  }
  .btn.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .seg {
    display: inline-flex;
    background: var(--surface-2);
    border-radius: 10px;
    padding: 2px;
  }
  .seg button {
    border: 0;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    padding: 4px 10px;
    border-radius: 8px;
    cursor: pointer;
  }
  .seg button.on {
    background: var(--surface);
    color: var(--text);
  }
  .zoom {
    display: inline-flex;
  }
  .menu-wrap {
    position: relative;
  }
  .menu {
    position: absolute;
    z-index: 20;
    top: calc(100% + 6px);
    left: 0;
    min-width: 220px;
    max-height: 70vh;
    overflow: auto;
    background: var(--surface);
    border-radius: 14px;
    box-shadow: 0 12px 40px rgb(0 0 0 / 0.22);
    padding: 6px;
    display: flex;
    flex-direction: column;
  }
  .menu.right {
    left: auto;
    right: 0;
    min-width: 300px;
  }
  .menu button {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    border: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    text-align: left;
    padding: 7px 10px;
    border-radius: 9px;
    cursor: pointer;
  }
  .menu:not(.right) button {
    flex-direction: row;
    align-items: center;
    gap: 8px;
  }
  .menu button:hover {
    background: var(--hover);
  }
  .mh {
    padding: 6px 10px 2px;
  }
  .kinds {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
  .sw {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    flex: none;
  }
  .note {
    margin: 0;
    padding: 8px 12px;
    border-radius: 12px;
    background: var(--accent-soft);
    font-size: 13px;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .hint {
    margin: 0;
    padding: 0 4px;
  }
  kbd {
    font: inherit;
    font-size: 11px;
    background: var(--surface-2);
    border-radius: 4px;
    padding: 0 4px;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .list li {
    min-width: 0;
    background: var(--surface);
    border-radius: 14px;
    padding: 4px 8px 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .list li.now {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .list .row {
    display: flex;
    align-items: center;
    gap: 8px;
    border: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    text-align: left;
    padding: 6px 2px;
    cursor: pointer;
  }
  .list .bar {
    width: 4px;
    align-self: stretch;
    border-radius: 2px;
    background: var(--k);
  }
  .list .name {
    flex: 1;
    min-width: 0;
  }
  .dots {
    display: inline-flex;
    gap: 3px;
  }
  .dots i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--k);
    opacity: 0.25;
  }
  .dots i.on {
    opacity: 1;
  }
  .quick {
    display: flex;
    align-items: center;
    gap: 2px;
    padding-left: 14px;
  }
  .talk {
    color: var(--accent);
    font-weight: 650;
  }
</style>
