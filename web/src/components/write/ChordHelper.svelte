<script lang="ts">
  // The chord helper: the key's chords (roman numerals, coloured by what
  // they do: home, away, tension), what tends to come next, chords to borrow,
  // secondary dominants and colour versions, and well-worn progressions to
  // drop in. Tap a chord to hear it and pick it up; then click cells or
  // syllables to put it there.
  import ChordCard from '../ChordCard.svelte';
  import InstrumentSwitch from '../InstrumentSwitch.svelte';
  import Icon from '../Icon.svelte';
  import { playChord, pulse } from '../../lib/audio/play';
  import type { Instrument } from '../../lib/chorddb';
  import { prefs } from '../../lib/settings.svelte';
  import { parseKey } from '../../lib/keys';
  import {
    borrowedChords,
    chordRoman,
    colorVariations,
    diatonic,
    FUNCTION_LABELS,
    MODES,
    nextChords,
    progressionChords,
    PROGRESSIONS,
    secondaryDominants,
    type HarmonicFunction,
    type Mode,
    type Suggestion,
  } from '../../lib/write/theory';

  let {
    songKey,
    capo = 0,
    current = null,
    brush = null,
    readOnly = false,
    onbrush,
    oninsert,
  }: {
    songKey: string;
    capo?: number;
    /** The chord at the cursor (or the last one written): "what next" follows it. */
    current?: string | null;
    brush?: string | null;
    readOnly?: boolean;
    onbrush: (chord: string | null) => void;
    /** Insert a progression's chords (a bar each) into the section being edited. */
    oninsert?: (chords: string[]) => void;
  } = $props();

  let minor = $derived(!!parseKey(songKey)?.minor);
  let modeChoice = $state<Mode | ''>('');
  let mode = $derived<Mode>(modeChoice || (minor ? 'minor' : 'major'));
  let key = $derived(parseKey(songKey) ? songKey : 'C');
  let inKey = $derived(diatonic(key, mode));
  let next = $derived(nextChords(current, key, mode));
  let borrowed = $derived(borrowedChords(key, mode));
  let secondary = $derived(secondaryDominants(key, mode));
  let shown = $derived(brush ?? current);
  let colors = $derived(shown ? colorVariations(shown) : []);
  // Minor progressions in a major key play from its relative minor (and back): all of them fit.
  const progs = PROGRESSIONS;
  let instrument = $state<Instrument>(prefs.instrument === 'bass' ? 'guitar' : prefs.instrument);
  let hover = $state(false);
  let lastHover = 0;

  function pick(chord: string, el: Element) {
    if (playChord(chord, instrument === 'piano' ? 'piano' : instrument, instrument === 'guitar' ? capo : 0)) pulse(el);
    if (!readOnly) onbrush(brush === chord ? null : chord);
  }
  function hear(chord: string, el: Element) {
    if (!hover || Date.now() - lastHover < 180) return;
    lastHover = Date.now();
    if (playChord(chord, instrument === 'piano' ? 'piano' : instrument, instrument === 'guitar' ? capo : 0)) pulse(el);
  }

  const fnClass = (f: HarmonicFunction | null) => (f ? `fn-${f}` : '');
</script>

