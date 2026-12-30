<script lang="ts" module>
  /** The parts of a song the reader needs; both Song and PublicSong fit. */
  export interface ReadableSong {
    title: string;
    artist: string;
    type: string;
    key: string;
    capo: number;
    tuning: string;
    tuning_name: string;
    difficulty: string;
    content?: string;
    format: string;
    source_url: string;
    bpm?: number | null;
    time_signature?: string;
    duration_sec?: number | null;
    bpm_source?: BpmSource;
    /** Strumming patterns to show (from the server; any shape is tidied). */
    patterns?: StrumPattern[] | null;
  }

  export interface ReaderSettings {
    transpose?: number;
    capo?: number;
    speed?: number;
    instrument?: Instrument;
    scrollMode?: ScrollModePref;
    nudge?: number;
    barsPerLine?: number | null;
    /** '' = the person's default (prefs). */
    simplify?: SimplifyLevel | '';
    view?: ViewMode | '';
  }

  export interface TempoChange {
    bpm: number | null;
    bpm_source: 'tap' | 'manual' | '';
  }
</script>

<script lang="ts">
  // The song-reading experience: toolbar, chord diagrams, the song itself,
  // auto-scroll and keyboard shortcuts. Used by the library's song page and
  // by public share links. Persisting settings is the caller's job (onchange).
  import { onDestroy, untrack, type Snippet } from 'svelte';
  import type { BpmSource, ScrollModePref } from '../lib/api';
  import type { StrumPattern } from '../lib/strum';
  import { isSimplifyLevel, SIMPLIFY_LEVELS, type SimplifyLevel } from '../lib/simplify';
  import { isViewMode, VIEW_MODES, type ViewMode } from '../lib/views';
  import {
    BARS_PER_LINE_CHOICES,
    countLines,
    DEFAULT_BARS_PER_LINE,
    effectiveMode,
    fmtBpm,
    fmtDuration,
    MODE_LABELS,
    NUDGE_MAX,
    NUDGE_MIN,
    NUDGE_STEP,
    playSeconds,
    pxPerSecond,
    scrollTargetFor,
    SOURCE_LABELS,
    validBpm,
  } from '../lib/tempo';
  import TempoPad from './TempoPad.svelte';
  import StrumPatterns from './StrumPatterns.svelte';
  import { normalizePatterns } from '../lib/strum';
  import { diagramsReady, INSTRUMENTS, isInstrument, loadDiagrams, type Instrument } from '../lib/chorddb';
  import { rankCapos } from '../lib/capo';
  import { isStandardTuning } from '../lib/music';
  import { router } from '../lib/router.svelte';
  import { prefs, savePrefs } from '../lib/settings.svelte';
  import { parseTab } from '../lib/tabparse';
  import { prepareSong } from '../lib/songprep';
  import { pdfFilename, type ExportOptions } from '../lib/exportopts';
  import { printWith } from '../lib/print';
  import { withParam } from '../lib/stage';
  import { atLeaderSong, band, isLeader, mirroring, report as bandReport, setFollowKey } from '../lib/band/band.svelte';
  import { scrollFraction, scrollTarget } from '../lib/band/logic';
  import ExportDialog from './ExportDialog.svelte';
  import StageMode from './StageMode.svelte';
  import ChordCard from './ChordCard.svelte';
  import ChordPopover from './ChordPopover.svelte';
  import { tapChord } from '../lib/audio/play';
  import InstrumentSwitch from './InstrumentSwitch.svelte';
  import Icon from './Icon.svelte';
  import SongBody, { type TabPlayContext } from './SongBody.svelte';
  import { partOf } from '../lib/parts';
  import type { TabInstrument } from '../lib/tabplay';
  import Stepper from './Stepper.svelte';
  import { openTool, setSongTools, tools, closeTool } from '../lib/tools.svelte';
  import { metro, stopIfSong } from '../lib/metronome/metronome.svelte';
  import { songTuning } from '../lib/tuner/tunings';
  import { PracticePlayer as Player } from '../lib/player/player.svelte';
  import {
    lyricIndexAt,
    marksFromLyrics,
    matchLyrics,
    resolveMarks,
    rowAt,
    sectionSpan,
    sectionsOf,
    sheetRows,
    yForRow,
  } from '../lib/player/practice';
  import { canReachServer } from '../lib/offline/data.svelte';
  import PracticePlayer from './player/PracticePlayer.svelte';
  import TrackPicker from './player/TrackPicker.svelte';
  import VideoPicker from './player/VideoPicker.svelte';
  import { chrome, revealChrome, setDock, useAutoHide } from '../lib/chrome.svelte';
  import {
    anchorScroll,
    chooseColumns,
    FIT_MIN,
    fitFontSize,
    isSideways,
    moreSections,
    pickAnchor,
    swipeDistance,
    swipeIntent,
    type ColumnsPref,
    type ReaderControl,
  } from '../lib/phone';

  let {
    song,
    initial = {},
    onchange,
    above,
    byline,
    actions,
    footer,
    prevHref = null,
    nextHref = null,
    nextTitle = null,
    nextHint = null,
    prevTitle = null,
    position = null,
    notes = '',
    artistHref = null,
    canEditTempo = false,
    ontempo,
    songId = null,
    focusLine = null,
  }: {
    song: ReadableSong;
    /** Starting transpose / capo / speed. Read once: remount to reset. */
    initial?: ReaderSettings;
    onchange?: (s: ReaderSettings) => void;
    above?: Snippet;
    byline?: Snippet;
    actions?: Snippet;
    footer?: Snippet;
    prevHref?: string | null;
    nextHref?: string | null;
    /** Title of the next song in a setlist (shown in stage mode, and while swiping to it). */
    nextTitle?: string | null;
    /** Stage mode's last page: the next song's key and capo change. */
    nextHint?: string | null;
    /** Title of the previous song in a setlist (shown while swiping back to it). */
    prevTitle?: string | null;
    /** "3 / 12" in a setlist. */
    position?: string | null;
    /** The viewer's private notes, for printing / PDF. */
    notes?: string;
    /** Where the artist name links to (their artist page), if anywhere. */
    artistHref?: string | null;
    /** The viewer may change the song's tempo (tap / set by hand). */
    canEditTempo?: boolean;
    /** Save a tempo change (debounced here). */
    ontempo?: (t: TempoChange) => void;
    /** The song's id: the practice player looks for its recording (signed-in pages only; never on public links). */
    songId?: number | null;
    /** A source line to bring into view and flash once (a search's lyric or chord match). */
    focusLine?: number | null;
  } = $props();

  let ownTranspose = $state(untrack(() => initial.transpose ?? 0));
  // In a band session, following the leader's key (each person's capo still
  // picks their shapes, so it sounds the same).
  let leaderKey = $derived(mirroring() && band.followKey ? (band.session?.state.transpose ?? null) : null);
  let transpose = $derived(leaderKey ?? ownTranspose);
  let userCapo = $state(untrack(() => initial.capo ?? song.capo));
  let speed = $state(untrack(() => initial.speed || 4));
  // Bass tabs open in bass mode and ukulele chords on ukulele, unless this person picked otherwise for the song.
  const partDefault = (): Instrument | null => {
    const p = partOf(song.type);
    return p === 'bass' ? 'bass' : p === 'ukulele' ? 'ukulele' : null;
  };
  let instrument = $state<Instrument>(
    untrack(() => (isInstrument(initial.instrument) ? initial.instrument : (partDefault() ?? prefs.instrument))),
  );
  let instrumentName = $derived(INSTRUMENTS.find((i) => i.id === instrument)!.label.toLowerCase());
  let guitar = $derived(instrument === 'guitar');

  // Each instrument's chord library loads the first time it's needed.
  let dbReady = $state(untrack(() => diagramsReady(instrument)));
  $effect(() => {
    const inst = instrument;
    dbReady = diagramsReady(inst);
    if (!dbReady) loadDiagrams(inst).then(() => instrument === inst && (dbReady = true));
  });

  let blocks = $derived(parseTab(song.content ?? '', song.format));

  // ---- View mode and chord simplification ----
  // Per song ('' = this person's default from settings).
  let simplifyPref = $state<SimplifyLevel | ''>(untrack(() => (isSimplifyLevel(initial.simplify) ? initial.simplify : '')));
  let viewPref = $state<ViewMode | ''>(untrack(() => (isViewMode(initial.view) ? initial.view : '')));
  let simplify = $derived<SimplifyLevel>(simplifyPref || prefs.simplify);
  let view = $derived<ViewMode>(viewPref || prefs.view);
  let viewLabel = $derived(VIEW_MODES.find((v) => v.id === view)!.label);
  let showsChords = $derived(view !== 'lyrics');
  /** Phone toolbar labels. */
  const VIEW_SHORT: Record<ViewMode, string> = { full: 'View', chords: 'Chords', chart: 'Chart', lyrics: 'Lyrics' };
  function setSimplify(v: SimplifyLevel) {
    simplifyPref = v;
    closeChord();
    strumChord = null; // its name may have changed
    report({ simplify: v });
  }
  function setView(v: ViewMode) {
    viewPref = v;
    closeChord();
    report({ view: v });
  }
  let isDefault = $derived(simplify === prefs.simplify && view === prefs.view);
  function makeDefault() {
    prefs.simplify = simplify;
    prefs.view = view;
    savePrefs();
  }

  // Ukulele and piano get the sounding chords: transposed, but no capo.
  let prep = $derived(prepareSong(song, transpose, userCapo, prefs.accidentals, blocks, instrument, { simplify, view }));
  /** Easiest on guitar: the capo is picked for the shapes, not the one set. */
  let autoCapo = $derived(prep.autoCapo);
  let simplifyNote = $derived(
    simplify === 'off' || !showsChords ? '' : autoCapo ? `${prep.capo ? `Capo ${prep.capo}` : 'No capo'} · shapes simplified` : 'Chords simplified',
  );
  let rename = $derived(prep.rename);
  let shownChords = $derived(prep.chords);
  let strumPatterns = $derived(normalizePatterns(song.patterns));
  /** The chord last tapped in the song: the pattern player strums it. */
  let strumChord = $state<string | null>(null);
  let shapesKey = $derived(prep.shapesKey);
  let soundingKey = $derived(prep.soundingKey);

  // ---- Stage mode (opened with ?stage=1, or ?stage=end to start on the last page) ----
  const stageParam = router.query.get('stage');
  let stage = $state(stageParam !== null);
  const stageAtEnd = stageParam === 'end';
  function openStage() {
    stopScroll();
    closeChord();
    stage = true;
  }
  function closeStage() {
    stage = false;
    if (router.query.has('stage')) {
      history.replaceState(history.state, '', withParam(location.pathname + location.search, 'stage', null));
      router.sync();
    }
  }
  let stageMeta = $derived(
    [
      shapesKey ? `Key ${shapesKey}` : '',
      prep.capo ? `Capo ${prep.capo}` : '',
      simplify !== 'off' && showsChords ? (autoCapo ? 'shapes simplified' : 'chords simplified') : '',
      !isStandardTuning(song.tuning) ? `Tuning ${song.tuning}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
  );

  // ---- Print / PDF ----
  let exporting = $state(false);
  async function makePdf(o: ExportOptions) {
    const { buildPdf } = await import('../lib/pdf');
    const doc = await buildPdf([{ song, transpose, capo: userCapo, instrument, notes, simplify, view }], o, {
      accidentals: prefs.accidentals,
      lefty: prefs.lefty,
      wrap: prefs.wrap,
    });
    doc.save(pdfFilename(song.title, song.artist));
  }

  // Settings changes are reported debounced, merged.
  let pending: ReaderSettings = {};
  let saveTimer: ReturnType<typeof setTimeout>;
  function report(patch: ReaderSettings) {
    pending = { ...pending, ...patch };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      onchange?.(pending);
      pending = {};
    }, 500);
  }
  onDestroy(() => {
    if (Object.keys(pending).length) {
      clearTimeout(saveTimer);
      onchange?.(pending);
    }
  });

  function setTranspose(v: number) {
    if (leaderKey !== null) setFollowKey(false); // going your own way
    ownTranspose = v > 11 ? v - 12 : v < -11 ? v + 12 : v; // a full octave up/down is the same shapes
    report({ transpose: ownTranspose });
  }

  function setCapo(v: number) {
    userCapo = Math.max(0, Math.min(12, v));
    report({ capo: userCapo });
  }

  function setInstrument(v: Instrument) {
    if (v === instrument) return;
    instrument = v;
    closeChord();
    capoOpen = false;
    report({ instrument: v });
  }

  // ---- Capo suggestions (guitar, standard tuning) ----
  // Same sounding key, easier shapes: only the capo moves.
  let capoRanking = $derived(
    guitar && !autoCapo && isStandardTuning(song.tuning) && shownChords.length
      ? rankCapos((c) => prepareSong(song, transpose, c, prefs.accidentals, blocks, 'guitar', { simplify }).chords)
      : [],
  );
  let capoIdeas = $derived(capoRanking.slice(0, 3));
  let currentIdea = $derived(capoRanking.find((o) => o.capo === userCapo));
  // Worth pointing out when the best option is clearly easier than what's set.
  let betterCapo = $derived(!!capoIdeas[0] && capoIdeas[0].capo !== userCapo && (!currentIdea || currentIdea.cost - capoIdeas[0].cost >= 1));
  let capoOpen = $state(false);
  let capoWrap = $state<HTMLElement>();
  function applyCapo(c: number) {
    setCapo(c);
    capoOpen = false;
  }
  const difficultyNote = (o: { open: number; barres: number; shapes: string[] }) =>
    o.barres === 0 && o.open === o.shapes.length
      ? 'all open'
      : o.barres === 0
        ? 'no barres'
        : `${o.barres} barre${o.barres > 1 ? 's' : ''}`;

  /** A−/A+: from the size on screen; picking a size turns Fit width off. */
  function font(step: number) {
    prefs.fontSize = Math.max(11, Math.min(32, Math.round(fontPx) + step));
    prefs.fit = false;
    savePrefs();
  }

  function toggle(key: 'wrap' | 'diagrams' | 'lefty' | 'sound' | 'fit') {
    prefs[key] = !prefs[key];
    savePrefs();
  }
  function setColumns(v: ColumnsPref) {
    prefs.columns = v;
    savePrefs();
  }
  function setTabs(v: 'scroll' | 'shrink') {
    prefs.tabs = v;
    savePrefs();
  }
  function setAccidentals(v: 'auto' | 'sharp' | 'flat') {
    prefs.accidentals = v;
    savePrefs();
  }

  function cycleAccidentals() {
    prefs.accidentals = prefs.accidentals === 'auto' ? 'sharp' : prefs.accidentals === 'sharp' ? 'flat' : 'auto';
    savePrefs();
  }

  // ---- Tempo ----
  // Changes show at once and are saved a moment later (taps come quickly).
  let tempoOverride = $state<{ bpm: number | null; source: BpmSource } | null>(null);
  let bpm = $derived(tempoOverride ? tempoOverride.bpm : (song.bpm ?? null));
  let bpmSource = $derived<BpmSource>(tempoOverride ? tempoOverride.source : (song.bpm_source ?? ''));
  let tempoInfo = $derived({ bpm: validBpm(bpm) ? bpm : null, time_signature: song.time_signature ?? '', duration_sec: song.duration_sec ?? null });
  let tempoTimer: ReturnType<typeof setTimeout> | undefined;
  let tempoPending: TempoChange | null = null;
  function setTempo(v: number | null, source: 'tap' | 'manual' | '') {
    tempoOverride = { bpm: v, source: v === null ? '' : source };
    tempoPending = { bpm: v, bpm_source: v === null ? '' : source };
    clearTimeout(tempoTimer);
    tempoTimer = setTimeout(flushTempo, 700);
  }
  function flushTempo() {
    clearTimeout(tempoTimer);
    if (tempoPending) ontempo?.(tempoPending);
    tempoPending = null;
  }
  onDestroy(flushTempo);

  // ---- Tab playback ----
  // Staffs that don't say which instrument they're for follow the song's part, then the reader's.
  const tabKey = `tab-${Math.random().toString(36).slice(2)}`;
  let tabInstrument = $derived.by((): TabInstrument => {
    const p = partOf(song.type);
    if (p === 'bass' || p === 'ukulele') return p;
    return instrument === 'bass' || instrument === 'ukulele' ? instrument : 'guitar';
  });
  let tabplay = $derived<TabPlayContext>({
    key: tabKey,
    tuning: { instrument: tabInstrument, tuning: song.tuning, capo: song.capo },
    bpm: tempoInfo.bpm,
  });

  // ---- Practice player (the song's recording on the music server) ----
  // Signed-in song pages only; nothing is fetched but the match until play.
  let player = $state<Player | null>(null);
  $effect(() => {
    const id = songId;
    if (!id || id < 0) return;
    const p = untrack(() => new Player(id, { bpm: () => tempoInfo.bpm, timeSig: () => tempoInfo.time_signature }));
    player = p;
    p.load();
    return () => {
      p.destroy();
      if (player === p) player = null;
    };
  });
  /** Shown while online (audio isn't kept offline), or while it's still playing. A YouTube video stays, saying it needs a connection. */
  let showPlayer = $derived(!!player?.track && (canReachServer() || player.playing || player.isYouTube));
  let picking = $state(false);
  let videoPicking = $state(false);
  /** Nothing to play yet, but a YouTube video could be found ("Play along"). */
  let canPlayAlong = $derived(!!player && !player.loading && !!player.video && !player.track && canReachServer());
  /** "Play along": look for a video (the server searches when it has a key), else choose one. */
  async function playAlong() {
    const p = player;
    if (!p) return;
    if (p.video?.search && p.video.status === 'unsearched') await p.findVideo();
    if (player !== p) return;
    if (p.track) {
      p.expanded = true;
      p.savePrefs();
    } else videoPicking = true;
  }
  let playerH = $state(0);
  function setPlayerH(px: number) {
    playerH = showPlayer ? px : 0;
  }
  $effect(() => {
    const h = showPlayer ? playerH : 0;
    document.documentElement.style.setProperty('--player-h', `${h}px`);
  });
  onDestroy(() => document.documentElement.style.removeProperty('--player-h'));

  let rows = $derived(sheetRows(prep.blocks));
  let sectionList = $derived(sectionsOf(rows).map((r) => ({ line: r.line, label: r.label })));
  let lyricLines = $derived(player?.lyrics?.lines ?? []);
  let lyricRows = $derived(lyricLines.length ? matchLyrics(lyricLines, rows) : []);
  /** Section starts from synced lyrics, used until someone maps them by hand. */
  let suggestedMarks = $derived(player && lyricLines.length && !player.marks.length ? marksFromLyrics(lyricLines, rows, lyricRows) : []);
  let usingSuggested = $derived(!!player && !player.mapping && !player.marks.length && suggestedMarks.length > 0);
  let activeMarks = $derived(!player?.track ? [] : player.mapping ? player.draft : player.marks.length ? player.marks : suggestedMarks);
  let resolvedMarks = $derived(resolveMarks(rows, activeMarks));
  let sectionTimes = $derived(showPlayer && player?.track ? new Map(resolvedMarks.map((m) => [m.line, m.t])) : null);
  /** The recording is under way: the sheet can follow it. */
  let recordingLive = $derived(showPlayer && !!player && (player.playing || player.counting > 0 || player.time > 0));

  // The line being sung, highlighted in the sheet.
  let lyricIdx = $derived(showPlayer && player && lyricLines.length && (player.playing || player.time > 0) ? lyricIndexAt(lyricLines, player.time * 1000) : -1);
  let sungLine = $derived(lyricIdx >= 0 && lyricRows[lyricIdx] >= 0 ? rows[lyricRows[lyricIdx]].line : null);
  let lyricText = $derived(lyricIdx >= 0 ? lyricLines[lyricIdx].text || null : null);
  $effect(() => {
    const line = sungLine;
    void prep.blocks;
    if (line === null || !bodyEl) return;
    const el = bodyEl.querySelector(`[data-line="${line}"]`);
    el?.classList.add('sung');
    return () => el?.classList.remove('sung');
  });

  function onSection(line: number, label: string, action: 'seek' | 'loop' | 'stamp') {
    const p = player;
    if (!p?.track) return;
    if (action === 'stamp') return p.stamp(line, label);
    if (action === 'loop') {
      const span = sectionSpan(resolvedMarks, line, p.length);
      if (span) p.loopSpan(span.a, span.b);
      return;
    }
    const t = sectionTimes?.get(line);
    if (t === undefined) return;
    p.seek(t);
    if (!p.playing) p.play();
  }

  // Follow the recording: when it starts playing with the sheet set to follow it, scrolling starts too.
  let wasPlaying = false;
  $effect(() => {
    const playing = !!player?.playing;
    if (playing && !wasPlaying && mode === 'recording' && !scrolling && !stage) untrack(startScroll);
    wasPlaying = playing;
  });

  // Each row's place on the page, measured now and then (fonts, wrapping and view change it).
  let rowYs: number[] = [];
  let rowsEnd = 0;
  let measuredAt = 0;
  function measureRows() {
    if (!bodyEl) return;
    const ys: number[] = [];
    let last = bodyEl.getBoundingClientRect().top + scrollY;
    for (const r of rows) {
      const el = bodyEl.querySelector(`[data-line="${r.line}"]`);
      if (el) last = el.getBoundingClientRect().top + scrollY;
      ys.push(last);
    }
    rowYs = ys;
    rowsEnd = bodyEl.getBoundingClientRect().bottom + scrollY;
    measuredAt = performance.now();
  }
  /** Recording mode: glide toward where the recording is in the sheet; jumps (seeks, loops) snap. */
  function followRecording(now: number, dt: number) {
    const p = player!;
    if (now - measuredAt > 500) measureRows();
    const row = rowAt(p.time, resolvedMarks, rows.length, p.length);
    const goal = Math.max(0, Math.min(maxScroll(), yForRow(row, rowYs, rowsEnd) - focus));
    const d = goal - pos;
    if (Math.abs(d) > innerHeight * 0.9) pos = goal;
    else pos += d * Math.min(1, dt * 2.5);
    const dpr = devicePixelRatio || 1;
    const y = Math.round(pos * dpr) / dpr;
    if (Math.abs(y - scrollY) * dpr >= 1) {
      setY = y;
      scrollTo(0, y);
    }
  }

  // ---- Auto-scroll ----
  // Three paces: the song's length (the body scrolls evenly over the
  // recording's duration), its tempo (bars per line × seconds per bar), or a
  // manual speed. "Auto" picks the best the song has. Each person's choice,
  // pace nudge and bars per line are saved per song.
  const SPEEDS = [6, 10, 14, 19, 25, 32, 40, 50, 62, 78]; // px per second
  let scrollPref = $state<ScrollModePref>(untrack(() => initial.scrollMode ?? ''));
  let nudge = $state(untrack(() => initial.nudge ?? 0));
  let barsPerLine = $state<number | null>(untrack(() => initial.barsPerLine ?? null));
  let mode = $derived(
    effectiveMode(scrollPref, tempoInfo, scrollPref === 'recording' ? recordingLive : recordingLive && resolvedMarks.length > 0),
  );
  let lineCount = $derived(countLines(blocks));
  /** Seconds for the whole body at this pace; null in manual mode. */
  let songSeconds = $derived(playSeconds(mode, tempoInfo, lineCount, { barsPerLine, nudge }));
  let bars = $derived(barsPerLine || DEFAULT_BARS_PER_LINE);
  const fmtNudge = (n: number) => (n > 0 ? `+${n}%` : `${n}%`);
  let paceKey = $derived(mode === 'length' ? 'Length' : mode === 'tempo' ? 'Tempo' : 'Speed');
  let paceValue = $derived(
    mode === 'recording'
      ? '♫ Recording'
      : (mode === 'length' ? fmtDuration(tempoInfo.duration_sec!) : mode === 'tempo' ? `${bars} bar${bars === 1 ? '' : 's'}` : String(speed)) +
          (mode !== 'manual' && nudge ? ` ${fmtNudge(nudge)}` : ''),
  );
  /** Short form for stage mode. */
  let stagePace = $derived(
    mode === 'recording' ? String(speed) : mode === 'length' ? fmtDuration(songSeconds ?? 0) : mode === 'tempo' ? `♩${fmtBpm(tempoInfo.bpm!)}` : String(speed),
  );

  let scrolling = $state(false);
  /** Paused while the reader scrolls or touches the page; resumes by itself. */
  let held = $state(false);
  let bodyEl = $state<HTMLElement>();
  let raf = 0;
  let last = 0;
  let reading = 0; // document y of the line being played
  let focus = 0; // where on screen that line is held, px from the top
  let pos = 0; // where this engine last put the page (fractional)
  let setY = 0; // the scrollY it asked for, to tell its own scrolls from the reader's
  let rate = 0; // px per second
  let rateAt = 0;
  let holdUntil = 0;
  let touching = false;
  let wakeLock: WakeLockSentinel | null = null;

  /** The song body in document coordinates; the song "starts" at its first section header if that's near the top. */
  function bounds() {
    if (!bodyEl) return null;
    const r = bodyEl.getBoundingClientRect();
    const top = r.top + scrollY;
    let start = top;
    const header = bodyEl.querySelector('.section');
    if (header) {
      const h = header.getBoundingClientRect().top + scrollY;
      if (h - top < innerHeight * 0.5) start = h;
    }
    return { start, end: r.bottom + scrollY };
  }
  // Opened from a search match: scroll to that line (or the block it's in,
  // whatever the view) and flash it once, after the sheet has laid out.
  let focusedLine = false;
  $effect(() => {
    const line = focusLine;
    const body = bodyEl;
    if (focusedLine || line == null || !body) return;
    focusedLine = true;
    setTimeout(() => {
      let best: HTMLElement | null = null;
      let bestN = -1;
      for (const el of body.querySelectorAll<HTMLElement>('[data-line]')) {
        const n = Number(el.dataset.line);
        if (n <= line && n >= bestN) [best, bestN] = [el, n];
      }
      if (!best) return;
      const el = best;
      const tb = toolbarBottom();
      const y = el.getBoundingClientRect().top + scrollY - tb - (innerHeight - tb - bottomCovered()) * 0.3;
      scrollTo({ top: Math.max(0, y), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      el.classList.add('search-hit');
      setTimeout(() => el.classList.remove('search-hit'), 2800);
    }, 220);
  });

  /** Where the reading area starts: under the header and the toolbar, where they're showing. */
  const toolbarBottom = () => {
    let b = 0;
    for (const el of document.querySelectorAll('header.top, .toolbar')) b = Math.max(b, el.getBoundingClientRect().bottom);
    return Math.max(0, b);
  };
  /** What covers the bottom of the screen: the practice player and the action bar. */
  const bottomCovered = () => playerH + (chrome.immersive ? 0 : barH);
  const maxScroll = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);

  function updateRate() {
    const b = bounds();
    rate = songSeconds && b ? pxPerSecond(b.end - b.start, songSeconds) : SPEEDS[speed - 1];
    rateAt = performance.now();
  }

  /** Puts the reading line where the reader is now. From the top of a timed song, it starts at the first section. */
  function anchorReading(fromStart: boolean) {
    const tb = toolbarBottom();
    const base = tb + (innerHeight - tb - bottomCovered()) * 0.3;
    const b = bounds();
    if (fromStart && b && mode !== 'manual' && mode !== 'recording' && b.start - scrollY > tb) {
      // Hold the first line where it is on screen (no jump), never lower than 85% down.
      focus = Math.min(innerHeight * 0.85, Math.max(base, b.start - scrollY));
      reading = scrollY + focus;
    } else {
      focus = base;
      reading = scrollY + focus;
    }
    pos = setY = scrollY;
  }

  let frameMode: string = '';
  function frame(t: number) {
    if (!scrolling) return;
    const dt = last ? Math.min(100, t - last) / 1000 : 0;
    last = t;
    if (held) {
      if (!touching && t >= holdUntil) {
        held = false;
        anchorReading(false);
      }
      raf = requestAnimationFrame(frame);
      return;
    }
    if (mode !== frameMode) {
      // The pace changed under way (the recording started or stopped): hold the line where it is.
      frameMode = mode;
      anchorReading(false);
    }
    if (mode === 'recording' && player) {
      followRecording(t, dt);
      raf = requestAnimationFrame(frame);
      return;
    }
    if (t - rateAt > 500) updateRate();
    reading += rate * dt;
    const max = maxScroll();
    const target = scrollTargetFor(reading, focus, pos, max);
    if (target > pos) {
      pos = target;
      // Whole device pixels: smooth on high-DPI screens, no sub-pixel jitter.
      const dpr = devicePixelRatio || 1;
      const y = Math.round(pos * dpr) / dpr;
      if (Math.abs(y - scrollY) * dpr >= 1) {
        setY = y;
        scrollTo(0, y);
      }
    }
    if (pos >= max - 1 && reading - focus >= max) {
      stopScroll();
      return;
    }
    raf = requestAnimationFrame(frame);
  }

  async function startScroll() {
    sheet = null;
    scrolling = true;
    held = false;
    last = 0;
    frameMode = mode;
    anchorReading(true);
    updateRate();
    raf = requestAnimationFrame(frame);
    await keepAwake();
  }

  /** The screen stays on while scrolling, where the browser allows it (it's let go when the page is hidden). */
  async function keepAwake() {
    if (wakeLock || document.visibilityState !== 'visible') return;
    try {
      const lock = (await navigator.wakeLock?.request('screen')) ?? null;
      if (!scrolling) {
        lock?.release().catch(() => {});
        return;
      }
      wakeLock = lock;
      lock?.addEventListener('release', () => wakeLock === lock && (wakeLock = null));
    } catch {}
  }
  function onVisibility() {
    if (document.visibilityState === 'visible' && scrolling) keepAwake();
  }

  export function stopScroll() {
    scrolling = false;
    held = false;
    cancelAnimationFrame(raf);
    wakeLock?.release().catch(() => {});
    wakeLock = null;
  }

  function hold(ms: number) {
    if (!scrolling) return;
    held = true;
    holdUntil = Math.max(holdUntil, performance.now() + ms);
  }
  // The reader taking over: wheel, touch, scrollbar, keys. Controls don't count.
  const onControls = (e: Event) => !!(e.target as Element | null)?.closest?.('.toolbar, .actionbar, .sheet, .player, [role="dialog"]');
  function onWheel(e: WheelEvent) {
    if (!onControls(e)) hold(1800);
  }
  function onTouchStart(e: TouchEvent) {
    if (!scrolling || onControls(e)) return;
    touching = true;
    hold(1500);
  }
  function onTouchEnd() {
    if (!touching) return;
    touching = false;
    hold(1500);
  }

  // Changes to the pace apply on the next frame.
  $effect(() => {
    void [songSeconds, speed];
    rateAt = 0;
  });

  function setSpeed(v: number) {
    speed = Math.max(1, Math.min(SPEEDS.length, v));
    report({ speed });
  }
  function setNudge(v: number) {
    nudge = Math.max(NUDGE_MIN, Math.min(NUDGE_MAX, v));
    report({ nudge });
  }
  function setScrollPref(v: ScrollModePref) {
    scrollPref = v;
    report({ scrollMode: v });
  }
  function setBars(v: number) {
    barsPerLine = v === DEFAULT_BARS_PER_LINE ? null : v;
    report({ barsPerLine });
  }
  /** ↑/↓ and stage mode's ±: speed in manual mode, the nudge otherwise. */
  function pace(dir: 1 | -1) {
    if (mode === 'manual') setSpeed(speed + dir);
    else setNudge(nudge + dir * NUDGE_STEP);
  }
  onDestroy(stopScroll);

  // ---- Tuner and metronome ----
  // This song's tuning and tempo go to the tool sheets; a metronome started
  // from here stops when the song closes.
  const toolKey = `song-${Math.random().toString(36).slice(2)}`;
  $effect(() => {
    setSongTools({
      key: toolKey,
      title: song.title,
      bpm: tempoInfo.bpm,
      timeSig: song.time_signature ?? '',
      tuning: song.tuning ?? '',
      tuningName: song.tuning_name ?? '',
      instrument,
      canEdit: canEditTempo && !!ontempo,
      saveBpm: canEditTempo && ontempo ? (v: number) => setTempo(v, 'manual') : undefined,
    });
  });
  onDestroy(() => {
    if (tools.song?.key === toolKey) {
      setSongTools(null);
      closeTool();
    }
    stopIfSong(toolKey);
  });
  let toolTuning = $derived(songTuning(song.tuning, song.tuning_name, instrument).tuning);
  function useTool(which: 'tuner' | 'metronome') {
    sheet = null;
    openTool(which);
  }

  // ---- Sheets: the toolbar's popovers on a desktop, bottom sheets on a phone ----
  type SheetKind = 'tempo' | 'scroll' | 'tools' | 'view' | 'key' | 'inst' | 'more';
  let sheet = $state<SheetKind | null>(null);
  let sheetEl = $state<HTMLElement>();
  let sheetLeft = $state(0);
  let sheetTop = $state(0);
  const SHEET_W = 320;
  function openSheet(which: SheetKind, e: MouseEvent) {
    if (sheet === which) {
      sheet = null;
      return;
    }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    sheetTop = r.bottom + 8;
    // More opens leftwards from the toolbar's right end.
    const left = which === 'more' ? r.right - SHEET_W : r.left;
    sheetLeft = Math.max(12, Math.min(left, innerWidth - SHEET_W - 12));
    sheet = which;
  }
  /** Another sheet in the same place (More → Tempo). */
  function swapSheet(which: SheetKind) {
    sheet = which;
  }
  const SHEET_LABELS: Record<SheetKind, string> = {
    tempo: 'Tempo',
    tools: 'Tuner and metronome',
    view: 'View',
    scroll: 'Auto-scroll',
    key: 'Key and capo',
    inst: 'Instrument',
    more: 'More options',
  };
  const BASE_MODES: { v: ScrollModePref; label: string }[] = [
    { v: '', label: 'Auto' },
    { v: 'length', label: 'Length' },
    { v: 'tempo', label: 'Tempo' },
    { v: 'manual', label: 'Manual' },
  ];
  let MODE_CHOICES = $derived(showPlayer || scrollPref === 'recording' ? [...BASE_MODES, { v: 'recording' as ScrollModePref, label: 'Recording' }] : BASE_MODES);
  let modeNote = $derived(
    mode === 'recording'
      ? resolvedMarks.length
        ? `Follows the recording, section by section${usingSuggested ? ' (placed from its synced lyrics)' : ''}.`
        : 'Follows the recording evenly. Map its sections (player menu) to follow it closely.'
      : scrollPref === 'recording'
        ? `Follows the recording while it plays; until then: ${MODE_LABELS[mode].toLowerCase()}.`
        : mode === 'length'
      ? `Scrolls the song evenly over its ${fmtDuration(tempoInfo.duration_sec!)} length.`
      : mode === 'tempo'
        ? `About ${fmtDuration(songSeconds ?? 0)} at ♩${fmtBpm(tempoInfo.bpm!)}${tempoInfo.time_signature ? ` in ${tempoInfo.time_signature}` : ''}, ${bars} bar${bars === 1 ? '' : 's'} a line.`
        : 'A steady speed you pick.',
  );

  // ---- Chord popover ----
  // Hover a chord with the mouse to see it; click (or tap) pins it open.
  let activeChord = $state<string | null>(null);
  let anchor = $state<HTMLElement | null>(null);
  let pinned = false;
  let hideTimer: ReturnType<typeof setTimeout>;

  function showChord(name: string, el: HTMLElement) {
    clearTimeout(hideTimer);
    activeChord = name;
    anchor = el;
  }
  function closeChord() {
    clearTimeout(hideTimer);
    pinned = false;
    activeChord = null;
    anchor = null;
  }
  function leaveChord() {
    if (pinned) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(closeChord, 180);
  }
  // A tap also plays the chord; tapping it again replays it (tap elsewhere or Esc to close).
  function clickChord(name: string, el: HTMLElement) {
    tapChord(el, name, instrument, prep.capo);
    strumChord = name;
    showChord(name, el);
    pinned = true;
  }
  function onDocClick(e: MouseEvent) {
    const t = e.target as Element;
    if (activeChord && !t.closest('.ch, [role="tooltip"]')) closeChord();
    if (capoOpen && capoWrap && !capoWrap.contains(t)) capoOpen = false;
    if (sheet && sheetEl && !sheetEl.contains(t) && !t.closest('[data-sheet]')) sheet = null;
  }

  /** PageUp/PageDown (and page-turner pedals): a screen at a time, then on to the next/previous song. */
  function pageScroll(dir: 1 | -1) {
    const atBottom = innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
    if (dir === 1 && atBottom && nextHref) return router.go(nextHref);
    if (dir === -1 && scrollY <= 0 && prevHref) return router.go(prevHref);
    const step = innerHeight - toolbarBottom() - bottomCovered() - fontPx * 3;
    scrollBy({ top: dir * Math.max(100, step), behavior: 'smooth' });
  }

  function onKey(e: KeyboardEvent) {
    if (stage || exporting || band.panel || (e.target as HTMLElement).closest('input, textarea, select, [role="dialog"]')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key) {
      case 'PageDown':
        e.preventDefault();
        hold(2500);
        pageScroll(1);
        break;
      case 'PageUp':
        e.preventDefault();
        hold(2500);
        pageScroll(-1);
        break;
      case 'f':
      case 'F':
        openStage();
        break;
      case ' ':
        e.preventDefault();
        scrolling ? stopScroll() : startScroll();
        break;
      case 'ArrowUp':
        if (scrolling) (e.preventDefault(), pace(1));
        break;
      case 'ArrowDown':
        if (scrolling) (e.preventDefault(), pace(-1));
        break;
      case 'Home':
      case 'End':
        hold(1800);
        break;
      case 'ArrowRight':
        if (nextHref) router.go(nextHref);
        break;
      case 'ArrowLeft':
        if (prevHref) router.go(prevHref);
        break;
      case '=':
      case '+':
        font(1);
        break;
      case '-':
        font(-1);
        break;
      case ']':
        setTranspose(transpose + 1);
        break;
      case '[':
        setTranspose(transpose - 1);
        break;
      case 'Escape':
        closeChord();
        capoOpen = false;
        sheet = null;
        break;
      default:
        playerKey(e);
    }
  }

  /** The practice player's keys: K play/pause, J back 5 s, L loop, A / B loop points, , and . speed. */
  function playerKey(e: KeyboardEvent) {
    const p = player;
    if (!p?.track || !showPlayer) return;
    switch (e.key.toLowerCase()) {
      case 'k':
        p.toggle();
        break;
      case 'j':
        p.skip(-5);
        break;
      case 'l':
        p.toggleLoop();
        break;
      case 'a':
        p.markA();
        break;
      case 'b':
        p.markB();
        break;
      case ',':
        p.setRate(p.rate - 0.05);
        break;
      case '.':
        p.setRate(p.rate + 0.05);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  const fmtSigned = (n: number) => (n > 0 ? `+${n}` : String(n));

  // ---- Band mode: the leader's key and scroll go out; followers mirror them ----
  const leading = () => isLeader() && atLeaderSong();
  $effect(() => {
    const t = transpose;
    if (leading()) untrack(() => bandReport({ transpose: t }));
  });
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  let scrollSent = 0;
  function onScroll() {
    // Dragging the scrollbar while auto-scrolling: the reader is taking over.
    if (scrolling && !held && Math.abs(scrollY - setY) > 3 && scrollY < maxScroll() - 1) hold(1500);
    if (stage || !leading() || scrollTimer) return;
    // At most ~5 a second, always ending on where the scroll stopped.
    const wait = Math.max(0, 200 - (Date.now() - scrollSent));
    scrollTimer = setTimeout(() => {
      scrollTimer = undefined;
      scrollSent = Date.now();
      bandReport({ scroll: scrollFraction(scrollY, document.documentElement.scrollHeight, innerHeight) });
    }, wait);
  }
  onDestroy(() => clearTimeout(scrollTimer));
  $effect(() => {
    const f = band.session?.state.scroll;
    if (f === undefined || stage || !mirroring()) return;
    untrack(() => {
      const y = scrollTarget(f, document.documentElement.scrollHeight, innerHeight);
      if (Math.abs(y - scrollY) > 2) scrollTo({ top: y, behavior: Math.abs(y - scrollY) > innerHeight ? 'auto' : 'smooth' });
    });
  });

  // ---- Phones ----
  // The controls move to a bottom action bar (see lib/phone.ts for what goes
  // where), the header hides while scrolling down, a tap on the song hides
  // all of it (immersive), and a sideways swipe moves through a setlist.
  let compact = $derived(chrome.compact);
  let layout = $derived<'phone' | 'desktop'>(compact ? 'phone' : 'desktop');
  let moreList = $derived(moreSections(layout));

  $effect(() => {
    if (compact && !stage) return untrack(() => useAutoHide(true));
  });

  // The action bar is the bottom dock: the practice player and the metronome pill sit above it.
  let barH = $state(0);
  $effect(() => {
    setDock('actionbar', compact && !stage && !chrome.immersive ? barH : 0);
  });
  onDestroy(() => setDock('actionbar', 0));

  // The title moves into the header once the song's own heading has scrolled away.
  let titleEl = $state<HTMLElement>();
  $effect(() => {
    const el = titleEl;
    if (!el) return;
    const io = new IntersectionObserver(([en]) => (chrome.title = !en.isIntersecting && en.boundingClientRect.top < 0 ? song.title : ''), {
      rootMargin: '-56px 0px 0px 0px',
    });
    io.observe(el);
    return () => {
      io.disconnect();
      chrome.title = '';
    };
  });

  /** Immersive reading: a tap on the song (not on a chord, a button or a link) hides the bars; another brings them back. */
  let immersiveHint = $state(false);
  function onSheetTap(e: MouseEvent) {
    if (!compact || stage) return;
    const t = e.target as Element;
    if (t.closest('button, a, input, select, textarea, label, summary, [role="button"], [role="radio"]')) return;
    // This tap closes a chord popover or a sheet instead.
    if (activeChord || sheet || capoOpen) return;
    if (getSelection()?.toString()) return;
    if (chrome.immersive) {
      revealChrome();
    } else {
      chrome.immersive = true;
      try {
        if (!localStorage.getItem('sg.immersiveHint')) {
          localStorage.setItem('sg.immersiveHint', '1');
          immersiveHint = true;
          setTimeout(() => (immersiveHint = false), 2600);
        }
      } catch {}
    }
  }

  // ---- Swipe between setlist songs ----
  let swipeStart: { x: number; y: number; t: number } | null = null;
  let swipeDx = $state(0);
  /** Inside something that scrolls sideways itself (a tab, the diagram strip): that's not a swipe. */
  function inScroller(t: EventTarget | null) {
    for (let el = t as HTMLElement | null; el && el !== document.body; el = el.parentElement) {
      if (el.scrollWidth > el.clientWidth + 2) {
        const o = getComputedStyle(el).overflowX;
        if (o === 'auto' || o === 'scroll') return true;
      }
    }
    return false;
  }
  function onSwipeStart(e: TouchEvent) {
    swipeStart = null;
    swipeDx = 0;
    if (!compact || stage || (!prevHref && !nextHref) || e.touches.length !== 1 || sheet) return;
    const p = e.touches[0];
    // Leave the screen edges to the system's own gestures (back, app switching).
    if (p.clientX < 24 || p.clientX > innerWidth - 24) return;
    if (inScroller(e.target)) return;
    swipeStart = { x: p.clientX, y: p.clientY, t: performance.now() };
  }
  function onSwipeMove(e: TouchEvent) {
    if (!swipeStart) return;
    if (e.touches.length !== 1) return void (swipeStart = null, (swipeDx = 0));
    const p = e.touches[0];
    const dx = p.clientX - swipeStart.x;
    const dy = p.clientY - swipeStart.y;
    if (isSideways(dx, dy) && ((dx < 0 && nextHref) || (dx > 0 && prevHref))) swipeDx = dx;
    else if (Math.abs(dy) > 40) {
      swipeStart = null; // scrolling
      swipeDx = 0;
    } else swipeDx = 0;
  }
  function onSwipeEnd(e: TouchEvent) {
    const s = swipeStart;
    swipeStart = null;
    swipeDx = 0;
    if (!s) return;
    const p = e.changedTouches[0];
    const intent = swipeIntent({ dx: p.clientX - s.x, dy: p.clientY - s.y, dt: performance.now() - s.t, width: innerWidth });
    if (intent === 'next' && nextHref) router.go(nextHref);
    else if (intent === 'prev' && prevHref) router.go(prevHref);
  }
  let swipeProgress = $derived(Math.min(1, Math.abs(swipeDx) / swipeDistance(typeof innerWidth === 'number' ? innerWidth : 390)));

  // ---- Fit width and columns ----
  // Measured from the song as laid out: each chord/lyric line's natural width.
  let fitSize = $state<number | null>(null);
  let cols = $state<1 | 2>(1);
  /** The size the song is shown at. */
  let fontPx = $derived(prefs.fit && fitSize ? fitSize : prefs.fontSize);
  const COL_GAP = 32;
  const coarse = matchMedia('(pointer: coarse)').matches;
  let measureRaf = 0;
  function scheduleMeasure() {
    cancelAnimationFrame(measureRaf);
    measureRaf = requestAnimationFrame(measureLayout);
  }
  onDestroy(() => cancelAnimationFrame(measureRaf));
  function measureLayout() {
    const box = bodyEl;
    const body = box?.querySelector<HTMLElement>('.body');
    if (!box || !body || stage) return;
    const wantCols = prefs.columns !== '1' && innerWidth >= 600;
    if (!prefs.fit && !wantCols) {
      fitSize = null;
      cols = 1;
      return;
    }
    const w = box.clientWidth;
    const cur = parseFloat(getComputedStyle(body).fontSize) || fontPx;
    body.classList.add('measuring');
    const widths = [...body.querySelectorAll<HTMLElement>('.pair, .fitbox > .line')].map((el) => el.getBoundingClientRect().width);
    const oneColH = body.scrollHeight;
    body.classList.remove('measuring');
    const widest = Math.max(0, ...widths);
    const room = innerHeight - toolbarBottom() - bottomCovered();
    // Auto is for phones and tablets turned sideways; on a desktop two columns are asked for.
    // Fit width with Auto columns: one column, as big as it'll go.
    const pref: ColumnsPref = prefs.columns === 'auto' && (prefs.fit || !coarse) ? '1' : prefs.columns;
    cols = chooseColumns({ pref, viewW: innerWidth, viewH: innerHeight, contentW: w, widest, bodyH: oneColH, roomH: cols === 2 ? room * 1.08 : room, gap: COL_GAP });
    if (prefs.fit) {
      const available = cols === 2 ? (w - COL_GAP) / 2 : w;
      fitSize = fitFontSize({ widths, available, current: cur, min: FIT_MIN }).size;
    } else fitSize = null;
  }
  // Again whenever the song, its layout or the room changes.
  $effect(() => {
    void [prep.blocks, prefs.wrap, prefs.fit, prefs.columns, prefs.fontSize, view, bodyEl, compact];
    untrack(scheduleMeasure);
  });
  $effect(() => {
    const el = bodyEl;
    if (!el) return;
    let w = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === w) return;
      w = el.clientWidth;
      scheduleMeasure();
    });
    ro.observe(el);
    document.fonts?.ready.then(scheduleMeasure).catch(() => {});
    return () => ro.disconnect();
  });

  // ---- Keeping your place ----
  // Turning the phone, changing the text size or the layout keeps the line
  // you were reading where it was on screen, instead of jumping.
  let anchorLine: { line: string; off: number } | null = null;
  let resizedAt = 0;
  let capturedAt = 0;
  function captureAnchor() {
    capturedAt = performance.now();
    if (!bodyEl || scrollY < 8) {
      anchorLine = null;
      return;
    }
    const els = [...bodyEl.querySelectorAll<HTMLElement>('[data-line]')];
    const rects = els.map((el) => el.getBoundingClientRect());
    const i = pickAnchor(
      rects.map((r) => r.top),
      rects.map((r) => r.bottom),
      toolbarBottom(),
    );
    anchorLine = i < 0 ? null : { line: els[i].dataset.line!, off: rects[i].top };
  }
  function restoreAnchor() {
    const a = anchorLine;
    if (!a || !bodyEl || stage) return;
    const el = bodyEl.querySelector(`[data-line="${a.line}"]`);
    if (!el) return;
    const y = anchorScroll(scrollY, el.getBoundingClientRect().top, a.off, maxScroll());
    if (Math.abs(y - scrollY) < 2) return;
    setY = y;
    scrollTo(0, y);
    if (scrolling) anchorReading(false);
  }
  function onReaderScroll() {
    // The browser's own adjustments right after a resize don't count as reading.
    if (performance.now() - resizedAt < 700) return;
    if (performance.now() - capturedAt > 250) captureAnchor();
  }
  function onResize() {
    resizedAt = performance.now();
    requestAnimationFrame(() => requestAnimationFrame(restoreAnchor));
  }
  // Text size, columns, wrapping: hold on to the line before the page changes, put it back after.
  $effect.pre(() => {
    void [fontPx, cols, prefs.wrap, view];
    untrack(() => performance.now() - resizedAt > 700 && captureAnchor());
  });
  $effect(() => {
    void [fontPx, cols, prefs.wrap, view];
    untrack(() => requestAnimationFrame(restoreAnchor));
  });

  // ---- The action bar's labels ----
  const INST_ICON: Record<Instrument, string> = { guitar: 'guitar', bass: 'bass', ukulele: 'ukulele', piano: 'keys' };
  let instShort = $derived(INSTRUMENTS.find((i) => i.id === instrument)!.short);
  /** The pace in a few characters. */
  let paceShort = $derived(
    mode === 'recording' ? '♫' : mode === 'length' ? fmtDuration(songSeconds ?? tempoInfo.duration_sec ?? 0) : mode === 'tempo' ? `${bars} bar${bars === 1 ? '' : 's'}` : String(speed),
  );
  let keyChanged = $derived(transpose !== 0 || (guitar && !autoCapo && userCapo !== song.capo));
  const ACC_CHOICES: { v: 'auto' | 'sharp' | 'flat'; label: string }[] = [
    { v: 'auto', label: 'Auto' },
    { v: 'sharp', label: '♯' },
    { v: 'flat', label: '♭' },
  ];
  const COL_CHOICES: { v: ColumnsPref; label: string }[] = [
    { v: 'auto', label: 'Auto' },
    { v: '1', label: '1' },
    { v: '2', label: '2' },
  ];
</script>

<svelte:window
  onkeydown={onKey}
  onscroll={() => (onScroll(), onReaderScroll())}
  onresize={onResize}
  onwheel={onWheel}
  ontouchstart={onTouchStart}
  ontouchend={onTouchEnd}
  ontouchcancel={onTouchEnd}
/>
<svelte:document onclick={onDocClick} onvisibilitychange={onVisibility} />

<!-- ---- Pieces shared by the desktop toolbar, the phone's action bar and the sheets ---- -->
{#snippet transposeStepper()}
  <Stepper
    label="Transpose"
    value={fmtSigned(transpose)}
    highlight={transpose !== 0}
    ondown={() => setTranspose(transpose - 1)}
    onup={() => setTranspose(transpose + 1)}
    onreset={() => setTranspose(0)}
    title="Transpose  ( [ and ] )"
  />
{/snippet}

{#snippet sw(label: string, on: boolean, flip: () => void, desc = '')}
  <button class="srow" role="switch" aria-checked={on} onclick={flip}
    ><span class="stxt"><b>{label}</b>{#if desc}<small>{desc}</small>{/if}</span><span class="sw" class:on aria-hidden="true"></span></button
  >
{/snippet}

{#snippet stepRow(label: string, value: string, down: () => void, up: () => void, opts: { reset?: () => void; hi?: boolean; note?: string } = {})}
  <div class="row">
    <span class="row-label">{label}{#if opts.note}<small class="row-note">{opts.note}</small>{/if}</span>
    <div class="seg">
      <button onclick={down} aria-label="{label} down"><Icon name="minus" size={16} /></button>
      {#if opts.reset}
        <button class="seg-val" class:hi={opts.hi} onclick={opts.reset} title="Reset">{value}</button>
      {:else}
        <span class="seg-val" class:hi={opts.hi}>{value}</span>
      {/if}
      <button onclick={up} aria-label="{label} up"><Icon name="plus" size={16} /></button>
    </div>
  </div>
{/snippet}

{#snippet capoIdeasList()}
  <div class="ideas-head">
    <span>Easiest shapes</span>
    {#if soundingKey}<span class="muted">· still sounds in {soundingKey}</span>{/if}
  </div>
  {#each capoIdeas as o (o.capo)}
    <button class="idea" class:current={o.capo === userCapo} onclick={() => applyCapo(o.capo)}>
      <span class="idea-capo">{o.capo ? `Capo ${o.capo}` : 'No capo'}</span>
      <span class="idea-shapes">{o.shapes.join(' ')}</span>
      <span class="idea-note">{o.capo === userCapo ? 'current' : difficultyNote(o)}</span>
    </button>
  {/each}
{/snippet}

{#snippet toolRow(icon: string, title: string, sub: string, go: () => void)}
  <button class="tool-row" onclick={go}>
    <span class="tool-ic"><Icon name={icon} size={18} /></span>
    <span class="tool-txt"><b>{title}</b><small>{sub}</small></span>
  </button>
{/snippet}

<!-- One control of the More menu (lib/phone.ts says which go where). -->
{#snippet control(c: ReaderControl)}
  {#if c === 'transpose'}
    {@render stepRow('Transpose', fmtSigned(transpose), () => setTranspose(transpose - 1), () => setTranspose(transpose + 1), {
      reset: () => setTranspose(0),
      hi: transpose !== 0,
    })}
  {:else if c === 'capo'}
    {#if guitar && autoCapo}
      <p class="note-line"><b class="acc">{prep.capo ? `Capo ${prep.capo}` : 'No capo'}</b>, picked by Easiest (View) for the simplest shapes.</p>
    {:else if guitar}
      {@render stepRow('Capo', userCapo ? String(userCapo) : '–', () => setCapo(userCapo - 1), () => setCapo(userCapo + 1), {
        hi: userCapo !== song.capo,
        note: userCapo !== song.capo ? `tab says ${song.capo || 'none'}` : '',
      })}
    {:else}
      <p class="note-line">No capo on {instrumentName}: chords are shown as they sound.</p>
    {/if}
  {:else if c === 'accidentals'}
    <div class="row">
      <span class="row-label">Sharps or flats</span>
      <div class="seg" role="radiogroup" aria-label="Sharps or flats">
        {#each ACC_CHOICES as a (a.v)}
          <button role="radio" aria-checked={prefs.accidentals === a.v} class:on={prefs.accidentals === a.v} onclick={() => setAccidentals(a.v)}>{a.label}</button>
        {/each}
      </div>
    </div>
  {:else if c === 'fontsize'}
    {@render stepRow('Text size', String(Math.round(fontPx * 2) / 2), () => font(-1), () => font(1), { note: prefs.fit ? 'fitted' : '' })}
  {:else if c === 'fit'}
    {@render sw('Fit width', prefs.fit, () => toggle('fit'), 'The largest text where every line fits the screen')}
  {:else if c === 'wrap'}
    {@render sw('Wrap long lines', prefs.wrap, () => toggle('wrap'), 'Chords stay over their words. Off: the exact monospace layout')}
  {:else if c === 'columns'}
    <div class="row">
      <span class="row-label">Columns{#if prefs.columns === 'auto'}<small class="row-note">Auto: two on a phone or tablet turned sideways, when the song then fits the screen</small>{/if}</span>
      <div class="seg" role="radiogroup" aria-label="Columns">
        {#each COL_CHOICES as o (o.v)}
          <button role="radio" aria-checked={prefs.columns === o.v} class:on={prefs.columns === o.v} onclick={() => setColumns(o.v)}>{o.label}</button>
        {/each}
      </div>
    </div>
  {:else if c === 'tabs'}
    <div class="row">
      <span class="row-label">Wide tabs</span>
      <div class="seg" role="radiogroup" aria-label="Wide tabs">
        <button role="radio" aria-checked={prefs.tabs === 'scroll'} class:on={prefs.tabs === 'scroll'} onclick={() => setTabs('scroll')}>Scroll</button>
        <button role="radio" aria-checked={prefs.tabs === 'shrink'} class:on={prefs.tabs === 'shrink'} onclick={() => setTabs('shrink')}>Shrink</button>
      </div>
    </div>
  {:else if c === 'diagrams'}
    {@render sw('Chord diagrams', prefs.diagrams, () => toggle('diagrams'))}
  {:else if c === 'lefty'}
    {@render sw('Left-handed', prefs.lefty, () => toggle('lefty'))}
  {:else if c === 'sound'}
    {@render sw('Tap a chord to hear it', prefs.sound, () => toggle('sound'))}
  {:else if c === 'tempo'}
    {@render toolRow(
      'metronome',
      'Tempo',
      bpm === null ? (canEditTempo ? 'Unknown: tap it in' : 'Unknown') : `♩ ${fmtBpm(bpm)}${tempoInfo.time_signature ? ` · ${tempoInfo.time_signature}` : ''}`,
      () => swapSheet('tempo'),
    )}
  {:else if c === 'tuner'}
    {@render toolRow('fork', 'Tuner', toolTuning.name, () => useTool('tuner'))}
  {:else if c === 'metronome'}
    {@render toolRow(
      'metronome',
      'Metronome',
      metro.running ? `Playing · ${metro.bpm} bpm` : bpm !== null ? `At the song's ♩ ${fmtBpm(bpm)}` : 'Accents, subdivisions, trainer',
      () => useTool('metronome'),
    )}
  {:else if c === 'print'}
    {@render toolRow('printer', 'Print or PDF', 'As shown: key, view and diagrams', () => ((sheet = null), (exporting = true)))}
  {:else if c === 'stage'}
    {@render toolRow('maximize', 'Stage mode', 'Full screen, page by page  ( F )', () => ((sheet = null), openStage()))}
  {/if}
{/snippet}

