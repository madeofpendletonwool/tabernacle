<script lang="ts">
  // The album's energy, track by track: one line, a point each. Planned ones
  // are hollow; the line breaks where a track's energy isn't known.
  import { ENERGY_LABELS } from '../../../lib/write/jam/plan';
  import type { MapTrack } from '../../../lib/write/album/cohesion';

  let { tracks, onpick }: { tracks: MapTrack[]; onpick: (i: number) => void } = $props();

  const H = 132;
  const L = 62;
  const R = 14;
  const T = 14;
  const B = 24;
  let w = $state(600);
  let x = $derived((i: number) => L + (tracks.length < 2 ? (w - L - R) / 2 : (i * (w - L - R)) / (tracks.length - 1)));
  const y = (e: number) => T + ((5 - e) * (H - T - B)) / 4;
  let path = $derived(tracks.map((t, i) => (t.energy == null ? '' : `${i && tracks[i - 1].energy != null ? 'L' : 'M'}${x(i).toFixed(1)} ${y(t.energy).toFixed(1)}`)).join(''));
  let at = $state<number | null>(null);
  const word = (e: number) => ENERGY_LABELS[Math.round(e)];
  let step = $derived(tracks.length > 1 ? (w - L - R) / (tracks.length - 1) : w);
</script>

<div class="plot" bind:clientWidth={w} role="group" aria-label="Energy, track by track">
  <svg width={w} height={H} aria-hidden="true">
    {#each [1, 3, 5] as e (e)}
      <line x1={L - 6} x2={w - R + 6} y1={y(e)} y2={y(e)} class="grid" />
      <text x={0} y={y(e) + 4}>{ENERGY_LABELS[e]}</text>
    {/each}
    {#if at !== null}<line x1={x(at)} x2={x(at)} y1={T - 6} y2={H - B + 4} class="cross" />{/if}
    <path d={path} />
    {#each tracks as t, i (t.id)}
      {#if t.energy != null}<circle cx={x(i)} cy={y(t.energy)} r={at === i ? 6 : 5} class:planned={t.planned} />{/if}
      <text class="no" class:on={at === i} x={x(i)} y={H - 5} text-anchor="middle">{i + 1}</text>
    {/each}
  </svg>
  {#each tracks as t, i (t.id)}
    <button
      style:left="{x(i) - Math.min(step, 44) / 2}px"
      style:width="{Math.min(step, 44)}px"
      aria-label="{i + 1}. {t.title}: {t.energy == null ? 'energy not set' : word(t.energy)}"
      onpointerenter={() => (at = i)}
      onpointerleave={() => (at = null)}
      onfocus={() => (at = i)}
      onblur={() => (at = null)}
      onclick={() => onpick(i)}
    ></button>
  {/each}
  {#if at !== null && tracks[at]}
    <div class="tip" style:left="{Math.max(80, Math.min(w - 80, x(at)))}px"><b>{tracks[at].title}</b><span>{tracks[at].energy == null ? 'Energy not set' : `${word(tracks[at].energy!)}${tracks[at].planned ? ', planned' : ''}`}</span></div>
  {/if}
</div>

<style>
  .plot {
    position: relative;
  }
  svg {
    display: block;
    overflow: visible;
  }
  .grid {
    stroke: var(--line);
  }
  .cross {
    stroke: var(--line-strong);
  }
  text {
    fill: var(--muted);
    font-size: 11.5px;
  }
  .no {
    font-family: var(--font-mono);
  }
  .no.on {
    fill: var(--text);
    font-weight: 700;
  }
  path {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2;
    stroke-linejoin: round;
  }
  circle {
    fill: var(--accent);
    stroke: var(--surface);
    stroke-width: 2;
  }
  circle.planned {
    fill: var(--surface);
    stroke: var(--accent);
  }
  button {
    position: absolute;
    inset-block: 0;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: none;
    cursor: pointer;
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
  }
  .tip {
    position: absolute;
    bottom: calc(100% - 8px);
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    max-width: 200px;
    padding: 6px 11px;
    border-radius: 10px;
    background: var(--text);
    color: var(--bg);
    font-size: 12.5px;
    line-height: 1.35;
    pointer-events: none;
    z-index: 2;
  }
  .tip b {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
