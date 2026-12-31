<script lang="ts">
  // Mixing down: the song to one file (WAV or MP3), a zip of stems, or a
  // mixdown attached to the draft, so whoever it's shared with can press play.
  import { onDestroy } from 'svelte';
  import Icon from '../../Icon.svelte';
  import Modal from '../../Modal.svelte';
  import { mixPrint } from '../../../lib/write/album/print';
  import { albums } from '../../../lib/write/album/albums.svelte';
  import { jam } from '../../../lib/write/jam/engine.svelte';
  import type { JamSource } from '../../../lib/write/jam/engine.svelte';
  import { fmtClock } from '../../../lib/write/capture.svelte';
  import { gainDb } from '../../../lib/write/studio/fx';
  import { fileName, type MixJob, peakOf, type Rendered, renderMix, stemsOf, stemsZip } from '../../../lib/write/studio/mixdown';
  import { newTakeUid } from '../../../lib/write/studio/place';
  import { wavParts } from '../../../lib/write/studio/wavout';
  import type { Studio } from '../../../lib/write/studio/studio.svelte';
  import { download } from '../../../lib/write/export/files';

  let { studio, source, readOnly, onclose }: { studio: Studio; source: () => JamSource; readOnly: boolean; onclose: () => void } = $props();
  type Format = 'mp3' | 'wav16' | 'wav24' | 'stems16' | 'stems24';
  let format = $state<Format>('mp3');
  let kbps = $state(256);
  let looped = $state(false);
  let attach = $state(true);
  /** Kept without loss: what mastering an album starts from. Asked for when it's on one. */
  let onAlbum = $derived(albums.with(studio.doc.id).some((a) => !a.archived));
  let whole = $state<boolean | null>(null);
  let lossless = $derived(whole ?? onAlbum);
  let busy = $state('');
  let error = $state('');
  let done = $state<{ peak: number; seconds: number; size: number; took: number; missing: number; attached: boolean } | null>(null);
  let preview = $state('');
  let st = $derived(studio.doc.fields.structure);
  let stems = $derived(stemsOf(st, st.jam));
  let title = $derived(studio.doc.fields.title || 'Untitled');

  async function go() {
    error = '';
    done = null;
    const t0 = performance.now();
    busy = 'Fetching the recordings…';
    try {
      const rate = 48000;
      const { get, missing } = await studio.buffersAt(rate);
      const src = $state.snapshot(source()) as JamSource;
      const job: MixJob = { source: src, jam: src.structure.jam, audio: get, rate, ...(looped && jam.loop ? { range: [...jam.loop] as [number, number] } : {}) };
      // What's about to be rendered, whatever is changed while it is: without the recordings that couldn't be fetched, so it isn't taken for the whole song.
      const there = { ...src.structure, tracks: src.structure.tracks?.map((t) => ({ ...t, regions: t.regions.filter((r) => r.takes[r.pick] && get(r.takes[r.pick].take)) })) };
      const print = mixPrint({ structure: there, bpm: src.bpm, time_signature: src.timeSig, feel: src.feel, capo: src.capo });
      const name = fileName(title);
      let size = 0;
      let mix: Rendered | null = null;
      if (format.startsWith('stems')) {
        const zip = await stemsZip(job, format === 'stems24' ? 24 : 16, (i, n, s) => (busy = s ? `Stem ${i + 1} of ${n}: ${s}` : 'Zipping…'));
        size = zip.size;
        download(zip, `${name} (stems).zip`);
      }
      const files = await studio.files();
      const wantAttach = attach && !readOnly && !job.range;
      if (!format.startsWith('stems') || wantAttach) {
        busy = 'Mixing…';
        mix = await renderMix({ ...job, progress: (x) => (busy = `Mixing… ${Math.round(x * 100)}%`) });
      }
      if (mix && !format.startsWith('stems')) {
        let blob: Blob;
        if (format === 'mp3') {
          busy = 'Making the MP3…';
          blob = await files.mp3(mix.chans, rate, kbps);
        } else blob = new Blob(wavParts(mix.chans, rate, format === 'wav24' ? 24 : 16), { type: 'audio/wav' });
        size = blob.size;
        if (preview) URL.revokeObjectURL(preview);
        preview = URL.createObjectURL(blob);
        download(blob, `${name}.${format === 'mp3' ? 'mp3' : 'wav'}`);
      }
      let attached = false;
      if (mix && wantAttach) {
        busy = 'Attaching it to the draft…';
        const uid = newTakeUid();
        // MP3 starts quickly for whoever presses play, on any connection; FLAC keeps everything.
        const enc = await files.store(uid + '.bin', mix.chans, rate, lossless ? 'flac' : 'mp3', 192);
        await studio.attachMix(uid, `${title} (mixdown)`.slice(0, 80), 2, rate, enc, print);
        attached = true;
      }
      done = { peak: mix ? peakOf(mix.chans) : 0, seconds: mix?.seconds ?? 0, size, took: (performance.now() - t0) / 1000, missing: missing.length, attached };
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = '';
    }
  }
  onDestroy(() => preview && URL.revokeObjectURL(preview));
  const FORMATS: { id: Format; label: string; note: string }[] = [
    { id: 'mp3', label: 'MP3', note: 'To send round' },
    { id: 'wav16', label: 'WAV, 16-bit', note: 'Opens in any program' },
    { id: 'wav24', label: 'WAV, 24-bit', note: 'For mastering' },
    { id: 'stems16', label: 'Stems, 16-bit', note: 'Each part, zipped' },
    { id: 'stems24', label: 'Stems, 24-bit', note: 'For another DAW' },
  ];
