<script lang="ts">
  import { INSTRUMENTS, type Instrument } from '../lib/chorddb';

  // Guitar / Uke / Piano, as a soft segmented control.
  let {
    value,
    onchange,
    label = 'Chord diagrams for',
    size = 'md',
  }: { value: Instrument; onchange: (v: Instrument) => void; label?: string; size?: 'sm' | 'md' } = $props();

  function onkey(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    const i = INSTRUMENTS.findIndex((x) => x.id === value);
    const next = INSTRUMENTS[(i + (e.key === 'ArrowRight' ? 1 : -1) + INSTRUMENTS.length) % INSTRUMENTS.length];
    onchange(next.id);
    ((e.currentTarget as HTMLElement).querySelector(`[data-id="${next.id}"]`) as HTMLElement | null)?.focus();
  }
</script>

<div class="seg {size}" role="radiogroup" aria-label={label} tabindex="-1" onkeydown={onkey}>
  {#each INSTRUMENTS as i (i.id)}
    <button
      role="radio"
      data-id={i.id}
      aria-checked={value === i.id}
      tabindex={value === i.id ? 0 : -1}
      class:on={value === i.id}
      title="{i.label} diagrams"
      onclick={() => onchange(i.id)}>{i.short}</button
    >
  {/each}
</div>

<style>
  .seg {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    gap: 2px;
    border-radius: 10px;
    background: var(--surface-2);
    flex: none;
  }
  .seg button {
    all: unset;
    display: grid;
    place-items: center;
    height: 26px;
    padding: 0 8px;
    box-sizing: border-box;
    border-radius: 7px;
    font: 600 12.5px var(--font-ui);
    color: var(--muted);
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .seg button:hover {
    color: var(--text);
  }
  .seg button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .seg button.on {
    background: var(--bg);
    color: var(--text);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  }
  .seg.sm button {
    height: 24px;
    padding: 0 8px;
    font-size: 12px;
  }
</style>
