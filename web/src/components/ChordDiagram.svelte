<script lang="ts">
  import type { Shape } from '../lib/chorddb';

  let {
    shape,
    lefty = false,
    width = 96,
  }: { shape: Shape; lefty?: boolean; width?: number } = $props();

  const PAD_X = 16;
  const TOP = 22;
  const FRET_H = 20;

  // 6 strings for guitar, 4 for ukulele.
  let stringCount = $derived(shape.frets.length);
  let fretCount = $derived(Math.max(4, ...shape.frets.filter((f) => f > 0)));
  let gap = $derived((width - PAD_X * 2) / (stringCount - 1));
  let height = $derived(TOP + FRET_H * fretCount + 10);

  // chords-db lists strings lowest first (E…E, or G C E A); left-handed players see a mirror.
  const x = (s: number) => PAD_X + (lefty ? stringCount - 1 - s : s) * gap;
  const y = (fret: number) => TOP + (fret - 0.5) * FRET_H;
  /** Bass boxes: the fifth and octave are rings around the solid root. */
  const soft = (s: number) => shape.root !== undefined && s !== shape.root;

  let barres = $derived(
    shape.barres.map((fret) => {
      const strings = shape.frets.map((f, i) => (f === fret ? i : -1)).filter((i) => i >= 0);
      const first = Math.min(...strings);
      const last = Math.max(...strings);
      return { fret, x1: Math.min(x(first), x(last)), x2: Math.max(x(first), x(last)), finger: shape.fingers[first] };
    }),
  );
  // Strings covered by a barre don't get their own dot.
  let barreStrings = $derived(
    new Set(
      shape.barres.flatMap((fret) => {
        const finger = shape.fingers[shape.frets.indexOf(fret)];
        return shape.frets
          .map((f, i) => (f === fret && shape.fingers[i] === finger ? `${i}:${fret}` : ''))
          .filter(Boolean);
      }),
    ),
  );
</script>

<svg viewBox="0 0 {width} {height}" {width} {height} class="diagram" role="img" aria-label="chord diagram">
  {#if shape.baseFret > 1}
    <!-- Clear of a first-fret barre, which reaches 7px past the outer string. -->
    <text x={lefty ? width - PAD_X + 9 : PAD_X - 9} y={y(1) + 4} class="base" text-anchor={lefty ? 'start' : 'end'}>{shape.baseFret}</text>
  {:else}
    <rect x={PAD_X - 1} y={TOP - 3} width={width - PAD_X * 2 + 2} height="3.5" class="nut" rx="1" />
  {/if}

  {#each Array(fretCount + 1) as _, f}
    <line x1={PAD_X} x2={width - PAD_X} y1={TOP + f * FRET_H} y2={TOP + f * FRET_H} class="fret" />
  {/each}
  {#each Array(stringCount) as _, s}
    <line x1={x(s)} x2={x(s)} y1={TOP} y2={TOP + fretCount * FRET_H} class="string" />
  {/each}

  {#each shape.frets as f, s}
    {#if f === -1}
      <text x={x(s)} y={TOP - 8} class="mark" text-anchor="middle">×</text>
    {:else if f === 0}
      <circle cx={x(s)} cy={TOP - 11} r="3.4" class="open" />
    {/if}
  {/each}

  {#each barres as b}
    <rect x={b.x1 - 7} y={y(b.fret) - 7} width={b.x2 - b.x1 + 14} height="14" rx="7" class="dot" />
    {#if b.finger}
      <text x={(b.x1 + b.x2) / 2} y={y(b.fret) + 4} class="finger" text-anchor="middle">{b.finger}</text>
    {/if}
  {/each}

  {#each shape.frets as f, s}
    {#if f > 0 && !barreStrings.has(`${s}:${f}`)}
      <circle cx={x(s)} cy={y(f)} r={soft(s) ? 5.6 : 7} class="dot" class:soft={soft(s)} />
      {#if shape.fingers[s]}
        <text x={x(s)} y={y(f) + 4} class="finger" text-anchor="middle">{shape.fingers[s]}</text>
      {/if}
    {/if}
  {/each}
</svg>

<style>
  .diagram {
    display: block;
    overflow: visible;
  }
  .fret {
    stroke: var(--line-strong);
    stroke-width: 1;
  }
  .string {
    stroke: var(--muted);
    stroke-width: 1.1;
  }
  .nut {
    fill: var(--text);
  }
  .dot {
    fill: var(--accent);
  }
  .dot.soft {
    fill: var(--accent-soft);
    stroke: var(--accent);
    stroke-width: 1.6;
  }
  .finger {
    fill: var(--accent-ink);
    font: 600 10px var(--font-ui);
  }
  .open {
    fill: none;
    stroke: var(--text);
    stroke-width: 1.3;
  }
  .mark {
    fill: var(--muted);
    font: 500 12px var(--font-ui);
  }
  .base {
    fill: var(--muted);
    font: 600 10px var(--font-ui);
  }
</style>
