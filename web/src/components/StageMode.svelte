<script lang="ts">
  // Full-screen performance view. The song flows through CSS columns that are
  // exactly one screen wide per "page", so turning a page never cuts a line;
  // units that belong together (chord + lyric, tab staffs) never split.
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { diagramsReady, loadDiagrams, lookupChord } from '../lib/chorddb';
  import { pianoChord } from '../lib/piano';
  import { router } from '../lib/router.svelte';
  import { prefs } from '../lib/settings.svelte';
  import type { PreparedSong } from '../lib/songprep';
  import { loadStagePrefs, pedalAction, saveStagePrefs, stageSession, withParam, type StagePrefs } from '../lib/stage';
  import ChordDiagram from './ChordDiagram.svelte';
  import PianoDiagram from './PianoDiagram.svelte';
  import Icon from './Icon.svelte';
  import SongBody from './SongBody.svelte';
  import Avatars from './band/Avatars.svelte';
  import { auth } from '../lib/auth.svelte';
  import { atLeaderSong, band, isLeader, manualMove, mirroring, report as bandReport, resync, startSession } from '../lib/band/band.svelte';
  import { mapPage } from '../lib/band/logic';
  import { tapChord } from '../lib/audio/play';
  import { getVoicing } from '../lib/voicings.svelte';
  import type { StrumPattern } from '../lib/strum';
  import StrumPatterns from './StrumPatterns.svelte';
  import { openTool, tools } from '../lib/tools.svelte';
  import { metro } from '../lib/metronome/metronome.svelte';
  import { SIMPLIFY_LEVELS, type SimplifyLevel } from '../lib/simplify';
  import { VIEW_MODES, type ViewMode } from '../lib/views';
  import type { PracticePlayer } from '../lib/player/player.svelte';
  import { loopReady } from '../lib/player/practice';

  let {
    prep,
    patterns = [],
    timeSig = '',
    bpm = null,
    title,
    artist,
    meta,
    prevHref = null,
    nextHref = null,
    nextTitle = null,
    nextHint = null,
    position = null,
    startAtEnd = false,
    speed,
    pxPerSecond,
    tempoSeconds = null,
    paceLabel,
    paceTitle = 'Speed',
    onpace,
    onexit,
    view = 'full',
    simplify = 'off',
    onview,
    onsimplify,
    player = null,
  }: {
    prep: PreparedSong;
    /** Strumming patterns, shown under the title. */
    patterns?: StrumPattern[];
    timeSig?: string;
    bpm?: number | null;
    title: string;
    artist: string;
    meta: string;
    prevHref?: string | null;
    nextHref?: string | null;
    nextTitle?: string | null;
    /** On the last page: the next song with its key, capo move and retune ("Next: Creep · G · capo 0 → 3"). */
    nextHint?: string | null;
    /** "3 / 12" in a setlist. */
    position?: string | null;
    startAtEnd?: boolean;
    speed: number;
    /** Auto-scroll speed at the normal reading size, px/s. */
    pxPerSecond: (speed: number) => number;
    /** Seconds the whole song should take (song length or tempo, nudge included); null = manual speed. */
    tempoSeconds?: number | null;
    /** What the ± controls show: the speed, or the length / tempo. */
    paceLabel: string;
    paceTitle?: string;
    /** Faster (1) or slower (-1). */
    onpace: (dir: 1 | -1) => void;
    onexit: () => void;
    view?: ViewMode;
    simplify?: SimplifyLevel;
    /** The song's recording (practice player), for a minimal play / loop control. */
    player?: PracticePlayer | null;
    /** Quick toggles; left out where the view can't change. */
    onview?: (v: ViewMode) => void;
    onsimplify?: (v: SimplifyLevel) => void;
  } = $props();

  // One tap each: cycle the view, cycle simplification.
  const cycle = <T,>(list: { id: T }[], cur: T) => list[(list.findIndex((x) => x.id === cur) + 1) % list.length].id;
  let viewShort = $derived(VIEW_MODES.find((v) => v.id === view)!.short);

  const initialPrefs = loadStagePrefs();
  let sp = $state<StagePrefs>(initialPrefs);
  let viewport = $state<HTMLElement>();
  let flow = $state<HTMLElement>();
  let endMark = $state<HTMLElement>();

  let page = $state(0);
  let pages = $state(1);
  let fontPx = $state(initialPrefs.font);
  let cols = $state(1);
  let gap = $state(32);
  let pageW = $state(0);
  let fitFailed = $state(false);
  let ready = $state(false);
  let instrument = $derived(prep.instrument);
  let dbReady = $state(false);
  $effect(() => {
    const inst = instrument;
    dbReady = diagramsReady(inst);
    if (!dbReady) loadDiagrams(inst).then(() => instrument === inst && (dbReady = true));
  });

  let showDiagrams = $derived(prefs.diagrams && prep.chords.length > 0);

  // Widest tab staff, in characters: tabs shrink to their column, so narrow
  // columns can make them unreadable even when the lyrics are big.
  let tabChars = $derived(
    Math.max(
      0,
      ...prep.blocks.map((b) => (b.kind === 'tab' ? Math.max(...b.lines.map((l) => (l.kind === 'staff' ? l.text.length : 0))) : 0)),
    ),
  );

  // ---- Layout ----

  const MIN_FIT = 15; // smallest text "fit to screen" will use before paging instead
  const MAX_FIT = 72;

  function measurePages(): number {
    if (!flow || !endMark) return 1;
    const stride = pageW + gap;
    const left = endMark.getBoundingClientRect().left - flow.getBoundingClientRect().left;
    return Math.max(1, Math.floor((left + 1) / stride) + 1);
  }

  function apply(c: number, f: number) {
    if (!flow) return;
    cols = c;
    fontPx = f;
    flow.style.columnCount = String(c);
    // Set directly (not through Svelte state) so the measurement right after sees it.
    flow.style.fontSize = `${f}px`;
    flow.style.setProperty('--fs', `${f}px`);
  }

  async function relayout(keepPosition = true) {
    if (!viewport || !flow) return;
    await tick();
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    if (!vw || !vh) return;
    const before = pages > 1 ? page / (pages - 1) : 0;
    pageW = vw;
    gap = Math.max(28, Math.round(vw * 0.035));
    flow.style.width = `${vw}px`;
    flow.style.height = `${vh}px`;
    flow.style.columnGap = `${gap}px`;
    const landscape = vw > vh * 1.15;
    fitFailed = false;

    if (sp.layout === 'fit') {
      const options: number[] = sp.columns !== 'auto' ? [sp.columns] : landscape ? [1, 2, 3] : vw > 700 ? [1, 2] : [1];
      // Score a layout by its text size, capped by how small tabs would get.
      const score = (c: number, f: number) => {
        if (!tabChars) return f;
        const colW = (vw - (c - 1) * gap) / c;
        const tabPx = Math.min(0.85 * f, colW / (tabChars * 0.62));
        return Math.min(f, tabPx / 0.6);
      };
      let best = { c: 1, f: 0, s: 0 };
      for (const c of options) {
        let lo = MIN_FIT;
        let hi = MAX_FIT;
        apply(c, lo);
        if (measurePages() > 1) continue;
        while (hi - lo > 0.5) {
          const mid = (lo + hi) / 2;
          apply(c, mid);
          if (measurePages() === 1) lo = mid;
          else hi = mid;
        }
        const s = score(c, lo);
        if (s > best.s + 0.5) best = { c, f: lo, s };
      }
      if (best.f > 0) {
        apply(best.c, Math.floor(best.f * 10) / 10);
        pages = 1;
        page = 0;
        ready = true;
        return;
      }
      fitFailed = true;
    }

    // Paged: the chosen size, as many columns as comfortably fit across.
    const f = sp.font;
    const c = sp.columns !== 'auto' ? sp.columns : Math.max(1, Math.min(3, Math.floor(vw / (f * 20))));
    apply(c, f);
    pages = measurePages();
    page = startAtEnd && !ready ? pages - 1 : keepPosition ? Math.round(before * (pages - 1)) : 0;
    ready = true;
  }

  $effect(() => {
    // Re-run when anything that changes the layout changes.
    void [sp.layout, sp.columns, sp.font, prefs.wrap, prefs.diagrams, prefs.lefty, dbReady, prep];
    relayout();
  });

  let ro: ResizeObserver;
  onMount(() => {
    ro = new ResizeObserver(() => relayout());
    if (viewport) ro.observe(viewport);
    document.fonts?.ready.then(() => relayout());
  });

  function setPrefs(p: Partial<StagePrefs>) {
    sp = { ...sp, ...p };
    saveStagePrefs(sp);
  }

  // ---- Navigation ----

  let bump = $state<'start' | 'end' | null>(null);
  function flash(which: 'start' | 'end') {
    bump = which;
    setTimeout(() => (bump = null), 450);
  }

  function next() {
    manualMove();
    if (page < pages - 1) {
      page++;
      restartTimer();
    } else if (nextHref) {
      stageSession.navigating = true;
      router.go(withParam(nextHref, 'stage', '1'));
    } else {
      stopPlay();
      flash('end');
    }
  }

  function prev() {
    manualMove();
    if (page > 0) {
      page--;
      restartTimer();
    } else if (prevHref) {
      stageSession.navigating = true;
      router.go(withParam(prevHref, 'stage', 'end'));
    } else flash('start');
  }

  // ---- Controls visibility ----

  let controls = $state(true);
  let hideTimer: ReturnType<typeof setTimeout>;
  function showControls() {
    controls = true;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => (controls = false), 3000);
  }
  showControls();

  // ---- Auto-advance ("auto-scroll" for pages) ----

  let playing = $state(false);
  let progress = $state(0);
  let raf = 0;
  let last = 0;
  let elapsed = 0;

  function secondsPerPage() {
    // Song length or tempo: the song's time shared evenly between the pages.
    if (tempoSeconds) return Math.max(4, tempoSeconds / pages);
    // Manual: the same reading pace as auto-scroll at this speed, scaled to stage text.
    const pace = pxPerSecond(speed) * (fontPx / prefs.fontSize);
    return Math.max(4, (cols * (viewport?.clientHeight ?? 600)) / pace);
  }

  function frame(t: number) {
    if (!playing) return;
    if (last) elapsed += Math.min(250, t - last) / 1000;
    last = t;
    const total = secondsPerPage();
    progress = Math.min(1, elapsed / total);
    if (elapsed >= total) {
      if (page < pages - 1) {
        page++;
        elapsed = 0;
      } else {
        stopPlay();
        return;
      }
    }
    raf = requestAnimationFrame(frame);
  }

  function restartTimer() {
    elapsed = 0;
    progress = 0;
  }

  function startPlay() {
    if (page >= pages - 1 && pages > 1) page = 0;
    playing = true;
    last = 0;
    restartTimer();
    raf = requestAnimationFrame(frame);
  }

  function stopPlay() {
    playing = false;
    cancelAnimationFrame(raf);
    progress = 0;
  }

  function togglePlay() {
    playing ? stopPlay() : startPlay();
  }

  // ---- Input ----

  function onKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey || band.panel || tools.sheet) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      exit();
      return;
    }
    const action = pedalAction(e);
    if (action) {
      e.preventDefault();
      e.stopImmediatePropagation();
      // A pedal's Space/Enter must not also press whichever control was clicked last.
      if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.stage')) document.activeElement.blur();
      action === 'next' ? next() : prev();
      return;
    }
    if (e.key === 'p' || e.key === 'P') togglePlay();
    else if ((e.key === 'k' || e.key === 'K') && player?.track) player.toggle();
    else if ((e.key === 'l' || e.key === 'L') && player?.track) player.toggleLoop();
    else if ((e.key === '=' || e.key === '+') && sp.layout === 'paged') setPrefs({ font: Math.min(64, sp.font + 2) });
    else if (e.key === '-' && sp.layout === 'paged') setPrefs({ font: Math.max(14, sp.font - 2) });
  }

  let down: { x: number; y: number } | null = null;
  function onPointerDown(e: PointerEvent) {
    if ((e.target as Element).closest('.controls, .bandchip button')) return;
    down = { x: e.clientX, y: e.clientY };
  }
  function onPointerUp(e: PointerEvent) {
    if (!down || (e.target as Element).closest('.controls, .bandchip button')) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    down = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      dx < 0 ? next() : prev();
      return;
    }
    if (Math.abs(dx) > 12 || Math.abs(dy) > 12) return;
    // Tapping a diagram, or a chord in the middle of the screen, plays it
    // (the click that follows does). Chords near the edges still turn pages.
    const t = e.target as Element;
    if (t.closest('.diagrams figure, .sp button') || (t.closest('.ch') && middleOfScreen(e.clientX))) return;
    const w = innerWidth;
    if (e.clientX < w / 3) prev();
    else if (e.clientX > (2 * w) / 3) next();
    // The middle shows or hides the controls; auto-advance only starts from its button (or P),
    // so a stray tap mid-song never sets pages turning.
    else if (!controls) showControls();
    else {
      clearTimeout(hideTimer);
      controls = false;
    }
  }

  const middleOfScreen = (x: number) => x >= innerWidth / 3 && x <= (2 * innerWidth) / 3;
  let strumChord = $state<string | null>(null);
  function stageChord(name: string, el: HTMLElement, e?: MouseEvent) {
    if (!e || middleOfScreen(e.clientX)) {
      tapChord(el, name, instrument, prep.capo);
      strumChord = name;
    }
  }

  let wheelLock = 0;
  function onWheel(e: WheelEvent) {
    if (Math.abs(e.deltaY) < 20 || Date.now() < wheelLock) return;
    wheelLock = Date.now() + 450;
    e.deltaY > 0 ? next() : prev();
  }

  function onMouseMove(e: MouseEvent) {
    if (e.movementX || e.movementY) showControls();
  }

  // ---- Fullscreen & wake lock ----

  let wakeLock: WakeLockSentinel | null = null;
  async function lockScreen() {
    try {
      wakeLock = (await navigator.wakeLock?.request('screen')) ?? null;
    } catch {}
  }
  function onVisibility() {
    if (document.visibilityState === 'visible') lockScreen();
  }

  let wasFullscreen = false;
  function onFullscreenChange() {
    if (document.fullscreenElement) wasFullscreen = true;
    else if (wasFullscreen) {
      wasFullscreen = false;
      onexit();
    }
  }

  onMount(() => {
    stageSession.navigating = false;
    wasFullscreen = !!document.fullscreenElement;
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    }
    lockScreen();
    document.documentElement.classList.add('stage-open');
  });

  function exit() {
    stageSession.navigating = false;
    onexit();
  }

  onDestroy(() => {
    ro?.disconnect();
    stopPlay();
    clearTimeout(hideTimer);
    wakeLock?.release().catch(() => {});
    document.documentElement.classList.remove('stage-open');
    // Moving to the next song keeps the browser full screen.
    if (!stageSession.navigating && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  });

  // ---- Band mode ----
  // Leading: every page turn (pedal, tap, swipe, auto-advance) goes out.
  // Following: the leader's page, mapped onto this screen's page count.
  let leading = $derived(isLeader() && atLeaderSong());
  $effect(() => {
    const p = page;
    const n = pages;
    if (ready && leading) untrack(() => bandReport({ page: p, pages: n, stage: true }));
  });
  $effect(() => {
    const st = band.session?.state;
    const n = pages;
    if (!ready || !st || !mirroring()) return;
    const target = mapPage(st.page, st.pages, n);
    if (target !== untrack(() => page)) {
      page = target;
      restartTimer();
    }
  });
  onMount(() => {
    band.inStage = true;
    return () => {
      band.inStage = false;
      if (!stageSession.navigating && isLeader() && atLeaderSong()) bandReport({ stage: false });
    };
  });
  let bandBusy = $state(false);
  async function startBand() {
    if (!band.startable || !auth.user) return;
    bandBusy = true;
    try {
      await startSession(band.startable, auth.user.id);
      band.panel = true;
    } catch {}
    bandBusy = false;
  }

  const noop = () => {};
  const COLUMN_CHOICES = ['auto', 1, 2, 3] as const;
</script>

<svelte:window onkeydown={onKey} />
<svelte:document onvisibilitychange={onVisibility} onfullscreenchange={onFullscreenChange} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="stage"
  class:hide-cursor={!controls}
  onpointerdown={onPointerDown}
  onpointerup={onPointerUp}
  onwheel={onWheel}
  onmousemove={onMouseMove}
  role="application"
  aria-label="Stage mode"
>
  <div class="viewport" bind:this={viewport}>
    <div
      class="flow"
      class:ready
      bind:this={flow}
      style:transform="translateX({-page * (pageW + gap)}px)"
    >
      <header class="head">
        <span class="t">{title}</span>{#if artist}<span class="a">{` · ${artist}`}</span>{/if}
        {#if meta}<div class="m">{meta}</div>{/if}
      </header>
      {#if patterns.length}
        <StrumPatterns {patterns} {timeSig} {bpm} chords={prep.chords} chord={strumChord} {instrument} capo={prep.capo} id="stage" size="stage" />
      {/if}
      {#if showDiagrams && dbReady}
        <div class="diagrams">
          {#each prep.chords as c (c)}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
            <figure class:wide={instrument === 'piano'} class:uke={instrument === 'ukulele' || instrument === 'bass'} onclick={(e) => stageChord(c, e.currentTarget)}>
              <figcaption>{c}</figcaption>
              {#if instrument === 'piano'}
                {@const keys = pianoChord(c, getVoicing(instrument, c))}
                {#if keys}<PianoDiagram chord={keys} width={132} names={false} />{/if}
              {:else}
                {@const shapes = lookupChord(c, instrument)?.shapes ?? []}
                {@const shape = shapes[getVoicing(instrument, c) % Math.max(1, shapes.length)]}
                {#if shape}<ChordDiagram {shape} lefty={prefs.lefty} width={instrument === 'ukulele' || instrument === 'bass' ? 75 : 96} />{/if}
              {/if}
            </figure>
          {/each}
        </div>
      {/if}
      <SongBody
        blocks={prep.blocks}
        rename={prep.rename}
        wrap={prefs.wrap}
        fit
        onchordenter={noop}
        onchordleave={noop}
        onchordclick={stageChord}
      />
      <span class="end" bind:this={endMark}></span>
    </div>
  </div>

  {#if bump}<div class="bump {bump}"></div>{/if}

  {#if playing}
    <div class="progress" style:transform="scaleX({progress})"></div>
  {/if}

  <div class="status">
    {#if band.ctx && band.session}
      <span class="bandchip" class:wait={band.status !== 'live'} class:free={!band.following && !leading}>
        <span class="dot"></span>
        {#if band.status !== 'live'}
          Reconnecting…
        {:else if isLeader()}
          Leading
        {:else if band.following}
          Following {band.session.leader_name}
        {:else}
          <button onclick={resync}>Re-sync with {band.session.leader_name}</button>
        {/if}
      </span>
    {/if}
    {#if pages > 1}<span>{page + 1} / {pages}</span>{/if}
    {#if nextHint && page === pages - 1}<span class="next upcoming">{nextHint} →</span>
    {:else if nextTitle && page === pages - 1}<span class="next">Next: {nextTitle} →</span>{/if}
  </div>

  <div class="controls" class:visible={controls}>
    <div class="bar top">
      <button class="ctl" onclick={exit} aria-label="Exit stage mode" title="Exit (Esc)"><Icon name="x" size={20} /></button>
      <div class="where">
        <b>{title}</b>
        {#if position}<span>{position}</span>{/if}
      </div>
      {#if band.ctx && band.session}
        <button class="ctl band" onclick={() => (band.panel = true)} title="Band session: code, members, controls" aria-label="Band session">
          <span class="live" class:wait={band.status !== 'live'}></span>
          <Avatars members={band.session.members} size={24} max={4} />
        </button>
        {#if !isLeader() && !band.following}
          <button class="ctl wide resync" onclick={resync}>Re-sync</button>
        {/if}
      {:else if band.startable && auth.user}
        <button class="ctl wide" onclick={startBand} disabled={bandBusy} title="Start a band session: your page turns drive everyone's screens"
          ><Icon name="radio" size={16} /> Band</button
        >
      {/if}
      {#if player?.track}
        <div class="seg" role="group" aria-label="Recording">
          <button class="txt" class:on={player.playing} onclick={() => player.toggle()} aria-label={player.playing ? 'Pause the recording' : 'Play the recording'} title="Recording: play / pause (K)"
            ><Icon name="music" size={14} /><Icon name={player.playing || player.counting ? 'pause' : 'play'} size={13} /></button
          >
          {#if loopReady(player.loop)}
            <button class:on={player.loop.on} onclick={() => player.toggleLoop()} aria-label="Loop A–B" aria-pressed={player.loop.on} title="Loop A–B (L)"
              ><Icon name="repeat" size={14} /></button
            >
          {/if}
        </div>
      {/if}
      <div class="seg">
        <button onclick={() => openTool('tuner')} aria-label="Tuner" title="Tuner"><Icon name="fork" size={15} /></button>
        <button class:on={metro.running} class="metro" onclick={() => openTool('metronome')} aria-label="Metronome" title="Metronome"
          ><Icon name="metronome" size={15} /></button
        >
      </div>
      {#if onview || onsimplify}
        <div class="seg">
          {#if onview}
            <button class="txt" onclick={() => onview(cycle(VIEW_MODES, view))} title="View: tap to switch (full, chords + lyrics, chords only, lyrics)"
              ><Icon name="view" size={14} /> {viewShort}</button
            >
          {/if}
          {#if onsimplify}
            <button
              class="txt"
              class:on={simplify !== 'off'}
              onclick={() => onsimplify(cycle(SIMPLIFY_LEVELS, simplify))}
              title="Simplify chords: tap to switch (off, easy, easiest)">{simplify === 'off' ? 'Simplify' : simplify === 'easy' ? 'Easy' : 'Easiest'}</button
            >
          {/if}
        </div>
      {/if}
      <div class="seg" role="radiogroup" aria-label="Layout">
        <button role="radio" aria-checked={sp.layout === 'fit'} class:on={sp.layout === 'fit'} onclick={() => setPrefs({ layout: 'fit' })}>Fit</button>
        <button role="radio" aria-checked={sp.layout === 'paged'} class:on={sp.layout === 'paged'} onclick={() => setPrefs({ layout: 'paged' })}>Pages</button>
      </div>
      <div class="seg" role="radiogroup" aria-label="Columns">
        {#each COLUMN_CHOICES as c}
          <button role="radio" aria-checked={sp.columns === c} class:on={sp.columns === c} onclick={() => setPrefs({ columns: c })}
            >{c === 'auto' ? 'Auto' : c}</button
          >
        {/each}
      </div>
      {#if sp.layout === 'paged'}
        <div class="seg">
          <button onclick={() => setPrefs({ font: Math.max(14, sp.font - 2) })} aria-label="Smaller text">A−</button>
          <button onclick={() => setPrefs({ font: Math.min(64, sp.font + 2) })} aria-label="Larger text">A+</button>
        </div>
      {/if}
      <div class="seg">
        <button class="play" class:on={playing} onclick={togglePlay} aria-label={playing ? 'Pause' : 'Auto-advance pages'} title="Auto-advance (P)">
          <Icon name={playing ? 'pause' : 'play'} size={14} />
        </button>
        <button onclick={() => onpace(-1)} aria-label="Slower"><Icon name="minus" size={14} /></button>
        <span class="speed" title={paceTitle}>{paceLabel}</span>
        <button onclick={() => onpace(1)} aria-label="Faster"><Icon name="plus" size={14} /></button>
      </div>
    </div>
    {#if fitFailed}
      <div class="note">Too long to fit on one screen at a readable size, so it's split into pages.</div>
    {/if}
    <div class="bar bottom">
      <button class="ctl wide" onclick={prev} disabled={page === 0 && !prevHref}>← {page === 0 && prevHref ? 'Previous song' : 'Back'}</button>
      <span class="hint">Tap left/right edges, swipe, or use a page-turner pedal</span>
      <button class="ctl wide" onclick={next} disabled={page === pages - 1 && !nextHref}>{page === pages - 1 && nextHref ? 'Next song' : 'Next'} →</button>
    </div>
  </div>
</div>

<style>
  .stage {
    --s-bg: #000;
    --s-text: #fff;
    --s-muted: #9aa0a8;
    --s-chord: #ffc65c;
    --s-section: #8cc4ff;
    --s-panel: rgb(24 26 30 / 0.92);
    position: fixed;
    inset: 0;
    z-index: 200;
    background: var(--s-bg);
    color: var(--s-text);
    overflow: hidden;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
  }
  :global(:root[data-theme='light']) .stage {
    --s-bg: #fff;
    --s-text: #000;
    --s-muted: #555;
    --s-chord: #a65400;
    --s-section: #1d5b9c;
    --s-panel: rgb(245 244 240 / 0.95);
  }
  .stage.hide-cursor {
    cursor: none;
  }
  .viewport {
    position: absolute;
    inset: max(2.5vh, env(safe-area-inset-top)) max(3vw, env(safe-area-inset-right)) max(4.5vh, env(safe-area-inset-bottom))
      max(3vw, env(safe-area-inset-left));
  }
  .flow {
    column-fill: auto;
    opacity: 0;
    transition: transform 0.22s ease-out;
    /* High-contrast colours regardless of theme. */
    --text: var(--s-text);
    --muted: var(--s-muted);
    --chord: var(--s-chord);
    --section: var(--s-section);
    --line-strong: var(--s-muted);
    --accent: var(--s-chord);
    --accent-ink: var(--s-bg);
  }
  .flow.ready {
    opacity: 1;
  }
  .head {
    font-size: 0.7em;
    color: var(--s-muted);
    margin-bottom: 0.6em;
    break-inside: avoid;
    break-after: avoid;
  }
  .head .t {
    color: var(--s-text);
    font-weight: 700;
    font-size: 1.25em;
  }
  .head .m {
    margin-top: 0.15em;
  }
  .diagrams {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4em 0.9em;
    margin-bottom: 0.6em;
    break-inside: avoid;
  }
  .diagrams figure {
    margin: 0;
    text-align: center;
    break-inside: avoid;
    border-radius: 0.3em;
    cursor: pointer;
  }
  /* Diagrams scale with the text, so fitting measures them correctly. */
  .diagrams :global(svg) {
    width: 3.3em;
    height: auto;
  }
  .diagrams .uke :global(svg) {
    width: 2.6em;
  }
  .diagrams .wide :global(svg) {
    width: 4.6em;
  }
  .diagrams figcaption {
    font-weight: 700;
    font-size: 0.75em;
    color: var(--s-chord);
  }
  .end {
    display: block;
    height: 1px;
  }

  .progress {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 3px;
    background: var(--s-chord);
    transform-origin: left;
    opacity: 0.7;
  }
  .status {
    position: absolute;
    left: max(3vw, env(safe-area-inset-left));
    right: max(3vw, env(safe-area-inset-right));
    bottom: max(1vh, env(safe-area-inset-bottom));
    display: flex;
    justify-content: space-between;
    font: 500 13px var(--font-ui);
    color: var(--s-muted);
    pointer-events: none;
  }
  .status {
    gap: 14px;
  }
  .status .next {
    margin-left: auto;
    color: var(--s-text);
    font-weight: 600;
  }
  .status .next.upcoming {
    max-width: 70%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 2px 10px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    color: var(--s-text);
  }
  .bandchip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--s-muted);
  }
  .bandchip .dot,
  .ctl.band .live {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--s-chord);
    flex: none;
  }
  .bandchip.wait .dot,
  .ctl.band .live.wait {
    background: var(--s-muted);
  }
  .bandchip.free .dot {
    background: var(--s-muted);
  }
  .bandchip button {
    all: unset;
    pointer-events: auto;
    cursor: pointer;
    color: var(--s-chord);
    font-weight: 600;
  }
  .ctl.band {
    display: flex;
    gap: 8px;
    padding: 0 10px;
    --avatar-gap: var(--s-panel);
  }
  .ctl.resync {
    background: var(--s-chord);
    color: var(--s-bg);
  }
  .ctl.resync:hover {
    background: var(--s-chord);
    filter: brightness(1.08);
  }
  .bump {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 6px;
    background: var(--s-chord);
    opacity: 0.6;
    animation: bump 0.45s ease-out forwards;
  }
  .bump.end {
    right: 0;
  }
  .bump.start {
    left: 0;
  }
  @keyframes bump {
    to {
      opacity: 0;
    }
  }

  .controls {
    position: absolute;
    inset: 0;
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.2s;
    font-family: var(--font-ui);
  }
  .controls.visible {
    opacity: 1;
  }
  .controls.visible .bar,
  .controls.visible .note {
    pointer-events: auto;
  }
  .bar {
    position: absolute;
    left: 12px;
    right: 12px;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 14px;
    background: var(--s-panel);
    backdrop-filter: blur(12px);
    box-shadow: 0 8px 30px rgb(0 0 0 / 0.35);
    color: var(--s-text);
    flex-wrap: wrap;
  }
  .bar.top {
    top: max(12px, env(safe-area-inset-top));
  }
  .bar.bottom {
    bottom: max(12px, env(safe-area-inset-bottom));
    justify-content: space-between;
  }
  .note {
    position: absolute;
    left: 50%;
    top: 84px;
    transform: translateX(-50%);
    padding: 6px 12px;
    border-radius: 999px;
    background: var(--s-panel);
    font-size: 13px;
    color: var(--s-muted);
    white-space: nowrap;
  }
  .where {
    flex: 1;
    min-width: 120px;
    display: flex;
    gap: 10px;
    align-items: baseline;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 14px;
  }
  .where span {
    color: var(--s-muted);
    font-size: 13px;
  }
  .ctl {
    all: unset;
    display: grid;
    place-items: center;
    min-width: 38px;
    height: 38px;
    border-radius: 10px;
    cursor: pointer;
    color: var(--s-text);
  }
  .ctl:hover {
    background: rgb(127 127 127 / 0.2);
  }
  .ctl.wide {
    padding: 0 14px;
    font-size: 14px;
    font-weight: 600;
  }
  .ctl:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .hint {
    font-size: 12.5px;
    color: var(--s-muted);
    text-align: center;
  }
  .seg {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    gap: 2px;
    border-radius: 10px;
    background: rgb(127 127 127 / 0.18);
  }
  .seg button {
    all: unset;
    display: grid;
    place-items: center;
    min-width: 30px;
    height: 30px;
    padding: 0 9px;
    box-sizing: border-box;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 600;
    color: var(--s-muted);
    cursor: pointer;
  }
  .seg button:hover {
    color: var(--s-text);
  }
  .seg button.on {
    background: var(--s-bg);
    color: var(--s-text);
  }
  .seg button.txt {
    display: inline-flex;
    gap: 5px;
    white-space: nowrap;
  }
  .seg button.txt.on {
    background: transparent;
    color: var(--s-chord);
  }
  .seg .metro.on {
    color: var(--s-chord);
    background: transparent;
  }
  .seg .play.on {
    background: var(--s-chord);
    color: var(--s-bg);
  }
  .speed {
    min-width: 20px;
    text-align: center;
    font: 600 13px var(--font-ui);
    font-variant-numeric: tabular-nums;
  }
  @media (max-width: 700px) {
    .hint {
      display: none;
    }
    /* The top bar wraps on a phone: the note goes above the bottom bar instead. */
    .note {
      top: auto;
      bottom: calc(max(12px, env(safe-area-inset-bottom)) + 70px);
      width: max-content;
      max-width: calc(100vw - 32px);
      white-space: normal;
      text-align: center;
      border-radius: 14px;
    }
    .where {
      flex-basis: 100%;
      order: -1;
    }
  }
</style>