{#if !compact}
  <div class="toolbar">
    <div class="tools">
      {@render transposeStepper()}
      {#if guitar && autoCapo}
        <button
          class="chip auto-capo"
          data-sheet
          onclick={(e) => openSheet('view', e)}
          aria-label="Capo {prep.capo || 'none'}, picked by Easiest"
          title="Easiest picks the capo for the simplest shapes"><span class="k">Capo</span><span class="v">{prep.capo || '–'}</span><span class="k">auto</span></button
        >
      {:else if guitar}
        <Stepper
          label="Capo"
          value={userCapo ? String(userCapo) : '–'}
          highlight={userCapo !== song.capo}
          ondown={() => setCapo(userCapo - 1)}
          onup={() => setCapo(userCapo + 1)}
          title="Where your capo is. Shapes adjust so the song sounds the same."
        />
        {#if capoIdeas.length}
          <div class="capo-ideas" bind:this={capoWrap}>
            <button
              class="tog"
              class:on={capoOpen}
              class:hint={betterCapo}
              onclick={() => (capoOpen = !capoOpen)}
              aria-label="Capo suggestions"
              aria-expanded={capoOpen}
              title="Capo suggestions: easier shapes, same sound"><Icon name="bulb" /></button
            >
            {#if capoOpen}
              <div class="ideas" role="dialog" aria-label="Capo suggestions">
                {@render capoIdeasList()}
              </div>
            {/if}
          </div>
        {/if}
      {/if}

      <div class="scroll" class:on={scrolling} class:held>
        <button
          class="play"
          onclick={() => (scrolling ? stopScroll() : startScroll())}
          aria-label={scrolling ? 'Pause auto-scroll' : 'Start auto-scroll'}
          title="Auto-scroll  (Space)"
        >
          <Icon name={scrolling ? 'pause' : 'play'} size={14} />
        </button>
        <button
          class="chip"
          data-sheet
          class:open={sheet === 'scroll'}
          onclick={(e) => openSheet('scroll', e)}
          aria-expanded={sheet === 'scroll'}
          aria-label="Auto-scroll pace: {MODE_LABELS[mode]}, {paceValue}"
          title="Auto-scroll: {MODE_LABELS[mode]}  (↑ / ↓ while scrolling)"
          >{#if held || mode === 'manual'}<span class="k">{held ? 'Paused' : paceKey}</span>{/if}{#if mode === 'length'}<span class="k"
              ><svg class="clock" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg></span
            >{/if}<span class="v">{paceValue}</span></button
        >
      </div>
      <button
        class="chip tempo"
        data-sheet
        class:open={sheet === 'tempo'}
        class:unknown={bpm === null}
        onclick={(e) => openSheet('tempo', e)}
        aria-expanded={sheet === 'tempo'}
        aria-label="Tempo: {bpm === null ? 'unknown' : fmtBpm(bpm) + ' bpm'}"
        title={canEditTempo ? 'Tempo: tap along or set it' : 'Tempo'}><span class="note">♩</span><span class="v">{bpm === null ? '–' : fmtBpm(bpm)}</span></button
      >
      <button
        class="chip view-btn"
        data-sheet
        class:open={sheet === 'view'}
        class:changed={view !== 'full' || simplify !== 'off'}
        onclick={(e) => openSheet('view', e)}
        aria-expanded={sheet === 'view'}
        aria-label="View: {viewLabel}{simplify !== 'off' ? `, chords simplified (${simplify})` : ''}"
        title="View: full, chords + lyrics, chords only or lyrics; simplify chords"
        ><Icon name="view" size={15} /><span class="v">{view === 'full' ? 'View' : viewLabel}</span>{#if simplify !== 'off'}<span class="simp"
            >{simplify === 'easy' ? 'Easy' : 'Easiest'}</span
          >{/if}</button
      >

      <span class="spacer"></span>

      <InstrumentSwitch value={instrument} onchange={setInstrument} />

      <div class="toggles">
        <button class="tog" class:on={prefs.diagrams} onclick={() => toggle('diagrams')} aria-label="Chord diagrams" aria-pressed={prefs.diagrams} title="Chord diagrams"
          ><Icon name="grid" /></button
        >
        <button
          class="tog more-btn"
          data-sheet
          class:on={sheet === 'more'}
          class:running={metro.running}
          onclick={(e) => openSheet('more', e)}
          aria-expanded={sheet === 'more'}
          aria-label="More: display, sound, tools, print, stage"
          title="More: text size, fit width, wrapping, columns, sound, tuner, metronome, print, stage mode"><Icon name="more" size={18} /></button
        >
      </div>
    </div>
  </div>
{/if}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="page song" class:compact ontouchstart={onSwipeStart} ontouchmove={onSwipeMove} ontouchend={onSwipeEnd} ontouchcancel={() => ((swipeStart = null), (swipeDx = 0))}>
  {@render above?.()}

  <div class="titlebar">
    <div class="titles">
      <h1 bind:this={titleEl}>{song.title}</h1>
      {#if song.artist}
        {#if artistHref}<a class="artist" href={artistHref}>{song.artist}</a>{:else}<div class="artist">{song.artist}</div>{/if}
      {/if}
      {@render byline?.()}
    </div>
    {#if actions}<div class="actions">{@render actions()}</div>{/if}
  </div>

  <div class="meta">
    {#if song.type}<span class="badge">{song.type}</span>{/if}
    {#if shapesKey}
      <span
        >Key <b>{shapesKey}</b>{#if userCapo && soundingKey !== shapesKey}<span class="muted"> (sounds {soundingKey})</span>{/if}{#if leaderKey !== null}<span
            class="band-key">{" · leader's key"}</span
          >{/if}</span
      >
    {/if}
    {#if simplifyNote}
      <span class="simp-meta">{simplifyNote}</span>
    {/if}
    {#if guitar && autoCapo}
      <!-- The simplify note says where the capo goes. -->
    {:else if guitar && (song.capo || userCapo)}
      <span>Capo <b>{userCapo || 'none'}</b>{#if userCapo !== song.capo}<span class="muted"> (tab says {song.capo || 'none'})</span>{/if}</span>
    {:else if !guitar && (song.capo || userCapo)}
      <span class="muted">Chords as they sound: no capo on {instrumentName}</span>
    {/if}
    {#if !isStandardTuning(song.tuning)}
      <span>Tuning <b>{song.tuning}</b>{#if song.tuning_name}<span class="muted"> ({song.tuning_name})</span>{/if}</span>
    {/if}
    {#if song.difficulty}<span>Difficulty <b>{song.difficulty}</b></span>{/if}
    {#if bpm !== null}
      <span class="tempo-meta">
        ♩ <b>{fmtBpm(bpm)}</b> bpm
        {#if tempoInfo.time_signature}<span class="muted">{' · '}{tempoInfo.time_signature}</span>{/if}
        {#if bpmSource === 'getsongbpm'}
          <span class="muted">{' · '}Tempo data: <a href="https://getsongbpm.com" target="_blank" rel="noreferrer external">GetSongBPM</a></span>
        {:else if bpmSource}
          <span class="muted">{' · '}{SOURCE_LABELS[bpmSource]}</span>
        {/if}
      </span>
    {/if}
    {#if tempoInfo.duration_sec}<span>Length <b>{fmtDuration(tempoInfo.duration_sec)}</b></span>{/if}
    {#if player?.state && !player.track && player.state.status === 'none' && player.state.chosen_by !== 'user' && player.canEdit && canReachServer()}
      <button class="find-rec" onclick={() => (picking = true)}><Icon name="music" size={13} /> Find the recording</button>
    {/if}
    {#if canPlayAlong}
      <button class="find-rec" onclick={playAlong} disabled={player?.finding}
        ><Icon name="play" size={12} /> {player?.finding ? 'Looking on YouTube…' : 'Play along on YouTube'}</button
      >
    {/if}
    {#if song.source_url}<a href={song.source_url} target="_blank" rel="noreferrer external" class="muted">Source ↗</a>{/if}
  </div>

  {#if strumPatterns.length && showsChords}
    <StrumPatterns
      patterns={strumPatterns}
      timeSig={tempoInfo.time_signature}
      bpm={tempoInfo.bpm}
      chords={shownChords}
      chord={strumChord}
      {instrument}
      capo={prep.capo}
      id="reader"
    />
  {/if}

  {#if prefs.diagrams && shownChords.length && showsChords}
    <div class="strip" class:loading={!dbReady}>
      {#if dbReady}
        {#each shownChords as c (c)}
          <ChordCard name={c} {instrument} lefty={prefs.lefty} capo={prep.capo} active={c === activeChord} />
        {/each}
      {:else}
        <span class="muted">Loading chord shapes…</span>
      {/if}
    </div>
    {#if !isStandardTuning(song.tuning)}
      <p class="muted tuning-note">
        {#if guitar}Diagrams assume standard tuning; this tab uses {song.tuning}.{:else}This tab is written for a guitar tuned {song.tuning}; chords are shown as written.{/if}
      </p>
    {/if}
  {/if}

  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div bind:this={bodyEl} class="sheetbox" onclick={onSheetTap}>
    <SongBody
      blocks={prep.blocks}
      {rename}
      wrap={prefs.wrap}
      fontSize={fontPx}
      columns={cols}
      fitTabs={prefs.tabs === 'shrink'}
      {activeChord}
      onchordenter={showChord}
      onchordleave={leaveChord}
      onchordclick={clickChord}
      {sectionTimes}
      mapping={!!player?.mapping}
      onsection={showPlayer ? onSection : undefined}
      {tabplay}
    />
  </div>

  {#if shownChords.length && dbReady && showsChords}
    <div class="strip print-appendix">
      <div class="appendix-title">Chords</div>
      {#each shownChords as c (c)}
        <ChordCard name={c} {instrument} lefty={prefs.lefty} />
      {/each}
    </div>
  {/if}
  {#if notes.trim()}
    <div class="print-notes">
      <div class="appendix-title">Notes</div>
      <p>{notes}</p>
    </div>
  {/if}

  {@render footer?.()}
  <p class="keys muted">
    <kbd>Space</kbd> scroll · <kbd>↑</kbd><kbd>↓</kbd> pace · <kbd>[</kbd><kbd>]</kbd> transpose · <kbd>-</kbd><kbd>=</kbd> size ·
    <kbd>PgUp</kbd><kbd>PgDn</kbd> page · <kbd>F</kbd> stage
    {#if showPlayer}· <kbd>K</kbd> play · <kbd>J</kbd> back 5 s · <kbd>A</kbd><kbd>B</kbd> loop points · <kbd>L</kbd> loop · <kbd>,</kbd><kbd>.</kbd> speed{/if}
    {#if prevHref || nextHref}· <kbd>←</kbd><kbd>→</kbd> prev/next{/if}
  </p>
</div>

{#if showPlayer && player}
  <div class="player-space" style:height="{playerH}px" aria-hidden="true"></div>
  <!-- Kept under stage mode rather than removed: a YouTube video lives in the bar and would stop. -->
  {#if !stage || player.isYouTube}
    <PracticePlayer
      {player}
      sections={sectionList}
      marks={resolvedMarks.map((m) => ({ line: m.line, label: rows[m.row].label, t: m.t }))}
      suggested={usingSuggested}
      lyric={lyricText}
      following={scrolling && mode === 'recording'}
      onpicker={() => (picking = true)}
      onvideopicker={() => (videoPicking = true)}
      onheight={setPlayerH}
    />
  {/if}
{/if}
{#if compact && !stage}
  <!-- The phone's controls: in thumb reach, above the home indicator. Its room is kept when it hides, so the text doesn't move. -->
  <div class="ab-space" style:height="{barH}px" aria-hidden="true"></div>
  <nav class="actionbar" class:away={chrome.immersive} bind:clientHeight={barH} aria-label="Song controls" inert={chrome.immersive}>
    <div class="ab-scroll" class:on={scrolling} class:held>
      <button class="ab-play" onclick={() => (scrolling ? stopScroll() : startScroll())} aria-label={scrolling ? 'Pause auto-scroll' : 'Start auto-scroll'}
        ><Icon name={scrolling ? 'pause' : 'play'} size={18} /></button
      >
      <button
        class="ab-pace"
        data-sheet
        class:open={sheet === 'scroll'}
        onclick={(e) => openSheet('scroll', e)}
        aria-expanded={sheet === 'scroll'}
        aria-label="Auto-scroll pace: {MODE_LABELS[mode]}, {paceValue}"
        ><span class="ab-v">{paceShort}</span><span class="ab-k">{held ? 'Paused' : mode === 'recording' ? 'Follow' : paceKey}</span></button
      >
    </div>
    <button class="ab-btn" data-sheet class:open={sheet === 'key'} class:changed={keyChanged} onclick={(e) => openSheet('key', e)} aria-expanded={sheet === 'key'}
      aria-label="Key {shapesKey || ''}, transpose {fmtSigned(transpose)}{guitar && !autoCapo ? `, capo ${userCapo || 'none'}` : ''}"
      ><span class="ab-v key">{shapesKey || '♯♭'}</span><span class="ab-k">{transpose ? `Key ${fmtSigned(transpose)}` : guitar && prep.capo ? `Capo ${prep.capo}` : 'Key'}</span></button
    >
    <button
      class="ab-btn"
      data-sheet
      class:open={sheet === 'view'}
      class:changed={view !== 'full' || simplify !== 'off'}
      onclick={(e) => openSheet('view', e)}
      aria-expanded={sheet === 'view'}
      aria-label="View: {viewLabel}{simplify !== 'off' ? `, chords simplified (${simplify})` : ''}"
      ><span class="ab-ic"><Icon name="view" size={20} />{#if simplify !== 'off'}<i class="dot"></i>{/if}</span><span class="ab-k">{VIEW_SHORT[view]}</span></button
    >
    <button class="ab-btn" data-sheet class:open={sheet === 'inst'} onclick={(e) => openSheet('inst', e)} aria-expanded={sheet === 'inst'} aria-label="Instrument: {instShort}"
      ><span class="ab-ic"><Icon name={INST_ICON[instrument]} size={20} /></span><span class="ab-k">{instShort}</span></button
    >
    <button class="ab-btn" data-sheet class:open={sheet === 'more'} onclick={(e) => openSheet('more', e)} aria-expanded={sheet === 'more'} aria-label="More options"
      ><span class="ab-ic"><Icon name="more" size={22} />{#if metro.running}<i class="dot"></i>{/if}</span><span class="ab-k">More</span></button
    >
  </nav>
{/if}

{#if swipeDx}
  <!-- Swiping to the next / previous song of the setlist. -->
  <div class="swipe-hint" class:next={swipeDx < 0} class:ready={swipeProgress >= 1} style:--p={swipeProgress} aria-hidden="true">
    {#if swipeDx < 0}<span>{nextTitle ?? 'Next song'}</span><Icon name="chevron-right" size={18} />{:else}<Icon name="chevron-left" size={18} /><span
        >{prevTitle ?? 'Previous song'}</span
      >{/if}
  </div>
{/if}
{#if immersiveHint}
  <div class="toast" role="status">Tap the song to bring the controls back</div>
{/if}

{#if picking && player}
  <TrackPicker {player} title={song.title} artist={song.artist} onclose={() => (picking = false)} />
{/if}
{#if videoPicking && player}
  <VideoPicker {player} title={song.title} artist={song.artist} onclose={() => (videoPicking = false)} />
{/if}

{#if exporting}
  <ExportDialog hasNotes={!!notes.trim()} onclose={() => (exporting = false)} onpdf={makePdf} onprint={printWith} />
{/if}

{#if stage}
  <StageMode
    {prep}
    patterns={strumPatterns}
    timeSig={tempoInfo.time_signature}
    bpm={tempoInfo.bpm}
    title={song.title}
    artist={song.artist}
    meta={stageMeta}
    {prevHref}
    {nextHref}
    {nextTitle}
    {nextHint}
    {position}
    startAtEnd={stageAtEnd}
    {speed}
    pxPerSecond={(v) => SPEEDS[Math.max(1, Math.min(SPEEDS.length, v)) - 1]}
    tempoSeconds={songSeconds}
    paceLabel={stagePace}
    paceTitle={mode === 'manual' ? 'Speed' : `${MODE_LABELS[mode]} pace${nudge ? ' ' + fmtNudge(nudge) : ''}`}
    onpace={pace}
    onexit={closeStage}
    {view}
    {simplify}
    onview={setView}
    onsimplify={setSimplify}
    player={showPlayer ? player : null}
  />
{/if}

{#if sheet}
  {#if compact}<div class="scrim" aria-hidden="true"></div>{/if}
  <div
    class="sheet"
    class:wide={sheet === 'more'}
    role="dialog"
    aria-label={SHEET_LABELS[sheet]}
    bind:this={sheetEl}
    style:left={compact ? undefined : `${sheetLeft}px`}
    style:top={compact ? undefined : `${sheetTop}px`}
    style:max-height={compact ? undefined : `calc(100dvh - ${sheetTop + 12}px)`}
  >
    <div class="grip" aria-hidden="true"></div>
    {#if sheet === 'view'}
      <div class="sheet-title">View</div>
      <div class="seg grid2" role="radiogroup" aria-label="View">
        {#each VIEW_MODES as v (v.id)}
          <button role="radio" aria-checked={view === v.id} class:on={view === v.id} onclick={() => setView(v.id)}>{v.label}</button>
        {/each}
      </div>
      <div class="sheet-title sub">Simplify chords</div>
      <div class="seg wide3" role="radiogroup" aria-label="Simplify chords">
        {#each SIMPLIFY_LEVELS as l (l.id)}
          <button role="radio" aria-checked={simplify === l.id} class:on={simplify === l.id} onclick={() => setSimplify(l.id)} title={l.hint}>{l.label}</button>
        {/each}
      </div>
      <p class="note-line">
        {#if simplify === 'off'}
          Chords as written. <b>Easy</b> turns tricky chords into familiar shapes; <b>Easiest</b> also picks a capo for open chords.
        {:else if autoCapo}
          <b class="acc">{prep.capo ? `Capo ${prep.capo}` : 'No capo'}</b> · shapes simplified: {shownChords.join(' ')}{soundingKey ? ` (still sounds in ${soundingKey})` : ''}
        {:else}
          Simplified: {shownChords.join(' ')}
        {/if}
      </p>
      <div class="row">
        <span class="row-label">{isDefault ? 'Your default for every song' : 'Just this song'}</span>
        {#if !isDefault}<button class="linkish" onclick={makeDefault}>Use for all songs</button>{/if}
      </div>
    {:else if sheet === 'key'}
      <div class="sheet-title">Key & capo{#if shapesKey}<span class="title-note">Key {shapesKey}{#if soundingKey && soundingKey !== shapesKey}{` · sounds ${soundingKey}`}{/if}</span>{/if}</div>
      {@render control('transpose')}
      {@render control('capo')}
      {#if guitar && !autoCapo && capoIdeas.length}
        <div class="ideas-inline">{@render capoIdeasList()}</div>
      {/if}
      {@render control('accidentals')}
      {#if leaderKey !== null}<p class="note-line">Following the band leader's key. Transposing goes your own way.</p>{/if}
    {:else if sheet === 'inst'}
      <div class="sheet-title">Instrument</div>
      <div class="inst-full"><InstrumentSwitch value={instrument} onchange={setInstrument} /></div>
      <div class="group">
        {@render control('diagrams')}
        {@render control('lefty')}
        {@render control('sound')}
      </div>
    {:else if sheet === 'more'}
      {#each moreList as sec (sec.id)}
        <section class="msec">
          <div class="msec-title">{sec.title}</div>
          <div class="group" class:rows={sec.id === 'tools' || sec.id === 'out'}>
            {#each sec.items as c (c)}{@render control(c)}{/each}
          </div>
        </section>
      {/each}
    {:else if sheet === 'tools'}
      {@render control('tuner')}
      {@render control('metronome')}
    {:else if sheet === 'tempo'}
      <TempoPad {bpm} source={bpmSource} canEdit={canEditTempo} onset={setTempo} onclear={() => setTempo(null, '')} />
      {#if tempoInfo.time_signature || tempoInfo.duration_sec}
        <div class="facts">
          {#if tempoInfo.time_signature}<span>Time <b>{tempoInfo.time_signature}</b></span>{/if}
          {#if tempoInfo.duration_sec}<span>Length <b>{fmtDuration(tempoInfo.duration_sec)}</b></span>{/if}
        </div>
      {/if}
    {:else}
      <div class="sheet-title">Auto-scroll</div>
      <div class="seg wide" role="radiogroup" aria-label="Scroll by">
        {#each MODE_CHOICES as c (c.v)}
          {@const missing = (c.v === 'length' && !tempoInfo.duration_sec) || (c.v === 'tempo' && tempoInfo.bpm === null)}
          <button
            role="radio"
            aria-checked={scrollPref === c.v}
            class:on={scrollPref === c.v}
            disabled={missing}
            title={missing ? (c.v === 'length' ? "This song's length isn't known" : "This song's tempo isn't known") : ''}
            onclick={() => setScrollPref(c.v)}>{c.label}</button
          >
        {/each}
      </div>
      <p class="note-line">{scrollPref === '' ? `Auto: ${MODE_LABELS[mode].toLowerCase()}. ` : ''}{modeNote}</p>
      {#if mode === 'tempo'}
        <div class="row">
          <span class="row-label">Bars per line</span>
          <div class="seg" role="radiogroup" aria-label="Bars per line">
            {#each BARS_PER_LINE_CHOICES as b}
              <button role="radio" aria-checked={bars === b} class:on={bars === b} onclick={() => setBars(b)}>{b}</button>
            {/each}
          </div>
        </div>
      {/if}
      <div class="row">
        {#if mode === 'manual'}
          <span class="row-label">Speed</span>
          <div class="seg">
            <button onclick={() => setSpeed(speed - 1)} aria-label="Slower"><Icon name="minus" size={16} /></button>
            <span class="seg-val">{speed}</span>
            <button onclick={() => setSpeed(speed + 1)} aria-label="Faster"><Icon name="plus" size={16} /></button>
          </div>
        {:else}
          <span class="row-label">Pace</span>
          <div class="seg">
            <button onclick={() => setNudge(nudge - NUDGE_STEP)} aria-label="Slower"><Icon name="minus" size={16} /></button>
            <button class="seg-val" onclick={() => setNudge(0)} title="Reset">{nudge ? fmtNudge(nudge) : '±0%'}</button>
            <button onclick={() => setNudge(nudge + NUDGE_STEP)} aria-label="Faster"><Icon name="plus" size={16} /></button>
          </div>
        {/if}
      </div>
      {#if compact}
        <!-- On a phone the tempo has no chip of its own: it's here, by the pace. -->
        {@render control('tempo')}
      {/if}
      <button class="btn primary go" onclick={() => (scrolling ? stopScroll() : startScroll())}
        ><Icon name={scrolling ? 'pause' : 'play'} size={14} /> {scrolling ? 'Pause' : 'Start scrolling'}</button
      >
    {/if}
  </div>
{/if}

{#if activeChord && anchor && dbReady}
  <ChordPopover
    name={activeChord}
    {anchor}
    {instrument}
    capo={prep.capo}
    lefty={prefs.lefty}
    originally={prep.origins.get(activeChord) ?? []} onenter={() => clearTimeout(hideTimer)} onleave={leaveChord} />
{/if}

<style>
  .toolbar {
    position: sticky;
    top: calc(52px + env(safe-area-inset-top));
    z-index: 20;
    background: color-mix(in srgb, var(--bg) 96%, transparent);
    backdrop-filter: saturate(1.4) blur(12px);
    border-bottom: 1px solid var(--line);
  }
  .tools {
    max-width: 980px;
    margin: 0 auto;
    padding: 8px 20px;
    display: flex;
    align-items: center;
    gap: 8px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  @media (max-width: 920px) {
    .tools {
      gap: 4px;
    }
  }
  .spacer {
    flex: 1;
  }
  .scroll {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .play {
    all: unset;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: var(--surface-2);
    color: var(--text);
    cursor: pointer;
    flex: none;
    transition: background 0.15s, color 0.15s;
  }
  .play:hover {
    background: var(--hover);
  }
  .scroll.on .play {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .scroll.held .play {
    background: var(--accent-soft);
    color: var(--accent);
  }
  /* Toolbar chips: the scroll pace and the tempo. Borderless, soft. */
  .chip {
    all: unset;
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 32px;
    padding: 0 9px;
    border-radius: 8px;
    background: var(--surface-2);
    font: 600 13px var(--font-ui);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    cursor: pointer;
    flex: none;
    transition: background 0.15s, color 0.15s;
  }
  .chip:hover {
    background: var(--hover);
  }
  .chip.open {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .chip .k {
    display: inline-flex;
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
  }
  .clock {
    width: 13px;
    height: 13px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
  }
  .scroll.held .chip .k {
    color: var(--accent);
  }
  .chip.tempo {
    padding: 0 9px 0 8px;
  }
  .chip .note {
    color: var(--accent);
    font-size: 14px;
  }
  .tool-row {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 8px;
    margin: -4px 0;
    border-radius: 12px;
    cursor: pointer;
  }
  .tool-row:hover {
    background: var(--surface-2);
  }
  .tool-ic {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 11px;
    background: var(--accent-soft);
    color: var(--accent);
    flex: none;
  }
  .tool-txt b {
    display: block;
    font-size: 15px;
  }
  .tool-txt small {
    display: block;
    font-size: 12.5px;
    color: var(--muted);
  }
  .chip.view-btn {
    color: var(--muted);
    gap: 6px;
  }
  .chip.view-btn .v {
    color: var(--text);
  }
  .chip.view-btn.changed,
  .chip.view-btn.open .v {
    color: var(--accent);
  }
  .simp {
    padding: 1px 6px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .chip.auto-capo .v {
    color: var(--accent);
  }
  .simp-meta {
    color: var(--accent);
    font-weight: 600;
  }
  .sheet-title.sub {
    margin-top: 2px;
  }
  .sheet .seg.grid2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
  .sheet .seg.wide3 {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
  }
  .note-line b {
    color: var(--text);
  }
  .note-line b.acc {
    color: var(--accent);
  }
  .linkish {
    all: unset;
    font: 600 13px var(--font-ui);
    color: var(--accent);
    cursor: pointer;
    padding: 4px 2px;
  }
  .linkish:hover {
    text-decoration: underline;
  }
  .chip.tempo.unknown .v {
    color: var(--muted);
  }
  .find-rec {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--accent);
    font-weight: 600;
    font-size: 13px;
    cursor: pointer;
  }
  .find-rec:hover {
    text-decoration: underline;
  }
  .player-space {
    flex: none;
  }
  @media print {
    .player-space {
      display: none;
    }
  }
  .tempo-meta a {
    color: var(--accent);
  }
  .sheet {
    position: fixed;
    z-index: 45;
    width: 320px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    background: var(--surface);
    border-radius: 14px;
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.2),
      0 14px 40px rgb(0 0 0 / 0.38);
    animation: drop 0.12s ease-out;
    font-family: var(--font-ui);
  }
  .grip {
    display: none;
  }
  .sheet-title {
    font: 650 14px var(--font-ui);
  }
  .sheet .seg {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    gap: 2px;
    border-radius: 10px;
    background: var(--surface-2);
  }
  .sheet .seg.wide {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
  }
  .sheet .seg button {
    all: unset;
    display: grid;
    place-items: center;
    min-width: 40px;
    height: 34px;
    padding: 0 8px;
    box-sizing: border-box;
    border-radius: 7px;
    font: 600 13px var(--font-ui);
    color: var(--muted);
    cursor: pointer;
    touch-action: manipulation;
  }
  .sheet .seg button:hover:not(:disabled) {
    color: var(--text);
  }
  .sheet .seg button.on {
    background: var(--bg);
    color: var(--text);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  }
  .sheet .seg button:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .sheet .seg .seg-val {
    min-width: 56px;
    color: var(--text);
    font-variant-numeric: tabular-nums;
    text-align: center;
  }
  .note-line {
    margin: -2px 0 0;
    font-size: 12.5px;
    color: var(--muted);
    line-height: 1.45;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .row-label {
    font-size: 13px;
    color: var(--muted);
  }
  .facts {
    display: flex;
    gap: 16px;
    font-size: 13px;
    color: var(--muted);
  }
  .facts b {
    color: var(--text);
  }
  .go {
    height: 40px;
  }
  .toggles {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: none;
  }
  .tog {
    all: unset;
    display: grid;
    place-items: center;
    width: 30px;
    height: 32px;
    border-radius: 8px;
    color: var(--muted);
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .tog:hover {
    color: var(--text);
    background: var(--surface-2);
  }
  .tog.on {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .capo-ideas {
    position: relative;
    flex: none;
  }
  /* A soft dot when a clearly easier capo exists. */
  .tog.hint::after {
    content: '';
    position: absolute;
    top: 6px;
    right: 6px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
  }
  .capo-ideas .tog {
    position: relative;
  }
  .ideas {
    position: fixed;
    margin-top: 8px;
    z-index: 40;
    min-width: 250px;
    max-width: min(460px, calc(100vw - 24px));
    padding: 6px;
    background: var(--surface);
    border-radius: 12px;
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.2),
      0 12px 32px rgb(0 0 0 / 0.35);
    animation: drop 0.12s ease-out;
  }
  @keyframes rise {
    from {
      transform: translateY(30px);
      opacity: 0;
    }
  }
  @keyframes drop {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
  }
  .ideas-head {
    display: flex;
    gap: 5px;
    padding: 6px 10px 8px;
    font: 600 12px var(--font-ui);
    color: var(--text);
  }
  .ideas-head .muted {
    font-weight: 500;
  }
  .idea {
    all: unset;
    box-sizing: border-box;
    display: grid;
    grid-template-columns: 62px 1fr auto;
    align-items: baseline;
    gap: 10px;
    width: 100%;
    padding: 8px 10px;
    border-radius: 8px;
    cursor: pointer;
    font: 13px var(--font-ui);
  }
  .idea:hover {
    background: var(--surface-2);
  }
  .idea.current {
    background: var(--accent-soft);
  }
  .idea-capo {
    font-weight: 600;
  }
  .idea-shapes {
    font-weight: 700;
    color: var(--chord);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .idea-note {
    font-size: 11.5px;
    color: var(--muted);
  }
  .song {
    padding-top: 18px;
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
    margin: 12px 0 18px;
    font-size: 14px;
  }
  .meta a {
    text-decoration: none;
  }
  .strip {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    padding: 2px 2px 10px;
    margin-bottom: 14px;
  }
  .strip.loading {
    min-height: 60px;
    align-items: center;
  }
  .band-key {
    color: var(--accent);
    font-size: 13px;
  }
  .tuning-note {
    margin: -8px 0 14px;
    font-size: 13px;
  }
  .keys {
    margin-top: 40px;
    font-size: 12px;
  }
  /* Print-only pieces (see app.css for the print stylesheet). */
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
  .more-btn {
    position: relative;
  }
  .more-btn.running::after,
  .ab-ic .dot {
    content: '';
    position: absolute;
    top: 4px;
    right: 3px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent);
  }
  .tog:focus-visible,
  .chip:focus-visible,
  .play:focus-visible,
  .sheet button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  /* ---- Sheets: rows, switches, sections ---- */
  .sheet.wide {
    width: 340px;
  }
  .sheet {
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .title-note {
    margin-left: 8px;
    font-weight: 500;
    font-size: 12.5px;
    color: var(--muted);
  }
  .row-note {
    display: block;
    font-size: 11.5px;
    color: var(--muted);
    opacity: 0.85;
  }
  .seg-val.hi {
    color: var(--accent) !important;
  }
  .srow {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 44px;
    padding: 4px 0;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .stxt {
    flex: 1;
    min-width: 0;
  }
  .stxt b {
    display: block;
    font: 500 14px var(--font-ui);
  }
  .stxt small {
    display: block;
    font-size: 12px;
    color: var(--muted);
    line-height: 1.35;
  }
  .sw {
    position: relative;
    flex: none;
    width: 40px;
    height: 24px;
    border-radius: 999px;
    background: var(--line-strong);
    transition: background 0.15s;
  }
  .sw::after {
    content: '';
    position: absolute;
    top: 3px;
    left: 3px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.3);
    transition: transform 0.15s;
  }
  .sw.on {
    background: var(--accent);
  }
  .sw.on::after {
    transform: translateX(16px);
  }
  .srow:focus-visible .sw {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .msec + .msec {
    margin-top: 2px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }
  .msec-title {
    margin-bottom: 4px;
    font: 700 11px var(--font-ui);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .group.rows {
    gap: 8px;
    padding-top: 4px;
  }
  .group .row {
    min-height: 44px;
  }
  .ideas-inline {
    margin: -4px -6px 0;
  }
  .inst-full :global(.seg) {
    display: flex;
  }
  .inst-full :global(.seg button) {
    flex: 1;
    height: 36px;
  }

  /* ---- Phones and small tablets: the bottom action bar (html.compact, lib/chrome.svelte.ts) ---- */
  .actionbar {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 36;
    display: flex;
    align-items: stretch;
    gap: 2px;
    /* Five buttons in a thumb's reach, centred on a wide screen. */
    padding: 4px max(8px, env(safe-area-inset-right), calc((100vw - 600px) / 2)) env(safe-area-inset-bottom)
      max(8px, env(safe-area-inset-left), calc((100vw - 600px) / 2));
    background: color-mix(in srgb, var(--bg) 95%, transparent);
    backdrop-filter: saturate(1.4) blur(14px);
    -webkit-backdrop-filter: saturate(1.4) blur(14px);
    box-shadow: 0 -1px 0 var(--line);
    font-family: var(--font-ui);
    transition: transform 0.22s ease;
  }
  .actionbar.away {
    transform: translateY(110%);
  }
  .actionbar button {
    all: unset;
    box-sizing: border-box;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    touch-action: manipulation;
  }
  .actionbar button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .actionbar .ab-btn,
  .actionbar .ab-pace {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    height: 54px;
    border-radius: 12px;
    color: var(--muted);
  }
  .actionbar .ab-btn.open,
  .actionbar .ab-pace.open {
    background: var(--surface-2);
    color: var(--text);
  }
  .ab-ic {
    position: relative;
    display: grid;
    place-items: center;
    height: 24px;
    color: var(--text);
  }
  .ab-v {
    height: 24px;
    display: flex;
    align-items: center;
    font: 650 15px var(--font-ui);
    font-variant-numeric: tabular-nums;
    color: var(--text);
    white-space: nowrap;
  }
  .ab-v.key {
    font-size: 16px;
  }
  .ab-btn.changed .ab-v,
  .ab-btn.changed .ab-ic {
    color: var(--accent);
  }
  .ab-k {
    max-width: 100%;
    font: 600 11px var(--font-ui);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ab-scroll {
    flex: 1.55;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .actionbar .ab-play {
    flex: none;
    display: grid;
    place-items: center;
    width: 46px;
    height: 46px;
    margin-left: 2px;
    border-radius: 50%;
    background: var(--surface-2);
    color: var(--text);
    transition: background 0.15s, color 0.15s;
  }
  .actionbar .ab-scroll.on .ab-play {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .actionbar .ab-scroll.held .ab-play {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .ab-scroll.held .ab-k {
    color: var(--accent);
  }
  .ab-space {
    flex: none;
  }
  /* A phone on its side: little height to spare, so a slimmer bar with the labels beside the values. */
  @media (max-height: 500px) {
    .actionbar .ab-btn,
    .actionbar .ab-pace {
      flex-direction: row;
      gap: 6px;
      height: 42px;
    }
    .actionbar .ab-play {
      width: 38px;
      height: 38px;
    }
    .actionbar {
      padding-top: 2px;
    }
  }

  /* The sheets come up from the bottom, full width, over a soft scrim. */
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 44;
    background: rgb(0 0 0 / 0.28);
    animation: fade 0.16s ease-out;
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
  :global(html.compact) .sheet {
    left: 0;
    right: 0;
    top: auto;
    bottom: 0;
    width: auto;
    max-width: 560px;
    margin: 0 auto;
    max-height: min(82dvh, 720px);
    padding: 10px max(16px, env(safe-area-inset-right)) calc(18px + env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
    border-radius: 18px 18px 0 0;
    animation: rise 0.18s ease-out;
  }
  :global(html.compact) .grip {
    display: block;
    flex: none;
    align-self: center;
    width: 36px;
    height: 4px;
    border-radius: 2px;
    background: var(--line-strong);
  }
  :global(html.compact) .sheet .seg button {
    height: 38px;
    min-width: 44px;
  }
  :global(html.compact) .simp {
    width: 7px;
    height: 7px;
    padding: 0;
    font-size: 0;
    background: var(--accent);
  }
  :global(html.compact) .song {
    padding-top: 12px;
  }
  @media (max-width: 640px) {
    .titlebar {
      flex-direction: column;
      gap: 8px;
    }
    .titles {
      align-self: stretch;
    }
    .actions {
      margin-left: -8px;
    }
    .meta {
      gap: 4px 14px;
      font-size: 13.5px;
    }
  }
  /* The keyboard shortcuts mean nothing on a phone. */
  :global(html.compact) .keys {
    display: none;
  }

  /* Swiping to the next / previous song of a setlist. */
  .swipe-hint {
    position: fixed;
    top: 50%;
    z-index: 37;
    display: flex;
    align-items: center;
    gap: 6px;
    max-width: 62vw;
    padding: 10px 14px;
    border-radius: 999px;
    background: var(--surface);
    box-shadow: 0 8px 28px rgb(0 0 0 / 0.3);
    font: 600 14px var(--font-ui);
    opacity: var(--p);
    pointer-events: none;
    left: 12px;
    transform: translate(calc((var(--p) - 1) * 40px), -50%);
  }
  .swipe-hint.next {
    left: auto;
    right: 12px;
    transform: translate(calc((1 - var(--p)) * 40px), -50%);
  }
  .swipe-hint span {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .swipe-hint.ready {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .toast {
    position: fixed;
    left: 50%;
    bottom: calc(24px + env(safe-area-inset-bottom) + var(--player-h, 0px));
    z-index: 37;
    transform: translateX(-50%);
    max-width: calc(100vw - 32px);
    padding: 9px 16px;
    border-radius: 999px;
    background: var(--surface-2);
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.3);
    font-size: 13.5px;
    white-space: nowrap;
    animation: fade 0.2s ease-out;
    pointer-events: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .actionbar,
    .sheet,
    .scrim {
      transition: none;
      animation: none;
    }
  }
  @media print {
    .actionbar,
    .ab-space,
    .swipe-hint,
    .toast,
    .scrim {
      display: none !important;
    }
  }
</style>
