<script lang="ts">
  // A draft in the notebook: song settings, the structure strip, sections
  // (chord grids, words, notes, recordings), the chord helper, and the
  // backing jam. Saves itself (see lib/write/editor.svelte.ts).
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import ShareDialog from '../components/ShareDialog.svelte';
  import StructureStrip from '../components/write/StructureStrip.svelte';
  import SectionCard from '../components/write/SectionCard.svelte';
  import ChordHelper from '../components/write/ChordHelper.svelte';
  import JamPanel from '../components/write/JamPanel.svelte';
  import ClipList from '../components/write/ClipList.svelte';
  import Recorder from '../components/write/Recorder.svelte';
  import { personName, write } from '../lib/api';
  import { router } from '../lib/router.svelte';
  import { chrome } from '../lib/chrome.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import { playChord, pulse } from '../lib/audio/play';
  import { unlockAudio } from '../lib/audio/engine';
  import { loadChordDb } from '../lib/chorddb';
  import { accidentalsForKey, transposeChord } from '../lib/music';
  import { parseKey, keyName } from '../lib/keys';
  import { rankCapos } from '../lib/capo';
  import { TapTempo, TIME_SIGNATURES, clampBpm } from '../lib/tempo';
  import { ago } from '../lib/backups';
  import { drafts } from '../lib/write/drafts.svelte';
  import { DraftDoc } from '../lib/write/editor.svelte';
  import { fieldsOf, isRefusal } from '../lib/write/store';
  import { Together } from '../lib/write/together.svelte';
  import { collabApi } from '../lib/write/collab-api';
  import { barMover, pinAt, spotOf } from '../lib/write/pins';
  import { kindOf } from '../lib/write/studio/place';
  import { hue, initials } from '../lib/band/logic';
  import { beatsPerBar, chordChanges, lastChord, regrid, setBarCount, transposeStructure } from '../lib/write/grid';
  import { editText, type PastedSection } from '../lib/write/lyrics';
  import WordTools from '../components/write/WordTools.svelte';
  import { lyrics, warmLyrics } from '../lib/lyrics/service.svelte';
  import { dismissHint, dismissedHints, lyricTools, setLyricTab, setLyricToolsOn } from '../lib/lyrics/tools.svelte';
  import type { SongA, SongInput } from '../lib/lyrics/analysis';
  import { diatonic } from '../lib/write/theory';
  import { parseTimeSig } from '../lib/strum';
  import { jam, moveJamBars, renderJamWav, seekJam, setJamLoop, startJam, stopJam } from '../lib/write/jam/engine.svelte';
  import { defaultJam, instanceRange, sectionRange, tempoMapOf, timeline } from '../lib/write/jam/plan';
  import { moveItem, sectionAdded, sectionRemoved } from '../lib/write/arrange/arrangement';
  import { sectionLabel } from '../lib/write/content';
  import StageSelect from '../components/write/album/StageSelect.svelte';
  import BriefSheet from '../components/write/album/BriefSheet.svelte';
  import SoundSheet from '../components/write/album/SoundSheet.svelte';
  import { albumApi } from '../lib/write/album/api';
  import { albums } from '../lib/write/album/albums.svelte';
  import { factsOfDraft, sectionWithout } from '../lib/write/album/facts';
  import { change } from '../lib/write/session/done';
  import { session } from '../lib/write/session/session.svelte';
  import { loadLeft, saveLeft } from '../lib/write/studio/tracking';
  import { songStage, STALE_MIX, staleMix } from '../lib/write/album/stage';
  import { applyTemplate } from '../lib/write/album/template';
  import type { SoundTemplate } from '../lib/write/album/types';
  import { kindLabel, sourceOf, type Clip, type DraftComment, type DraftFields, type Section, type SectionKind, type TrackKind } from '../lib/write/types';
  import type { Recording } from '../lib/write/capture.svelte';
  import type { ChordUse, ListenSource } from '../components/listen/ListenPanel.svelte';
  import { mergeChords } from '../lib/listen/result';
  import { transposeRiff } from '../lib/listen/riffedit';
  import type { Riff } from '../lib/write/types';
  import type { TakeInfo } from '../lib/write/studio/studio.svelte';
  import { auth } from '../lib/auth.svelte';

  let { id }: { id: number } = $props();

  let doc = $state<DraftDoc | null>(null);
  let error = $state('');
  let currentId = $state('');
  let brush = $state<string | null>(null);
  let picked = $state<string | null>(null);
  let sharing = $state(false);
  let exporting = $state(false);
  let helperOpen = $state(false);
  let moveChords = $state(true);
  let online = $derived(canReachServer());

  // ---- the album it's on, and sound templates ----
  let briefing = $state(false);
  let sounding = $state(false);
  let onAlbums = $derived(albums.with(id));
  albums.load().catch(() => {});
  async function albumWord(w: string) {
    try {
      albums.put(await albumApi.patch(onAlbums[0].id, { add_words: [w] }));
    } catch (e) {
      error = (e as Error).message;
    }
  }
  function applySound(t: SoundTemplate) {
    if (studio?.rec) return;
    doc?.edit((x) => applyTemplate(x.structure, t.setup));
    studio?.syncDoc();
    sounding = false;
  }

  const draftId = untrack(() => id); // the page is re-created for another draft (App's {#key})
  let together = $state.raw<Together | null>(null);
  /** Edits made here that can't be sent any more. */
  let orphan = $state.raw<DraftFields | null>(null);
  function opened(d: DraftDoc) {
    doc = d;
    currentId = d.fields.structure.sections[0]?.id ?? '';
    d.busy = busy;
    d.around = around;
    together = new Together(d);
    together.setMe(auth.user?.id ?? 0);
  }
  drafts
    .load(
      draftId,
      (l) => !gone && opened(new DraftDoc(l.draft, l)),
      (d, l) => {
        if (gone) return;
        if (l?.refused) orphan = fieldsOf(l.draft);
        if (doc) doc.takeIn(d);
        else opened(new DraftDoc(d));
        // What was on this device wasn't the latest: what others did, or another device, isn't this session's.
        if (!known && !l?.pending) session.rebase(draftId, seen()!, change);
      },
    )
    .catch(async (e) => {
      if (isRefusal(e)) {
        orphan = (await drafts.local(draftId))?.refused ? fieldsOf((await drafts.local(draftId))!.draft) : null;
        if (doc) doc.lock();
        error = 'This draft is gone, or not shared with you any more.';
      } else error = (e as Error).message;
    });

  // ---- others' changes coming in ----

  let pressed = false;
  /** Not the moment to change the song under someone: recording, dragging, typing a chord into a bar. */
  const busy = () => !!studio?.rec || pressed || !!document.activeElement?.closest('[data-hold]');
  /** Around others' changes going in: the cursor stays where it was in its line, what's playing where it was in the song. */
  function around(next: DraftFields) {
    const now = timeline(next.structure, next.time_signature, next.bpm ?? 90);
    moveJamBars(id, barMover(tl, now));
    const el = document.activeElement;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || el.selectionStart === null) return () => {};
    const { value, selectionStart: a, selectionEnd: b, selectionDirection: dir } = el;
    return () =>
      void tick().then(() => {
        if (document.activeElement !== el || el.value === value) return;
        // Changed before the cursor: along with it.
        let p = 0;
        while (p < value.length && value[p] === el.value[p]) p++;
        const by = el.value.length - value.length;
        const at = (x: number) => Math.max(0, x > p ? x + by : x);
        el.setSelectionRange(at(a), at(b ?? a), dir ?? undefined);
      });
  }
  const letGo = () => {
    pressed = false;
    setTimeout(() => doc?.settle());
  };
  $effect(() => {
    if (!studio?.rec) untrack(() => doc?.settle());
  });
  // Back online: what's waiting goes at once.
  $effect(() => {
    if (online) untrack(() => (doc?.flush(), together?.poke()));
  });
  $effect(() => {
    if (doc?.orphan) orphan = doc.orphan;
  });
  async function keepMine() {
    if (!orphan) return;
    try {
      const s = JSON.parse(JSON.stringify(orphan.structure)) as DraftFields['structure'];
      // (The recordings belong to the other song.)
      delete s.tracks;
      const d = await write.createDraft({ ...orphan, title: `${orphan.title || 'Untitled idea'} (mine)`, structure: s });
      await drafts.forget(draftId);
      orphan = null;
      router.go(`/write/${d.id}`);
    } catch (e) {
      error = (e as Error).message;
    }
  }

  // ---- comments, parts, versions: beside the song ----

  let Panel = $state<typeof import('../components/write/together/Panel.svelte').default | null>(null);
  $effect(() => {
    if (together?.tab && !Panel)
      import('../components/write/together/Panel.svelte').then(
        (m) => (Panel = m.default),
        (e) => ((error = (e as Error).message), together && (together.tab = null)),
      );
  });
  /** Open comments on a section, whichever time through. */
  const sectionThreads = (sid: string) => together?.open.filter((t) => spotOf(t.pin, tl)?.sectionId === sid) ?? [];
  function talkAbout(sid: string) {
    const there = sectionThreads(sid);
    if (there.length) together?.showThread(there[0].id);
    const r = sectionRange(tl, sections.findIndex((s) => s.id === sid));
    if (!r || !doc || !together) return;
    const first = instanceRange(tl, tl[r[0]].inst) ?? r;
    // The box is ready to write about it, either way.
    if (there.length) together.pin = pinAt(doc.fields.structure, tl, first[0], first[1]);
    else together.commentOn(pinAt(doc.fields.structure, tl, first[0], first[1]));
  }
  function jumpTo(bar: number, start: boolean) {
    seekJam(bar);
    jam.cursor = bar;
    const b = tl[bar];
    if (b) {
      currentId = b.sectionId;
      if (view === 'write') document.getElementById(`sec-${b.sectionId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    if (start && !playing && !studio?.rec) void play(bar);
  }
  /** Playing along to someone else's song, to send them a part. */
  async function recordPart(kind: TrackKind, ask?: DraftComment) {
    unlockAudio();
    if (chrome.phone && together) together.tab = null;
    await openStudio();
    if (!studio) return;
    studio.onpart = () => void together?.refresh();
    const at = ask?.pin ? spotOf(ask.pin, tl) : null;
    if (at) jam.cursor = at.from;
    studio.startPart(kind, ask?.id);
  }
  $effect(() => {
    // Parts recorded before a reload, still to be sent.
    if (studio) studio.onpart = () => void together?.refresh();
  });
  /** What others did since the last visit, in a line or two. */
  let sinceLast = $derived.by(() => {
    const d = together?.data;
    if (!together?.summary || !d || !d.seen_at) return null;
    const nc = d.comments.filter(together.isNew).length;
    const np = d.parts.filter((p) => !p.mine && together!.canEdit && together!.isNewPart(p)).length;
    const answers = d.parts.filter((p) => p.mine && p.status !== 'new' && together!.isNewPart(p));
    if (!nc && !np && !answers.length && !d.since.length) return null;
    return { at: d.seen_at, changes: d.since, comments: nc, parts: np, answers };
  });

  onMount(() => {
    loadChordDb('guitar').catch(() => {});
    const leave = () => {
      void doc?.flush();
      if (together) collabApi.leave(id);
    };
    const back = () => void (document.visibilityState === 'visible' && together?.poke());
    addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', back);
    return () => {
      removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', back);
    };
  });
  // ---- the recorder: loads when the draft has recorded tracks (or may), or Arrange opens ----

  type StudioUI = typeof import('../components/write/studio/index');
  let ui = $state.raw<StudioUI | null>(null);
  let studio = $state.raw<InstanceType<StudioUI['Studio']> | null>(null);
  let studioLoading: Promise<void> | null = null;
  let gone = false;
  let mixdown = $state(false);
  let roughing = $state(false);
  let mixerOpen = $state(false);
  // Recording the parts one after another, full screen. In the address, so a reload comes back to it.
  let tracking = $state(false);
  async function startTracking() {
    unlockAudio();
    if (playing) stopJam();
    if (studio?.part || studio?.rec) return;
    await openStudio();
    if (!studio || !canTrack) return;
    tracking = true;
    router.go(`/write/${draftId}?tracking=1`, true);
  }
  function stopTracking() {
    tracking = false;
    router.go(`/write/${draftId}`, true);
  }
  function openStudio(): Promise<void> {
    return (studioLoading ??= import('../components/write/studio/index')
      .then((m) => {
        if (gone || !doc) return;
        ui = m;
        studio = new m.Studio(doc, { owner: id, source });
      })
      .catch((e) => {
        studioLoading = null;
        error = `The recorder didn't load: ${(e as Error).message}`;
      }));
  }
  $effect(() => {
    if (!doc) return;
    const st = doc.fields.structure;
    if (view === 'arrange' || together?.waitingParts.some((p) => p.mine) || st.tracks?.length || localStorage.getItem(`tbn-takes-${auth.user?.id}`)) untrack(openStudio);
  });

  onDestroy(() => {
    gone = true;
    together?.stop();
    studio?.dispose();
    doc?.flush();
    doc?.dispose();
    if (jam.owner === id) stopJam();
    setJamLoop(null);
  });

  let f = $derived(doc?.fields);
  let facts = $derived(f && doc ? factsOfDraft(doc.meta, f) : null);
  let stage = $derived(f && facts ? songStage({ stage: f.stage, facts }) : null);
  let sections = $derived(f?.structure.sections ?? []);
  let beats = $derived(beatsPerBar(f?.time_signature));
  let readOnly = $derived(!doc || doc.readOnly);
  let keyChords = $derived(f ? diatonic(f.key || 'C').map((c) => c.name) : []);
  let current = $derived(sections.find((s) => s.id === currentId) ?? sections[0]);
  let tl = $derived(f ? timeline(f.structure, f.time_signature, f.bpm ?? 90) : []);
  // Where every bar is in seconds (tempo and meter changes, ritardandos, holds).
  let map = $derived(tempoMapOf(tl));
  let playing = $derived(jam.playing && jam.owner === id);
  let canTrack = $derived(!readOnly && !!doc?.fields.structure.tracks?.length && tl.length > 0);
  let asked = $state(untrack(() => router.query.has('tracking')));

  // ---- a working session (lib/write/session/): sent here for one thing, and what comes of it ----
  const known = untrack(() => !!session.active?.songs[draftId]);
  const seen = () => (f && facts ? { title: f.title || 'Untitled', stage: f.stage, facts } : null);
  $effect(() => {
    const now = seen();
    if (!now || !session.active) return;
    const { created_at } = doc!.meta;
    untrack(() => {
      if (Date.parse(created_at) > session.active!.started - 120_000) session.made(draftId, now.title);
      session.saw(draftId, now, change);
    });
  });
  $effect(() => {
    session.busy = studio?.rec ? 'recording' : playing ? 'playing' : '';
  });
  onDestroy(() => (session.busy = ''));
  /** Opened again for another part. */
  let trackingRun = $state(0);
  $effect(() => {
    if (!doc || router.path !== `/write/${draftId}`) return;
    const go = router.query.get('go');
    const part = router.query.get('part');
    if (go) untrack(() => land(go));
    else if (part)
      untrack(() => {
        const l = loadLeft(draftId);
        saveLeft(draftId, { ...l, track: part, item: l.track === part ? l.item : '', skipped: l.skipped.filter((k) => !k.startsWith(`${part}@`)) });
        router.go(`/write/${draftId}?tracking=1`, true);
        trackingRun++;
        asked = true;
      });
  });
  function land(go: string) {
    tracking = mixdown = roughing = sounding = briefing = false;
    router.go(`/write/${draftId}`, true);
    const arranging = ['arrange', 'tracks', 'rough', 'mix', 'listen', 'practise'].includes(go);
    view = arranging ? 'arrange' : 'write';
    if (go === 'mix' || go === 'rough') mixerOpen = true;
    if (go === 'rough' && !readOnly) void openStudio().then(() => (roughing = true));
    if (go === 'tracks' && !f!.structure.tracks?.length && !readOnly) sounding = true;
    if (arranging) return;
    if (go === 'words' || go === 'chords') {
      setLyricTab(go);
      if (go === 'words') void warmLyrics();
      currentId = sectionWithout(f!.structure, go) ?? currentId;
    }
    // (Once it's drawn.)
    setTimeout(() => {
      const at = document.querySelector<HTMLElement>(go === 'decide' ? '.mix' : go === 'sections' ? '.sections .add, .add' : `#sec-${CSS.escape(currentId)}`);
      at?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (go === 'words') [...(at?.querySelectorAll<HTMLInputElement>('.words input') ?? [])].at(-1)?.focus({ preventScroll: true });
    }, 120);
  }
  $effect(() => {
    if (asked && studio && canTrack) {
      asked = false;
      tracking = true;
    }
  });
  let playBar = $derived(playing && jam.bar >= 0 ? tl[jam.bar] : undefined);
  // Write (sections) or Arrange (the song as played): remembered per device.
  let view = $state<'write' | 'arrange'>(untrack(() => (localStorage.getItem('tbn-draft-view') === 'arrange' ? 'arrange' : 'write')));
  let ArrangeView = $state<typeof import('../components/write/arrange/ArrangeView.svelte').default | null>(null);
  $effect(() => {
    localStorage.setItem('tbn-draft-view', view);
    if (view === 'arrange' && !ArrangeView)
      import('../components/write/arrange/ArrangeView.svelte').then(
        (m) => (ArrangeView = m.default),
        (e) => (error = (e as Error).message),
      );
  });
  // The length saved with the draft (setlists, the library): from the tempo map.
  $effect(() => {
    if (doc) doc.duration = (x) => tempoMapOf(timeline(x.structure, x.time_signature, x.bpm ?? 90)).total;
  });
  let loopOn = $derived(!!jam.loop);
  let bpm = $derived(f?.bpm ?? 90);
  // "What next" follows the chord at the cursor, else the last one written.
  let lastWritten = $derived.by(() => {
    if (!f) return null;
    for (let i = sections.length - 1; i >= 0; i--) {
      const s = sourceOf(f.structure, sections[i]);
      const c = chordChanges(s.chords).at(-1) ?? s.lyrics.flatMap((l) => l.chords.map((x) => x.chord)).at(-1);
      if (c) return c;
    }
    return null;
  });

  // The chord ringing into each section (shown faint in a grid's first empty cells).
  let carries = $derived.by(() => {
    const out = new Map<string, string | null>();
    let c: string | null = null;
    for (const s of sections) {
      out.set(s.id, c);
      const src = f ? sourceOf(f.structure, s) : s;
      c = lastChord(src.chords, c);
    }
    return out;
  });

  let clipsBy = $derived.by(() => {
    const m = new Map<string, Clip[]>();
    const ids = new Set(sections.map((s) => s.id));
    for (const c of doc?.meta.clips ?? []) {
      const k = ids.has(c.section_id) ? c.section_id : '';
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    return m;
  });

  // Keep the loop on the section being edited (the Write view; Arrange loops what's dragged).
  $effect(() => {
    if (tracking || view !== 'write' || !jam.loop || !current) return;
    const idx = sections.indexOf(current);
    const r = sectionRange(tl, idx);
    untrack(() => {
      if (r && (r[0] !== jam.loop?.[0] || r[1] !== jam.loop?.[1])) setJamLoop(r);
    });
  });

  // ---- lyric tools ----

  let analysis = $state<SongA | null>(null);
  let dismissed = $state(dismissedHints(untrack(() => id)));
  let analyzeSeq = 0;

  // Labels as a person reads them: "Verse 2" when there's more than one verse.
  function songInput(): SongInput | null {
    if (!f) return null;
    const counts = new Map<string, number>();
    for (const s of sections) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
    const seen = new Map<string, number>();
    const out: SongInput = { title: f.title, bpm: f.bpm ?? 90, timeSig: f.time_signature || '4/4', sections: [] };
    for (const s of sections) {
      const n = (seen.get(s.kind) ?? 0) + 1;
      seen.set(s.kind, n);
      if (s.of) continue;
      const label = s.name || (counts.get(s.kind)! > 1 ? `${kindLabel(s.kind)} ${n}` : kindLabel(s.kind));
      out.sections.push({ id: s.id, kind: s.kind, label, bars: s.chords.length, lines: s.lyrics.map((l) => ({ text: l.text, chords: l.chords.map((c) => c.at) })) });
    }
    return out;
  }

  // Looked at again a moment after each edit (in the worker; the newest answer wins).
  $effect(() => {
    if (!lyricTools.on) {
      analysis = null;
      return;
    }
    const song = songInput();
    if (!song) return;
    const n = ++analyzeSeq;
    const t = setTimeout(() => {
      lyrics({ type: 'analyze', song })
        .then((a) => {
          if (n === analyzeSeq) analysis = a;
        })
        .catch(() => {});
    }, 150);
    return () => clearTimeout(t);
  });

  // A double-click on a word: show the words panel.
  let lastReveal = untrack(() => lyricTools.reveal);
  $effect(() => {
    const r = lyricTools.reveal;
    if (r === lastReveal) return;
    lastReveal = r;
    setLyricTab('words');
    if (chrome.phone || chrome.compact) helperOpen = true;
  });

  function hintsFor(sid: string) {
    return (analysis?.sections[sid]?.hints ?? []).filter((h) => !dismissed.has(h.id));
  }

  /** A word from the words panel: replaces the selection, or goes in at the caret. */
  function insertWord(w: string) {
    const t = lyricTools.target;
    if (!t || !doc || readOnly) return;
    const sec = sections.find((s) => s.id === t.section);
    if (!sec || sec.of) return;
    const text = sec.lyrics[t.line]?.text ?? '';
    const a = Math.min(t.start, text.length);
    const b = Math.min(Math.max(t.end, a), text.length);
    let ins = w;
    if (a === b) {
      if (a > 0 && !/\s$/.test(text.slice(0, a))) ins = ' ' + ins;
      if (b < text.length && !/^\s/.test(text.slice(b))) ins += ' ';
    }
    const caret = a + ins.length;
    editSection(t.section, (s) => {
      while (s.lyrics.length <= t.line) s.lyrics.push({ text: '', chords: [] });
      s.lyrics[t.line] = editText(s.lyrics[t.line], text.slice(0, a) + ins + text.slice(b));
    });
    lyricTools.target = { ...t, start: caret, end: caret };
    lyricTools.focus = { section: t.section, line: t.line, caret, n: (lyricTools.focus?.n ?? 0) + 1 };
  }

  function setBank(words: string[]) {
    doc?.edit((x) => {
      x.structure.words = words.length ? words : undefined;
    });
  }

  function toggleTools() {
    setLyricToolsOn(!lyricTools.on);
    if (lyricTools.on) warmLyrics();
  }
  onMount(() => {
    if (lyricTools.on || lyricTools.tab === 'words') warmLyrics();
  });

  // ---- editing ----

  function editSection(sid: string, change: (s: Section) => void, group = '') {
    doc?.editSection(sid, change, group ? `${sid}:${group}` : '');
  }

  function newSection(kind: SectionKind, after = sections.length - 1): Section {
    const s: Section = { id: doc!.newId(), name: '', kind, chords: Array.from({ length: 4 }, () => Array.from({ length: beats }, () => '')), lyrics: [], repeat: 1 };
    const prev = sections[after]?.id;
    doc!.edit((x) => {
      x.structure.sections.splice(after + 1, 0, s);
      // Arranged: it's played after the last time the one before it is.
      sectionAdded(x.structure, s.id, prev);
    });
    currentId = s.id;
    setTimeout(() => document.getElementById(`sec-${s.id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 50);
    return s;
  }

  function duplicate(s: Section) {
    const i = sections.indexOf(s);
    const copy: Section = { ...structuredClone($state.snapshot(s)), id: doc!.newId(), name: s.name ? `${s.name} 2` : '' };
    doc!.edit((x) => {
      x.structure.sections.splice(i + 1, 0, copy);
      sectionAdded(x.structure, copy.id, s.id);
    });
    currentId = copy.id;
  }

  function remove(s: Section) {
    const has = s.chords.some((b) => b.some(Boolean)) || s.lyrics.some((l) => l.text.trim());
    if (has && !confirm(`Delete ${sectionLabel(s)}? (Undo brings it back.)`)) return;
    doc!.edit((x) => {
      x.structure.sections = x.structure.sections.filter((y) => y.id !== s.id);
      for (const y of x.structure.sections) if (y.of === s.id) y.of = undefined;
      sectionRemoved(x.structure, s.id);
    });
  }

  function move(from: number, to: number) {
    if (to < 0 || to >= sections.length) return;
    doc!.edit((x) => {
      const [s] = x.structure.sections.splice(from, 1);
      x.structure.sections.splice(to, 0, s);
    });
  }

  function pasteSections(into: Section, secs: PastedSection[]) {
    const idx = sections.indexOf(into);
    const empty = !into.chords.some((b) => b.some(Boolean)) && !into.lyrics.some((l) => l.text.trim());
    doc!.edit((x) => {
      const list = x.structure.sections;
      let at = idx;
      secs.forEach((p, k) => {
        if (k === 0 && empty) {
          const s = list[idx];
          s.kind = p.name ? p.kind : s.kind;
          s.name = p.name || s.name;
          s.chords = p.chords.length ? p.chords : [];
          s.lyrics = p.lyrics;
          return;
        }
        const prev = list[at].id;
        const nid = newIdIn(list);
        list.splice(++at, 0, { id: nid, name: p.name, kind: p.kind, chords: p.chords, lyrics: p.lyrics, repeat: 1 });
        sectionAdded(x.structure, nid, prev);
      });
    });
  }
  const newIdIn = (list: Section[]) => {
    for (;;) {
      const s = Math.random().toString(36).slice(2, 8);
      if (!list.some((x) => x.id === s)) return s;
    }
  };

  function insertProgression(chords: string[]) {
    const s = current ?? newSection('verse');
    if (s.of) return;
    editSection(s.id, (x) => {
      // Fill empty trailing bars first, then add.
      let i = x.chords.length;
      while (i > 0 && !x.chords[i - 1].some(Boolean)) i--;
      x.chords = x.chords.slice(0, i);
      for (const c of chords) x.chords.push([c, ...Array.from({ length: beats - 1 }, () => '')]);
    });
  }

  // ---- song settings ----

  function setKey(next: string) {
    if (!doc || !f) return;
    const a = parseKey(f.key);
    const b = parseKey(next);
    doc.edit((x) => {
      if (moveChords && a && b) {
        const semis = (((b.pc - a.pc) % 12) + 18) % 12 - 6;
        x.structure = transposeStructure(x.structure, semis, accidentalsForKey(next) ?? 'sharp');
        // Riffs move with the key too (refingered).
        x.structure.sections = x.structure.sections.map((sec) => (sec.riffs?.length ? { ...sec, riffs: sec.riffs.map((r) => transposeRiff(r, semis)) } : sec));
      }
      x.key = next;
    });
  }

  function setCapo(c: number) {
    if (!doc || !f) return;
    const diff = f.capo - c;
    doc.edit((x) => {
      // Same sound, other shapes: the chords move the other way.
      x.structure = transposeStructure(x.structure, diff, 'sharp');
      if (x.key) x.key = transposeChord(x.key, diff, accidentalsForKey(x.key) ?? 'sharp');
      x.capo = c;
    });
  }

  let capoTips = $derived.by(() => {
    if (!f) return [];
    const all = sections.flatMap((s) => chordChanges(s.chords).concat(s.lyrics.flatMap((l) => l.chords.map((c) => c.chord))));
    if (!all.length) return [];
    const sounding = [...new Set(all.filter((c) => c !== 'N.C.'))].map((c) => transposeChord(c, f.capo, 'sharp'));
    return rankCapos((c) => sounding.map((x) => transposeChord(x, -c, 'sharp')), 7)
      .filter((o) => o.capo !== f.capo)
      .slice(0, 2);
  });

  function setTimeSig(ts: string) {
    const n = beatsPerBar(ts);
    doc?.edit((x) => {
      x.time_signature = ts;
      for (const s of x.structure.sections) s.chords = regrid(s.chords, n);
    });
  }

  const tapper = new TapTempo();
  function tap() {
    const v = tapper.tap(performance.now());
    if (v) doc?.edit((x) => (x.bpm = Math.round(v)), 'bpm');
  }

  const KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

  // ---- jam ----

  function source() {
    const d = doc!;
    return { structure: d.fields.structure, bpm: d.fields.bpm ?? 90, timeSig: d.fields.time_signature, feel: d.fields.feel, capo: d.fields.capo };
  }

  let starting = 0;
  async function play(from?: number) {
    if (!doc) return;
    const n = ++starting;
    if (doc.fields.structure.tracks?.length) {
      // The browser only lets sound start from the click itself.
      unlockAudio();
      await openStudio();
      // Recordings on slow connections: the jam doesn't wait for ever.
      await Promise.race([studio?.prepare(), new Promise((r) => setTimeout(r, 15_000))]);
      if (n !== starting || gone || !doc) return;
    } else await studio?.prepare();
    const extra = studio?.extra() ?? undefined;
    const j = doc.fields.structure.jam ?? defaultJam();
    const ok = startJam({ owner: id, source, settings: () => doc?.fields.structure.jam, countIn: j.count_in, from, extra });
    if (!ok && !tl.length) error = 'Add some chords to jam along with.';
  }

  function toggleLoop() {
    if (jam.loop) return setJamLoop(null);
    const idx = current ? sections.indexOf(current) : 0;
    const r = sectionRange(tl, idx);
    if (r) {
      setJamLoop(r);
      if (!playing) jam.cursor = r[0];
    }
  }

  function step(by: number) {
    const now = playing ? Math.max(0, jam.bar) : jam.cursor;
    const b = Math.max(0, Math.min(tl.length - 1, now + by));
    seekJam(b);
    const bar = tl[b];
    if (bar) currentId = bar.sectionId;
  }

  async function exportWav() {
    if (!doc) return;
    if (doc.fields.structure.tracks?.length) {
      await openStudio();
      mixdown = true;
      return;
    }
    exporting = true;
    try {
      // Looping a section: just that (handy for a riff to send round); else the whole draft.
      const blob = await renderJamWav(source(), doc.fields.structure.jam, jam.loop ? { from: jam.loop[0], to: jam.loop[1] } : {});
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${(doc.fields.title || 'jam').replace(/[\\/:*?"<>|]+/g, '')} (jam).wav`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } finally {
      exporting = false;
    }
  }

  function hear(chord: string, el: Element) {
    if (playChord(chord, 'guitar', f?.capo ?? 0)) pulse(el);
  }

  // ---- recordings ----

  async function record(sectionId: string, r: Recording) {
    const c = await write.uploadClip(r.blob, { song_id: id, section_id: sectionId, duration_ms: r.durationMs });
    if (doc) doc.meta = { ...doc.meta, clips: [...doc.meta.clips, c] };
  }
  // ---- Listen (its panel and engine load on first use) ----

  // A riff lane from a score in the library (its dialog loads on first use).
  let TabImport = $state<typeof import('../components/write/TabImport.svelte').default | null>(null);
  let importFor = $state<string | null>(null);
  async function openImport(sid: string) {
    try {
      TabImport ??= (await import('../components/write/TabImport.svelte')).default;
      importFor = sid;
    } catch (e) {
      error = (e as Error).message;
    }
  }
  function importRiff(r: Riff) {
    const sid = importFor;
    importFor = null;
    if (!sid) return;
    editSection(sid, (x) => {
      x.riffs = [...(x.riffs ?? []), r].slice(0, 4);
      if (!x.of && x.chords.length < r.bars) x.chords = setBarCount(x.chords, Math.min(64, r.bars), beats);
    });
  }

  let ListenPanel = $state<typeof import('../components/listen/ListenPanel.svelte').default | null>(null);
  let listenFor = $state<string | null>(null);
  // A take sent to Listen from the timeline: a source of its own, to the section it was played in.
  let listenTake = $state<{ source: ListenSource; url: string } | null>(null);
  async function listenToTake(t: TakeInfo) {
    try {
      const b = await studio?.audio(t);
      if (!b) throw new Error('That recording’s audio can’t be fetched now.');
      const url = URL.createObjectURL(b);
      listenTake = { url, source: { id: 'take-' + t.uid, name: `${t.name} · ${Math.round(t.seconds)} s`, url, group: 'Recorded tracks' } };
      const item = t.rec.item && tl.find((x) => x.instId === t.rec.item);
      await openListen(item ? item.sectionId : (current?.id ?? sections[0]?.id));
    } catch (e) {
      error = (e as Error).message;
    }
  }
  function closeListen() {
    listenFor = null;
    if (listenTake) URL.revokeObjectURL(listenTake.url);
    listenTake = null;
  }
  let listenSection = $derived(listenFor ? sections.find((s) => s.id === listenFor) : undefined);
  // Listen's grid: the tempo and meter the section is first played at (the tempo map's).
  let listenBar = $derived(listenFor ? tl.find((b) => b.sectionId === listenFor) : undefined);
  let listenSources = $derived.by((): ListenSource[] => {
    if (!listenFor) return [];
    const newest = (a: Clip, b: Clip) => b.created_at.localeCompare(a.created_at);
    const mine = (clipsBy.get(listenFor) ?? []).slice().sort(newest);
    const rest = (doc?.meta.clips ?? []).filter((c) => !mine.includes(c)).sort(newest);
    const label = (c: Clip) => `${c.name} · ${Math.round(c.duration_ms / 1000)} s`;
    return [
      ...(listenTake ? [listenTake.source] : []),
      ...mine.map((c) => ({ id: String(c.id), name: label(c), url: c.url, group: 'This section’s recordings' })),
      ...rest.map((c) => ({ id: String(c.id), name: label(c), url: c.url, group: 'Other recordings in this draft' })),
    ];
  });

  async function openListen(sid: string) {
    try {
      ListenPanel ??= (await import('../components/listen/ListenPanel.svelte')).default;
      listenFor = sid;
    } catch (e) {
      error = (e as Error).message;
    }
  }

  function listenChords(chords: string[][], use: ChordUse) {
    const s = listenSection;
    if (!s) return;
    // A section that plays another's chords: they go there.
    const into = s.of ? (sections.find((x) => x.id === s.of) ?? s) : s;
    editSection(into.id, (x) => {
      x.chords = mergeChords(x.chords, chords, { ...use, cells: beats });
    });
  }

  function listenRiff(r: Riff) {
    if (!listenFor) return;
    editSection(listenFor, (x) => {
      // A new lane (or, with four already, in place of the last).
      const list = [...(x.riffs ?? [])];
      if (list.length >= 4) list[list.length - 1] = r;
      else list.push(r);
      x.riffs = list;
      // The section is at least as long as the riff (it loops over the section).
      if (!x.of && x.chords.length < r.bars) x.chords = setBarCount(x.chords, Math.min(64, r.bars), beats);
    });
  }

  function setClips(sectionKey: string, list: Clip[]) {
    if (!doc) return;
    const other = doc.meta.clips.filter((c) => (clipsBy.get(sectionKey) ?? []).every((x) => x.id !== c.id));
    doc.meta = { ...doc.meta, clips: [...other, ...list] };
  }

  // ---- promote ----

  async function promote(toDraft: boolean) {
    if (!doc) return;
    await doc.flush();
    const msg = toDraft
      ? 'Take it back into the notebook? It stays in your library, marked as a draft, and stops showing up for friends and bands that see your library.'
      : 'Make it a song? It shows up in your library like any song, for whoever you share your library with, and on your friends’ feed.';
    if (!confirm(msg)) return;
    try {
      const d = await write.promote(id, toDraft);
      doc.takeIn(d);
    } catch (e) {
      error = (e as Error).message;
    }
  }

  // ---- shortcuts (desktop) ----

  function typing(t: EventTarget | null) {
    const el = t as HTMLElement | null;
    return !!el?.closest?.('input, textarea, select, [contenteditable]');
  }
  function onkey(e: KeyboardEvent) {
    if (!doc || tracking) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z' && !typing(e.target)) {
      e.preventDefault();
      if (e.shiftKey) doc.redo();
      else doc.undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y' && !typing(e.target)) {
      e.preventDefault();
      doc.redo();
      return;
    }
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      doc.flush();
      return;
    }
    if (typing(e.target) || mod || e.altKey || view === 'arrange') return;
    if ((e.target as HTMLElement | null)?.closest?.('[role="application"]')) return;
    const inGrid = !!(e.target as HTMLElement | null)?.closest?.('[role="grid"]');
    if (e.key === ' ') {
      e.preventDefault();
      if (playing) stopJam();
      else play();
    } else if (e.key === 'l' || e.key === 'L') {
      toggleLoop();
    } else if (e.key === 'ArrowLeft' && !inGrid) {
      e.preventDefault();
      step(-1);
    } else if (e.key === 'ArrowRight' && !inGrid) {
      e.preventDefault();
      step(1);
    } else if (e.key === 'Escape') {
      brush = null;
    } else if (/^[1-7]$/.test(e.key) && !inGrid && keyChords[Number(e.key) - 1]) {
      const c = keyChords[Number(e.key) - 1];
      brush = brush === c ? null : c;
      playChord(c, 'guitar', f?.capo ?? 0);
    }
  }

  let saveLabel = $derived.by(() => {
    switch (doc?.save) {
      case 'saving':
        return 'Saving…';
      case 'dirty':
        return 'Editing';
      case 'offline':
        return 'Saved on this device';
      case 'error':
        return "Couldn't save";
      default:
        return doc?.savedAt ? 'Saved' : 'All saved';
    }
  });
