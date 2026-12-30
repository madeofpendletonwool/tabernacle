<script lang="ts">
  // A small bar chart of one number per week, in inline SVG (no library).
  // Scales to its container's width; the tallest bar meets a round axis top.
  import { bars, weekLabel, type WeekPoint } from '../../lib/admin';

  let { weeks, value, label, unit }: { weeks: WeekPoint[]; value: (w: WeekPoint) => number; label: string; unit: string } = $props();

  const W = 300;
  const H = 84;
  let values = $derived(weeks.map(value));
  let chart = $derived(bars(values, W, H, 5));
  let total = $derived(values.reduce((a, b) => a + b, 0));
  let thisWeek = $derived(values.at(-1) ?? 0);
  let hover = $state<number | null>(null);
  let shown = $derived(hover ?? values.length - 1);
</script>

<figure class="chart">
  <figcaption>
    <span class="lbl">{label}</span>
    <span class="val"
      ><b>{values[shown] ?? 0}</b>
      {unit}
      <span class="muted">{hover === null ? 'this week' : `week of ${weekLabel(weeks[shown].week)}`}</span></span
    >
  </figcaption>
  <svg viewBox="0 -14 {W} {H + 32}" role="img" aria-label="{label}: {values.join(', ')} over the last {values.length} weeks; {thisWeek} this week, {total} in all">
    <line class="axis" x1="0" x2={W} y1={H + 0.5} y2={H + 0.5} />
    <line class="grid" x1="0" x2={W} y1="0.5" y2="0.5" />
    <text class="tick" x={W} y="-4" text-anchor="end">{chart.max}</text>
    {#each chart.bars as b, i}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <g onpointerenter={() => (hover = i)} onpointerleave={() => (hover = null)}>
        <rect class="hit" x={b.x - 2} y="0" width={b.w + 4} height={H} />
        <rect class="bar" class:now={i === values.length - 1} class:on={hover === i} x={b.x} y={b.y} width={b.w} height={b.h} rx="3" />
      </g>
    {/each}
    {#if weeks.length}
      <text class="tick" x="0" y={H + 16}>{weekLabel(weeks[0].week)}</text>
      <text class="tick" x={W} y={H + 16} text-anchor="end">This week</text>
    {/if}
  </svg>
</figure>

<style>
  .chart {
    margin: 0;
    min-width: 0;
  }
  figcaption {
    display: flex;
    flex-direction: column;
    gap: 1px;
    margin-bottom: 8px;
  }
  .lbl {
    font-size: 12.5px;
    color: var(--muted);
    font-weight: 500;
  }
  .val {
    font-size: 13px;
  }
  .val b {
    font-size: 20px;
    font-weight: 650;
    letter-spacing: -0.02em;
    margin-right: 2px;
  }
  .val .muted {
    margin-left: 4px;
  }
  svg {
    display: block;
    width: 100%;
    height: auto;
    max-height: 150px;
    overflow: visible;
  }
  .axis {
    stroke: var(--line-strong);
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }
  .grid {
    stroke: var(--line);
    stroke-dasharray: 3 4;
    vector-effect: non-scaling-stroke;
  }
  .tick {
    fill: var(--muted);
    font-size: 10px;
  }
  .hit {
    fill: transparent;
  }
  .bar {
    fill: color-mix(in srgb, var(--accent) 38%, transparent);
    transition: fill 0.12s;
  }
  .bar.now,
  .bar.on {
    fill: var(--accent);
  }
</style>
