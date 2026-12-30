<script lang="ts">
  // The scrub bar: the recording's waveform (or a plain bar while it loads,
  // or for files too big to decode), what's been played, the A–B loop with
  // handles to drag, and ticks where mapped sections start. Tap or drag to
  // seek; drag a handle to move a loop end.
  import type { Loop } from '../../lib/player/practice';
  import { fmtTime } from '../../lib/player/practice';

  let {
    peaks,
    time,
    duration,
    loop,
    marks = [],
    compact = false,
    onseek,
    onmove,
  }: {
    peaks: Float32Array | null;
    time: number;
    duration: number;
    loop: Loop;
    marks?: { t: number; label: string }[];
    compact?: boolean;
    onseek: (t: number) => void;
    onmove: (which: 'a' | 'b', t: number) => void;
  } = $props();

  let wrap = $state<HTMLDivElement>();
  let canvas = $state<HTMLCanvasElement>();
  let width = $state(0);
  let height = $derived(compact ? 40 : 56);
  let dragging = $state<'seek' | 'a' | 'b' | null>(null);
  let hoverT = $state<number | null>(null);

  const x = (t: number) => (duration > 0 ? (Math.max(0, Math.min(duration, t)) / duration) * width : 0);

  function colors() {
    const cs = getComputedStyle(wrap!);
    return { accent: cs.getPropertyValue('--accent').trim() || '#ec8a4c', muted: cs.getPropertyValue('--line-strong').trim() || '#3a4049' };
  }

  $effect(() => {
    // Redraw when any of these change.
    void [peaks, time, duration, loop.a, loop.b, loop.on, width, height];
    draw();
  });

  function draw() {
    const c = canvas;
    if (!c || !width) return;
    const dpr = devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    const { accent, muted } = colors();
    const played = x(time);
    const mid = height / 2;
    if (peaks && peaks.length) {
      const bar = 2;
      const gap = 1;
      const n = Math.max(1, Math.floor(width / (bar + gap)));
      for (let i = 0; i < n; i++) {
        // Max over the slice of peaks this bar covers.
        const from = Math.floor((i / n) * peaks.length);
        const to = Math.max(from + 1, Math.floor(((i + 1) / n) * peaks.length));
        let v = 0;
        for (let k = from; k < to; k++) v = Math.max(v, peaks[k]);
        const h = Math.max(2, v * (height - 6));
        const bx = i * (bar + gap);
        g.fillStyle = bx + bar / 2 <= played ? accent : muted;
        g.globalAlpha = 1;
        roundRect(g, bx, mid - h / 2, bar, h, 1);
      }
    } else {
      // A plain bar.
      g.fillStyle = muted;
      roundRect(g, 0, mid - 2, width, 4, 2);
      g.fillStyle = accent;
      roundRect(g, 0, mid - 2, played, 4, 2);
    }
    // The loop: a soft band.
    if (loop.a !== null && loop.b !== null) {
      g.globalAlpha = loop.on ? 0.18 : 0.08;
      g.fillStyle = accent;
      g.fillRect(x(loop.a), 0, x(loop.b) - x(loop.a), height);
      g.globalAlpha = 1;
    }
  }

  function roundRect(g: CanvasRenderingContext2D, x0: number, y0: number, w: number, h: number, r: number) {
    if (w <= 0) return;
    g.beginPath();
    g.roundRect(x0, y0, w, h, Math.min(r, w / 2, h / 2));
    g.fill();
  }

  function tAt(e: PointerEvent) {
    const r = wrap!.getBoundingClientRect();
    return duration > 0 ? Math.max(0, Math.min(duration, ((e.clientX - r.left) / r.width) * duration)) : 0;
  }

  function down(e: PointerEvent) {
    if (!duration || e.button > 0) return;
    const r = wrap!.getBoundingClientRect();
    const px = e.clientX - r.left;
    // Near a loop handle: drag it (a generous target for fingers).
    const near = e.pointerType === 'mouse' ? 8 : 16;
    const target = (e.target as Element).closest('[data-end]') as HTMLElement | null;
    if (target) dragging = target.dataset.end as 'a' | 'b';
    else if (loop.a !== null && Math.abs(px - x(loop.a)) <= near) dragging = 'a';
    else if (loop.b !== null && Math.abs(px - x(loop.b)) <= near) dragging = 'b';
    else {
      dragging = 'seek';
      onseek(tAt(e));
    }
    wrap!.setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  function move(e: PointerEvent) {
    if (e.pointerType === 'mouse') hoverT = tAt(e);
    if (!dragging) return;
    const t = tAt(e);
    if (dragging === 'seek') onseek(t);
    else onmove(dragging, t);
  }
  function up(e: PointerEvent) {
    dragging = null;
    wrap?.releasePointerCapture?.(e.pointerId);
  }

  function key(e: KeyboardEvent) {
    if (e.key === 'ArrowLeft') (e.preventDefault(), e.stopPropagation(), onseek(Math.max(0, time - 5)));
    if (e.key === 'ArrowRight') (e.preventDefault(), e.stopPropagation(), onseek(Math.min(duration, time + 5)));
  }
</script>

<div
  class="wave"
  class:compact
  class:dragging={!!dragging}
  bind:this={wrap}
  bind:clientWidth={width}
  style:height="{height}px"
  role="slider"
  tabindex="0"
  aria-label="Position in the recording"
  aria-valuemin={0}
  aria-valuemax={Math.round(duration)}
  aria-valuenow={Math.round(time)}
  aria-valuetext={fmtTime(time)}
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  onpointerleave={() => (hoverT = null)}
  onkeydown={key}
>
  <canvas bind:this={canvas} style:width="{width}px" style:height="{height}px"></canvas>
  {#each marks as m (m.t)}
    {#if duration > 0}<i class="tick" style:left="{x(m.t)}px" title="{m.label} · {fmtTime(m.t)}"></i>{/if}
  {/each}
  {#if duration > 0}
    {#if loop.a !== null}<span class="end a" class:on={loop.on} data-end="a" style:left="{x(loop.a)}px"><b>A</b></span>{/if}
    {#if loop.b !== null}<span class="end b" class:on={loop.on} data-end="b" style:left="{x(loop.b)}px"><b>B</b></span>{/if}
    <i class="head" style:left="{x(time)}px"></i>
    {#if hoverT !== null && !dragging}<span class="hover" style:left="{x(hoverT)}px">{fmtTime(hoverT)}</span>{/if}
  {/if}
</div>

<style>
  .wave {
    position: relative;
    width: 100%;
    cursor: pointer;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    outline: none;
    border-radius: 8px;
  }
  .wave:focus-visible {
    box-shadow: 0 0 0 2px var(--accent-soft);
  }
  canvas {
    display: block;
  }
  .head {
    position: absolute;
    top: 2px;
    bottom: 2px;
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--text);
    pointer-events: none;
  }
  .tick {
    position: absolute;
    bottom: -5px;
    width: 4px;
    height: 4px;
    margin-left: -2px;
    border-radius: 50%;
    background: var(--section);
    pointer-events: none;
  }
  .end {
    position: absolute;
    top: -3px;
    bottom: -3px;
    width: 2px;
    margin-left: -1px;
    background: var(--accent);
    opacity: 0.55;
    cursor: ew-resize;
  }
  .end.on {
    opacity: 1;
  }
  /* A tab on top to grab. */
  .end b {
    position: absolute;
    top: -14px;
    left: 50%;
    transform: translateX(-50%);
    min-width: 16px;
    height: 16px;
    padding: 0 3px;
    box-sizing: border-box;
    display: grid;
    place-items: center;
    border-radius: 5px;
    background: var(--accent);
    color: var(--accent-ink);
    font: 700 10px var(--font-ui);
  }
  /* Fingers: a wider invisible grab area. */
  .end::after {
    content: '';
    position: absolute;
    top: -16px;
    bottom: 0;
    left: -12px;
    right: -12px;
  }
  .hover {
    position: absolute;
    top: -22px;
    transform: translateX(-50%);
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--surface-2);
    font: 600 11px var(--font-ui);
    font-variant-numeric: tabular-nums;
    color: var(--muted);
    pointer-events: none;
    white-space: nowrap;
  }
</style>
