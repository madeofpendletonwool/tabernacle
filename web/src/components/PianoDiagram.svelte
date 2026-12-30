<script lang="ts">
  import { isBlack, whiteIndex, type PianoChord } from '../lib/piano';

  // A small keyboard (two octaves or more, from a C) with the chord's keys lit
  // and the root marked with a dot.
  let { chord, width = 132, names = true }: { chord: PianoChord; width?: number; names?: boolean } = $props();

  const PAD = 1;
  let whites = $derived(chord.octaves * 7);
  let ww = $derived((width - PAD * 2) / whites);
  let keyH = $derived(Math.max(30, Math.round(ww * 4.4)));
  let bw = $derived(ww * 0.62);
  let bh = $derived(keyH * 0.62);
  let height = $derived(keyH + PAD * 2 + (names ? 16 : 0));
  let lit = $derived(new Set(chord.keys));

  let keys = $derived(
    Array.from({ length: chord.octaves * 12 }, (_, k) => {
      const black = isBlack(k);
      const x = black ? PAD + whiteIndex(k) * ww - bw / 2 : PAD + whiteIndex(k) * ww;
      return { k, black, x };
    }),
  );
  let whiteKeys = $derived(keys.filter((k) => !k.black));
  let blackKeys = $derived(keys.filter((k) => k.black));
  const dotY = (black: boolean) => (black ? PAD + bh - Math.min(bw, 7) * 0.75 : PAD + keyH - Math.min(ww, 9) * 0.7);
  const label = (n: string) => n.replace('♯', '#').replace('♭', 'b');
</script>

<svg viewBox="0 0 {width} {height}" {width} {height} class="piano" role="img" aria-label="piano: {chord.notes.map(label).join(' ')}">
  {#each whiteKeys as w (w.k)}
    <rect x={w.x} y={PAD} width={ww} height={keyH} rx="1.5" class="white" class:lit={lit.has(w.k)} />
  {/each}
  {#each blackKeys as b (b.k)}
    <rect x={b.x} y={PAD} width={bw} height={bh} rx="1.2" class="black" class:lit={lit.has(b.k)} />
  {/each}
  {#each keys.filter((k) => k.k === chord.root) as r (r.k)}
    <circle cx={r.x + (r.black ? bw : ww) / 2} cy={dotY(r.black)} r={Math.max(1.8, Math.min(r.black ? bw : ww, 10) * 0.26)} class="root" />
  {/each}
  {#if names}
    <text x={width / 2} y={keyH + PAD * 2 + 12} text-anchor="middle" class="names">
      {#each chord.notes as n, i}
        <tspan class:rootname={chord.keys[i] === chord.root}>{n}</tspan>{i < chord.notes.length - 1 ? ' ' : ''}
      {/each}
    </text>
  {/if}
</svg>

<style>
  .piano {
    display: block;
    overflow: visible;
  }
  /* A real keyboard look in either theme. */
  .white {
    fill: #f6f5f2;
    stroke: #8d9299;
    stroke-width: 0.8;
  }
  .black {
    fill: #2b2e34;
    stroke: #1a1c20;
    stroke-width: 0.6;
  }
  .white.lit,
  .black.lit {
    fill: var(--accent);
  }
  .white.lit {
    stroke: color-mix(in srgb, var(--accent) 60%, #000);
  }
  .root {
    fill: var(--accent-ink);
  }
  .names {
    fill: var(--muted);
    font: 500 10px var(--font-ui);
  }
  .rootname {
    fill: var(--chord);
    font-weight: 700;
  }
</style>
