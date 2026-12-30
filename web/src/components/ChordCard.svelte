<script lang="ts">
  import ChordDiagram from './ChordDiagram.svelte';
  import PianoDiagram from './PianoDiagram.svelte';
  import { lookupChord, type Instrument } from '../lib/chorddb';
  import { inversionCount, pianoChord } from '../lib/piano';
  import { bassInfo } from '../lib/bass';
  import { tapChord } from '../lib/audio/play';
  import { getVoicing, setVoicing } from '../lib/voicings.svelte';
  import Icon from './Icon.svelte';

  let {
    name,
    instrument = 'guitar',
    lefty = false,
    width = 88,
    active = false,
    capo = 0,
    playButton = false,
    onpick,
  }: {
    name: string;
    instrument?: Instrument;
    lefty?: boolean;
    /** Width of a guitar diagram; ukulele and piano diagrams are sized to match. */
    width?: number;
    active?: boolean;
    /** Capo fret the shape is played under, so the sound is what's heard (guitar only). */
    capo?: number;
    /** Show a ▶ button (tapping the name or the diagram plays it either way). */
    playButton?: boolean;
    onpick?: (name: string) => void;
  } = $props();

  // Shared with every other diagram of this chord, and with the chord sound.
  let voicing = $derived(getVoicing(instrument, name));
  let card = $state<HTMLElement>();

  // Fretted: the library's shapes. Piano: inversions (none for slash chords).
  let info = $derived(instrument === 'piano' ? null : lookupChord(name, instrument));
  let piano = $derived(instrument === 'piano' ? pianoChord(name) : null);
  let count = $derived(
    info ? info.shapes.length : piano ? (piano.bass !== null ? 1 : inversionCount(piano.keys.length)) : 0,
  );
  let shape = $derived(info && count ? info.shapes[voicing % count] : null);
  let keys = $derived(piano && voicing % count ? pianoChord(name, voicing % count) : piano);
  let approx = $derived(info?.approx ?? piano?.approx ?? null);
  let diagramWidth = $derived(instrument === 'ukulele' || instrument === 'bass' ? Math.round(width * 0.78) : width);
  /** Bass: the note to play, under the box ("G" for C/G). */
  let bassNote = $derived(instrument === 'bass' ? (bassInfo(name)?.note ?? null) : null);
  let pianoWidth = $derived(Math.round(width * 1.45));

  function play() {
    tapChord(card, name, instrument, capo, count ? voicing % count : 0);
  }

  function cycle(step: number) {
    if (!count) return;
    const v = (voicing + step + count) % count;
    setVoicing(instrument, name, v);
    // Hear the new voicing straight away: handy for picking one.
    tapChord(card, name, instrument, capo, v);
  }
</script>

<figure class="card" class:active title={approx ?? ''} bind:this={card}>
  <figcaption>
    <button class="name" onclick={() => (onpick?.(name), play())} title="Play {name}">{name}</button>
    {#if approx}<span class="approx" aria-label={approx}>≈</span>{/if}
    {#if playButton && (shape || keys)}
      <button class="play" onclick={play} aria-label="Play {name}" title="Play"><Icon name="play" size={11} /></button>
    {/if}
  </figcaption>
  {#if shape}
    <button class="diagram" onclick={play} aria-label="Play {name}"><ChordDiagram {shape} {lefty} width={diagramWidth} /></button>
    {#if bassNote}<span class="bassnote" title="Bass note">{bassNote.replace('#', '♯').replace(/(?<=[A-G])b/, '♭')}</span>{/if}
  {:else if keys}
    <button class="diagram keys" onclick={play} aria-label="Play {name}"><PianoDiagram chord={keys} width={pianoWidth} /></button>
  {:else}
    <div class="missing" style:width="{instrument === 'piano' ? pianoWidth : diagramWidth}px">no diagram</div>
  {/if}
  {#if count > 1}
    <div class="voicings">
      <button aria-label={piano ? 'previous inversion' : 'previous voicing'} onclick={() => cycle(-1)}>‹</button>
      <span title={piano ? 'Inversion' : 'Voicing'}>{(voicing % count) + 1}/{count}</span>
      <button aria-label={piano ? 'next inversion' : 'next voicing'} onclick={() => cycle(1)}>›</button>
    </div>
  {/if}
</figure>

<style>
  .card {
    margin: 0;
    padding: 8px 6px 6px;
    border-radius: 10px;
    background: var(--surface);
    border: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    flex: none;
    transition: border-color 0.15s;
  }
  .card.active {
    border-color: var(--accent);
  }
  figcaption {
    display: flex;
    align-items: baseline;
    gap: 4px;
  }
  .name {
    all: unset;
    cursor: pointer;
    touch-action: manipulation;
    font: 700 15px var(--font-ui);
    color: var(--chord);
  }
  .approx {
    color: var(--muted);
    font-size: 12px;
    cursor: help;
  }
  .voicings {
    display: flex;
    align-items: center;
    gap: 6px;
    font: 500 11px var(--font-ui);
    color: var(--muted);
  }
  .voicings button {
    all: unset;
    cursor: pointer;
    padding: 0 6px;
    font-size: 16px;
    line-height: 1;
    color: var(--text);
    border-radius: 4px;
  }
  .voicings button:hover {
    background: var(--line);
  }
  .keys {
    padding: 6px 2px 2px;
  }
  .bassnote {
    font: 600 11.5px var(--font-ui);
    color: var(--muted);
    letter-spacing: 0.02em;
  }
  .diagram {
    all: unset;
    display: block;
    cursor: pointer;
    border-radius: 8px;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  }
  .diagram:focus-visible,
  .name:focus-visible,
  .play:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .card:global(.sounding) {
    border-color: var(--accent);
  }
  .play {
    all: unset;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    margin-left: 4px;
    align-self: center;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
    cursor: pointer;
    touch-action: manipulation;
    transition: background 0.15s, transform 0.1s;
  }
  .play :global(svg) {
    margin-left: 1px;
  }
  .play:hover {
    background: color-mix(in srgb, var(--accent) 26%, transparent);
  }
  .play:active {
    transform: scale(0.92);
  }
  @media print {
    .play {
      display: none;
    }
  }
  .missing {
    height: 110px;
    display: grid;
    place-items: center;
    color: var(--muted);
    font: 12px var(--font-ui);
  }
</style>
