<script lang="ts">
  // A score file song (Guitar Pro, MusicXML, alphaTex): drawn and played by
  // alphaTab, which loads only here (its own chunks). The page keeps the
  // song page's shape: title, the instrument tabs and actions (snippets from
  // SongView), then the score with its toolbar, and a player bar.
  //
  // Phones open on tab only, one track, a size that reads without pinching;
  // the choices are kept per device class. The track choice is kept per
  // person per song. One player at a time: playing here pauses the practice
  // player or a tab line, and they pause this.
  import { onDestroy, onMount, untrack, type Snippet } from 'svelte';
  import type { ScoreTrack, Song, SongFile } from '../../lib/api';
  import { songFileUrl } from '../../lib/api';
  import * as data from '../../lib/offline/data.svelte';
  import { claimAudio, releaseAudio } from '../../lib/audio/exclusive';
  import { loadAlphaTab, scoreSettings, applyTheme, type AlphaTab, type ScoreApi } from '../../lib/score/engine';
  import {
    clampSpeed,
    clampTranspose,
    clock,
    downloadName,
    initialTracks,
    instrumentOf,
    layoutFor,
    layoutKey,
    layoutMode,
    loadTracks,
    loopLabel,
    loopSet,
    mainTrack,
    PHONE_MAX,
    pickTrack,
    saveTracks,
    speedLabel,
    staveProfile,
    stepSpeed,
    stepZoom,
    tapBar,
    trackDetail,
    trackIcon,
    type BarLoop,
    type ScoreLayout,
    type Stave,
  } from '../../lib/score/score';
  import Icon from '../Icon.svelte';

  type ScoreSong = Pick<Song, 'id' | 'title' | 'artist' | 'type' | 'key' | 'capo' | 'tuning' | 'bpm' | 'time_signature' | 'duration_sec'> & {
    file?: SongFile;
    transpose?: number;
  };

  let {
    song,
    userId = 0,
    token = '',
    setlistToken = '',
    artistHref = null,
    above,
    byline,
    actions,
    footer,
    ontranspose,
  }: {
    song: ScoreSong;
    /** The signed-in person (0 on a public link): track choices are kept per person. */
    userId?: number;
    /** A public link's token (the song's, or its setlist's). */
    token?: string;
    setlistToken?: string;
    artistHref?: string | null;
    above?: Snippet;
    byline?: Snippet;
    actions?: Snippet;
    footer?: Snippet;
    /** The person changed the transpose: their setting for the song. */
    ontranspose?: (semitones: number) => void;
  } = $props();

  const meta = untrack(() => song.file?.meta);
  const phone = typeof innerWidth === 'number' && innerWidth <= PHONE_MAX;
  const store = typeof localStorage === 'undefined' ? null : localStorage;
  const songId = untrack(() => song.id);
  const uid = untrack(() => userId);

  function savedLayout(): Partial<ScoreLayout> | null {
    try {
      return JSON.parse(store?.getItem(layoutKey(uid, phone)) || 'null');
    } catch {
      return null;
    }
  }
  let layout = $state<ScoreLayout>(layoutFor(typeof innerWidth === 'number' ? innerWidth : 1280, savedLayout()));
  function keepLayout() {
    try {
      store?.setItem(layoutKey(uid, phone), JSON.stringify(layout));
    } catch {}
  }

  // ---- Tracks ----
  let tracks = $state<ScoreTrack[]>(meta?.tracks ?? []);
  let selected = $state<number[]>(
    initialTracks(meta?.tracks.length ?? 1, store && uid ? loadTracks(store, uid, songId) : null, mainTrack(meta?.tracks ?? []), phone),
  );
  let multi = $state(untrack(() => selected.length > 1));
  let picker = $state(false);
  let muted = $state<number[]>([]);
  let soloed = $state<number[]>([]);

  // ---- Player ----
  let at: AlphaTab | null = null;
  let api: ScoreApi | null = null;
  let el = $state<HTMLDivElement>();
  let status = $state<'loading' | 'ready' | 'error'>('loading');
  let error = $state('');
  let rendering = $state(true);
  let playerReady = $state(false);
  let soundPct = $state(0);
  let playing = $state(false);
  let posMs = $state(0);
  let endMs = $state(0);
  let speed = $state(1);
  let countIn = $state(false);
  let metronome = $state(false);
  let loopMode = $state(false);
  let loop = $state<BarLoop>({ a: null, b: null });
  let looping = $derived(loopSet(loop));
  let transpose = $state(untrack(() => clampTranspose(song.transpose ?? 0)));
  let barCount = $state(meta?.bars ?? 0);
  const audioId = Symbol('score');

  let capo = $derived(song.capo || meta?.capo || 0);
  let tempo = $derived(meta?.tempo || song.bpm || 0);
  let currentTrack = $derived(tracks[selected[0]]);
  let trackLabel = $derived(
    selected.length > 1 ? `${selected.length} tracks` : (currentTrack?.name || 'Track ' + (selected[0] + 1)),
  );

  // The page's header covers the top of the window: the cursor scrolls clear of it.
  const scrollOffset = phone ? -90 : -110;

  onMount(() => {
    let cancelled = false;
    (async () => {
      try {
        const [lib, bytes] = await Promise.all([loadAlphaTab(), data.songFile(song, { token, setlistToken })]);
        if (cancelled || !el) return;
        at = lib;
        const settings = scoreSettings(lib, layout, document.scrollingElement as HTMLElement, scrollOffset);
        settings.notation.transpositionPitches = Array(64).fill(transpose);
        const a = new lib.AlphaTabApi(el, settings);
        api = a;
        a.scoreLoaded.on((score) => {
          barCount = score.masterBars.length;
          const fromFile: ScoreTrack[] = score.tracks.map((t, i) => {
            const m = meta?.tracks[i];
            const staff = t.staves[0];
            const perc = !!staff?.isPercussion;
            return {
              name: t.name || m?.name || `Track ${i + 1}`,
              program: t.playbackInfo.program,
              strings: perc ? 0 : (staff?.tuning.length ?? m?.strings ?? 0),
              tuning: m?.tuning,
              percussion: perc,
              capo: staff?.capo || m?.capo || 0,
              instrument: m && m.name === t.name ? m.instrument : instrumentOf(t.name, t.playbackInfo.program, perc),
            };
          });
          tracks = fromFile;
          const ok = selected.filter((i) => i < fromFile.length);
          if (ok.length !== selected.length) selected = ok.length ? ok : [mainTrack(fromFile)];
        });
        a.renderStarted.on(() => (rendering = true));
        a.renderFinished.on(() => {
          rendering = false;
          status = 'ready';
        });
        a.error.on((e) => {
          status = 'error';
          error = e?.message || 'alphaTab could not read this file';
        });
        a.soundFontLoad.on((e) => (soundPct = e.total ? Math.round((100 * e.loaded) / e.total) : 0));
        a.playerReady.on(() => {
          playerReady = true;
          applyPlayer();
        });
        a.playerStateChanged.on((e) => {
          playing = e.state === 1; // PlayerState.Playing
          // Follow the cursor only while playing: opening the page (or a
          // tap on the score) mustn't jump away from where you're reading.
          const mode = playing && at ? at.ScrollMode.Continuous : at ? at.ScrollMode.Off : 0;
          if (api && api.settings.player.scrollMode !== mode) {
            api.settings.player.scrollMode = mode;
            api.updateSettings();
          }
          if (playing) claimAudio(audioId, () => api?.pause());
          else releaseAudio(audioId);
        });
        a.playerPositionChanged.on((e) => {
          posMs = e.currentTime;
          endMs = e.endTime;
        });
        a.beatMouseDown.on((beat) => {
          if (!loopMode) return;
          loop = tapBar(loop, beat.voice.bar.masterBar.index);
          applyLoop();
        });
        if (!a.load(new Uint8Array(bytes), selected)) {
          status = 'error';
          error = "This file couldn't be read.";
        }
      } catch (e) {
        if (cancelled) return;
        status = 'error';
        error = (e as Error).message || "Couldn't load the score.";
      }
    })();
    // The theme switched: alphaTab's colours follow.
    const mo = new MutationObserver(() => {
      if (!api || !at) return;
      applyTheme(at, api.settings);
      api.updateSettings();
      api.render();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      cancelled = true;
      mo.disconnect();
    };
  });

  onDestroy(() => {
    releaseAudio(audioId);
    try {
      api?.destroy();
    } catch {}
    api = null;
  });

  // ---- Changing things ----

  function rerender() {
    if (!api) return;
    const s = api.settings;
    s.display.staveProfile = staveProfile(layout.stave) as never;
    s.display.layoutMode = layoutMode(layout.flow) as never;
    s.display.scale = layout.zoom;
    api.updateSettings();
    api.render();
  }

  function setStave(v: Stave) {
    layout.stave = v;
    keepLayout();
    rerender();
  }
  function zoom(dir: 1 | -1) {
    layout.zoom = stepZoom(layout.zoom, dir);
    keepLayout();
    rerender();
  }
  function setFlow(f: ScoreLayout['flow']) {
    layout.flow = f;
    keepLayout();
    rerender();
  }

  // Under the Tracks button (fixed, so it stays put while the toolbar sticks).
  let sheetAt = $state('');
  function openPicker(e: MouseEvent) {
    picker = !picker;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    sheetAt = phone ? '' : `top: ${Math.round(r.bottom + 8)}px; left: ${Math.round(r.left)}px`;
  }

  function choose(i: number) {
    selected = pickTrack(selected, i, multi);
    if (store && uid) saveTracks(store, uid, songId, selected);
    if (!multi) picker = false;
    const score = api?.score;
    if (api && score) api.renderTracks(selected.map((x) => score.tracks[x]).filter(Boolean));
  }
  function setMulti(on: boolean) {
    multi = on;
    if (!on && selected.length > 1) choose(selected[0]);
  }

  function trackRefs(list: number[]) {
    const score = api?.score;
    return score ? list.map((i) => score.tracks[i]).filter(Boolean) : [];
  }
  function toggleMute(i: number) {
    const on = !muted.includes(i);
    muted = on ? [...muted, i] : muted.filter((x) => x !== i);
    api?.changeTrackMute(trackRefs([i]), on);
  }
  function toggleSolo(i: number) {
    const on = !soloed.includes(i);
    soloed = on ? [...soloed, i] : soloed.filter((x) => x !== i);
    api?.changeTrackSolo(trackRefs([i]), on);
  }

  function setTranspose(v: number) {
    transpose = clampTranspose(v);
    if (api) {
      api.settings.notation.transpositionPitches = Array(64).fill(transpose);
      api.updateSettings();
      api.render();
    }
    ontranspose?.(transpose);
  }

  function applyPlayer() {
    if (!api) return;
    api.playbackSpeed = speed;
    api.countInVolume = countIn ? 1 : 0;
    api.metronomeVolume = metronome ? 1 : 0;
  }

  function applyLoop() {
    const a = api;
    const score = a?.score;
    if (!a || !score || !at) return;
    if (!loopSet(loop)) {
      a.playbackRange = null;
      a.isLooping = false;
      return;
    }
    const first = score.masterBars[loop.a];
    const last = score.masterBars[loop.b];
    if (!first || !last) return;
    const r = new at.synth.PlaybackRange();
    r.startTick = first.start;
    r.endTick = last.start + last.calculateDuration();
    a.playbackRange = r;
    a.isLooping = true;
    // Show the range on the score: first beat of A to the last beat of B.
    const t = a.tracks[0];
    const beats = (bar: number) => t?.staves[0]?.bars[bar]?.voices[0]?.beats ?? [];
    const sb = beats(loop.a)[0];
    const eb = beats(loop.b).at(-1);
    if (sb && eb) a.highlightPlaybackRange(sb, eb);
  }
  function startLoop() {
    loopMode = !loopMode;
    if (loopMode && looping) {
      loop = { a: null, b: null };
      applyLoop();
    }
  }
  function clearLoop() {
    loopMode = false;
    loop = { a: null, b: null };
    applyLoop();
  }

  function playPause() {
    if (!api || !playerReady) return;
    if (!playing) claimAudio(audioId, () => api?.pause());
    api.playPause();
  }
  function toStart() {
    if (!api) return;
    api.stop();
    posMs = 0;
  }
  function changeSpeed(dir: 1 | -1) {
    speed = stepSpeed(speed, dir);
    applyPlayer();
  }
  function setSpeed(v: number) {
    speed = clampSpeed(v);
    applyPlayer();
  }

  function print() {
    api?.print(undefined, { display: { resources: { mainGlyphColor: '#000', secondaryGlyphColor: '#444', scoreInfoColor: '#000', staffLineColor: '#888', barSeparatorColor: '#444', barNumberColor: '#c2561c' } } });
  }

  const downloadHref = $derived(songFileUrl(song, { download: true, token, setlistToken }));
  const fileName = $derived(downloadName(song.title, song.artist, song.file?.name ?? '.gp'));

  function onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, [contenteditable]')) return;
    if (e.key === ' ' && playerReady) {
      e.preventDefault();
      playPause();
    }
  }

  let formatLabel = $derived(
    { gp3: 'Guitar Pro 3', gp4: 'Guitar Pro 4', gp5: 'Guitar Pro 5', gpx: 'Guitar Pro 6', gp: 'Guitar Pro 7+', musicxml: 'MusicXML', mxl: 'MusicXML', alphatex: 'alphaTex' }[
      song.file?.format ?? 'gp'
    ] ?? song.type,
  );
