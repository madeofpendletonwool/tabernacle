<script lang="ts" module>
  export interface ListenSource {
    id: string;
    name: string;
    url: string;
    /** Where it's from ("This section", "Inbox"…). */
    group: string;
  }

  /** What "New draft from this" hands over. */
  export interface HeardDraft {
    bpm: number;
    key: string | null;
    timeSig: string;
    chords: string[][];
    riff: Riff | null;
  }

  export interface ChordUse {
    /** Into the section from this bar (0-based); bars from..to (exclusive) of what was heard. */
    at: number;
    from: number;
    to: number;
    mode: 'replace' | 'fill';
  }
</script>

<script lang="ts">
  // Listen: a recording in, notes, tempo, chords and tab out. Pick (or
  // record, or upload) a clip; the worker hears it; the controls here put
  // it on a grid, name the chords and finger the notes, live. Then the
  // chords go into the section, the notes become its riff, or a new draft.
  import { onDestroy, untrack } from 'svelte';
  import Modal from '../Modal.svelte';
  import Icon from '../Icon.svelte';
  import Recorder from '../write/Recorder.svelte';
  import PianoRoll from './PianoRoll.svelte';
  import TabView from './TabView.svelte';
  import { unlockAudio } from '../../lib/audio/engine';
  import { claimAudio, releaseAudio } from '../../lib/audio/exclusive';
  import { loadChordDb, lookupChord } from '../../lib/chorddb';
  import { TapTempo, clampBpm } from '../../lib/tempo';
  import { parseTimeSig } from '../../lib/strum';
  import { decodeClip, LISTEN_RATE, MAX_LISTEN_SECONDS, normalize, type Clip } from '../../lib/listen/audio';
  import { listenService, listenTo, warmListen } from '../../lib/listen/service.svelte';
  import { buildResult, barTimes, MAX_BARS, type ListenSettings } from '../../lib/listen/result';
  import { GRID_DIVS, ticksToSeconds, type GridDiv } from '../../lib/listen/quantize';
  import { BASS_STANDARD, GUITAR_STANDARD } from '../../lib/listen/fingering';
  import { renderHeard, riffGp7, riffMidi, riffTex, saveFile } from '../../lib/listen/files';
  import type { ChordRate } from '../../lib/listen/chords';
  import type { Analysis, GridHint, HeardNote, ListenMode } from '../../lib/listen/types';
  import type { Recording } from '../../lib/write/capture.svelte';
  import type { Riff } from '../../lib/write/types';
  import { TPC } from '../../lib/write/jam/plan';

  let {
    title = 'Listen',
    sources = [],
    start,
    bpm: draftBpm = null,
    timeSig = '4/4',
    capo: draftCapo = 0,
    target,
    sectionName = '',
    sectionBars = 0,
    canRecord = true,
    onrecorded,
    onchords,
    onriff,
    onnew,
    onclose,
  }: {
    title?: string;
    sources?: ListenSource[];
    /** Open straight onto this clip. */
    start?: ListenSource | null;
    bpm?: number | null;
    timeSig?: string;
    capo?: number;
    /** Into a section of a draft, or a new draft. */
    target: 'section' | 'new';
    sectionName?: string;
    sectionBars?: number;
    canRecord?: boolean;
    /** A recording made here: keep it (as a clip or an inbox idea). */
    onrecorded?: (r: Recording) => Promise<void>;
    onchords?: (chords: string[][], use: ChordUse) => void;
    onriff?: (riff: Riff) => void;
    onnew?: (d: HeardDraft) => Promise<void> | void;
    onclose: () => void;
  } = $props();

  const AUDIO = Symbol('listen');
  const TUNINGS: Record<'guitar' | 'bass', { id: string; label: string; notes: number[] }[]> = {
    guitar: [
      { id: 'std', label: 'Standard', notes: GUITAR_STANDARD },
      { id: 'dropd', label: 'Drop D', notes: [38, 45, 50, 55, 59, 64] },
      { id: 'half', label: 'Half step down', notes: [39, 44, 49, 54, 58, 63] },
      { id: 'dadgad', label: 'DADGAD', notes: [38, 45, 50, 55, 57, 62] },
      { id: 'openg', label: 'Open G', notes: [38, 43, 50, 55, 59, 62] },
    ],
    bass: [
      { id: 'std', label: 'Standard', notes: BASS_STANDARD },
      { id: 'dropd', label: 'Drop D', notes: [26, 33, 38, 43] },
    ],
  };

  type Phase = 'pick' | 'loading' | 'ready' | 'error';
  let phase = $state<Phase>('pick');
  let error = $state('');
  let name = $state('');
  let clip = $state.raw<Clip | null>(null);
  let samples = $state.raw<Float32Array | null>(null);
  let wave = $state.raw<Float32Array>(new Float32Array(0));
  let hint = $state.raw<GridHint | undefined>(undefined);
  let analysis = $state.raw<Analysis | null>(null);
  let decodeMs = $state(0);
  let totalMs = $state(0);
  let offsetSec = $state(0);

  // The controls.
  let mode = $state<ListenMode>('auto');
  let bpm = $state(untrack(() => draftBpm ?? 90));
  let originShift = $state(0); // beats
  let div = $state<GridDiv>('16');
  let swing = $state(false);
  let strictness = $state(0.9);
  let rate = $state<ChordRate>('half');
  let simple = $state(false);
  let inst = $state<'guitar' | 'bass'>('guitar');
  let tuningId = $state('std');
  let capo = $state(untrack(() => draftCapo));
  let shapesReady = $state(false);
  let ts = $derived(parseTimeSig(timeSig));
  let tuning = $derived((TUNINGS[inst].find((t) => t.id === tuningId) ?? TUNINGS[inst][0]).notes);

  // Using it.
  let useFrom = $state(1);
  let useTo = $state(1);
  let useAt = $state(1);
  let useMode = $state<'replace' | 'fill'>('replace');
  let done = $state('');

  loadChordDb('guitar')
    .then(() => (shapesReady = true))
    .catch(() => {});
  warmListen();

  // First the grid as heard (its origin), then shifted by whole beats if asked.
  let base = $derived.by(() => {
    if (!analysis) return null;
    return buildResult(analysis, settings(null), shapes, sectionName || name || 'Riff');
  });
  let result = $derived.by(() => {
    if (!analysis || !base) return null;
    if (!originShift) return base;
    return buildResult(analysis, settings(ticksToSeconds(originShift * base.beatTicks, base.grid)), shapes, sectionName || name || 'Riff');
  });

  function settings(origin: number | null): ListenSettings {
    return { bpm, origin, ts, div, swing, strictness, rate, simple, inst, tuning, capo };
  }

  function shapes(chord: string) {
    if (inst === 'bass' || !shapesReady) return [];
    return (lookupChord(chord, 'guitar')?.shapes ?? []).slice(0, 4);
  }

  // The notes on the grid, back in seconds (drawn, and the synth's "B").
  let gridded = $derived.by((): HeardNote[] => {
    if (!result) return [];
    const g = result.grid;
    return result.notes.map((n) => {
      const t = ticksToSeconds(n.start, g);
      return { t, d: ticksToSeconds(n.start + n.dur, g) - t, midi: n.midi, vel: n.vel / 127 };
    });
  });
  let barLines = $derived(result ? barTimes(result.grid, ts.num, Math.max(1, result.bars)) : []);
  let beatLines = $derived.by(() => {
    if (!result) return [];
    const out: number[] = [];
    for (let b = 0; b < result.bars * result.beatsPerBar; b++) out.push(ticksToSeconds(b * result.beatTicks, result.grid));
    return out;
  });
  let chordMarks = $derived.by(() => {
    if (!result) return [];
    const out: { t: number; name: string }[] = [];
    result.beats.forEach((c, i) => {
      if (c && c !== result!.beats[i - 1]) out.push({ t: ticksToSeconds(i * result!.beatTicks, result!.grid), name: c });
    });
    return out;
  });
  let chordCount = $derived(result ? result.chordGrid.flat().filter((c) => c && c !== 'N.C.').length : 0);

  // When a new result's bar count arrives, the ranges cover it all.
  let lastBars = 0;
  $effect(() => {
    const b = result?.bars ?? 0;
    if (b && b !== lastBars) {
      lastBars = b;
      untrack(() => {
        useFrom = 1;
        useTo = b;
      });
    }
  });

  // ---- getting the audio ----

  async function openSource(s: ListenSource) {
    name = s.name;
    await load(async () => {
      const r = await fetch(s.url, { credentials: 'same-origin' });
      if (!r.ok) throw new Error(`Couldn't load the recording (${r.status}).`);
      return r.arrayBuffer();
    });
  }

  async function openFile(e: Event) {
    const f = (e.currentTarget as HTMLInputElement).files?.[0];
    (e.currentTarget as HTMLInputElement).value = '';
    if (!f) return;
    name = f.name.replace(/\.[^.]+$/, '');
    hint = undefined;
    await load(() => f.arrayBuffer());
  }

  async function recorded(r: Recording) {
    name = 'Recording';
    hint = r.grid ? { bpm: r.grid.bpm, beatsPerBar: r.grid.beatsPerBar, offset: r.grid.offset } : undefined;
    if (r.grid) bpm = r.grid.bpm;
    // Hear it now; keep it (upload) alongside.
    void load(() => r.blob.arrayBuffer(), true);
    await onrecorded?.(r).catch((e) => (error = (e as Error).message));
  }

  let data: ArrayBuffer | null = null;
  async function load(get: () => Promise<ArrayBuffer>, keepHint = false) {
    stop();
    if (!keepHint) hint = undefined;
    phase = 'loading';
    error = '';
    analysis = null;
    originShift = 0;
    offsetSec = 0;
    listenService.stage = 'Opening the recording';
    listenService.progress = 0;
    try {
      data = await get();
      await decode();
      await hear();
    } catch (e) {
      phase = 'error';
      error = (e as Error).message || 'Listen could not hear that.';
    }
  }

  async function decode() {
    if (!data) return;
    const t0 = performance.now();
    const c = await decodeClip(data, offsetSec);
    decodeMs = Math.round(performance.now() - t0);
    clip = c;
    samples = normalize(c.samples);
    wave = envelope(samples, LISTEN_RATE, 100);
  }

  /** Peak per 10 ms (for the waveform). */
  function envelope(x: Float32Array, sr: number, rate: number): Float32Array {
    const step = Math.round(sr / rate);
    const out = new Float32Array(Math.ceil(x.length / step));
    for (let i = 0; i < out.length; i++) {
      let p = 0;
      for (let j = i * step; j < Math.min(x.length, (i + 1) * step); j++) p = Math.max(p, Math.abs(x[j]));
      out[i] = p;
    }
    return out;
  }

  async function hear() {
    if (!samples) return;
    phase = 'loading';
    const t0 = performance.now();
    try {
      const a = await listenTo({
        audio: samples.slice(),
        sampleRate: LISTEN_RATE,
        mode,
        minHz: 38,
        maxHz: 1500,
        bpmHint: draftBpm ?? undefined,
        grid: hint ? { ...hint, offset: hint.offset - offsetSec } : undefined,
        beatsPerBar: ts.num,
      });
      totalMs = Math.round(performance.now() - t0) + decodeMs;
      analysis = a;
      if (!hint) bpm = Math.round(a.tempo.bpm * 2) / 2;
      // A low single line: probably a bass.
      if (a.mode === 'mono' && a.notes.length) {
        const sorted = a.notes.map((n) => n.midi).sort((x, y) => x - y);
        if (sorted[sorted.length >> 1] < 43) inst = 'bass';
      }
      phase = 'ready';
    } catch (e) {
      phase = 'error';
      error = listenService.error || (e as Error).message;
    }
  }

  function setMode(m: ListenMode) {
    if (m === mode) return;
    mode = m;
    if (samples) void hear();
  }

  async function setOffset(v: number) {
    offsetSec = Math.max(0, Math.min((clip?.duration ?? 0) - 1, v));
    phase = 'loading';
    try {
      await decode();
      await hear();
    } catch (e) {
      phase = 'error';
      error = (e as Error).message;
    }
  }

  // ---- tempo ----

  const tapper = new TapTempo();
  function tap() {
    const b = tapper.tap(performance.now());
    if (b) bpm = b;
  }
  const setBpm = (v: number) => (bpm = clampBpm(Math.round(v * 2) / 2));

  // ---- A/B playback ----

  let playing = $state<'a' | 'b' | null>(null);
  let head = $state(-1);
  let node: AudioBufferSourceNode | null = null;
  let raf = 0;
  let synth: { key: unknown; buf: AudioBuffer } | null = null;

  function play(which: 'a' | 'b', at = head >= 0 ? head : 0) {
    if (!clip) return;
    stop(false);
    const ctx = unlockAudio();
    if (!ctx) return;
    let buf: AudioBuffer;
    let offset: number;
    if (which === 'a') {
      buf = clip.buffer;
      offset = clip.from + at;
    } else {
      if (!synth || synth.key !== gridded) synth = { key: gridded, buf: renderHeard(ctx, gridded, inst === 'bass' ? 'bass' : 'guitar', analysis?.duration ?? clip.duration) };
      buf = synth.buf;
      offset = at;
    }
    claimAudio(AUDIO, () => stop());
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    const when = ctx.currentTime + 0.03;
    src.start(when, Math.max(0, offset));
    src.onended = () => {
      if (node === src) stop();
    };
    node = src;
    playing = which;
    const tick = () => {
      head = at + Math.max(0, ctx.currentTime - when);
      if (analysis && head > analysis.duration) return stop();
      raf = requestAnimationFrame(tick);
    };
    tick();
  }

  function stop(release = true) {
    cancelAnimationFrame(raf);
    if (node) {
      node.onended = null;
      try {
        node.stop();
      } catch {}
      node.disconnect();
      node = null;
    }
    playing = null;
    if (release) releaseAudio(AUDIO);
  }

  function toggle(which: 'a' | 'b') {
    if (playing === which) {
      stop();
      return;
    }
    // Switching while playing keeps the place: A/B.
    play(which, playing ? head : head >= 0 && analysis && head < analysis.duration - 0.2 ? head : 0);
  }

  function seek(t: number) {
    head = t;
    if (playing) play(playing, t);
  }

  onDestroy(() => stop());

  // ---- using it ----

  const range = () => {
    const bars = result?.bars ?? 1;
    const from = Math.max(1, Math.min(bars, Math.round(useFrom))) - 1;
    const to = Math.max(from + 1, Math.min(bars, Math.round(useTo)));
    return { from, to };
  };

  function riffRange(r: Riff, from: number, to: number): Riff {
    const bt = r.cells * TPC;
    const notes = r.notes
      .filter((n) => n.start >= from * bt && n.start < to * bt)
      .map((n) => ({ ...n, start: n.start - from * bt, dur: Math.min(n.dur, to * bt - n.start) }));
    return { ...r, bars: Math.max(1, to - from), notes };
  }

  function useChords() {
    if (!result) return;
    const { from, to } = range();
    onchords?.(result.chordGrid, { at: Math.max(0, Math.round(useAt) - 1), from, to, mode: useMode });
    done = `Chords for bars ${from + 1}–${to} are in ${sectionName || 'the section'}.`;
  }

  function useRiff() {
    if (!result) return;
    const { from, to } = range();
    onriff?.(riffRange(result.riff, from, to));
    done = `The riff (${to - from} ${to - from === 1 ? 'bar' : 'bars'}) is under ${sectionName || 'the section'}.`;
  }

  let creating = $state(false);
  async function newDraft() {
    if (!result) return;
    const { from, to } = range();
    creating = true;
    try {
      const chords = result.chordGrid.slice(from, to);
      await onnew?.({ bpm, key: result.key, timeSig, chords: chords.some((b) => b.some(Boolean)) ? chords : [], riff: result.notes.length ? riffRange(result.riff, from, to) : null });
    } catch (e) {
      error = (e as Error).message;
    } finally {
      creating = false;
    }
  }

  const fileName = () => (sectionName || name || 'Riff').trim();
  async function exportAs(kind: 'mid' | 'atex' | 'gp') {
    if (!result) return;
    const { from, to } = range();
    const r = riffRange(result.riff, from, to);
    try {
      if (kind === 'mid') saveFile(riffMidi(r, bpm, fileName()), `${fileName()}.mid`);
      else if (kind === 'atex') saveFile(riffTex(r, bpm, fileName()), `${fileName()}.atex`);
      else saveFile(await riffGp7(r, bpm, fileName()), `${fileName()}.gp`);
    } catch (e) {
      error = (e as Error).message;
    }
  }

  // Open straight onto a clip.
  $effect(() => {
    const s = untrack(() => start);
    if (s) void openSource(s);
  });

  const modeLabel = (a: Analysis) => (a.mode === 'mono' ? 'single notes' : 'chords');
  const tempoLabel = (a: Analysis) =>
    a.tempo.source === 'click' ? 'from the click' : a.tempo.source === 'draft' ? "the draft's (couldn't tell)" : `heard (${Math.round(a.tempo.confidence * 100)}% sure)`;
  let groups = $derived([...new Set(sources.map((s) => s.group))]);
