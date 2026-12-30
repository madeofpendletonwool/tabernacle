<script lang="ts">
  // A static, printable rendering of one song with someone's settings applied.
  import { isStandardTuning } from '../lib/music';
  import type { PdfSong } from '../lib/pdf';
  import { prefs } from '../lib/settings.svelte';
  import { prepareSong } from '../lib/songprep';
  import ChordCard from './ChordCard.svelte';
  import SongBody from './SongBody.svelte';
  import { tapChord } from '../lib/audio/play';
  import { normalizePatterns } from '../lib/strum';
  import StrumPatterns from './StrumPatterns.svelte';

  // dbReady: the chord libraries for every song's instrument have loaded.
  let { item, dbReady }: { item: PdfSong; dbReady: boolean } = $props();

  let instrument = $derived(item.instrument ?? 'guitar');
  let prep = $derived(
    prepareSong(item.song, item.transpose, item.capo, prefs.accidentals, undefined, instrument, { simplify: item.simplify, view: item.view }),
  );
  let chordsShown = $derived(prep.view !== 'lyrics' && prep.chords.length > 0);
  const noop = () => {};
  const play = (name: string, el: HTMLElement) => tapChord(el, name, instrument, prep.capo);
  let patterns = $derived(normalizePatterns(item.song.patterns));
  const uid = `sheet-${Math.random().toString(36).slice(2)}`;
</script>

<article class="sheet">
  <h2>{item.song.title}</h2>
  {#if item.song.artist}<div class="artist">{item.song.artist}</div>{/if}
  <div class="meta">
    {#if prep.shapesKey}
      <span>Key <b>{prep.shapesKey}</b>{#if prep.capo && prep.soundingKey !== prep.shapesKey}<span class="muted"> (sounds {prep.soundingKey})</span>{/if}</span>
    {/if}
    {#if prep.capo}<span>Capo <b>{prep.capo}</b></span>{/if}
    {#if prep.simplify !== 'off' && chordsShown}<span class="muted">{prep.autoCapo ? 'Shapes simplified' : 'Chords simplified'}</span>{/if}
    {#if prep.transpose}<span>Transposed <b>{prep.transpose > 0 ? '+' : ''}{prep.transpose}</b></span>{/if}
    {#if !isStandardTuning(item.song.tuning)}<span>Tuning <b>{item.song.tuning}</b></span>{/if}
    {#if instrument !== 'guitar'}<span>{instrument === 'piano' ? 'Piano chords' : instrument === 'bass' ? 'Bass notes' : 'Ukulele chords'}</span>{/if}
  </div>

  {#if patterns.length && prep.view !== 'lyrics'}
    <StrumPatterns {patterns} timeSig={item.song.time_signature ?? ''} chords={prep.chords} {instrument} capo={prep.capo} id={uid} />
  {/if}

  {#if dbReady && chordsShown}
    <div class="strip">
      {#each prep.chords as c (c)}<ChordCard name={c} {instrument} lefty={prefs.lefty} capo={prep.capo} width={72} />{/each}
    </div>
  {/if}

  <SongBody blocks={prep.blocks} rename={prep.rename} wrap={prefs.wrap} fontSize={prefs.fontSize} onchordenter={noop} onchordleave={noop} onchordclick={play} />

  {#if dbReady && chordsShown}
    <div class="strip print-appendix">
      <div class="appendix-title">Chords</div>
      {#each prep.chords as c (c)}<ChordCard name={c} {instrument} lefty={prefs.lefty} width={72} />{/each}
    </div>
  {/if}
  {#if item.notes?.trim()}
    <div class="print-notes">
      <div class="appendix-title">Notes</div>
      <p>{item.notes}</p>
    </div>
  {/if}
</article>

<style>
  h2 {
    margin: 0;
    font-size: 24px;
    letter-spacing: -0.01em;
  }
  .artist {
    color: var(--muted);
    font-size: 16px;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
    margin: 8px 0 14px;
    font-size: 13.5px;
  }
  .strip {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 14px;
  }
  .print-appendix,
  .print-notes {
    display: none;
  }
  .appendix-title {
    flex-basis: 100%;
    font: 700 11px var(--font-ui);
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: var(--section);
    margin: 8px 0 2px;
  }
  .print-notes p {
    margin: 0;
    white-space: pre-wrap;
  }
</style>
