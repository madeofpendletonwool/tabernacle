<script lang="ts">
  // A riff lane from a score in the library: pick a song with a Guitar Pro
  // (or MusicXML, alphaTex…) file, one of its fretted tracks and the bars;
  // alphaTab reads the file, and the bars come in as tab with their
  // techniques. Shown before it goes in.
  import Modal from '../Modal.svelte';
  import TabView from '../listen/TabView.svelte';
  import { api, songFileUrl, type Song } from '../../lib/api';
  import { loadAlphaTab } from '../../lib/score/engine';
  import { riffToAlphaTex } from '../../lib/listen/alphatex';
  import { riffTracks, scoreToRiff, type TrackChoice } from '../../lib/write/tab/import';
  import type { Riff } from '../../lib/write/types';
  import type * as AT from '@coderline/alphatab';

  let { onadd, onclose }: { onadd: (r: Riff) => void; onclose: () => void } = $props();

  let q = $state('');
  let songs = $state<Song[]>([]);
  let song = $state<Song | null>(null);
  let score = $state.raw<AT.model.Score | null>(null);
  let tracks = $state<TrackChoice[]>([]);
  let track = $state(-1);
  let from = $state(1);
  let to = $state(4);
  let busy = $state(false);
  let error = $state('');
  let seq = 0;

  async function search() {
    const n = ++seq;
    try {
      const list = await api.listSongs({ q: q.trim() || undefined, scope: 'all' });
      if (n === seq) songs = list.filter((s) => s.file).slice(0, 40);
    } catch (e) {
      error = (e as Error).message;
    }
  }
  $effect(() => {
    void q;
    const t = setTimeout(search, 200);
    return () => clearTimeout(t);
  });

  async function open(s: Song) {
    song = s;
    score = null;
    tracks = [];
    error = '';
    busy = true;
    try {
      const [at, res] = await Promise.all([loadAlphaTab(), fetch(songFileUrl(s))]);
      if (!res.ok) throw new Error(`The file did not load (${res.status}).`);
      const sc = at.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(await res.arrayBuffer()), new at.Settings());
      score = sc;
      tracks = riffTracks(sc);
      track = tracks[0]?.index ?? -1;
      from = 1;
      to = Math.min(4, sc.masterBars.length);
      if (!tracks.length) error = 'This score has no guitar or bass track.';
    } catch (e) {
      error = (e as Error).message || 'alphaTab could not read this file.';
    } finally {
      busy = false;
    }
  }

  let bars = $derived(score?.masterBars.length ?? 0);
  let riff = $derived(score && track >= 0 && from >= 1 && to >= from ? scoreToRiff(score, track, from - 1, Math.min(bars, to), score.tracks[track]?.name ?? '') : null);
  let tex = $derived(riff ? riffToAlphaTex(riff, { num: riff.cells }) : '');
</script>

<Modal title="Tab from a song" {onclose} width={640}>
  <div class="imp">
    {#if !song}
      <!-- svelte-ignore a11y_autofocus -->
      <input class="q" placeholder="Search songs with a score file…" bind:value={q} autofocus />
      <ul class="songs">
        {#each songs as s (s.id)}
          <li><button onclick={() => open(s)}><b>{s.title}</b> <span class="muted small">{s.artist} · {s.file?.format.toUpperCase()}</span></button></li>
        {:else}
          <li class="muted small">{q ? 'No songs with a score file match.' : 'Songs with a Guitar Pro, MusicXML or alphaTex file show up here.'}</li>
        {/each}
      </ul>
    {:else}
      <div class="row">
        <button class="btn ghost sm" onclick={() => ((song = null), (score = null))}>← Songs</button>
        <b>{song.title}</b><span class="muted small">{song.artist}</span>
      </div>
      {#if busy}<p class="muted">Reading the score…</p>{/if}
      {#if tracks.length}
        <div class="row">
          <label>Track
            <select bind:value={track}>
              {#each tracks as t (t.index)}<option value={t.index}>{t.name} ({t.inst === 'bass' ? 'bass' : 'guitar'}, {t.strings} strings)</option>{/each}
            </select>
          </label>
          <label>Bars <input type="number" min="1" max={bars} bind:value={from} /> to <input type="number" min={from} max={Math.min(bars, from + 63)} bind:value={to} /></label>
          <span class="muted small">of {bars}</span>
        </div>
        {#if riff}
          <p class="muted small">{riff.notes.length} notes · {riff.cells}/{riff.den}{riff.capo ? ` · capo ${riff.capo}` : ''}</p>
          {#if riff.notes.length}<TabView {tex} zoom={0.75} />{/if}
        {/if}
        <div class="row end">
          <button class="btn ghost" onclick={onclose}>Cancel</button>
          <button class="btn primary" disabled={!riff || !riff.notes.length} onclick={() => riff && onadd(riff)}>Add as a riff lane</button>
        </div>
      {/if}
    {/if}
    {#if error}<p class="err">{error}</p>{/if}
  </div>
</Modal>

<style>
  .imp {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .q,
  select,
  input {
    font: inherit;
    border: 0;
    border-radius: 10px;
    background: var(--surface-2);
    color: var(--text);
    padding: 7px 10px;
  }
  input[type='number'] {
    width: 4.5em;
  }
  .songs {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 50vh;
    overflow: auto;
  }
  .songs button {
    width: 100%;
    text-align: left;
    border: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    padding: 8px 10px;
    border-radius: 10px;
    cursor: pointer;
  }
  .songs button:hover {
    background: var(--hover);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .row label {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .end {
    justify-content: flex-end;
  }
  .err {
    color: var(--danger);
    margin: 0;
  }
</style>
