<script lang="ts">
  import ChordCard from './ChordCard.svelte';
  import type { Instrument } from '../lib/chorddb';

  // A chord diagram anchored to the chord the pointer is on, like a tooltip:
  // below it if there's room, otherwise above, kept inside the viewport.
  let {
    name,
    anchor,
    lefty,
    instrument = 'guitar',
    capo = 0,
    originally = [],
    onenter,
    onleave,
  }: {
    name: string;
    anchor: HTMLElement;
    lefty: boolean;
    instrument?: Instrument;
    /** Capo the shapes are played under, for the sound. */
    capo?: number;
    /** What the chord was before simplifying (Cmaj7, Cadd9 for a shown C). */
    originally?: string[];
    onenter: () => void;
    onleave: () => void;
  } = $props();

  let el = $state<HTMLElement>();
  let pos = $state({ left: -9999, top: -9999, above: false });

  function place() {
    if (!el || !anchor.isConnected) return;
    const a = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const gap = 8;
    const above = a.bottom + gap + h > innerHeight && a.top - gap - h > 0;
    const top = above ? a.top - gap - h : a.bottom + gap;
    const left = Math.max(8, Math.min(innerWidth - w - 8, a.left + a.width / 2 - w / 2));
    pos = { left, top, above };
  }

  $effect(() => {
    anchor;
    name;
    instrument;
    place();
  });
</script>

<svelte:window onscroll={place} onresize={place} />

<div
  class="pop"
  class:above={pos.above}
  bind:this={el}
  style:left="{pos.left}px"
  style:top="{pos.top}px"
  onpointerenter={onenter}
  onpointerleave={onleave}
  role="tooltip"
>
  <ChordCard {name} {instrument} {lefty} {capo} width={120} playButton />
  {#if originally.length}<div class="orig">Originally <b>{originally.join(', ')}</b></div>{/if}
</div>

<style>
  .pop {
    position: fixed;
    z-index: 50;
    display: flex;
    flex-direction: column;
    background: var(--surface);
    border-radius: 12px;
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.2),
      0 12px 32px rgb(0 0 0 / 0.35);
    animation: in 0.12s ease-out;
  }
  /* Takes the card's width (width 0, min-width 100%) and wraps under it. */
  .orig {
    width: 0;
    min-width: 100%;
    box-sizing: border-box;
    padding: 4px 8px 8px;
    font: 12px var(--font-ui);
    line-height: 1.35;
    color: var(--muted);
    text-align: center;
  }
  .orig b {
    color: var(--chord);
  }
  .pop :global(.card) {
    border-color: var(--line-strong);
    padding: 10px 10px 8px;
  }
  @keyframes in {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
  }
  .pop.above {
    animation-name: in-above;
  }
  @keyframes in-above {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
  }
</style>