</script>

<Modal {title} {onclose} width={980}>
  <div class="listen">
    {#if phase === 'pick' || phase === 'error'}
      <div class="pick">
        {#if canRecord}
          <div class="src">
            <h3><Icon name="mic" size={15} /> Record</h3>
            <p class="muted small">With the count-in and click on, Listen knows the beat. Close-mic’d acoustic or a clean DI hears best.</p>
            <Recorder id="listen-rec" bpm={draftBpm ?? 90} beatsPerBar={ts.num} label="Record" onsave={recorded} />
          </div>
        {/if}
        {#each groups as g (g)}
          <div class="src">
            <h3><Icon name="music" size={15} /> {g}</h3>
            <div class="list">
              {#each sources.filter((s) => s.group === g) as s (s.id)}
                <button class="btn" onclick={() => openSource(s)}><Icon name="ear" size={14} /> {s.name}</button>
              {/each}
            </div>
          </div>
        {/each}
        <div class="src">
          <h3><Icon name="upload" size={15} /> A file</h3>
          <label class="btn file">
            <Icon name="upload" size={14} /> Choose audio…
            <input type="file" accept="audio/*,.wav,.mp3,.m4a,.aac,.ogg,.opus,.webm,.flac" onchange={openFile} />
          </label>
          <p class="muted small">Up to {MAX_LISTEN_SECONDS} seconds at a time.</p>
        </div>
      </div>
      {#if error}<p class="err">{error}</p>{/if}
      <div class="foot"><button class="btn ghost" onclick={onclose}>Cancel</button></div>
    {:else if phase === 'loading'}
      <div class="busy">
        <div class="bar"><i style:width="{Math.round((listenService.progress || 0.03) * 100)}%"></i></div>
        <p>{listenService.stage || 'Listening'}…</p>
        <p class="muted small">The first time chords are heard, the note model (about 1 MB) loads; after that it works offline.</p>
      </div>
    {/if}

    {#if phase === 'ready' && analysis && result && clip}
      <div class="top">
        <div class="mode seg" role="radiogroup" aria-label="What's playing">
          <button role="radio" aria-checked={mode === 'auto'} class:on={mode === 'auto'} onclick={() => setMode('auto')}>Auto</button>
          <button role="radio" aria-checked={mode === 'mono'} class:on={mode === 'mono'} onclick={() => setMode('mono')}>Single notes</button>
          <button role="radio" aria-checked={mode === 'poly'} class:on={mode === 'poly'} onclick={() => setMode('poly')}>Chords</button>
        </div>
        <div class="ab">
          <button class="btn" class:on={playing === 'a'} onclick={() => toggle('a')} title="The recording"><Icon name={playing === 'a' ? 'pause' : 'play'} size={14} /> Original</button>
          <button class="btn" class:on={playing === 'b'} onclick={() => toggle('b')} title="What Listen heard, played back"><Icon name={playing === 'b' ? 'pause' : 'play'} size={14} /> Heard</button>
        </div>
        <span class="grow"></span>
        <button class="btn ghost" onclick={() => ((phase = 'pick'), stop())}><Icon name="arrow-left" size={14} /> Another clip</button>
        <button class="btn ghost done-btn" onclick={onclose}>Done</button>
      </div>

      <p class="facts">
        <b>{name}</b> · heard as {modeLabel(analysis)} · {analysis.notes.length} notes · {Math.round(bpm)} BPM {tempoLabel(analysis)}{#if result.key}
          · sounds like <b>{result.key}</b>{/if}
      </p>

      <PianoRoll
        duration={analysis.duration}
        {wave}
        waveRate={100}
        heard={analysis.notes}
        notes={gridded}
        bars={barLines}
        beats={beatLines}
        chords={chordMarks}
        playhead={playing ? head : -1}
        onseek={seek}
      />

      <div class="controls">
        <div class="group">
          <span class="lbl">Tempo</span>
          <input class="num" type="number" min="30" max="300" step="0.5" value={bpm} aria-label="Tempo (BPM)" onchange={(e) => setBpm(Number((e.currentTarget as HTMLInputElement).value) || bpm)} />
          <button class="btn sm" onclick={() => setBpm(bpm / 2)} title="Half as fast">÷2</button>
          <button class="btn sm" onclick={() => setBpm(bpm * 2)} title="Twice as fast">×2</button>
          <button class="btn sm" onclick={tap} title="Tap the beat">Tap</button>
          {#if draftBpm && Math.abs(draftBpm - bpm) > 0.4}<button class="btn sm ghost" onclick={() => setBpm(draftBpm!)}>Draft’s {draftBpm}</button>{/if}
        </div>
        <div class="group">
          <span class="lbl">Downbeat</span>
          <button class="btn sm icon" aria-label="A beat earlier" onclick={() => originShift--}><Icon name="chevron-left" size={14} /></button>
          <span class="val">{originShift > 0 ? '+' : ''}{originShift} {Math.abs(originShift) === 1 ? 'beat' : 'beats'}</span>
          <button class="btn sm icon" aria-label="A beat later" onclick={() => originShift++}><Icon name="chevron-right" size={14} /></button>
        </div>
        <div class="group">
          <span class="lbl">Grid</span>
          <select bind:value={div} aria-label="Grid">
            {#each GRID_DIVS as d (d.id)}<option value={d.id}>{d.label}</option>{/each}
          </select>
          <label class="chk"><input type="checkbox" bind:checked={swing} /> Swing</label>
        </div>
        <div class="group">
          <span class="lbl" title="How hard notes snap to the grid">Snap</span>
          <input type="range" min="0" max="1" step="0.05" bind:value={strictness} aria-label="How hard notes snap to the grid" />
          <span class="val">{strictness >= 0.99 ? 'Strict' : strictness <= 0.01 ? 'As played' : `${Math.round(strictness * 100)}%`}</span>
        </div>
        <div class="group">
          <span class="lbl">Chords</span>
          <select bind:value={rate} aria-label="How often chords change">
            <option value="bar">A bar each</option>
            <option value="half">Half bars</option>
            <option value="beat">Any beat</option>
          </select>
          <label class="chk"><input type="checkbox" bind:checked={simple} /> Plain triads</label>
        </div>
        <div class="group">
          <span class="lbl">Tab for</span>
          <select
            value={inst}
            aria-label="Instrument"
            onchange={(e) => {
              inst = (e.currentTarget as HTMLSelectElement).value as 'guitar' | 'bass';
              tuningId = 'std';
            }}
          >
            <option value="guitar">Guitar</option>
            <option value="bass">Bass (4)</option>
          </select>
          <select bind:value={tuningId} aria-label="Tuning">
            {#each TUNINGS[inst] as t (t.id)}<option value={t.id}>{t.label}</option>{/each}
          </select>
          <select bind:value={capo} aria-label="Capo">
            {#each Array.from({ length: 10 }, (_, i) => i) as c (c)}<option value={c}>{c ? `Capo ${c}` : 'No capo'}</option>{/each}
          </select>
        </div>
        {#if clip.duration > MAX_LISTEN_SECONDS}
          <div class="group">
            <span class="lbl">From</span>
            <input class="num" type="number" min="0" max={Math.floor(clip.duration - 1)} step="1" value={offsetSec} aria-label="Hear from (seconds)" onchange={(e) => setOffset(Number((e.currentTarget as HTMLInputElement).value) || 0)} />
            <span class="val">s of {Math.round(clip.duration)} s</span>
          </div>
        {/if}
      </div>

      {#if result.notes.length}
        <TabView tex={result.tex} />
      {:else}
        <p class="muted">No notes heard. Try “Single notes” or “Chords”, or a louder take.</p>
      {/if}

      <div class="use">
        <div class="range">
          <span class="lbl">Bars</span>
          <input class="num" type="number" min="1" max={result.bars} bind:value={useFrom} aria-label="From bar" />
          <span>to</span>
          <input class="num" type="number" min="1" max={result.bars} bind:value={useTo} aria-label="To bar" />
          <span class="muted small">of {result.bars}{result.bars >= MAX_BARS ? ' (the most)' : ''}</span>
        </div>
        {#if target === 'section'}
          <div class="acts">
            <span class="lbl">Into the section at bar</span>
            <input class="num" type="number" min="1" max={Math.max(1, sectionBars + 1)} bind:value={useAt} aria-label="Into bar" />
            <select bind:value={useMode} aria-label="Replace or fill">
              <option value="replace">replacing</option>
              <option value="fill">filling empty bars</option>
            </select>
            <button class="btn primary" disabled={!chordCount} onclick={useChords}><Icon name="grid" size={14} /> Use chords</button>
            <button class="btn" disabled={!result.notes.length} onclick={useRiff}><Icon name="guitar" size={14} /> Use as riff</button>
          </div>
        {:else}
          <div class="acts">
            <button class="btn primary" disabled={creating || (!chordCount && !result.notes.length)} onclick={newDraft}><Icon name="pencil" size={14} /> {creating ? 'Starting…' : 'New draft from this'}</button>
          </div>
        {/if}
        <div class="acts">
          <span class="lbl">Save as</span>
          <button class="btn sm" disabled={!result.notes.length} onclick={() => exportAs('mid')}><Icon name="download" size={13} /> MIDI</button>
          <button class="btn sm" disabled={!result.notes.length} onclick={() => exportAs('gp')}><Icon name="download" size={13} /> Guitar Pro</button>
          <button class="btn sm" disabled={!result.notes.length} onclick={() => exportAs('atex')}><Icon name="download" size={13} /> alphaTex</button>
        </div>
        {#if done}<p class="done"><Icon name="check" size={14} /> {done}</p>{/if}
        {#if error}<p class="err">{error}</p>{/if}
      </div>

      <p class="muted small perf">
        {(totalMs / 1000).toFixed(1)} s for {analysis.duration.toFixed(1)} s of audio{#if analysis.backend}
          · note model on {analysis.backend === 'webgl' ? 'the GPU (WebGL)' : analysis.backend === 'wasm' ? 'WebAssembly' : 'the CPU'}{#if analysis.timings.inference}
            ({(analysis.timings.inference / 1000).toFixed(1)} s){/if}{:else}
          · pitch tracker{/if}
      </p>
    {/if}
  </div>
</Modal>

<style>
  .listen {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }
  .pick {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 12px;
  }
  .src {
    background: var(--surface-2);
    border-radius: 12px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .src h3 {
    margin: 0;
    font-size: 14px;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .src p {
    margin: 0;
  }
  .list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .file {
    position: relative;
    align-self: flex-start;
    cursor: pointer;
  }
  .file input {
    position: absolute;
    inset: 0;
    opacity: 0;
    cursor: pointer;
  }
  .foot {
    display: flex;
    justify-content: flex-end;
  }
  .busy {
    padding: 34px 8px;
    text-align: center;
  }
  .busy .bar {
    height: 6px;
    border-radius: 3px;
    background: var(--surface-2);
    overflow: hidden;
    max-width: 420px;
    margin: 0 auto 12px;
  }
  .busy .bar i {
    display: block;
    height: 100%;
    background: var(--accent);
    border-radius: 3px;
    transition: width 0.2s;
  }
  .busy p {
    margin: 4px 0;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .grow {
    flex: 1;
  }
  .seg {
    display: inline-flex;
    background: var(--surface-2);
    border-radius: 10px;
    padding: 3px;
    gap: 2px;
  }
  .seg button {
    border: 0;
    background: transparent;
    padding: 6px 11px;
    border-radius: 8px;
    font-size: 13px;
    color: var(--muted);
    cursor: pointer;
  }
  .seg button.on {
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.12);
  }
  .ab {
    display: inline-flex;
    gap: 6px;
  }
  .btn.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .facts {
    margin: 0;
    font-size: 13.5px;
    color: var(--muted);
  }
  .facts b {
    color: var(--text);
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 18px;
    align-items: center;
    font-size: 13px;
  }
  .group,
  .range,
  .acts {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .lbl {
    color: var(--muted);
    font-size: 12.5px;
  }
  .val {
    min-width: 3.5em;
    font-variant-numeric: tabular-nums;
  }
  .num {
    width: 4.6em;
    height: 30px;
    border: 0;
    border-radius: 8px;
    background: var(--surface-2);
    padding: 0 8px;
    font: inherit;
    color: inherit;
  }
  select {
    height: 30px;
    border: 0;
    border-radius: 8px;
    background: var(--surface-2);
    padding: 0 6px;
    font: inherit;
    font-size: 13px;
    color: inherit;
  }
  input[type='range'] {
    width: 110px;
    accent-color: var(--accent);
  }
  .chk {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
  }
  .use {
    display: flex;
    flex-direction: column;
    gap: 10px;
    background: var(--surface-2);
    border-radius: 12px;
    padding: 12px 14px;
  }
  .use .num,
  .use select {
    background: var(--surface);
  }
  .done {
    margin: 0;
    color: var(--good);
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
  }
  .err {
    color: var(--danger);
    margin: 0;
  }
  .perf {
    margin: 0;
  }
  @media (max-width: 560px) {
    .controls {
      gap: 8px 12px;
    }
    .top .grow {
      display: none;
    }
  }
</style>
