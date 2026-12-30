<script lang="ts">
  // The running order: each track's key, tempo, energy, mood and length, how
  // one leads into the next, and what's worth noticing about the whole.
  import './album.css';
  import Icon from '../../Icon.svelte';
  import { RELATION_LABELS } from '../../../lib/keys';
  import { Reorder } from '../../../lib/reorder.svelte';
  import { fmtDuration } from '../../../lib/tempo';
  import { ENERGY_LABELS } from '../../../lib/write/jam/plan';
  import { between, mapTrack, observe } from '../../../lib/write/album/cohesion';
  import type { Album, AlbumPatch, AlbumTrack } from '../../../lib/write/album/types';
  import EnergyCurve from './EnergyCurve.svelte';

  let {
    album,
    online,
    onmove,
    onopen,
    onpatch,
  }: { album: Album; online: boolean; onmove: (from: number, to: number) => void; onopen: (t: AlbumTrack) => void; onpatch: (p: AlbumPatch) => void } = $props();

  let map = $derived(album.tracks.map(mapTrack));
  let links = $derived(map.map((t, i) => (i ? between(map[i - 1], t) : null)));
  let seen = $derived(observe(map));
  let notes = $derived(seen.filter((o) => !album.dismissed.includes(o.key)));
  let hidden = $derived(seen.length - notes.length);
  let about = $state<number[]>([]);

  let listEl = $state<HTMLOListElement>();
  const rows = new Reorder(() => listEl, (a, b) => b >= 0 && b < album.tracks.length && a !== b && onmove(a, b));
</script>