</script>

<svelte:window onkeydown={onKey} />

<div class="page song score-page">
  {@render above?.()}

  <div class="titlebar">
    <div class="titles">
      <h1>{song.title}</h1>
      {#if song.artist}
        {#if artistHref}<a class="artist" href={artistHref}>{song.artist}</a>{:else}<div class="artist">{song.artist}</div>{/if}
      {/if}
      {@render byline?.()}
    </div>
    {#if actions}<div class="actions">{@render actions()}</div>{/if}
  </div>

  <div class="meta">
    <span class="badge">{formatLabel}</span>
    {#if tempo}<span><Icon name="metronome" size={13} /> {tempo} bpm</span>{/if}
    {#if meta?.time_signature || song.time_signature}<span>{meta?.time_signature || song.time_signature}</span>{/if}
    {#if meta?.key || song.key}<span>Key <b>{meta?.key || song.key}</b></span>{/if}
    {#if capo}<span class="capo">Capo <b>{capo}</b></span>{/if}
    {#if barCount}<span class="muted">{barCount} bars</span>{/if}
    {#if meta?.tabber}<span class="muted">Tab by {meta.tabber}</span>{/if}
    {#if meta?.album}<span class="muted">{meta.album}</span>{/if}
  </div>

  <div class="toolbar" role="toolbar" aria-label="Score view">
    <div class="pick">
      <button class="tool track" onclick={openPicker} aria-expanded={picker} aria-haspopup="true" title="Tracks">
        <Icon name={currentTrack ? trackIcon(currentTrack) : 'music'} size={16} />
        <span class="tname">{trackLabel}</span>
        <Icon name="chevron-down" size={14} />
      </button>
    </div>

    <div class="seg" role="group" aria-label="Notation">
      <button class:on={layout.stave === 'tab'} onclick={() => setStave('tab')}>Tab</button>
      <button class:on={layout.stave === 'score'} onclick={() => setStave('score')}>Notes</button>
      <button class:on={layout.stave === 'both'} onclick={() => setStave('both')}>Both</button>
    </div>

    <div class="grp" role="group" aria-label="Zoom">
      <button class="tool icon" onclick={() => zoom(-1)} aria-label="Smaller"><Icon name="zoom-out" size={16} /></button>
      <span class="val">{Math.round(layout.zoom * 100)}%</span>
      <button class="tool icon" onclick={() => zoom(1)} aria-label="Bigger"><Icon name="zoom-in" size={16} /></button>
    </div>

    <div class="seg" role="group" aria-label="Layout">
      <button class:on={layout.flow === 'page'} onclick={() => setFlow('page')} title="Wrapped to the page"><Icon name="pages" size={15} /></button>
      <button class:on={layout.flow === 'horizontal'} onclick={() => setFlow('horizontal')} title="One long line"><Icon name="columns" size={15} /></button>
    </div>

    <div class="grp" role="group" aria-label="Transpose">
      <button class="tool icon" onclick={() => setTranspose(transpose - 1)} aria-label="Down a semitone"><Icon name="minus" size={14} /></button>
      <span class="val" class:hi={transpose !== 0} title="Transpose (sound and notes; tab frets stay)">{transpose > 0 ? '+' : ''}{transpose}</span>
      <button class="tool icon" onclick={() => setTranspose(transpose + 1)} aria-label="Up a semitone"><Icon name="plus" size={14} /></button>
    </div>

    <span class="spacer"></span>
    <button class="tool icon" onclick={print} disabled={status !== 'ready'} title="Print or PDF"><Icon name="printer" size={16} /></button>
    <a class="tool icon" href={downloadHref} download={fileName} title="Download the original file"><Icon name="download" size={16} /></a>
  </div>

  <!-- Outside the toolbar: its backdrop-filter would clip a fixed child. -->
  {#if picker}
    <div class="sheet" role="dialog" aria-label="Tracks" style={sheetAt}>
      <div class="sheet-head">
        <span>Tracks</span>
        <label class="multi"><input type="checkbox" checked={multi} onchange={(e) => setMulti(e.currentTarget.checked)} /> Several at once</label>
      </div>
      <ul>
        {#each tracks as t, i (i)}
          {@const on = selected.includes(i)}
          <li class:on>
            <button class="trk" onclick={() => choose(i)} aria-pressed={on}>
              <span class="ico"><Icon name={trackIcon(t)} size={18} /></span>
              <span class="tx">
                <span class="nm">{t.name}</span>
                {#if trackDetail(t)}<span class="dt">{trackDetail(t)}</span>{/if}
              </span>
              {#if on}<Icon name="check" size={16} />{/if}
            </button>
            <button class="ms" class:hot={muted.includes(i)} onclick={() => toggleMute(i)} aria-pressed={muted.includes(i)} title="Mute {t.name}">M</button>
            <button class="ms" class:hot={soloed.includes(i)} onclick={() => toggleSolo(i)} aria-pressed={soloed.includes(i)} title="Solo {t.name}">S</button>
          </li>
        {/each}
      </ul>
    </div>
    <button class="scrim" aria-label="Close" onclick={() => (picker = false)}></button>
  {/if}

  {#if loopMode || looping}
    <div class="loopbar">
      <Icon name="repeat" size={14} />
      <span>{loopMode ? loopLabel(loop) : loopLabel(loop)}</span>
      {#if loopMode}<span class="muted">· tap bars on the score</span>{/if}
      <span class="spacer"></span>
      {#if loopMode && looping}<button class="btn ghost sm" onclick={() => (loopMode = false)}>Done</button>{/if}
      <button class="btn ghost sm" onclick={clearLoop}>Clear</button>
    </div>
  {/if}

  <div class="score" class:busy={rendering && status !== 'error'} class:looping={loopMode}>
    {#if status === 'error'}
      <div class="fail">
        <p>Couldn't show this score: {error}</p>
        <a class="btn" href={downloadHref} download={fileName}><Icon name="download" size={14} /> Download the file</a>
      </div>
    {:else if status === 'loading'}
      <div class="skeleton" aria-label="Loading the score">
        {#each [0, 1, 2] as r (r)}<div class="sys"><span></span><span></span><span></span><span></span><span></span><span></span></div>{/each}
      </div>
    {/if}
    <div class="at" bind:this={el}></div>
  </div>

  {@render footer?.()}
</div>

<div class="gp-player" role="region" aria-label="Playback">
  <div class="progress" style="width: {endMs ? (100 * posMs) / endMs : 0}%"></div>
  <div class="inner">
    <button class="round" onclick={toStart} disabled={!playerReady} aria-label="Back to the start"><Icon name="skip-back" size={16} /></button>
    <button class="play" onclick={playPause} disabled={!playerReady} aria-label={playing ? 'Pause' : 'Play'}>
      {#if !playerReady && status !== 'error'}
        <span class="ring" style="--p: {soundPct}"></span>
      {:else}
        <Icon name={playing ? 'pause' : 'play'} size={20} filled />
      {/if}
    </button>
    <span class="time">{clock(posMs)}<span class="muted"> / {clock(endMs || (meta?.duration_sec ?? 0) * 1000)}</span></span>
    <span class="spacer"></span>
    <div class="grp speed" role="group" aria-label="Speed">
      <button class="tool icon" onclick={() => changeSpeed(-1)} disabled={speed <= 0.5} aria-label="Slower"><Icon name="minus" size={14} /></button>
      <button class="val" onclick={() => setSpeed(1)} title="Back to 100%">{speedLabel(speed)}</button>
      <button class="tool icon" onclick={() => changeSpeed(1)} disabled={speed >= 1.25} aria-label="Faster"><Icon name="plus" size={14} /></button>
    </div>
    <button class="chip" class:on={loopMode || looping} onclick={startLoop} title="Loop: tap the first and last bar"><Icon name="repeat" size={14} /><span>Loop</span></button>
    <button class="chip" class:on={countIn} onclick={() => ((countIn = !countIn), applyPlayer())} title="Count in before playing"><span class="n">1·2</span><span>Count-in</span></button>
    <button class="chip" class:on={metronome} onclick={() => ((metronome = !metronome), applyPlayer())} title="Metronome"><Icon name="metronome" size={14} /><span>Click</span></button>
  </div>
</div>

<style>
  .score-page {
    padding-bottom: 140px;
  }
  .titlebar {
    display: flex;
    gap: 16px;
    align-items: flex-start;
  }
  .titles {
    flex: 1;
    min-width: 0;
  }
  h1 {
    margin: 0 0 2px;
  }
  .artist {
    font-size: 17px;
    color: var(--muted);
  }
  a.artist {
    display: inline-block;
    text-decoration: none;
    transition: color 0.15s;
  }
  a.artist:hover {
    color: var(--accent);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 18px;
    margin: 12px 0 14px;
    font-size: 14px;
  }
  .meta span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .badge {
    padding: 2px 10px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 12.5px;
    font-weight: 600;
  }
  .capo b {
    color: var(--accent);
  }

  /* ---- Toolbar ---- */
  .toolbar {
    position: sticky;
    top: calc(52px + env(safe-area-inset-top));
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px;
    margin: 0 -8px 12px;
    border-radius: 14px;
    background: color-mix(in srgb, var(--surface) 88%, transparent);
    backdrop-filter: saturate(1.4) blur(12px);
    box-shadow: 0 1px 0 var(--line), 0 8px 24px rgb(0 0 0 / 0.08);
    overflow-x: auto;
    scrollbar-width: none;
  }
  .toolbar::-webkit-scrollbar {
    display: none;
  }
  .tool {
    all: unset;
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0 10px;
    border-radius: 9px;
    color: var(--text);
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s;
  }
  .tool:hover:not(:disabled) {
    background: var(--hover);
  }
  .tool:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .tool.icon {
    width: 34px;
    padding: 0;
    justify-content: center;
  }
  .tool.track {
    background: var(--surface-2);
    font-weight: 600;
    max-width: 230px;
  }
  .tname {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .seg,
  .grp {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: 10px;
    background: var(--surface-2);
    flex: none;
  }
  .seg button {
    all: unset;
    display: inline-flex;
    align-items: center;
    height: 30px;
    padding: 0 11px;
    border-radius: 8px;
    font-size: 13.5px;
    color: var(--muted);
    cursor: pointer;
    transition:
      background 0.15s,
      color 0.15s;
  }
  .seg button.on {
    background: var(--surface);
    color: var(--text);
    font-weight: 600;
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.12);
  }
  .grp .tool.icon {
    width: 30px;
    height: 30px;
  }
  .val {
    all: unset;
    min-width: 40px;
    text-align: center;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
    cursor: default;
  }
  button.val {
    cursor: pointer;
  }
  .val.hi {
    color: var(--accent);
    font-weight: 600;
  }
  .spacer {
    flex: 1;
  }

  /* ---- Track picker ---- */
  .pick {
    position: relative;
    flex: none;
  }
  .sheet {
    position: fixed;
    /* Above alphaTab's cursor and selection layers. */
    z-index: 1200;
    top: 120px;
    left: 12px;
    width: min(380px, calc(100vw - 24px));
    max-height: min(70vh, 520px);
    overflow: auto;
    padding: 8px;
    border-radius: 16px;
    background: var(--surface);
    box-shadow:
      0 0 0 1px var(--line),
      0 20px 50px rgb(0 0 0 / 0.3);
  }
  .scrim {
    all: unset;
    position: fixed;
    inset: 0;
    z-index: 1100;
  }
  .sheet-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 10px 10px;
    font-weight: 600;
  }
  .multi {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-weight: 400;
    font-size: 13px;
    color: var(--muted);
    cursor: pointer;
  }
  .multi input {
    accent-color: var(--accent);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: flex;
    align-items: center;
    gap: 4px;
    border-radius: 12px;
  }
  li.on {
    background: var(--accent-soft);
  }
  .trk {
    all: unset;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 9px 10px;
    border-radius: 12px;
    cursor: pointer;
  }
  .trk:hover {
    background: var(--hover);
  }
  li.on .trk:hover {
    background: transparent;
  }
  .ico {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 11px;
    background: var(--surface-2);
    color: var(--accent);
    flex: none;
  }
  li.on .ico {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .tx {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .nm {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dt {
    font-size: 12.5px;
    color: var(--muted);
  }
  .ms {
    all: unset;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 9px;
    font-size: 12px;
    font-weight: 700;
    color: var(--muted);
    cursor: pointer;
    flex: none;
  }
  .ms:hover {
    background: var(--hover);
  }
  .ms.hot {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .ms:last-child {
    margin-right: 6px;
  }

  /* ---- Loop ---- */
  .loopbar {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: -4px 0 12px;
    padding: 8px 12px;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 13.5px;
    font-weight: 600;
  }
  .loopbar .muted {
    font-weight: 400;
  }
  .btn.sm {
    height: 28px;
    padding: 0 10px;
    font-size: 13px;
  }

  /* ---- The score ---- */
  .score {
    position: relative;
    min-height: 320px;
    border-radius: 16px;
    background: var(--surface);
    padding: 14px 6px;
    overflow: hidden;
    transition: opacity 0.2s;
  }
  .score.busy .at {
    opacity: 0.55;
  }
  .score.looping :global(.at-surface) {
    cursor: cell;
  }
  .at {
    transition: opacity 0.2s;
  }
  .score :global(.at-cursor-bar) {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  .score :global(.at-cursor-beat) {
    background: var(--accent);
    width: 3px;
    border-radius: 2px;
  }
  .score :global(.at-selection div) {
    background: color-mix(in srgb, var(--accent) 22%, transparent);
  }
  .score :global(.at-highlight *) {
    fill: var(--accent);
    stroke: var(--accent);
  }
  .skeleton {
    position: absolute;
    inset: 18px 16px;
    display: flex;
    flex-direction: column;
    gap: 34px;
  }
  .sys {
    display: flex;
    flex-direction: column;
    gap: 9px;
  }
  .sys span {
    height: 2px;
    border-radius: 2px;
    background: var(--line);
    animation: pulse 1.4s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.4;
    }
  }
  .fail {
    padding: 30px 16px;
    text-align: center;
    color: var(--muted);
  }

  /* ---- Player ---- */
  .gp-player {
    position: fixed;
    left: 0;
    right: 0;
    bottom: var(--dock-h, 0px);
    z-index: 35;
    background: color-mix(in srgb, var(--surface) 92%, transparent);
    backdrop-filter: saturate(1.4) blur(14px);
    box-shadow:
      0 -1px 0 var(--line),
      0 -10px 30px rgb(0 0 0 / 0.14);
    padding-bottom: var(--dock-safe, env(safe-area-inset-bottom));
  }
  .progress {
    position: absolute;
    top: 0;
    left: 0;
    height: 2px;
    background: var(--accent);
    transition: width 0.2s linear;
  }
  .gp-player .inner {
    max-width: 980px;
    margin: 0 auto;
    padding: 10px 20px;
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .play {
    all: unset;
    display: grid;
    place-items: center;
    width: 46px;
    height: 46px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--accent-ink);
    cursor: pointer;
    flex: none;
    box-shadow: 0 6px 18px color-mix(in srgb, var(--accent) 35%, transparent);
    transition: transform 0.1s;
  }
  .play:active:not(:disabled) {
    transform: scale(0.95);
  }
  .play:disabled {
    background: var(--surface-2);
    box-shadow: none;
    cursor: default;
  }
  .ring {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: conic-gradient(var(--accent) calc(var(--p) * 1%), var(--line) 0);
    mask: radial-gradient(circle, transparent 7px, #000 8px);
  }
  .round {
    all: unset;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    color: var(--muted);
    cursor: pointer;
    flex: none;
  }
  .round:hover:not(:disabled) {
    background: var(--hover);
    color: var(--text);
  }
  .round:disabled {
    opacity: 0.4;
  }
  .time {
    font-size: 13.5px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .chip {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0 12px;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--muted);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    flex: none;
    transition:
      background 0.15s,
      color 0.15s;
  }
  .chip.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .chip .n {
    font-size: 11px;
    letter-spacing: -0.02em;
  }

  @media (max-width: 640px) {
    .titlebar {
      flex-direction: column;
      gap: 8px;
    }
    .toolbar {
      margin: 0 -14px 10px;
      border-radius: 0;
      padding: 8px 14px;
      top: calc(52px + env(safe-area-inset-top));
    }
    .score {
      margin: 0 -14px;
      border-radius: 0;
      padding: 10px 0;
    }
    .gp-player .inner {
      padding: 8px 12px;
      gap: 6px;
    }
    .chip span:not(.n) {
      display: none;
    }
    .chip {
      padding: 0 10px;
    }
    .chip .n {
      display: inline;
    }
    .time .muted {
      display: none;
    }
    .speed .val {
      min-width: 36px;
    }
    .sheet {
      left: 12px;
      top: auto;
      bottom: calc(var(--dock-h, 0px) + 80px);
    }
  }
</style>