</script>

<Modal title="Mix down" onclose={() => !busy && onclose()} width={500}>
  <div class="mx">
    <div class="formats" role="radiogroup" aria-label="Format">
      {#each FORMATS as f (f.id)}
        <button role="radio" aria-checked={format === f.id} class:on={format === f.id} disabled={!!busy} onclick={() => (format = f.id)}><b>{f.label}</b><span class="muted">{f.note}</span></button>
      {/each}
    </div>
    {#if format === 'mp3'}
      <label class="row"><span>Quality</span>
        <select bind:value={kbps} disabled={!!busy}><option value={320}>320 kbit/s</option><option value={256}>256 kbit/s</option><option value={192}>192 kbit/s</option><option value={128}>128 kbit/s</option></select>
      </label>
    {:else if format.startsWith('stems')}
      <p class="muted">A file each, all the same length: {stems.map((s) => s.name).join(', ')} (silent ones left out). With their effects, before the master’s fader and limiter.</p>
    {/if}
    {#if jam.loop}<label class="row check"><input type="checkbox" bind:checked={looped} disabled={!!busy} /> Only the loop (bars {jam.loop[0] + 1}–{jam.loop[1]})</label>{/if}
    {#if !readOnly && !(looped && jam.loop)}
      <label class="row check"><input type="checkbox" bind:checked={attach} disabled={!!busy} /> Attach it to the draft: people it’s shared with can press play{studio.doc.meta.mix ? ' (replaces the last one)' : ''}</label>
      {#if attach}<label class="row check"><input type="checkbox" checked={lossless} disabled={!!busy} onchange={(e) => (whole = e.currentTarget.checked)} /> Attach it in full quality, for the album (about 10 MB a minute; otherwise a small MP3)</label>{/if}
    {/if}
    {#if busy}<p class="state"><span class="spin"></span> {busy}</p>{/if}
    {#if error}<p class="err">{error}</p>{/if}
    {#if done}
      <div class="done">
        <b><Icon name="check" size={14} /> Done{done.size ? `: ${(done.size / 1e6).toFixed(1)} MB` : ''}</b>
        <span class="muted">{done.seconds ? `${fmtClock(done.seconds)} · loudest ${gainDb(done.peak).toFixed(1).replace('-', '−')} dB · ` : ''}took {done.took.toFixed(1)} s{done.attached ? (studio.mixState ? ' · attaching…' : ' · attached') : ''}</span>
        {#if done.peak >= 0.999}<span class="err">It clips: turn the master down, or its limiter on.</span>{/if}
        {#if done.missing}<span class="err">{done.missing} {done.missing === 1 ? 'recording isn’t' : 'recordings aren’t'} in it: the audio couldn’t be fetched.</span>{/if}
        {#if preview}<audio src={preview} controls></audio>{/if}
      </div>
    {/if}
    <div class="acts">
      <button class="btn" disabled={!!busy} onclick={onclose}>Close</button>
      <button class="btn primary" disabled={!!busy} onclick={go}><Icon name="download" size={14} /> {done ? 'Again' : 'Mix down'}</button>
    </div>
  </div>
</Modal>

<style>
  .mx {
    display: flex;
    flex-direction: column;
    gap: 12px;
    font-size: 13.5px;
  }
  p {
    margin: 0;
  }
  .formats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(136px, 1fr));
    gap: 6px;
  }
  .formats button {
    border: 0;
    border-radius: 12px;
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    text-align: left;
    padding: 9px 12px;
    display: flex;
    flex-direction: column;
    cursor: pointer;
  }
  .formats button.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .formats span {
    font-size: 12px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .row select {
    border: 0;
    background: var(--surface-2);
    border-radius: 8px;
    height: 30px;
    padding: 0 8px;
  }
  .check input {
    accent-color: var(--accent);
  }
  .state {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .spin {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 2px solid var(--accent-soft);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      rotate: 1turn;
    }
  }
  .done {
    background: var(--surface-2);
    border-radius: 14px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  audio {
    width: 100%;
    height: 36px;
  }
  .err {
    color: var(--danger);
  }
  .acts {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
</style>