{#if map.length > 1}
  <section class="curve">
    <h3>Energy</h3>
    <EnergyCurve tracks={map} onpick={(i) => onopen(album.tracks[i])} />
  </section>
{/if}

{#if notes.length || hidden}
  <ul class="notes" aria-label="Worth noticing">
    {#each notes as o (o.key)}
      <li onpointerenter={() => (about = o.tracks)} onpointerleave={() => (about = [])}>
        <Icon name="bulb" size={14} /><span>{o.text}</span>
        <button aria-label="Dismiss: {o.text}" title="Dismiss" disabled={!online} onclick={() => onpatch({ dismiss: [o.key] })}><Icon name="x" size={13} /></button>
      </li>
    {/each}
    {#if hidden}<li class="back"><button class="link" disabled={!online} onclick={() => onpatch({ undismiss: true })}>Show {hidden} dismissed</button></li>{/if}
  </ul>
{/if}

<ol class:dragging={!!rows.drag} bind:this={listEl}>
  {#each album.tracks as t, i (t.id)}
    {@const m = map[i]}
    {@const l = links[i]}
    <li class:lifted={rows.drag?.from === i} style:transform={rows.drag ? `translateY(${rows.shift(i)}px)` : null}>
      {#if l && (l.relation !== 'unknown' || l.bpmDelta || l.retune)}
        <div class="link-row {l.tone}">
          {#if l.relation !== 'unknown'}<span class="dot"></span><span>{RELATION_LABELS[l.relation]}</span>{/if}
          {#if l.bpmDelta}<span class="chip" class:big={Math.abs(l.bpmDelta) >= 30}>{l.bpmDelta > 0 ? '+' : '−'}{Math.abs(l.bpmDelta)} BPM</span>{/if}
          {#if l.retune}<span class="chip">Retune: {l.retune.to}</span>{/if}
        </div>
      {/if}
      <div class="row" class:planned={m.planned} class:about={about.includes(t.id)}>
        {#if online}
          <button class="grip" aria-label="Move {m.title} (drag, or use the arrow keys)" onpointerdown={(e) => rows.start(e, i)} onkeydown={(e) => rows.key(e, i)}><Icon name="grip" size={18} /></button>
        {/if}
        <span class="n">{i + 1}</span>
        <button class="main" onclick={() => onopen(t)}>
          <span class="name"><b>{m.title}</b>{#if m.planned && !t.gone}<span class="tag">Planned</span>{/if}</span>
          <span class="meta">
            <span class="key">{m.keyName || '–'}</span>
            <span class="bpm">{m.bpm ? `${Math.round(m.bpm)} BPM` : '–'}</span>
            <span class="en" title={m.energy == null ? 'Energy not set' : ENERGY_LABELS[Math.round(m.energy)]}>
              {#each [1, 2, 3, 4, 5] as e (e)}<i class:on={m.energy != null && Math.round(m.energy) >= e}></i>{/each}
              <span class="sr">{m.energy == null ? 'Energy not set' : ENERGY_LABELS[Math.round(m.energy)]}</span>
            </span>
            {#if m.meter && m.meter !== '4/4'}<span>{m.meter}</span>{/if}
            {#if m.mood}<span class="mood">{m.mood}</span>{/if}
          </span>
        </button>
        <span class="len" title={m.estimated ? 'An estimate' : ''}>{m.estimated ? '~' : ''}{fmtDuration(m.seconds)}</span>
      </div>
    </li>
  {/each}
</ol>

<style>
  .curve {
    padding: 14px 16px 10px;
    border-radius: 16px;
    background: var(--surface);
  }
  h3 {
    margin: 0 0 8px;
    font-size: 13.5px;
  }
  .notes {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 12px 0 0;
    padding: 0;
    list-style: none;
  }
  .notes li {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 3px 4px 3px 12px;
    border-radius: 14px;
    background: var(--surface-2);
    font-size: 13px;
  }
  .notes li > :global(svg) {
    flex: none;
    color: var(--muted);
  }
  .notes button {
    display: grid;
    place-items: center;
    flex: none;
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .notes button:hover {
    background: var(--hover);
    color: var(--text);
  }
  .notes .back {
    padding: 3px 4px;
    background: none;
  }
  .notes .link {
    width: auto;
    padding: 0 8px;
    border-radius: 8px;
    font-size: 12.5px;
  }
  ol {
    margin: 12px 0 0;
    padding: 0;
    list-style: none;
  }
  li.lifted {
    position: relative;
    z-index: 2;
  }
  .dragging li:not(.lifted) {
    transition: transform 0.15s;
  }
  .lifted .row {
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.28);
  }
  .lifted .link-row {
    visibility: hidden;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 54px;
    margin: 4px 0;
    padding: 4px 16px 4px 6px;
    border-radius: 14px;
    background: var(--surface);
  }
  .row:not(:has(.grip)) {
    padding-left: 14px;
  }
  .row.planned {
    background: color-mix(in srgb, var(--surface) 55%, var(--bg));
  }
  .row.about {
    background: var(--accent-soft);
  }
  .grip {
    all: unset;
    display: grid;
    place-items: center;
    flex: none;
    width: 32px;
    height: 44px;
    border-radius: 8px;
    color: var(--muted);
    opacity: 0.6;
    cursor: grab;
    touch-action: none;
  }
  .grip:hover,
  .grip:focus-visible {
    opacity: 1;
    background: var(--surface-2);
  }
  .n {
    flex: none;
    width: 20px;
    text-align: right;
    color: var(--muted);
    font: 600 13px var(--font-mono);
  }
  .main {
    all: unset;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px 16px;
    padding: 6px 4px;
    border-radius: 8px;
    cursor: pointer;
  }
  .main:focus-visible {
    outline: 2px solid var(--accent);
  }
  .name {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  .name b {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 650;
  }
  .tag {
    flex: none;
    font-size: 12px;
    color: var(--muted);
  }
  .meta {
    display: grid;
    grid-template-columns: 40px 64px 58px 34px 90px;
    align-items: center;
    gap: 0 12px;
    font-size: 13px;
    color: var(--muted);
    white-space: nowrap;
  }
  .key {
    color: var(--chord);
    font-weight: 650;
  }
  .mood {
    grid-column: 5;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .en {
    display: inline-flex;
    gap: 3px;
  }
  .en i {
    width: 8px;
    height: 8px;
    border-radius: 3px;
    background: var(--surface-2);
  }
  .planned .en i {
    background: var(--line);
  }
  .en i.on {
    background: var(--accent);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .len {
    flex: none;
    min-width: 44px;
    text-align: right;
    font-size: 13px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .link-row {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-left: 48px;
    font-size: 12px;
    color: var(--muted);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--line-strong);
  }
  .good .dot {
    background: var(--good);
  }
  .ok .dot {
    background: var(--accent);
  }
  .far .dot {
    background: var(--danger);
  }
  .chip {
    padding: 0 8px;
    border-radius: 999px;
    background: var(--surface-2);
    font-weight: 600;
  }
  .chip.big {
    background: var(--accent-soft);
    color: var(--accent);
  }
  @media (max-width: 720px) {
    .main {
      flex-direction: column;
      align-items: stretch;
    }
    .meta {
      display: flex;
      flex-wrap: wrap;
      gap: 2px 12px;
      font-size: 12.5px;
    }
    .row {
      padding-right: 12px;
    }
  }
</style>