</script>

<svelte:window onkeydown={onkey} onpointerdown={() => (pressed = true)} onpointerup={letGo} onpointercancel={letGo} onfocusout={() => setTimeout(() => doc?.settle())} />

{#snippet mixer()}
  {#if ui && studio}<ui.Mixer {studio} {readOnly} onrough={() => (roughing = true)} onmixdown={() => (mixdown = true)} />{/if}
{/snippet}
{#snippet record_()}
  {#if ui && studio}
    {#if studio.part}<ui.PartBar {studio} {playing} {online} onplay={(from) => play(from)} onstop={stopJam} onsent={() => together?.show('parts')} />{/if}
    <ui.RecordBar {studio} {online} />
  {/if}
{/snippet}

{#if tracking && ui && studio}{#key trackingRun}<ui.Tracking {studio} {online} onclose={stopTracking} />{/key}{/if}
{#if !doc || doc.gone}
  <div class="page">
    {#if error || doc?.gone}<p class="note">{error || 'This draft is gone, or not shared with you any more.'}</p>{:else}<p class="muted">Opening…</p>{/if}
    {#if orphan}<p><button class="btn" onclick={keepMine}>Keep what I’d written as a new draft</button></p>{/if}
    <a class="btn" href="/write">Back to the notebook</a>
  </div>
{:else if f}
  <div class="editor" class:phone={chrome.phone} class:arranging={view === 'arrange'}>
    <div class="top">
      <a class="btn ghost icon back" href="/write" title="Notebook"><Icon name="notebook" /></a>
      <input
        class="title"
        value={f.title}
        maxlength="120"
        aria-label="Title"
        placeholder="Untitled idea"
        readonly={readOnly}
        oninput={(e) => doc!.edit((x) => (x.title = (e.currentTarget as HTMLInputElement).value), 'title')}
      />
      {#if stage}<StageSelect at={stage} disabled={readOnly} onset={(v) => doc!.edit((x) => (x.stage = v))} />{/if}
      {#if onAlbums.length}
        <button class="btn ghost onalbum" title="The album’s brief" onclick={() => (briefing = true)}><Icon name="disc" size={15} /><span>{onAlbums[0].title}</span></button>
      {/if}
      <span class="saved" class:warn={doc.save === 'error'} class:off={doc.save === 'offline'} title={doc.error || ''}>{saveLabel}</span>
      <span class="grow"></span>
      <button class="btn ghost icon" title="Undo (⌘Z)" disabled={!doc.canUndo} onclick={() => doc!.undo()}><Icon name="undo" /></button>
      <button class="btn ghost icon" title="Redo (⇧⌘Z)" disabled={!doc.canRedo} onclick={() => doc!.redo()}><Icon name="redo" /></button>
      <button class="btn ghost icon" title="Earlier versions" disabled={!online} onclick={() => (together?.tab === 'history' ? (together.tab = null) : together?.show('history'))}><Icon name="clock" /></button>
      {#if together?.active}
        {#each together.here.slice(0, 4) as p (p.id)}<span class="here" title="{personName(p)} has it open too" style="--h:{hue('u' + p.id)}">{initials(personName(p))}</span>{/each}
        <button
          class="btn ghost talk"
          class:on={together.tab === 'comments' || together.tab === 'parts'}
          title="Comments and parts"
          onclick={() => {
            const t = together!;
            if (t.tab === 'comments' || t.tab === 'parts') t.tab = null;
            else t.show(t.waitingParts.length && !t.open.length ? 'parts' : 'comments');
          }}
        >
          <Icon name="chat" size={15} />{together.open.length + together.waitingParts.length || ''}{#if together.unread}<i class="dot" aria-label="{together.unread} new"></i>{/if}
        </button>
      {/if}
      {#if doc.meta.access === 'owner'}
        <button class="btn ghost" disabled={!online} onclick={() => (sharing = true)} title="Drafts are private until you share them">
          <Icon name="share" size={15} />
          <span class="hide-phone">{doc.meta.share_count ? `Shared · ${doc.meta.share_count}` : 'Share'}</span>
        </button>
        {#if doc.meta.draft}
          <button class="btn" disabled={!online} onclick={() => promote(false)} title="Put it in your library as a song"><Icon name="check" size={15} /><span class="hide-phone">Make it a song</span></button>
        {:else}
          <a class="btn" href="/song/{id}" title="It's a song in your library"><Icon name="music" size={15} /><span class="hide-phone">Open song</span></a>
        {/if}
      {:else}
        <span class="badge">{doc.meta.access === 'edit' ? 'Can edit' : doc.meta.access === 'suggest' ? 'Can suggest' : 'View only'} · {personName(doc.meta.owner)}</span>
      {/if}
    </div>

    {#if orphan}
      <p class="note">
        <span>You can’t change this song any more, and some of what you wrote here hadn’t been sent.</span>
        <button class="btn" disabled={!online} onclick={keepMine}>Keep mine as a new draft</button>
        <button class="btn ghost" onclick={() => confirm('Throw away what you wrote?') && (drafts.forget(draftId), (orphan = null))}>Throw it away</button>
      </p>
    {/if}
    {#if sinceLast}
      {@const s = sinceLast}
      <div class="note since" role="status">
        <div>
          <b>Since you last looked</b> <span class="muted small">{ago(s.at)}</span>
          {#each s.changes.slice(-4) as c, i (i)}<div>{[...c.by].sort((a, b) => +(b.id === auth.user?.id) - +(a.id === auth.user?.id)).map((p) => (p.id === auth.user?.id ? 'You' : personName(p))).join(' and ') || 'Someone'} {c.changes.join(', ')}</div>{/each}
          {#each s.answers as p (p.id)}<div>{p.decided_by ? personName(p.decided_by) : 'They'} {p.status === 'added' ? `added your ${kindOf(p.track.kind).label.toLowerCase()} part to the song` : `didn’t use your ${kindOf(p.track.kind).label.toLowerCase()} part`}{p.reply ? `: “${p.reply}”` : ''}</div>{/each}
        </div>
        <span class="grow"></span>
        {#if s.comments}<button class="btn" onclick={() => together!.show('comments')}>{s.comments} new {s.comments === 1 ? 'comment' : 'comments'}</button>{/if}
        {#if s.parts}<button class="btn" onclick={() => together!.show('parts')}>{s.parts} {s.parts === 1 ? 'part' : 'parts'} to hear</button>{/if}
        <button class="btn ghost icon" aria-label="Put away" onclick={() => (together!.summary = false)}><Icon name="x" size={14} /></button>
      </div>
    {/if}
    {#if together?.canSuggest && !together.canEdit && !studio?.part}
      <div class="note soft">
        <span>Play along and send {personName(doc.meta.owner)} a part, or say what you think.</span>
        <span class="grow"></span>
        <button class="btn primary" onclick={() => recordPart('other')}><Icon name="mic" size={14} /> Record a part</button>
      </div>
    {/if}
    {#if doc.save === 'offline'}
      <p class="note soft"><Icon name="cloud-off" size={14} /> Offline: your edits are kept on this device and go up when you're back online.</p>
    {/if}
    {#if doc.meta.mix}
      <div class="mix">
        <Icon name="music" size={14} />
        <span><b>Mixdown</b> <span class="muted small">{ago(doc.meta.mix.created_at)}{doc.meta.mix.by && doc.meta.mix.by.id !== doc.meta.owner.id ? ` · ${personName(doc.meta.mix.by)}` : ''}</span></span>
        {#if facts && staleMix(facts)}<span class="small stale">{STALE_MIX[staleMix(facts) || 'changed']}</span>{/if}
        <audio controls preload="none" src={doc.meta.mix.url} onplay={() => jam.owner === id && stopJam()}></audio>
      </div>
    {/if}
    {#if error}<p class="note">{error} <button class="btn ghost icon" aria-label="Dismiss" onclick={() => (error = '')}><Icon name="x" size={14} /></button></p>{/if}

    <div class="settings">
      <label class="key">
        <span>Key</span>
        <select value={f.key} disabled={readOnly} onchange={(e) => setKey((e.currentTarget as HTMLSelectElement).value)}>
          <option value="">—</option>
          {#each KEYS as k (k)}<option value={k}>{k}</option>{/each}
          {#each KEYS as k (k + 'm')}<option value={keyName({ pc: parseKey(k)!.pc, minor: true })}>{keyName({ pc: parseKey(k)!.pc, minor: true })}</option>{/each}
        </select>
        <label class="mini" title="Move every chord with the key"><input type="checkbox" bind:checked={moveChords} /> chords too</label>
      </label>
      <label>
        <span>Capo</span>
        <select value={f.capo} disabled={readOnly} onchange={(e) => setCapo(Number((e.currentTarget as HTMLSelectElement).value))}>
          {#each { length: 10 } as _, c (c)}<option value={c}>{c ? `Fret ${c}` : 'None'}</option>{/each}
        </select>
        {#each capoTips as t (t.capo)}
          <button class="btn ghost tip" disabled={readOnly} title="Same sound, easier shapes: {t.shapes.slice(0, 6).join(' ')}" onclick={() => setCapo(t.capo)}>
            {t.capo ? `Capo ${t.capo}` : 'No capo'}
          </button>
        {/each}
      </label>
      <label>
        <span>Tempo</span>
        <input
          class="bpm"
          type="number"
          min="30"
          max="300"
          value={f.bpm ?? ''}
          placeholder="90"
          readonly={readOnly}
          onchange={(e) => {
            const v = Number((e.currentTarget as HTMLInputElement).value);
            doc!.edit((x) => (x.bpm = v ? clampBpm(v) : null));
          }}
        />
        <button class="btn" disabled={readOnly} onclick={tap} title="Tap along">Tap</button>
      </label>
      <label>
        <span>Time</span>
        <select value={f.time_signature || '4/4'} disabled={readOnly} onchange={(e) => setTimeSig((e.currentTarget as HTMLSelectElement).value)}>
          {#each TIME_SIGNATURES as t (t)}<option value={t}>{t}</option>{/each}
        </select>
      </label>
      <button class="tools-toggle" class:on={lyricTools.on} aria-pressed={lyricTools.on} onclick={toggleTools} title="Syllables, rhyme scheme, stresses and how lines fit the bars">
        <Icon name="type" size={14} /> Lyric tools
      </button>
      <button class="tools-toggle" onclick={() => (sounding = true)} title="Sound templates: tracks, effects, master and jam"><Icon name="sliders" size={14} /> Sound</button>
      <div class="feel" role="radiogroup" aria-label="Feel">
        {#each ['straight', 'swing', 'shuffle'] as const as v (v)}
          <button role="radio" aria-checked={f.feel === v} class:on={f.feel === v} disabled={readOnly} onclick={() => doc!.edit((x) => (x.feel = v))}>{v[0].toUpperCase() + v.slice(1)}</button>
        {/each}
      </div>
    </div>

    <div class="viewbar">
      <div class="views" role="tablist" aria-label="View">
        <button role="tab" aria-selected={view === 'write'} class:on={view === 'write'} onclick={() => (view = 'write')}><Icon name="pencil" size={14} /> Write</button>
        <button role="tab" aria-selected={view === 'arrange'} class:on={view === 'arrange'} onclick={() => (view = 'arrange')}><Icon name="columns" size={14} /> Arrange</button>
      </div>
      {#if canTrack}<button class="btn trackit" title="Full screen, by keys or a foot pedal, one part after another" onclick={startTracking}><i></i> Record the parts</button>{/if}
      {#if view === 'write'}
        <div class="strip">
          <StructureStrip
            structure={f.structure}
            {tl}
            {map}
            {bpm}
            current={current?.id}
            playingInst={playBar?.inst ?? -1}
            progress={playBar ? (() => {
                const r = instanceRange(tl, playBar.inst);
                return r ? (map.secondsAt(playBar.i, (jam.cell + 1) * 12) - map.secondsAt(r[0])) / Math.max(0.001, map.seconds(r[0], r[1])) : 0;
              })() : 0}
            onpick={(sid, inst) => {
              currentId = sid;
              document.getElementById(`sec-${sid}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
              const r = instanceRange(tl, inst);
              if (r) seekJam(r[0]);
            }}
            onmove={readOnly ? undefined : f.structure.arrangement?.length ? (a, b) => doc!.edit((x) => moveItem(x.structure, a, b)) : move}
          />
        </div>
      {/if}
    </div>

    {#if view === 'arrange'}
      {#if ArrangeView}
        <ArrangeView
          {doc}
          together={together?.active ? together : null}
          onjump={jumpTo}
          {tl}
          {map}
          {playing}
          {readOnly}
          active={view === 'arrange' && !tracking && !mixdown && !roughing && !listenFor && !sharing && !importFor && !sounding && !briefing}
          {exporting}
          onplay={(from) => play(from)}
          onstop={stopJam}
          onwav={exportWav}
          onwrite={(sid) => {
            view = 'write';
            currentId = sid;
            setTimeout(() => document.getElementById(`sec-${sid}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
          }}
          onnewsection={(k) => newSection(k)}
          {studio}
          {online}
          onmixdown={ui ? () => (mixdown = true) : undefined}
          onlistentake={listenToTake}
        />
      {:else}
        <p class="muted">Opening the arranger…</p>
      {/if}
    {/if}

    {#if view === 'write'}
    <div class="body">
      <div class="sections">
        {#each sections as s, i (s.id)}
          <SectionCard
            section={s}
            index={i}
            count={sections.length}
            {sections}
            {beats}
            comments={together?.active ? sectionThreads(s.id).length : 0}
            oncomment={together?.active && (together.canSuggest || sectionThreads(s.id).length) ? () => talkAbout(s.id) : undefined}
            carry={carries.get(s.id) ?? null}
            {readOnly}
            {brush}
            diatonic={keyChords}
            playBar={playBar && playBar.sectionId === s.id ? playBar.inSec : -1}
            playCell={playBar && playBar.sectionId === s.id ? jam.cell : -1}
            current={s.id === current?.id}
            clips={clipsBy.get(s.id) ?? []}
            {bpm}
            {online}
            onedit={(change, g) => editSection(s.id, change, g)}
            onremove={() => remove(s)}
            onduplicate={() => duplicate(s)}
            onmove={(by) => move(i, i + by)}
            onpaste={(secs) => pasteSections(s, secs)}
            onpick={(c) => (picked = c)}
            onplay={hear}
            onfocus={() => (currentId = s.id)}
            onrecord={(r) => record(s.id, r)}
            onclips={(list) => setClips(s.id, list)}
            onlisten={readOnly ? undefined : () => openListen(s.id)}
            onimportriff={readOnly || !online ? undefined : () => openImport(s.id)}
            onplayriff={() => {
              const r = sectionRange(tl, i);
              if (playing) stopJam();
              else play(r?.[0]);
            }}
            beatDen={parseTimeSig(f.time_signature).den}
            tools={lyricTools.on}
            analysis={analysis?.sections[s.id]}
            hints={hintsFor(s.id)}
            ondismiss={(hid) => (dismissed = dismissHint(id, hid))}
          />
        {/each}
        {#if !readOnly}
          <div class="add">
            <span class="muted">Add</span>
            {#each ['intro', 'verse', 'prechorus', 'chorus', 'bridge', 'solo', 'outro'] as const as k (k)}
              <button class="btn" onclick={() => newSection(k, current ? sections.indexOf(current) : sections.length - 1)}><Icon name="plus" size={14} /> {kindLabel(k)}</button>
            {/each}
          </div>
        {/if}
        <div class="song-clips">
          <h3>Recordings</h3>
          <ClipList clips={clipsBy.get('') ?? []} {readOnly} onchange={(l) => setClips('', l)} />
          {#if !readOnly && online}
            <div class="rec-row">
              <Recorder id="song-{id}" {bpm} beatsPerBar={beats} label="Record an idea" onsave={(r) => record('', r)} />
              {#if current}<button class="btn listen" title="Hear a recording into {sectionLabel(current)}" onclick={() => openListen(current.id)}><Icon name="ear" size={14} /> Listen</button>{/if}
            </div>
          {:else if !online}
            <p class="muted small">Recording needs a connection.</p>
          {/if}
        </div>
        <p class="muted small meta">
          Started {ago(doc.meta.created_at)} · edited {ago(doc.meta.updated_at)}{#if doc.meta.updated_by && doc.meta.updated_by.id !== doc.meta.owner.id}
            by {personName(doc.meta.updated_by)}{/if}
          {#if !chrome.phone}· <kbd>Space</kbd> jam · <kbd>L</kbd> loop · <kbd>←</kbd><kbd>→</kbd> bars · <kbd>1</kbd>–<kbd>7</kbd> chords{/if}
        </p>
      </div>
      <div class="helper-wrap" class:open={helperOpen}>
        <div class="tabs" role="tablist">
          <button role="tab" aria-selected={lyricTools.tab === 'chords'} class:on={lyricTools.tab === 'chords'} onclick={() => setLyricTab('chords')}><Icon name="music" size={14} /> Chords</button>
          <button
            role="tab"
            aria-selected={lyricTools.tab === 'words'}
            class:on={lyricTools.tab === 'words'}
            onclick={() => {
              setLyricTab('words');
              warmLyrics();
            }}><Icon name="type" size={14} /> Words</button
          >
          {#if chrome.phone || chrome.compact}<button class="close" aria-label="Close" onclick={() => (helperOpen = false)}><Icon name="x" size={15} /></button>{/if}
        </div>
        {#if lyricTools.tab === 'words'}
          <WordTools
            bank={f.structure.words ?? []}
            {readOnly}
            titleInChorus={analysis?.titleInChorus ?? null}
            album={onAlbums[0] ?? null}
            onalbumword={online && onAlbums.length ? albumWord : undefined}
            onbank={setBank}
            oninsert={insertWord}
          />
        {:else}
        <ChordHelper
          songKey={f.key || 'C'}
          capo={f.capo}
          current={picked ?? lastWritten}
          {brush}
          {readOnly}
          onbrush={(c) => (brush = c)}
          oninsert={insertProgression}
        />
        {/if}
      </div>
    </div>
    {/if}

    <div class="dock" class:wide={mixerOpen && !!studio}>
      {#if doc.clashes.length}
        <div class="note clash" role="status">
          <div class="ct">
            <b>{doc.clashes.length === 1 ? 'You both changed the same thing' : 'You both changed the same things'}.</b> Yours is in the song.
            <button class="link" onclick={() => together?.show('history')}>Theirs is kept in the versions</button> too.
            <span class="grow"></span>
            <button class="btn ghost icon" aria-label="Keep mine" title="Keep mine" onclick={() => doc!.dismiss()}><Icon name="x" size={14} /></button>
          </div>
          {#each doc.clashes.slice(0, 5) as c, i (i)}
            {#if c.path.length}
              <div class="cl">
                <span><b>{c.what[0].toUpperCase() + c.what.slice(1)}</b>{#if c.mine || c.theirs}: yours “{c.mine || '…'}”, {c.by ? personName(c.by) : 'theirs'} “{c.theirs || '…'}”{/if}</span>
                <button class="btn" onclick={() => !doc!.useTheirs(c) && (error = 'That isn’t in the song any more. The other version is in Versions.')}>Use theirs</button>
                <button class="btn ghost" onclick={() => doc!.dismiss(c)}>Keep mine</button>
              </div>
            {/if}
          {/each}
          {#if doc.clashes.length > 5}<div class="cl muted">and {doc.clashes.length - 5} more</div>{/if}
        </div>
      {/if}
      {#if (chrome.phone || chrome.compact) && view === 'write'}
        <div class="toggles">
          <button
            class="btn helper-toggle"
            class:on={helperOpen && lyricTools.tab === 'chords'}
            onclick={() => {
              helperOpen = !(helperOpen && lyricTools.tab === 'chords');
              setLyricTab('chords');
            }}><Icon name="music" size={15} /> Chords{brush ? `: ${brush}` : ''}</button
          >
          <button
            class="btn helper-toggle"
            class:on={helperOpen && lyricTools.tab === 'words'}
            onclick={() => {
              helperOpen = !(helperOpen && lyricTools.tab === 'words');
              setLyricTab('words');
              warmLyrics();
            }}><Icon name="type" size={15} /> Words</button
          >
        </div>
      {/if}
      <JamPanel
        {doc}
        {playing}
        loop={loopOn}
        loopLabel={current ? sectionLabel(current) : 'section'}
        {exporting}
        onplay={() => play()}
        onstop={stopJam}
        onloop={toggleLoop}
        onexport={exportWav}
        bind:open={mixerOpen}
        mixer={ui && studio ? mixer : undefined}
        record={ui && studio && (studio.part || (view === 'arrange' && !readOnly)) ? record_ : undefined}
      />
    </div>
  </div>

  {#if ui && studio && roughing}
    <ui.RoughMix
      {studio}
      {source}
      onclose={() => (roughing = false)}
      onmixdown={() => {
        roughing = false;
        mixdown = true;
      }}
    />
  {/if}
  {#if ui && studio && mixdown}
    <ui.Mixdown {studio} {source} {readOnly} onclose={() => (mixdown = false)} />
  {/if}
  {#if ListenPanel && listenSection}
    <ListenPanel
      title="Listen: {sectionLabel(listenSection)}"
      sources={listenSources}
      start={listenTake?.source ?? null}
      bpm={listenBar ? Math.round(listenBar.bpm0) : f.bpm}
      timeSig={listenBar ? `${listenBar.ts.num}/${listenBar.ts.den}` : f.time_signature}
      capo={f.capo}
      target="section"
      sectionName={sectionLabel(listenSection)}
      sectionBars={(listenSection.of ? sections.find((x) => x.id === listenSection!.of) : listenSection)?.chords.length ?? 0}
      canRecord={online}
      onrecorded={(r) => record(listenSection!.id, r)}
      onchords={listenChords}
      onriff={listenRiff}
      onclose={closeListen}
    />
  {/if}
  {#if TabImport && importFor}
    <TabImport onadd={importRiff} onclose={() => (importFor = null)} />
  {/if}
  {#if briefing}
    <BriefSheet list={onAlbums} song={id} onword={readOnly || !lyricTools.target ? undefined : (w) => (insertWord(w), (briefing = false))} onclose={() => (briefing = false)} />
  {/if}
  {#if sounding}
    <SoundSheet structure={f.structure} readOnly={readOnly || !!studio?.rec} {online} suggested={onAlbums[0]?.template_id} onapply={applySound} onclose={() => (sounding = false)} />
  {/if}
  {#if sharing}
    <ShareDialog kind="song" {id} name={f.title} onclose={() => (sharing = false)} draft onchange={(n) => {
        if (!doc || n === doc.meta.share_count) return;
        doc.meta = { ...doc.meta, share_count: n };
        void together?.poke();
      }} />
  {/if}
  {#if Panel && together?.tab}
    <Panel {together} {tl} {studio} {online} {playing} onjump={jumpTo} onrecord={recordPart} onstudio={async () => (await openStudio(), studio)} onplay={(from) => play(from)} onstop={stopJam} onsettled={() => studio?.syncDoc()} />
  {/if}
{/if}

<style>
  .trackit {
    flex: none;
  }
  .trackit i {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--danger);
  }
  .editor {
    max-width: 1280px;
    margin: 0 auto;
    padding: 16px max(20px, env(safe-area-inset-right)) 120px max(20px, env(safe-area-inset-left));
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .editor.arranging {
    padding-bottom: 190px;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .title {
    border: 0;
    background: transparent;
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.01em;
    min-width: 0;
    flex: 0 1 420px;
    padding: 2px 8px;
    border-radius: 8px;
    outline: none;
  }
  .title:hover,
  .title:focus {
    background: var(--surface-2);
  }
  .onalbum span {
    max-width: 160px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .saved {
    font-size: 12.5px;
    color: var(--muted);
  }
  .saved.warn {
    color: var(--danger);
  }
  .saved.off {
    color: var(--accent);
  }
  .grow {
    flex: 1;
  }
  .note {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    padding: 8px 12px;
    border-radius: 10px;
    background: var(--accent-soft);
    font-size: 13.5px;
  }
  .mix {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    border-radius: 12px;
    background: var(--surface);
    font-size: 13px;
    flex-wrap: wrap;
  }
  .mix .stale {
    color: var(--accent);
  }
  .mix audio {
    height: 32px;
    flex: 1 1 220px;
    min-width: 0;
    max-width: 460px;
  }
  .note.soft {
    background: var(--surface-2);
    color: var(--muted);
  }
  .link {
    border: 0;
    background: none;
    color: var(--accent);
    cursor: pointer;
    padding: 0;
    font: inherit;
  }
  .settings {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 18px;
    padding: 10px 14px;
    background: var(--surface);
    border-radius: 14px;
  }
  .settings > label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
  }
  .settings > label > span {
    color: var(--muted);
  }
  .settings select,
  .bpm {
    border: 0;
    background: var(--surface-2);
    border-radius: 8px;
    height: 30px;
    padding: 0 8px;
    font-size: 13.5px;
  }
  .bpm {
    width: 64px;
  }
  .mini {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 12px;
    color: var(--muted);
  }
  .tip {
    height: 26px;
    font-size: 12px;
    color: var(--accent);
  }
  .feel {
    display: inline-flex;
    background: var(--surface-2);
    border-radius: 9px;
    padding: 2px;
  }
  .feel button {
    border: 0;
    background: transparent;
    border-radius: 7px;
    padding: 4px 10px;
    font-size: 12.5px;
    cursor: pointer;
    color: var(--muted);
  }
  .feel button.on {
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.15);
  }
  .viewbar {
    position: sticky;
    top: calc(env(safe-area-inset-top) + 56px);
    z-index: 5;
    padding: 6px 0;
    background: color-mix(in srgb, var(--bg) 88%, transparent);
    backdrop-filter: blur(8px);
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .strip {
    flex: 1;
    min-width: 0;
  }
  .views {
    display: inline-flex;
    background: var(--surface-2);
    border-radius: 11px;
    padding: 3px;
    gap: 2px;
    flex: none;
  }
  .views button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 0;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 13px;
    font-weight: 650;
    padding: 5px 12px;
    border-radius: 9px;
    cursor: pointer;
  }
  .views button.on {
    background: var(--surface);
    color: var(--accent);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.08);
  }
  .body {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 330px;
    gap: 16px;
    align-items: start;
  }
  .sections {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }
  .helper-wrap {
    position: sticky;
    top: calc(env(safe-area-inset-top) + 104px);
    max-height: calc(100vh - 220px);
    overflow-y: auto;
    border-radius: 14px;
  }
  .add {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    font-size: 13px;
  }
  .song-clips {
    background: var(--surface);
    border-radius: 14px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .song-clips h3 {
    margin: 0;
    font-size: 14px;
  }
  .rec-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .listen :global(svg) {
    color: var(--accent);
  }
  .small {
    font-size: 12.5px;
  }
  .meta {
    margin: 0;
  }
  .meta kbd {
    margin: 0 1px;
  }
  .dock {
    position: fixed;
    left: 50%;
    transform: translateX(-50%);
    bottom: calc(14px + env(safe-area-inset-bottom));
    width: min(760px, calc(100vw - 24px));
    z-index: 25;
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: stretch;
  }
  .dock.wide {
    width: min(1240px, calc(100vw - 24px));
  }
  .helper-toggle {
    box-shadow: 0 4px 14px rgb(0 0 0 / 0.18);
  }
  .toggles {
    display: flex;
    gap: 6px;
    align-self: flex-start;
  }
  .tools-toggle {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    border: 0;
    border-radius: 9px;
    height: 30px;
    padding: 0 11px;
    background: var(--surface-2);
    color: var(--muted);
    font: inherit;
    font-size: 12.5px;
    cursor: pointer;
  }
  .tools-toggle.on {
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }
  .tabs {
    display: flex;
    gap: 2px;
    padding: 3px;
    margin-bottom: 8px;
    border-radius: 11px;
    background: var(--surface-2);
    position: sticky;
    top: 0;
    z-index: 2;
  }
  .tabs button {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 13px;
    height: 30px;
    cursor: pointer;
  }
  .tabs button.on {
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.15);
  }
  .tabs .close {
    flex: none;
    width: 34px;
  }
  @media (max-width: 859px) {
    .body {
      grid-template-columns: minmax(0, 1fr);
    }
    .helper-wrap {
      display: none;
      position: fixed;
      left: 8px;
      right: 8px;
      bottom: calc(130px + env(safe-area-inset-bottom));
      top: auto;
      max-height: 52vh;
      z-index: 26;
      padding: 8px;
      background: var(--bg);
      box-shadow: 0 10px 40px rgb(0 0 0 / 0.35);
    }
    .helper-wrap.open {
      display: block;
    }
  }
  @media (max-width: 640px) {
    .editor {
      padding: 10px 12px 150px;
    }
    .title {
      font-size: 20px;
      flex-basis: 100%;
      order: 10;
    }
    .hide-phone {
      display: none;
    }
    .strip {
      top: calc(env(safe-area-inset-top) + 50px);
    }
    .settings {
      gap: 8px 12px;
    }
  }
  .here {
    flex: none;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 10.5px;
    font-weight: 700;
    color: #fff;
    background: hsl(var(--h) 45% 45%);
    margin-right: -4px;
  }
  .talk {
    position: relative;
  }
  .talk .dot {
    position: absolute;
    top: 4px;
    right: 5px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
  }
  .since,
  .clash {
    align-items: flex-start;
    line-height: 1.5;
  }
  .clash {
    flex-direction: column;
    align-items: stretch;
    background: var(--surface);
    box-shadow: 0 8px 30px rgb(0 0 0 / 0.25), inset 0 0 0 99px var(--accent-soft);
    max-height: 40dvh;
    overflow-y: auto;
  }
  .ct,
  .cl {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }
  .cl span {
    flex: 1 1 220px;
    overflow-wrap: anywhere;
  }
</style>