{#snippet chip(chord: string, roman: string, fn: HarmonicFunction | null, title = '', n = 0)}
  <button
    class="chip {fnClass(fn)}"
    class:on={brush === chord}
    {title}
    onclick={(e) => pick(chord, e.currentTarget)}
    onpointerenter={(e) => hear(chord, e.currentTarget)}
  >
    {#if roman}<small>{roman}</small>{/if}
    <b>{chord}</b>
    {#if n}<kbd class="n">{n}</kbd>{/if}
  </button>
{/snippet}

{#snippet list(items: Suggestion[])}
  <div class="chips">
    {#each items as s (s.chord + s.roman)}
      {@render chip(s.chord, s.roman.replace(/^V7\//, 'V/'), s.fn, s.why)}
    {/each}
  </div>
{/snippet}

<aside class="helper">
  <div class="head">
    <h3>Chords in {key}</h3>
    <select class="mode" bind:value={modeChoice} aria-label="Mode">
      <option value="">{minor ? 'Minor' : 'Major'}</option>
      {#each MODES.filter((m) => m.id !== (minor ? 'minor' : 'major')) as m (m.id)}
        <option value={m.id}>{m.label}</option>
      {/each}
    </select>
  </div>
  <div class="chips">
    {#each inKey as c, i (c.name)}
      {@render chip(c.name, c.roman, c.fn, `${FUNCTION_LABELS[c.fn]} (${c.fn})`, i + 1)}
    {/each}
  </div>
  <p class="legend">
    <span class="fn-tonic"><i></i>Home</span>
    <span class="fn-subdominant"><i></i>Away</span>
    <span class="fn-dominant"><i></i>Tension</span>
    <label class="hover" title="Hear chords as the pointer passes over them">
      <input type="checkbox" bind:checked={hover} /> Hover to hear
    </label>
  </p>

  <h4>{current ? `After ${current}` : 'To start'}{#if current && chordRoman(current, key, mode)}<span class="muted"> ({chordRoman(current, key, mode)})</span>{/if}</h4>
  {@render list(next)}

  <h4>Borrowed</h4>
  {@render list(borrowed)}

  <h4>Secondary dominants</h4>
  {@render list(secondary)}

  {#if shown}
    <h4>Colours of {shown}</h4>
    <div class="chips">
      {#each colors as c (c)}
        {@render chip(c, '', null)}
      {/each}
    </div>
    <div class="diagram">
      <ChordCard name={shown} {instrument} lefty={prefs.lefty} width={84} capo={instrument === 'guitar' ? capo : 0} />
      <InstrumentSwitch value={instrument} onchange={(v) => (instrument = v === 'bass' ? 'guitar' : v)} size="sm" />
    </div>
  {/if}

  {#if oninsert && !readOnly}
    <h4>Progressions</h4>
    <ul class="progs">
      {#each progs as p (p.id)}
        {@const cs = progressionChords(p, key)}
        <li>
          <span class="pname">{p.name}</span>
          <span class="pchords">{cs.slice(0, 8).join(' ')}{cs.length > 8 ? ' …' : ''}</span>
          <button class="btn ghost icon" title="Add these bars to the section" onclick={() => oninsert(cs)}><Icon name="plus" /></button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if brush}
    <p class="brushing">
      Placing <b>{brush}</b>: click cells or syllables. <button class="btn ghost" onclick={() => onbrush(null)}>Done <kbd>Esc</kbd></button>
    </p>
  {/if}
</aside>

<style>
  .helper {
    --tonic: #5fb38f;
    --sub: #5f9ed3;
    --dom: #e08a4f;
    display: flex;
    flex-direction: column;
    gap: 6px;
    background: var(--surface);
    border-radius: 14px;
    padding: 14px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  h3 {
    margin: 0;
    font-size: 15px;
  }
  h4 {
    margin: 10px 0 2px;
    font-size: 12px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
  }
  .mode {
    border: 0;
    background: var(--surface-2);
    border-radius: 8px;
    height: 30px;
    padding: 0 8px;
    font-size: 13px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .chip {
    position: relative;
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    min-width: 46px;
    padding: 4px 8px 5px;
    border: 0;
    border-radius: 9px;
    background: var(--surface-2);
    cursor: pointer;
    line-height: 1.15;
    transition: background 0.15s, transform 0.1s;
  }
  .chip:hover {
    background: var(--hover);
  }
  .chip:active {
    transform: scale(0.97);
  }
  .chip small {
    font-size: 10.5px;
    color: var(--muted);
    font-weight: 600;
  }
  .chip b {
    font-size: 14px;
    color: var(--chord);
  }
  .chip.on {
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .chip.fn-tonic {
    background: color-mix(in srgb, var(--tonic) 16%, var(--surface-2));
  }
  .chip.fn-subdominant {
    background: color-mix(in srgb, var(--sub) 16%, var(--surface-2));
  }
  .chip.fn-dominant {
    background: color-mix(in srgb, var(--dom) 18%, var(--surface-2));
  }
  .chip.on.fn-tonic,
  .chip.on.fn-subdominant,
  .chip.on.fn-dominant {
    background: var(--accent-soft);
  }
  .chip:global(.sounding) {
    animation: glow 0.6s ease-out;
  }
  @keyframes glow {
    from {
      box-shadow: 0 0 0 4px var(--accent-soft);
    }
  }
  .n {
    position: absolute;
    top: 2px;
    right: 3px;
    font-size: 8.5px;
    padding: 0 2px;
    border: 0;
    opacity: 0.45;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    margin: 4px 0 0;
    font-size: 12px;
    color: var(--muted);
  }
  .legend i {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    margin-right: 4px;
  }
  .legend .fn-tonic i {
    background: var(--tonic);
  }
  .legend .fn-subdominant i {
    background: var(--sub);
  }
  .legend .fn-dominant i {
    background: var(--dom);
  }
  .hover {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
  }
  .diagram {
    display: flex;
    align-items: flex-end;
    gap: 10px;
    margin-top: 6px;
    flex-wrap: wrap;
  }
  .progs {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .progs li {
    display: grid;
    grid-template-columns: 1fr auto;
    grid-template-rows: auto auto;
    column-gap: 8px;
    padding: 4px 0 4px 8px;
    border-radius: 8px;
  }
  .progs li:hover {
    background: var(--surface-2);
  }
  .pname {
    font-size: 13px;
    font-weight: 500;
  }
  .pchords {
    grid-row: 2;
    font-size: 12px;
    color: var(--chord);
    font-family: var(--font-mono);
  }
  .progs .btn {
    grid-row: 1 / 3;
    grid-column: 2;
    align-self: center;
  }
  .brushing {
    position: sticky;
    bottom: 0;
    margin: 8px 0 0;
    padding: 6px 6px 6px 10px;
    border-radius: 10px;
    background: var(--accent-soft);
    font-size: 13px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
</style>
