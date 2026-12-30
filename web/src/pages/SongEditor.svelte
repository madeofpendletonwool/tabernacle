<script lang="ts">
  // The song editor: metadata, the UG-markup text with a live preview, and
  // click-to-place chords in the preview. Serves /song/:id/edit and /new.
  import { onDestroy, untrack } from 'svelte';
  import { api, personName, type Song } from '../lib/api';
  import * as data from '../lib/offline/data.svelte';
  import { canReachServer, net } from '../lib/offline/data.svelte';
  import { router } from '../lib/router.svelte';
  import { prefs } from '../lib/settings.svelte';
  import { songKeyGuess } from '../lib/songprep';
  import { chordsInSong, parseTab, type Block } from '../lib/tabparse';
  import {
    blockInsertion,
    convertPlain,
    editChord,
    looksLikeChordsOverLyrics,
    moveChord,
    nextSectionName,
    placeChord,
    SECTIONS,
    tabTemplate,
    type Target,
  } from '../lib/editor';
  import Icon from '../components/Icon.svelte';
  import SongBody from '../components/SongBody.svelte';
  import MarkupEditor from '../components/MarkupEditor.svelte';
  import ChordPicker from '../components/ChordPicker.svelte';
  import TempoPad from '../components/TempoPad.svelte';
  import PatternEditor from '../components/PatternEditor.svelte';
  import { normalizePatterns, samePatterns, type StrumPattern } from '../lib/strum';
  import { fmtBpm, fmtDuration, parseDuration, SOURCE_LABELS, TIME_SIGNATURES, validBpm } from '../lib/tempo';
  import type { BpmSource, SongPatch } from '../lib/api';

  type SongPatchTempo = Pick<SongPatch, 'bpm' | 'bpm_source' | 'time_signature' | 'duration_sec'>;

  let props: { id: number } = $props();
  // 0 for a new song. App remounts this page per route, so read it once; it
  // changes here only when a new song is first saved.
  let songId = $state(untrack(() => props.id));

  const TUNINGS: [string, string][] = [
    ['E A D G B E', 'Standard'],
    ['D A D G B E', 'Drop D'],
    ['Eb Ab Db Gb Bb Eb', 'Half step down'],
    ['D G C F A D', 'Full step down'],
    ['C# G# C# F# A# D#', 'Drop C#'],
    ['D A D G A D', 'DADGAD'],
    ['D G D G B D', 'Open G'],
    ['D A D F# A D', 'Open D'],
    ['E B E G# B E', 'Open E'],
    ['C G C G C E', 'Open C'],
  ];
  const TYPES = ['Chords', 'Tab', 'Bass', 'Ukulele', 'Drums', 'Lyrics'];
  const DIFFICULTIES = ['novice', 'intermediate', 'advanced'];

  let song = $state<Song | null>(null);
  let loadError = $state('');
  let meta = $state({ title: '', artist: '', key: '', capo: 0, type: '', tuning: '', difficulty: '', bpm: '', time_signature: '', duration: '' });
  /** Where the BPM in the form came from: kept as loaded until it's changed here. */
  let bpmSource = $state<BpmSource>('');
  let content = $state('');
  /** A Guitar Pro (MusicXML, alphaTex) song: only its details are edited here. */
  let isScoreSong = $derived(song?.format === 'file');
  // Strumming patterns as edited here, and as loaded (to send only a change).
  let patterns = $state<StrumPattern[]>([]);
  let loadedPatterns = $state<StrumPattern[]>([]);
  /** Go back to Ultimate Guitar's patterns on save. */
  let useUG = $state(false);
  let strumOpen = $state(false);
  let baseline = $state('');
  let loaded = $state(false);
  let notice = $state<{ text: string; undo?: () => void } | null>(null);

  const snapshot = () => JSON.stringify([meta, content, patterns, useUG]);
  let dirty = $derived(loaded && snapshot() !== baseline);
  let canEdit = $derived(!songId || song?.access === 'owner' || song?.access === 'edit');
  let isOwner = $derived(!songId || song?.access === 'owner');

  function start(s: Song | null) {
    song = s;
    if (s) {
      meta = {
        title: s.title,
        artist: s.artist,
        key: s.key,
        capo: s.capo,
        type: s.type,
        tuning: s.tuning,
        difficulty: s.difficulty,
        bpm: s.bpm !== null ? fmtBpm(s.bpm) : '',
        time_signature: s.time_signature ?? '',
        duration: s.duration_sec ? fmtDuration(s.duration_sec) : '',
      };
      bpmSource = s.bpm_source ?? '';
      let text = (s.content ?? '').replace(/\r\n?/g, '\n');
      // Plain chords-over-lyrics songs become markup, so chords can be placed and moved.
      if (!text.includes('[ch]') && looksLikeChordsOverLyrics(text)) {
        text = convertPlain(text);
        notice = { text: 'This song was plain chords-over-lyrics; it will be saved as chord markup.' };
      }
      content = text;
      setPatterns(s);
      document.title = `Edit ${s.title} — Tabernacle`;
    } else {
      meta = { title: '', artist: '', key: '', capo: 0, type: 'Chords', tuning: '', difficulty: '', bpm: '', time_signature: '', duration: '' };
      bpmSource = '';
      content = '';
      setPatterns(null);
      document.title = 'New song — Tabernacle';
    }
    baseline = snapshot();
    loaded = true;
  }

  function setPatterns(s: Song | null) {
    patterns = normalizePatterns(s?.patterns);
    loadedPatterns = normalizePatterns(s?.patterns);
    useUG = false;
  }

  /** The patterns field to send, if they changed. */
  function patternField(): { patterns?: StrumPattern[] | null } {
    if (useUG) return { patterns: null };
    if (!songId) return patterns.length ? { patterns } : {};
    return samePatterns(patterns, loadedPatterns) ? {} : { patterns };
  }
  let strumSummary = $derived(
    useUG
      ? "Ultimate Guitar's, after saving"
      : patterns.length
        ? patterns.map((p, i) => p.name || `Pattern ${i + 1}`).join(' · ') +
          (song?.patterns_source === 'ug' && samePatterns(patterns, loadedPatterns) ? ' · from Ultimate Guitar' : '')
        : 'None yet',
  );

  const initialId = untrack(() => songId);
  if (initialId)
    data
      .song(initialId, (s) => {
        // Written offline and synced since: edit it under its real id.
        if (s.id !== initialId) {
          songId = s.id;
          history.replaceState(history.state, '', `/song/${s.id}/edit`);
        }
        // A fresher copy from the server replaces the saved one, unless
        // editing has already started.
        if (!loaded || !dirty) start(s);
        else song = s;
      })
      .catch((e) => (loadError = e.message));
  else start(null);
  onDestroy(() => (document.title = 'Tabernacle'));

  // ---- Leaving with unsaved changes ----
  const stay = () => !dirty || confirm('You have unsaved changes. Leave without saving?');
  router.guard = stay;
  onDestroy(() => router.guard === stay && (router.guard = null));
  function beforeUnload(e: BeforeUnloadEvent) {
    if (dirty) e.preventDefault();
  }

  // ---- Saving ----
  let saving = $state(false);
  let saveError = $state('');
  let savedOnce = $state(false);
  /** Saved on this device, waiting to sync. */
  let savedLocally = $state(false);
  let editor = $state<MarkupEditor>();

  function tuningName(t: string) {
    const norm = t.trim().replace(/\s+/g, ' ');
    if (song && norm === song.tuning.trim().replace(/\s+/g, ' ')) return song.tuning_name;
    return TUNINGS.find(([v]) => v === norm)?.[1] ?? '';
  }

  async function save() {
    if (saving || !canEdit) return;
    if (looksLikeChordsOverLyrics(content)) editor?.apply(convertPlain(content));
    const tempo = tempoFields();
    if (typeof tempo === 'string') {
      saveError = tempo;
      return;
    }
    saving = true;
    saveError = '';
    const capo = Math.max(0, Math.min(24, Math.round(Number(meta.capo) || 0)));
    meta.capo = capo;
    const { bpm: _b, time_signature: _t, duration: _d, ...rest } = meta;
    const body = {
      ...rest,
      capo,
      title: meta.title.trim() || 'Untitled',
      tuning: meta.tuning.trim(),
      tuning_name: tuningName(meta.tuning),
      ...(isScoreSong ? {} : { content }),
      ...tempo,
      ...patternField(),
    };
    try {
      if (songId) {
        // A new written capo replaces this person's own capo setting.
        const capoChanged = song !== null && capo !== song.capo;
        song = (await data.patchSong(songId, capoChanged ? { ...body, my_capo: null } : body)) ?? song;
        if (song && song.id !== songId) {
          // Written offline, and it has synced since.
          songId = song.id;
          history.replaceState(history.state, '', `/song/${song.id}/edit`);
        }
      } else {
        song = await data.createSong(body);
        songId = song.id;
        // Keep editing in place (and keep undo): just give the page its real
        // address. The router catches up on the next navigation.
        history.replaceState(history.state, '', `/song/${song.id}/edit`);
      }
      meta.title = song!.title;
      if (song && body.patterns !== undefined) setPatterns(song);
      baseline = snapshot();
      savedOnce = true;
      savedLocally = songId < 0 || net.pending > 0;
    } catch (e) {
      saveError = (e as Error).message;
    }
    saving = false;
  }

  /** The tempo fields that changed (all of them that are set, for a new song), or an error. */
  function tempoFields(): SongPatchTempo | string {
    const out: SongPatchTempo = {};
    const b = meta.bpm.trim() === '' ? null : Number(meta.bpm);
    if (b !== null && !validBpm(b)) return 'BPM must be between 30 and 300';
    const ts = meta.time_signature.replace(/\s+/g, '');
    if (ts && !/^\d{1,2}\/(1|2|4|8|16|32)$/.test(ts)) return 'Time signature should look like 4/4 or 6/8';
    const d = parseDuration(meta.duration);
    if (d !== null && (Number.isNaN(d) || d < 1 || d > 3600)) return 'Length should look like 3:45';
    const cur = song && songId ? song : null;
    if (b !== (cur?.bpm ?? null)) {
      out.bpm = b === null ? null : Math.round(b * 10) / 10;
      out.bpm_source = b === null ? '' : bpmSource === 'tap' ? 'tap' : 'manual';
    }
    if (ts !== (cur?.time_signature ?? '')) out.time_signature = ts;
    if (d !== (cur?.duration_sec ?? null)) out.duration_sec = d;
    return out;
  }

  // ---- Tap tempo ----
  let tapOpen = $state(false);
  let tapPos = $state({ left: 0, top: 0 });
  let tapEl = $state<HTMLElement>();
  function openTap(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    tapPos = { left: Math.max(12, Math.min(r.left, innerWidth - 332)), top: r.bottom + 8 };
    tapOpen = !tapOpen;
  }
  function onTap(v: number, source: 'tap' | 'manual') {
    meta.bpm = fmtBpm(v);
    bpmSource = source;
  }
  function onDocDown(e: PointerEvent) {
    const t = e.target as Element;
    if (tapOpen && tapEl && !tapEl.contains(t) && !t.closest('.tapbtn')) tapOpen = false;
  }
  let bpmNote = $derived(
    meta.bpm.trim() && song && songId && Number(meta.bpm) === song.bpm && song.bpm_source ? ` · ${SOURCE_LABELS[song.bpm_source]}` : '',
  );

  function onKey(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      save();
    }
  }

  async function remove() {
    if (!song || !confirm(`Delete "${song.title}"? People you've shared it with lose it too.`)) return;
    await api.deleteSong(song.id);
    baseline = snapshot(); // nothing left to save
    router.go('/library', true);
  }

  async function done() {
    if (dirty && !confirm('You have unsaved changes. Leave without saving?')) return;
    baseline = snapshot();
    router.go(songId ? `/song/${songId}` : '/library');
  }

  // Phones show type, tuning and difficulty on request, to leave room for the text.
  let moreOpen = $state(false);

  // ---- Toolbar ----
  let sectionsOpen = $state(false);
  let plainDetected = $derived(looksLikeChordsOverLyrics(content));

  function insertBlock(block: string) {
    if (!editor) return;
    const { start } = editor.selection();
    const ins = blockInsertion(content, start, block);
    editor.insertAt(ins.at, ins.at, ins.insert, ins.caret);
    if (narrow) view = 'text';
  }
  function insertSection(name: string) {
    sectionsOpen = false;
    insertBlock(`[${nextSectionName(content, name)}]`);
  }
  function convertAll() {
    editor?.apply(convertPlain(content));
    notice = { text: 'Converted chords-over-lyrics to chord markup.' };
  }
  function pasted(info: { start: number; end: number; original: string }) {
    notice = {
      text: 'Pasted chords-over-lyrics were converted to chord markup.',
      undo: () => {
        editor?.insertAt(info.start, info.end, info.original);
        notice = null;
      },
    };
  }

  // ---- Narrow screens: text or preview ----
  let width = $state(innerWidth);
  let narrow = $derived(width < 900);
  let view = $state<'text' | 'preview'>('text');

  // ---- Preview and click-to-place ----
  let blocks: Block[] = $derived(parseTab(content, 'ug'));
  let songChords = $derived(chordsInSong(blocks));
  let keyGuess = $derived(songKeyGuess(blocks));
  let previewEl = $state<HTMLDivElement>();

  type Picker =
    | { mode: 'add'; x: number; y: number; target: Target; mark: DOMRect }
    | { mode: 'edit'; x: number; y: number; line: number; index: number; name: string };
  let picker = $state<Picker | null>(null);

  /** Make sure chord lines are tagged before editing them by position. */
  const markup = () => (!content.includes('[ch]') && looksLikeChordsOverLyrics(content) ? convertPlain(content) : content);

  function caretAt(x: number, y: number): { node: Node; offset: number } | null {
    const d = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      return p ? { node: p.offsetNode, offset: p.offset } : null;
    }
    const r = d.caretRangeFromPoint?.(x, y);
    return r ? { node: r.startContainer, offset: r.startOffset } : null;
  }

  /** The lyric position under a point in the preview, if any. */
  function lyricAt(x: number, y: number): { target: Target; mark: DOMRect } | null {
    const hit = caretAt(x, y);
    if (!hit || !previewEl?.contains(hit.node)) return null;
    const host = hit.node.nodeType === Node.TEXT_NODE ? hit.node.parentElement : (hit.node as Element);
    const el = host?.closest<HTMLElement>('[data-c]');
    const blockEl = el?.closest<HTMLElement>('[data-line]');
    if (!el || !blockEl) return null;
    let offset = hit.node.nodeType === Node.TEXT_NODE && hit.node.parentElement === el ? hit.offset : 0;
    // Use the letter under the pointer, not the nearest gap between letters.
    const text = el.firstChild;
    let mark: DOMRect | null = null;
    if (text && text.nodeType === Node.TEXT_NODE) {
      const len = text.textContent!.length;
      const rectAt = (i: number) => {
        const r = document.createRange();
        r.setStart(text, i);
        r.setEnd(text, Math.min(len, i + 1));
        return r.getBoundingClientRect();
      };
      if (offset > 0 && x <= rectAt(offset - 1).right) offset--;
      mark = offset < len ? rectAt(offset) : null;
    }
    if (!mark) {
      const r = el.getBoundingClientRect();
      mark = new DOMRect(offset ? r.right : r.left, r.top, 8, r.height);
    }
    const line = Number(blockEl.dataset.line);
    const isText = blockEl.classList.contains('text');
    const col = Number(el.dataset.c) + offset;
    return { target: { chordLine: isText ? null : line, lyricLine: isText ? line : line + 1, col }, mark };
  }

  /** A lyric position at or just below a point (clicks in the chord row count too). */
  function placeAt(x: number, y: number) {
    const fs = prefs.fontSize;
    return lyricAt(x, y) ?? lyricAt(x, y + fs * 1.1) ?? lyricAt(x, y + fs * 1.6);
  }

  function previewClick(e: MouseEvent) {
    if (!canEdit || (e.target as Element).closest('.ch')) return;
    const hit = placeAt(e.clientX, e.clientY);
    if (!hit) return;
    picker = { mode: 'add', x: hit.mark.left, y: hit.mark.bottom, target: hit.target, mark: hit.mark };
  }

  // Chords: tap to change or remove, drag to move.
  let drag = $state<{ line: number; index: number; name: string; x0: number; y0: number; x: number; y: number; moved: boolean; drop: DOMRect | null } | null>(null);

  function chordDown(e: PointerEvent) {
    const ch = (e.target as Element).closest<HTMLElement>('.ch');
    if (!ch || !canEdit || e.button !== 0) return;
    const line = Number(ch.closest<HTMLElement>('[data-line]')?.dataset.line);
    const index = Number(ch.dataset.t);
    if (!Number.isInteger(line) || !(index >= 0)) return;
    e.preventDefault();
    ch.setPointerCapture(e.pointerId);
    drag = { line, index, name: ch.dataset.chord!, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false, drop: null };
  }
  function chordMove(e: PointerEvent) {
    if (!drag) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 6) drag.moved = true;
    if (drag.moved) drag.drop = placeAt(e.clientX, e.clientY + 4)?.mark ?? null;
  }
  function chordUp(e: PointerEvent) {
    if (!drag) return;
    const d = drag;
    drag = null;
    const ch = (e.target as Element).closest<HTMLElement>('.ch');
    if (!d.moved) {
      const r = ch?.getBoundingClientRect();
      picker = { mode: 'edit', x: r?.left ?? e.clientX, y: r?.bottom ?? e.clientY, line: d.line, index: d.index, name: d.name };
      return;
    }
    const hit = placeAt(e.clientX, e.clientY + 4);
    if (hit) editor?.apply(moveChord(markup(), { line: d.line, index: d.index }, hit.target));
  }

  function pick(name: string) {
    if (!picker) return;
    const p = picker;
    picker = null;
    if (p.mode === 'add') editor?.apply(placeChord(markup(), p.target, name));
    else editor?.apply(editChord(markup(), p.line, p.index, name).text);
  }
  function removeChord() {
    if (picker?.mode !== 'edit') return;
    const p = picker;
    picker = null;
    editor?.apply(editChord(markup(), p.line, p.index, null).text);
  }

  const noop = () => {};
  let backHref = $derived(songId ? `/song/${songId}` : '/library');
