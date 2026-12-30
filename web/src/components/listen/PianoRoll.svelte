<script lang="ts">
  // What Listen heard, over the recording's waveform: notes as heard (faint)
  // and on the grid (solid), bar and beat lines, the chord lane on top, the
  // playhead. Click to play from there. Scrolls sideways for long clips.
  import type { HeardNote } from '../../lib/listen/types';

  let {
    duration,
    wave,
    waveRate,
    heard,
    notes,
    bars,
    beats,
    chords,
    playhead = -1,
    onseek,
  }: {
    duration: number;
    /** Peak level per bucket (0..1), `waveRate` buckets a second. */
    wave: Float32Array;
    waveRate: number;
    heard: HeardNote[];
    /** On the grid, in seconds. */
    notes: HeardNote[];
    bars: number[];
    beats: number[];
    chords: { t: number; name: string }[];
    playhead?: number;
    onseek?: (t: number) => void;
  } = $props();

  const PX_PER_SEC = 90;
  const LANE = 22;
  let box = $state<HTMLDivElement | null>(null);
  let canvas = $state<HTMLCanvasElement | null>(null);
  let boxW = $state(600);
  let height = $state(230);
  let width = $derived(Math.max(boxW, Math.ceil(duration * PX_PER_SEC)));
  let range = $derived.by(() => {
    const all = [...heard, ...notes].map((n) => n.midi);
    if (!all.length) return { lo: 40, hi: 76 };
    let lo = Math.min(...all) - 2;
    let hi = Math.max(...all) + 2;
    if (hi - lo < 24) {
      const mid = (hi + lo) / 2;
      lo = Math.round(mid - 12);
      hi = Math.round(mid + 12);
    }
    return { lo, hi };
  });

  $effect(() => {
    if (!box) return;
    const ro = new ResizeObserver(() => {
      boxW = box!.clientWidth;
      height = boxW < 520 ? 180 : 230;
    });
    ro.observe(box);
    return () => ro.disconnect();
  });

  const css = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  $effect(() => {
    if (!canvas) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const W = width;
    const H = height;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const g = canvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const accent = css('--accent') || '#e8833a';
    const muted = css('--muted') || '#888';
    const text = css('--text') || '#222';
    const x = (t: number) => (t / Math.max(0.001, duration)) * W;
    const { lo, hi } = range;
    const rows = hi - lo + 1;
    const top = LANE + 4;
    const rowH = (H - top - 4) / rows;
    const y = (m: number) => top + (hi - m) * rowH;

    // Black keys, faintly.
    g.fillStyle = muted;
    g.globalAlpha = 0.06;
    for (let m = lo; m <= hi; m++) if ([1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12)) g.fillRect(0, y(m), W, rowH);
    // The waveform, behind.
    g.globalAlpha = 0.22;
    g.fillStyle = muted;
    const mid = top + (H - top) / 2;
    const half = (H - top) / 2 - 6;
    for (let px = 0; px < W; px++) {
      const i = Math.floor(((px / W) * duration) * waveRate);
      const v = wave[i] ?? 0;
      if (v > 0.002) g.fillRect(px, mid - v * half, 1, Math.max(1, 2 * v * half));
    }
    // Beats and bars.
    g.globalAlpha = 0.18;
    g.fillStyle = muted;
    for (const t of beats) if (t >= 0 && t <= duration) g.fillRect(Math.round(x(t)), top, 1, H - top);
    g.globalAlpha = 0.5;
    for (const t of bars) if (t >= 0 && t <= duration) g.fillRect(Math.round(x(t)), 0, 1, H);
    // Notes as heard (faint), then on the grid.
    g.globalAlpha = 0.28;
    g.fillStyle = text;
    for (const n of heard) g.fillRect(x(n.t), y(n.midi) + 1, Math.max(2, x(n.d)), Math.max(2, rowH - 2));
    g.fillStyle = accent;
    for (const n of notes) {
      g.globalAlpha = 0.45 + 0.55 * Math.min(1, n.vel);
      const w = Math.max(3, x(n.d) - 1);
      const r = Math.min(3, rowH / 2);
      g.beginPath();
      g.roundRect(x(n.t), y(n.midi) + 0.5, w, Math.max(3, rowH - 1), r);
      g.fill();
    }
    // Octave labels.
    g.globalAlpha = 0.6;
    g.fillStyle = muted;
    g.font = '10px system-ui, sans-serif';
    g.textBaseline = 'middle';
    for (let m = lo; m <= hi; m++) if (m % 12 === 0) g.fillText(`C${m / 12 - 1}`, 4, y(m) + rowH / 2);
    // The chord lane.
    g.globalAlpha = 1;
    g.fillStyle = css('--surface-2') || '#eee';
    g.fillRect(0, 0, W, LANE);
    g.font = '600 12px system-ui, sans-serif';
    g.fillStyle = text;
    for (const c of chords) if (c.t <= duration) g.fillText(c.name, Math.max(2, x(c.t) + 4), LANE / 2 + 1);
  });

  let headX = $derived(playhead >= 0 ? (playhead / Math.max(0.001, duration)) * width : -1);

  // Keep the playhead in view.
  $effect(() => {
    if (!box || headX < 0) return;
    const l = box.scrollLeft;
    if (headX < l || headX > l + box.clientWidth - 40) box.scrollLeft = Math.max(0, headX - 60);
  });

  function seek(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    onseek?.(Math.max(0, Math.min(duration, ((e.clientX - r.left) / r.width) * duration)));
  }
</script>

<div class="roll" bind:this={box}>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="inner" style:width="{width}px" style:height="{height}px" onclick={seek}>
    <canvas bind:this={canvas} style:width="{width}px" style:height="{height}px" aria-label="Notes heard, as a piano roll"></canvas>
    {#if headX >= 0}<i class="head" style:left="{headX}px"></i>{/if}
  </div>
</div>

<style>
  .roll {
    overflow-x: auto;
    overflow-y: hidden;
    background: var(--surface-2);
    border-radius: 12px;
    overscroll-behavior-x: contain;
  }
  .inner {
    position: relative;
    cursor: pointer;
  }
  canvas {
    display: block;
  }
  .head {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    background: var(--accent);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent);
    pointer-events: none;
  }
</style>
