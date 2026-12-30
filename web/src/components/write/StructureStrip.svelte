<script lang="ts">
  // The song at a glance: a block for each time through a section, in the
  // order played (the arrangement), as wide as it lasts (the tempo map), in
  // its kind's colour; the playhead runs along it. Click a block to go there;
  // drag blocks to reorder (desktop).
  import { fmtDuration } from '../../lib/tempo';
  import type { JamBar } from '../../lib/write/jam/plan';
  import type { TempoMap } from '../../lib/write/arrange/tempo';
  import { played, sectionLabel } from '../../lib/write/content';
  import { KIND_COLORS, type DraftStructure } from '../../lib/write/types';

  let {
    structure,
    tl,
    map,
    bpm,
    current = '',
    playingInst = -1,
    progress = 0,
    onpick,
    onmove,
  }: {
    structure: DraftStructure;
    tl: JamBar[];
    map: TempoMap;
    bpm: number;
    /** The section being edited. */
    current?: string;
    /** The time through being heard (index into played()), and how far through it (0..1). */
    playingInst?: number;
    progress?: number;
    /** A block picked: its section, and which time through it is. */
    onpick: (id: string, inst: number) => void;
    /** Moves a block (indices into the arrangement, or the sections when there's none). */
    onmove?: (from: number, to: number) => void;
  } = $props();

  let blocks = $derived.by(() => {
    const ps = played(structure);
    const range = new Map<number, [number, number]>();
    for (const b of tl) {
      const r = range.get(b.inst);
      range.set(b.inst, r ? [r[0], b.i + 1] : [b.i, b.i + 1]);
    }
    return ps.map((p, inst) => {
      const r = range.get(inst);
      const bars = r ? r[1] - r[0] : 0;
      const sec = r ? map.seconds(r[0], r[1]) : 0;
      return { p, inst, i: p.index, bars, sec, label: sectionLabel(p.sec) + (p.item.label ? ` (${p.item.label})` : '') };
    });
  });
  let totalBars = $derived(tl.length);

  let dragging = $state(-1);
  let over = $state(-1);
</script>

<div class="strip">
  <div class="blocks">
    {#each blocks as b (b.p.item.id + ':' + b.inst)}
      <button
        class="block"
        class:current={b.p.sec.id === current}
        class:playing={b.inst === playingInst}
        class:over={over === b.i && dragging !== b.i}
        style="--k:{KIND_COLORS[b.p.sec.kind]}; flex-grow:{Math.max(0.5, b.sec)}"
        title="{b.label}: {b.bars} {b.bars === 1 ? 'bar' : 'bars'} · {fmtDuration(b.sec)}"
        draggable={!!onmove}
        ondragstart={(e) => {
          dragging = b.i;
          e.dataTransfer?.setData('text/x-section', String(b.i));
        }}
        ondragover={(e) => {
          if (dragging < 0) return;
          e.preventDefault();
          over = b.i;
        }}
        ondragleave={() => (over = -1)}
        ondrop={(e) => {
          e.preventDefault();
          if (dragging >= 0 && dragging !== b.i) onmove?.(dragging, b.i);
          dragging = over = -1;
        }}
        ondragend={() => (dragging = over = -1)}
        onclick={() => onpick(b.p.sec.id, b.inst)}
      >
        <span class="name">{b.label}{b.p.repeat > 1 ? ` ×${b.p.repeat}` : ''}</span>
        {#if b.inst === playingInst}<i class="head" style="left:{Math.min(100, progress * 100)}%"></i>{/if}
      </button>
    {/each}
    {#if !blocks.length}<span class="none">Sections show up here</span>{/if}
  </div>
  <span class="len" title="{totalBars} bars, {Math.round(bpm)} BPM to start">{totalBars} bars · {fmtDuration(map.total)}</span>
</div>

<style>
  .strip {
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .blocks {
    flex: 1;
    display: flex;
    gap: 3px;
    min-width: 0;
    height: 30px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .block {
    position: relative;
    flex-basis: 0;
    min-width: 22px;
    border: 0;
    border-radius: 6px;
    background: color-mix(in srgb, var(--k) 26%, var(--surface-2));
    color: color-mix(in srgb, var(--k) 70%, var(--text));
    font-size: 11.5px;
    font-weight: 600;
    padding: 0 6px;
    overflow: hidden;
    cursor: pointer;
    text-align: left;
    transition: background 0.15s;
  }
  .block:hover {
    background: color-mix(in srgb, var(--k) 40%, var(--surface-2));
  }
  .block.current {
    box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--k) 80%, transparent);
  }
  .block.playing {
    background: color-mix(in srgb, var(--k) 50%, var(--surface-2));
  }
  .block.over {
    outline: 2px dashed var(--accent);
  }
  .name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    display: block;
  }
  .head {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    background: var(--text);
    opacity: 0.8;
  }
  .none {
    color: var(--muted);
    font-size: 13px;
    align-self: center;
  }
  .len {
    font-size: 12.5px;
    color: var(--muted);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  @media (max-width: 560px) {
    .len {
      display: none;
    }
  }
</style>
