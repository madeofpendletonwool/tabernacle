<script lang="ts">
  // A level meter: asks `level` every frame (peak 0..1), falls back slowly,
  // holds its peak, and lights up when it clips.
  import { onMount } from 'svelte';
  let { level, vertical = false, label = 'Level' }: { level: () => number; vertical?: boolean; label?: string } = $props();
  let bar = $state<HTMLElement | null>(null);
  let hold = $state<HTMLElement | null>(null);
  let clipped = $state(false);

  /** -60 dB to 0 dB along the bar. */
  const pos = (v: number) => Math.max(0, Math.min(1, 1 + Math.log10(Math.max(1e-6, v)) / 3));
  onMount(() => {
    let v = 0;
    let top = 0;
    let topAt = 0;
    let clipAt = -1e9;
    let shown = '';
    let f = 0;
    const tick = (t: number) => {
      f = requestAnimationFrame(tick);
      const now = level();
      v = Math.max(now, v * 0.9);
      if (now >= top || t - topAt > 1200) {
        top = now;
        topAt = t;
      }
      if (now >= 0.99) clipAt = t;
      if (clipped !== t - clipAt < 2000) clipped = !clipped;
      const p = pos(v);
      const key = p.toFixed(3) + pos(top).toFixed(3);
      if (key === shown || !bar || !hold) return;
      shown = key;
      bar.style.clipPath = vertical ? `inset(${(1 - p) * 100}% 0 0 0)` : `inset(0 ${(1 - p) * 100}% 0 0)`;
      hold.style[vertical ? 'bottom' : 'left'] = `${pos(top) * 100}%`;
      hold.style.opacity = top > 0.002 ? '1' : '0';
    };
    f = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(f);
  });
</script>

<div class="meter" class:vertical class:clipped role="img" aria-label="{label}{clipped ? ': too loud' : ''}" title={clipped ? 'Too loud: turn it down at the source' : label}>
  <div class="fill" bind:this={bar}></div>
  <div class="hold" bind:this={hold}></div>
</div>

<style>
  .meter {
    position: relative;
    height: 8px;
    min-width: 60px;
    border-radius: 4px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .vertical {
    width: 7px;
    min-width: 0;
    height: 100%;
  }
  .fill {
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, var(--good) 0 70%, var(--accent) 88%, var(--danger) 98%);
    clip-path: inset(0 100% 0 0);
  }
  .vertical .fill {
    background: linear-gradient(0deg, var(--good) 0 70%, var(--accent) 88%, var(--danger) 98%);
    clip-path: inset(100% 0 0 0);
  }
  .hold {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    background: var(--text);
    opacity: 0;
  }
  .vertical .hold {
    top: auto;
    left: 0;
    right: 0;
    width: auto;
    height: 2px;
  }
  .clipped {
    box-shadow: 0 0 0 2px var(--danger);
  }
</style>