</script>

<svelte:window onkeydown={onKey} onbeforeunload={beforeUnload} bind:innerWidth={width} />
<svelte:document onpointerdown={onDocDown} />

{#if loadError}
  <div class="page"><p class="empty">Couldn't load this song: {loadError}</p></div>
{:else if !loaded}
  <div class="page"><p class="muted">Loading…</p></div>
{:else if !canEdit}
  <div class="page">
    <p class="empty">
      You can view this song but not edit it.<br />
      <a href={backHref}>Back to the song</a>
    </p>
  </div>
{:else}
  <div class="wrap">
    <div class="head">
      <div class="titles">
        <a class="back" href={backHref}><Icon name="chevron-left" size={14} /> {songId ? song?.title || 'Song' : 'Library'}</a>
        <h1>{songId ? 'Edit song' : 'New song'}</h1>
      </div>
      <span class="spacer"></span>
      <span class="status" class:err={!!saveError} aria-live="polite">
        {#if saving}Saving…{:else if saveError}Save failed: {saveError}{:else if dirty}Unsaved changes{:else if savedOnce && savedLocally}Saved on this device · syncs when online{:else if savedOnce}Saved{/if}
      </span>
      <button class="btn ghost" onclick={done}>{songId ? 'Done' : 'Cancel'}</button>
      <button class="btn primary" onclick={save} disabled={saving} title="Save (Ctrl/⌘ S)">{songId ? 'Save' : 'Create song'}</button>
    </div>

    {#if song && !isOwner}
      <p class="shared-note"><Icon name="users" size={13} /> You're editing {personName(song.owner)}'s song. Changes are shared with everyone who has it.</p>
    {/if}

    <div class="fields" class:more={moreOpen}>
      <label class="f-title">Title <input class="input" bind:value={meta.title} placeholder="Untitled" /></label>
      <label class="f-artist">Artist <input class="input" bind:value={meta.artist} /></label>
      <label>Key <input class="input" bind:value={meta.key} placeholder={keyGuess ? `${keyGuess}?` : 'e.g. G'} /></label>
      <label>Capo <input class="input" type="number" min="0" max="24" bind:value={meta.capo} /></label>
      <label class="extra">Type <input class="input" bind:value={meta.type} list="ed-types" /></label>
      <label class="extra f-tuning">Tuning <input class="input" bind:value={meta.tuning} list="ed-tunings" placeholder="Standard" /></label>
      <label class="extra">Difficulty <input class="input" bind:value={meta.difficulty} list="ed-diff" /></label>
      <div class="extra f-bpm">
        <label for="ed-bpm">BPM<span class="src">{bpmNote}</span></label>
        <div class="bpm-row">
          <input
            id="ed-bpm"
            class="input"
            inputmode="decimal"
            bind:value={meta.bpm}
            oninput={() => (bpmSource = 'manual')}
            placeholder="e.g. 96"
          />
          <button class="btn tapbtn" class:on={tapOpen} onclick={openTap} title="Tap along to set the tempo">Tap</button>
        </div>
      </div>
      <label class="extra">Time <input class="input" bind:value={meta.time_signature} list="ed-timesig" placeholder="4/4" /></label>
      <label class="extra">Length <input class="input" bind:value={meta.duration} placeholder="3:45" inputmode="numeric" /></label>
      <button class="btn ghost more-toggle" onclick={() => (moreOpen = !moreOpen)}>{moreOpen ? 'Fewer details' : 'More details'}</button>
    </div>
    <datalist id="ed-types">{#each TYPES as t}<option value={t}></option>{/each}</datalist>
    <datalist id="ed-tunings">{#each TUNINGS as [v, n]}<option value={v}>{n}</option>{/each}</datalist>
    <datalist id="ed-diff">{#each DIFFICULTIES as d}<option value={d}></option>{/each}</datalist>
    <datalist id="ed-timesig">{#each TIME_SIGNATURES as t}<option value={t}></option>{/each}</datalist>
    {#if tapOpen}
      <div class="tap-pop" bind:this={tapEl} style:left="{tapPos.left}px" style:top="{tapPos.top}px" role="dialog" aria-label="Tap tempo">
        <TempoPad
          bpm={meta.bpm.trim() && validBpm(Number(meta.bpm)) ? Number(meta.bpm) : null}
          source={bpmSource}
          canEdit
          onset={onTap}
          onclear={() => ((meta.bpm = ''), (bpmSource = ''))}
        />
        <button class="btn primary" onclick={() => (tapOpen = false)}>Done</button>
      </div>
    {/if}

    <section class="strum">
      <button class="strum-toggle" onclick={() => (strumOpen = !strumOpen)} aria-expanded={strumOpen}>
        <span class="strum-t">Strumming</span>
        <span class="strum-sum">{strumSummary}</span>
        <span class="chev" class:open={strumOpen}><Icon name="chevron-right" size={15} /></span>
      </button>
      {#if strumOpen}
        <div class="strum-body">
          {#if useUG}
            <p class="ug-note">Ultimate Guitar's patterns come back when you save. <button class="btn ghost" onclick={() => (useUG = false)}>Undo</button></p>
          {:else}
            <PatternEditor
              bind:patterns
              timeSig={meta.time_signature.replace(/\s+/g, '')}
              bpm={meta.bpm.trim() && validBpm(Number(meta.bpm)) ? Number(meta.bpm) : null}
              chords={songChords}
              instrument={prefs.instrument}
            />
            {#if song?.patterns_ug && (song.patterns_source === 'user' || !samePatterns(patterns, loadedPatterns))}
              <button class="btn ghost ug-reset" onclick={() => (useUG = true)}>Use Ultimate Guitar's patterns instead</button>
            {/if}
          {/if}
        </div>
      {/if}
    </section>

    <div class="tools">
      {#if narrow}
        <div class="seg" role="radiogroup" aria-label="Show">
          <button role="radio" aria-checked={view === 'text'} class:on={view === 'text'} onclick={() => (view = 'text')}>Text</button>
          <button role="radio" aria-checked={view === 'preview'} class:on={view === 'preview'} onclick={() => (view = 'preview')}>Preview</button>
        </div>
      {/if}
      <div class="menuwrap">
        <button class="btn" onclick={() => (sectionsOpen = !sectionsOpen)} aria-expanded={sectionsOpen}><Icon name="plus" size={14} /> Section</button>
        {#if sectionsOpen}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="menu" onpointerleave={() => (sectionsOpen = false)}>
            {#each SECTIONS as s}<button onclick={() => insertSection(s)}>{s}</button>{/each}
          </div>
        {/if}
      </div>
      <button class="btn" onclick={() => insertBlock(tabTemplate(meta.tuning))}><Icon name="plus" size={14} /> Tab block</button>
      {#if plainDetected}
        <button class="btn on" onclick={convertAll} title="Turn chord lines above lyrics into chord markup">Convert chord lines</button>
      {/if}
      <span class="spacer"></span>
      <span class="hint muted">{narrow ? 'Tap a lyric in the preview to add a chord' : 'Click a lyric in the preview to add a chord; drag chords to move them'}</span>
    </div>

    {#if notice}
      <div class="notice">
        <span>{notice.text}</span>
        {#if notice.undo}<button class="btn ghost" onclick={notice.undo}>Keep as pasted</button>{/if}
        <button class="btn ghost icon" onclick={() => (notice = null)} aria-label="Dismiss"><Icon name="x" size={14} /></button>
      </div>
    {/if}

    {#if isScoreSong}
      <div class="score-note">
        This song is a {song?.type ?? 'score'} file{song?.file?.name ? ` (${song.file.name})` : ''}: its notes and tracks come from the file. Edit the
        title, artist and the rest above; to change the music, edit the file in Guitar Pro (or similar) and import it again.
      </div>
    {:else}
    <div class="panes" class:narrow>
      <div class="pane text" class:hidden={narrow && view !== 'text'}>
        <MarkupEditor bind:this={editor} bind:value={content} onpasteconvert={pasted} />
      </div>
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div
        class="pane preview"
        class:hidden={narrow && view !== 'preview'}
        class:dragging={drag?.moved}
        bind:this={previewEl}
        onclick={previewClick}
        onpointerdown={chordDown}
        onpointermove={chordMove}
        onpointerup={chordUp}
        onpointercancel={() => (drag = null)}
      >
        {#if meta.title || meta.artist}
          <div class="pv-title">{meta.title || 'Untitled'}{#if meta.artist}<span class="muted"> · {meta.artist}</span>{/if}</div>
        {/if}
        {#if blocks.length}
          <SongBody {blocks} rename={(n) => n} wrap={prefs.wrap} fontSize={prefs.fontSize} onchordenter={noop} onchordleave={noop} onchordclick={noop} />
        {:else}
          <p class="muted empty-pv">The preview shows up here as you write.</p>
        {/if}
      </div>
    </div>
    {/if}

    {#if songId && isOwner}
      <div class="foot"><button class="btn ghost danger" onclick={remove} disabled={!canReachServer()} title={canReachServer() ? '' : 'Needs a connection'}
            >Delete song</button
          ></div>
    {/if}
  </div>

  {#if picker?.mode === 'add'}
    <div class="mark" style:left="{picker.mark.left}px" style:top="{picker.mark.top}px" style:height="{picker.mark.height}px"></div>
  {/if}
  {#if drag?.moved}
    <div class="ghost-chord" style:left="{drag.x}px" style:top="{drag.y}px">{drag.name}</div>
    {#if drag.drop}<div class="mark" style:left="{drag.drop.left}px" style:top="{drag.drop.top}px" style:height="{drag.drop.height}px"></div>{/if}
  {/if}
  {#if picker}
    {#key picker}
      <ChordPicker
        x={picker.x}
        y={picker.y}
        initial={picker.mode === 'edit' ? picker.name : ''}
        {songChords}
        onpick={pick}
        onremove={picker.mode === 'edit' ? removeChord : undefined}
        onclose={() => (picker = null)}
      />
    {/key}
  {/if}
{/if}

<style>
  .score-note {
    margin: 8px 0 20px;
    padding: 14px 16px;
    border-radius: 12px;
    background: var(--surface);
    color: var(--muted);
    font-size: 14px;
  }
  .wrap {
    max-width: 1440px;
    margin: 0 auto;
    padding: 18px 20px 40px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .head {
    display: flex;
    align-items: flex-end;
    gap: 8px;
    flex-wrap: wrap;
  }
  .back {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: 13px;
    color: var(--muted);
    text-decoration: none;
  }
  .back:hover {
    color: var(--text);
  }
  h1 {
    margin: 2px 0 0;
    font-size: 22px;
  }
  .spacer {
    flex: 1;
  }
  .status {
    font-size: 13px;
    color: var(--muted);
    margin-right: 6px;
    align-self: center;
  }
  .status.err {
    color: var(--danger);
  }
  .head .btn {
    align-self: center;
  }
  .strum {
    border-radius: 12px;
    background: var(--surface);
  }
  .strum-toggle {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 10px 14px;
    border: 0;
    background: none;
    cursor: pointer;
    text-align: left;
    border-radius: 12px;
  }
  .strum-toggle:hover {
    background: var(--hover);
  }
  .strum-t {
    font-weight: 600;
    font-size: 14px;
  }
  .strum-sum {
    flex: 1;
    min-width: 0;
    color: var(--muted);
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chev {
    display: grid;
    color: var(--muted);
    transition: transform 0.15s;
  }
  .chev.open {
    transform: rotate(90deg);
  }
  .strum-body {
    padding: 2px 14px 14px;
  }
  .ug-note {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--muted);
    font-size: 14px;
  }
  .ug-reset {
    margin-top: 8px;
    font-size: 13px;
  }
  .shared-note {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    padding: 8px 12px;
    border-radius: 9px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 13px;
  }
  .fields {
    display: grid;
    grid-template-columns: 2fr 1.6fr 0.7fr 0.55fr 0.9fr 1.4fr 1fr 1.15fr 0.65fr 0.7fr;
    gap: 8px;
  }
  .f-bpm {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .fields .f-bpm label {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .f-bpm .src {
    color: var(--muted);
    opacity: 0.8;
  }
  .bpm-row {
    display: flex;
    gap: 4px;
  }
  .bpm-row .input {
    flex: 1;
    width: 0;
  }
  .tapbtn {
    height: 36px;
    padding: 0 10px;
  }
  .tap-pop {
    position: fixed;
    z-index: 70;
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
  }
  .fields label,
  .f-bpm {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12px;
    color: var(--muted);
    min-width: 0;
  }
  .fields .input {
    color: var(--text);
    height: 36px;
    border-color: transparent;
    background: var(--surface);
  }
  .fields .input:focus {
    border-color: var(--accent);
  }
  .tools {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .hint {
    font-size: 12.5px;
  }
  .menuwrap {
    position: relative;
  }
  .menu {
    position: absolute;
    left: 0;
    top: 36px;
    z-index: 25;
    min-width: 160px;
    padding: 6px;
    background: var(--surface);
    border-radius: var(--radius);
    box-shadow:
      0 10px 30px rgb(0 0 0 / 0.3),
      0 0 0 1px var(--line);
  }
  .menu button {
    all: unset;
    display: block;
    width: 100%;
    box-sizing: border-box;
    padding: 7px 10px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 14px;
  }
  .menu button:hover {
    background: var(--surface-2);
  }
  .notice {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 4px 4px 12px;
    border-radius: 9px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 13px;
  }
  .notice span {
    flex: 1;
  }
  .panes {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 14px;
    height: max(460px, calc(100dvh - 300px));
  }
  .panes.narrow {
    grid-template-columns: minmax(0, 1fr);
    height: max(380px, calc(100dvh - 330px));
  }
  .pane {
    min-height: 0;
  }
  .pane.hidden {
    display: none;
  }
  .preview {
    overflow: auto;
    padding: 14px 18px 30vh;
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--surface) 45%, transparent);
    cursor: text;
  }
  .pv-title {
    font-weight: 650;
    margin-bottom: 6px;
  }
  .empty-pv {
    margin: 40px 0;
    text-align: center;
  }
  /* In the editor, chords are grabbed and dragged rather than scrolled past. */
  .preview :global(.ch) {
    cursor: grab;
    touch-action: none;
  }
  .preview.dragging,
  .preview.dragging :global(.ch) {
    cursor: grabbing;
  }
  .mark {
    position: fixed;
    z-index: 65;
    width: 2px;
    margin-left: -1px;
    border-radius: 2px;
    background: var(--accent);
    pointer-events: none;
    animation: blink 1s steps(2) infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0.35;
    }
  }
  .ghost-chord {
    position: fixed;
    z-index: 80;
    transform: translate(-50%, -130%);
    padding: 2px 8px;
    border-radius: 6px;
    background: var(--accent);
    color: var(--accent-ink);
    font-weight: 700;
    pointer-events: none;
    box-shadow: 0 6px 20px rgb(0 0 0 / 0.3);
  }
  .foot {
    display: flex;
    justify-content: flex-end;
  }
  .seg {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    gap: 2px;
    border-radius: 10px;
    background: var(--surface-2);
  }
  .seg button {
    all: unset;
    display: grid;
    place-items: center;
    height: 26px;
    padding: 0 10px;
    box-sizing: border-box;
    border-radius: 7px;
    font: 600 12.5px var(--font-ui);
    color: var(--muted);
    cursor: pointer;
  }
  .seg button.on {
    background: var(--bg);
    color: var(--text);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  }
  @media (max-width: 1100px) {
    .fields {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
    .f-title,
    .f-artist {
      grid-column: span 2;
    }
  }
  .more-toggle {
    display: none;
  }
  @media (max-width: 640px) {
    .wrap {
      padding: 12px 12px 30px;
      gap: 10px;
    }
    h1 {
      font-size: 19px;
    }
    .fields {
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 6px;
    }
    .f-title {
      grid-column: span 4;
    }
    .f-artist,
    .f-tuning,
    .f-bpm {
      grid-column: span 2;
    }
    .tap-pop {
      left: 0 !important;
      right: 0;
      top: auto !important;
      bottom: 0;
      width: auto;
      padding: 16px 16px calc(18px + env(safe-area-inset-bottom));
      border-radius: 18px 18px 0 0;
    }
    .fields:not(.more) .extra {
      display: none;
    }
    .more-toggle {
      display: inline-flex;
      grid-column: span 4;
      justify-self: start;
      height: 26px;
      padding: 0 6px;
      font-size: 12.5px;
    }
    .hint {
      width: 100%;
      font-size: 12px;
    }
  }
</style>
