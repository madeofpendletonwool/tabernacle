<script lang="ts">
  // Small floating chord chooser for the editor's preview: type-ahead over the
  // chord vocabulary, with the song's own chords as one-tap picks.
  import { onMount } from 'svelte';
  import { suggestChords } from '../lib/editor';
  import { playChord } from '../lib/audio/play';
  import { prefs } from '../lib/settings.svelte';

  let {
    x,
    y,
    initial = '',
    songChords,
    onpick,
    onremove,
    onclose,
  }: {
    /** Viewport point the picker belongs to (it opens just below). */
    x: number;
    y: number;
    /** Current name when changing an existing chord. */
    initial?: string;
    songChords: string[];
    onpick: (name: string) => void;
    /** Present when changing an existing chord. */
    onremove?: () => void;
    onclose: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  let query = $state(initial);
  let sel = $state(0);
  let input: HTMLInputElement;
  let box: HTMLDivElement;
  let quick = $derived(songChords.slice(0, 10));
  let matches = $derived(query.trim() ? suggestChords(query, songChords) : []);

  // Keep the card on screen: below the point, or above it near the bottom.
  let pos = $state({ left: 0, top: 0 });
  onMount(() => {
    const r = box.getBoundingClientRect();
    const left = Math.max(8, Math.min(x - 24, innerWidth - r.width - 8));
    const top = y + 10 + r.height > innerHeight - 8 ? Math.max(8, y - r.height - 34) : y + 10;
    pos = { left, top };
    input.focus();
    input.select();
  });

  function choose(name: string) {
    const n = name.trim();
    if (!n) return;
    // Hear what was picked, on the default instrument, as written.
    playChord(n, prefs.instrument);
    onpick(n);
  }

  function onkey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onclose();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(matches[sel] ?? query);
    } else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey && matches.length)) {
      e.preventDefault();
      sel = Math.min(matches.length - 1, sel + 1);
    } else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey && matches.length)) {
      e.preventDefault();
      sel = Math.max(0, sel - 1);
    }
  }

  function outside(e: PointerEvent) {
    if (box && !box.contains(e.target as Node)) onclose();
  }
</script>

<svelte:window onpointerdown={outside} />

<div class="picker" bind:this={box} style:left="{pos.left}px" style:top="{pos.top}px" role="dialog" aria-label={initial ? `Change ${initial}` : 'Add a chord'}>
  <input
    class="input"
    bind:this={input}
    bind:value={query}
    oninput={() => (sel = 0)}
    onkeydown={onkey}
    placeholder="Chord, e.g. Am7"
    aria-label="Chord name"
    autocomplete="off"
    autocapitalize="off"
    spellcheck="false"
  />
  {#if matches.length}
    <div class="list" role="listbox" aria-label="Suggestions">
      {#each matches as m, i}
        <button role="option" aria-selected={i === sel} class:sel={i === sel} onclick={() => choose(m)} onpointerenter={() => (sel = i)}>{m}</button>
      {/each}
    </div>
  {:else if quick.length}
    <div class="label">In this song</div>
    <div class="chips">
      {#each quick as c}
        <button class="chip" class:on={c === initial} onclick={() => choose(c)}>{c}</button>
      {/each}
    </div>
  {/if}
  <div class="row">
    {#if onremove}<button class="btn ghost danger" onclick={onremove}>Remove</button>{/if}
    <span class="spacer"></span>
    <button class="btn ghost" onclick={onclose}>Cancel</button>
    <button class="btn primary" onclick={() => choose(matches[sel] ?? query)} disabled={!query.trim()}>{initial ? 'Change' : 'Add'}</button>
  </div>
</div>

<style>
  .picker {
    position: fixed;
    z-index: 70;
    width: 248px;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    background: var(--surface);
    border-radius: 12px;
    box-shadow:
      0 12px 40px rgb(0 0 0 / 0.35),
      0 0 0 1px var(--line);
  }
  .input {
    height: 36px;
    font: 600 15px var(--font-ui);
  }
  .list {
    display: flex;
    flex-direction: column;
    max-height: 220px;
    overflow: auto;
  }
  .list button {
    all: unset;
    padding: 6px 10px;
    border-radius: 7px;
    font-weight: 650;
    color: var(--chord);
    cursor: pointer;
  }
  .list button.sel {
    background: var(--accent-soft);
  }
  .label {
    font-size: 11.5px;
    color: var(--muted);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .chip {
    all: unset;
    padding: 4px 9px;
    border-radius: 7px;
    background: var(--surface-2);
    color: var(--chord);
    font-weight: 650;
    font-size: 13.5px;
    cursor: pointer;
  }
  .chip:hover,
  .chip.on {
    background: var(--accent-soft);
  }
  .row {
    display: flex;
    gap: 4px;
  }
  .spacer {
    flex: 1;
  }
</style>
