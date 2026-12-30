<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { api, personName, type EntryInput, type Setlist, type SetlistEntry, type Song } from '../lib/api';
  import { auth } from '../lib/auth.svelte';
  import { router } from '../lib/router.svelte';
  import Icon from '../components/Icon.svelte';
  import ShareDialog from '../components/ShareDialog.svelte';
  import ExportDialog from '../components/ExportDialog.svelte';
  import { pdfFilename, type ExportOptions } from '../lib/exportopts';
  import { loadSetlistForExport } from '../lib/setlistexport';
  import { prefs } from '../lib/settings.svelte';
  import * as data from '../lib/offline/data.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import BandBar from '../components/band/BandBar.svelte';
  import { band, startSession } from '../lib/band/band.svelte';
  import { countdown, formatGig, splitGigs } from '../lib/home';
  import { RELATION_LABELS } from '../lib/keys';
  import {
    easiestShapes,
    fmtLength,
    originalSounding,
    plainEntry,
    resolveEntry,
    summarize,
    toInput,
    transition,
    transitionNotes,
    transposeAll,
  } from '../lib/setbuilder';
  import { fmtDuration } from '../lib/tempo';
  import { Reorder } from '../lib/reorder.svelte';
  import EntrySheet from '../components/setlist/EntrySheet.svelte';
  import SongPicker from '../components/setlist/SongPicker.svelte';
  import OrderPreview from '../components/setlist/OrderPreview.svelte';
  import Sheet from '../components/setlist/Sheet.svelte';

  let props: { id: number } = $props();
  // App remounts this page per id, so reading it once is intended.
  const id = untrack(() => props.id);

  let list = $state<Setlist | null>(null);
  let error = $state('');
  let renaming = $state(false);
  let newName = $state('');
  let sharing = $state(false);
  let exporting = $state(false);

  async function makePdf(o: ExportOptions) {
    const [{ buildPdf }, data] = await Promise.all([import('../lib/pdf'), loadSetlistForExport(id)]);
    const doc = await buildPdf(data.songs, o, { accidentals: prefs.accidentals, lefty: prefs.lefty, wrap: prefs.wrap }, { setlistName: data.name });
    doc.save(pdfFilename(data.name));
  }
  let saveError = $state('');

  let isOwner = $derived(list?.access === 'owner');
  let canEdit = $derived(list?.access === 'owner' || list?.access === 'edit');

  data.setlist(id, (l) => (list = l)).catch((e) => (error = e.message));

  // Changing a setlist needs the server; playing and printing it don't.
  let online = $derived(canReachServer());
  let editable = $derived(canEdit && online);
  const needsNet = 'Needs a connection';

  // ---- The set as it's played: songs, each entry's key and capo, transitions ----
  let songs = $derived(list?.songs ?? []);
  let entries = $derived<SetlistEntry[]>(
    songs.map((s, i) => {
      const e = list?.entries?.[i];
      return e && e.song_id === s.id ? e : plainEntry(s.id);
    }),
  );
  let resolved = $derived(songs.map((s, i) => resolveEntry(s, entries[i])));
  let trans = $derived(songs.map((s, i) => (i ? transition(resolved[i - 1], resolved[i], songs[i - 1].tuning, s.tuning) : null)));
  let sum = $derived(summarize(songs, resolved, entries, list?.target_sec));
  let setAt = $derived(new Map(sum.sets.map((p) => [p.start, p])));
  let showSets = $derived(sum.sets.length > 1 || entries[0]?.set_break != null);
  let originals = $derived(songs.map((s, i) => originalSounding(s, entries[i])));

  // ---- Saving: changes show at once; the whole list is sent, one save at a time ----
  let dirty = false;
  let inflight = false;
  let saveTimer: ReturnType<typeof setTimeout>;
  function setLocal(newSongs: Song[], newEntries: SetlistEntry[], delay = 0) {
    if (!list) return;
    list.songs = newSongs;
    list.entries = newEntries;
    list.song_count = newSongs.length;
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, delay);
  }
  async function flushSave() {
    if (inflight || !dirty || !list) return;
    dirty = false;
    inflight = true;
    saveError = '';
    try {
      const l = await api.updateSetlist(id, { entries: entries.map(toInput) });
      if (!dirty) {
        list = l;
        data.cacheSetlist(l);
      }
    } catch (e) {
      saveError = (e as Error).message;
      dirty = false;
      data.setlist(id, (l) => (list = l)).catch(() => {});
    }
    inflight = false;
    if (dirty) flushSave();
  }
  onDestroy(() => {
    if (dirty) {
      clearTimeout(saveTimer);
      flushSave();
    }
  });

  // One step back for the big changes (a new order, keys for the whole set).
  let undo = $state<{ songs: Song[]; entries: SetlistEntry[]; label: string } | null>(null);
  let undoTimer: ReturnType<typeof setTimeout>;
  function withUndo(label: string, newSongs: Song[], newEntries: SetlistEntry[]) {
    undo = { songs: songs.slice(), entries: entries.slice(), label };
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => (undo = null), 12000);
    setLocal(newSongs, newEntries);
  }
  function undoNow() {
    if (!undo) return;
    setLocal(undo.songs, undo.entries);
    undo = null;
  }

  function moveTo(from: number, to: number) {
    if (from === to || to < 0 || to >= songs.length) return;
    const s = songs.slice();
    // A set break stays where the set starts: moving its first song passes
    // the break on to the song after it.
    const e = entries.map((x) => ({ ...x }));
    if (e[from].set_break != null && from + 1 < e.length && e[from + 1].set_break == null) {
      e[from + 1].set_break = e[from].set_break;
      e[from].set_break = null;
    }
    s.splice(to, 0, ...s.splice(from, 1));
    e.splice(to, 0, ...e.splice(from, 1));
    setLocal(s, e);
  }

  function removeAt(i: number) {
    setLocal(
      songs.filter((_, k) => k !== i),
      entries.filter((_, k) => k !== i),
    );
  }

  function setEntry(i: number, patch: Partial<EntryInput>) {
    setLocal(
      songs,
      entries.map((e, k) => (k === i ? { ...e, ...patch } : e)),
      400,
    );
  }

  function applyOrder(order: number[], label: string) {
    withUndo(
      label,
      order.map((i) => songs[i]),
      order.map((i) => entries[i]),
    );
  }

  function applyInputs(inputs: EntryInput[], label: string) {
    withUndo(
      label,
      songs,
      entries.map((e, i) => ({ ...e, ...inputs[i] })),
    );
  }

  // ---- Panels ----
  let sheetAt = $state<number | null>(null);
  let picking = $state(false);
  let preview = $state<'suggest' | 'tuning' | null>(null);
  let keysOpen = $state(false);
  let inSet = $derived(songs.reduce((m, s) => m.set(s.id, (m.get(s.id) ?? 0) + 1), new Map<number, number>()));
  // Songs that can go in: mine and the setlist owner's.
  let allowed = $derived([auth.user!.id, list?.owner.id ?? 0]);

  // ---- Target length ----
  let targetEditing = $state(false);
  let targetMin = $state('');
  async function saveTarget(e: SubmitEvent) {
    e.preventDefault();
    const m = Number(targetMin);
    try {
      list = await api.updateSetlist(id, { target_sec: m > 0 ? Math.round(m * 60) : null });
      data.cacheSetlist(list);
      targetEditing = false;
    } catch (err) {
      saveError = (err as Error).message;
    }
  }

  // ---- Dragging a song to a new place (touch and mouse; arrow keys on the handle) ----
  let listEl = $state<HTMLOListElement>();
  const rows = new Reorder(() => listEl, moveTo);

  const signed = (n: number) => (n > 0 ? `+${n}` : `−${-n}`);

  async function rename(e: SubmitEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    list = await api.updateSetlist(id, { name: newName.trim() });
    data.cacheSetlist(list);
    renaming = false;
  }

  async function leave() {
    if (!list || !confirm(`Leave "${list.name}"? You'll lose access unless ${personName(list.owner)} shares it again.`)) return;
    await api.unshare('setlist', id, auth.user!.id);
    router.go('/setlists', true);
  }

  async function del() {
    if (!list || !confirm(`Delete setlist "${list.name}"? The songs stay in your library.`)) return;
    await api.deleteSetlist(id);
    router.go('/setlists', true);
  }

  // ---- The gig: date (and time), venue, notes ----
  let gigEditing = $state(false);
  let gigDate = $state('');
  let gigTime = $state('');
  let gigVenue = $state('');
  let gigNotes = $state('');
  let gigError = $state('');
  let gigSaving = $state(false);
  let hasGig = $derived(!!(list?.gig_date || list?.venue || list?.notes));
  let gigPast = $derived(!!list?.gig_date && splitGigs([list], new Date()).past.length > 0);
  function editGig() {
    const g = list?.gig_date ?? '';
    gigDate = g.slice(0, 10);
    gigTime = g.length > 10 ? g.slice(11, 16) : '';
    gigVenue = list?.venue ?? '';
    gigNotes = list?.notes ?? '';
    gigError = '';
    gigEditing = true;
  }
  async function saveGig(e: SubmitEvent) {
    e.preventDefault();
    gigSaving = true;
    gigError = '';
    try {
      list = await api.updateSetlist(id, {
        gig_date: gigDate ? gigDate + (gigTime ? 'T' + gigTime : '') : null,
        venue: gigVenue,
        notes: gigNotes,
      });
      data.cacheSetlist(list);
      gigEditing = false;
    } catch (err) {
      gigError = (err as Error).message;
    }
    gigSaving = false;
  }

  // ---- Band mode ----
  let inBand = $derived(band.ctx?.kind === 'user' && band.ctx.setlistId === id);
  let starting = $state(false);
  async function startBand() {
    if (inBand) {
      band.panel = true;
      return;
    }
    starting = true;
    try {
      await startSession(id, auth.user!.id);
      band.panel = true;
    } catch (e) {
      alert("Couldn't start a band session: " + (e as Error).message);
    }
    starting = false;
  }

  function add(song: Song) {
    if (!list) return;
    setLocal([...songs, song], [...entries, plainEntry(song.id)]);
  }
</script>

<div class="page">
  {#if error}
    <p class="empty">Couldn't load setlist: {error}</p>
  {:else if list}
    <a href="/setlists" class="muted back">← Setlists</a>
    <div class="head">
      {#if renaming}
        <form onsubmit={rename} class="rename">
          <!-- svelte-ignore a11y_autofocus -->
          <input class="input" bind:value={newName} autofocus />
          <button class="btn primary">Save</button>
          <button type="button" class="btn" onclick={() => (renaming = false)}>Cancel</button>
        </form>
      {:else}
        <div class="titles">
          <h1>{list.name}</h1>
          {#if !isOwner}
            <div class="byline">
              <Icon name="users" size={13} /> Shared by {personName(list.owner)} · {canEdit ? 'You can edit' : 'View only'}
            </div>
          {:else if list.share_count > 0}
            <button class="byline link" onclick={() => (sharing = true)}><Icon name="users" size={13} /> Shared</button>
          {/if}
        </div>
        <span class="spacer"></span>
        {#if list.songs?.length}
          <!-- The three ways to start: big on a phone. -->
          <div class="start">
            <a class="btn primary" href="/song/{list.songs[0].id}?setlist={list.id}&i=0"><Icon name="play" size={14} /> Play</a>
            <a class="btn ghost" href="/song/{list.songs[0].id}?setlist={list.id}&i=0&stage=1" title="Play full screen, one song after another"
              ><Icon name="maximize" size={14} /> Stage</a
            >
            <button
              class="btn ghost"
              class:on={inBand}
              onclick={startBand}
              disabled={starting || (!online && !inBand)}
              title={online ? 'Play together: your device leads everyone else\'s' : needsNet}><Icon name="radio" size={14} /> Band</button
            >
          </div>
          <button class="btn ghost" onclick={() => (exporting = true)}><Icon name="printer" size={14} /> Print / PDF</button>
        {/if}
        {#if isOwner}
          <button class="btn ghost" onclick={() => (sharing = true)} disabled={!online} title={online ? '' : needsNet}
            ><Icon name="share" size={14} /> Share</button
          >
        {/if}
        {#if canEdit}
          <button class="btn ghost" onclick={() => ((newName = list!.name), (renaming = true))} disabled={!online} title={online ? '' : needsNet}
            ><Icon name="pencil" size={14} /> Rename</button
          >
        {/if}
        {#if isOwner}
          <button class="btn ghost danger" onclick={del} disabled={!online} title={online ? '' : needsNet}>Delete</button>
        {:else}
          <button class="btn ghost" onclick={leave} disabled={!online} title={online ? '' : needsNet}>Leave</button>
        {/if}
      {/if}
    </div>

    {#if gigEditing}
      <form class="gig-form" onsubmit={saveGig}>
        <div class="gig-row">
          <label>Date<input class="input" type="date" bind:value={gigDate} /></label>
          <label>Time <span class="muted">(optional)</span><input class="input" type="time" bind:value={gigTime} disabled={!gigDate} /></label>
        </div>
        <label>Venue<input class="input" bind:value={gigVenue} maxlength="200" placeholder="Where it's played" /></label>
        <label>Notes<textarea class="input" bind:value={gigNotes} maxlength="4000" rows="3" placeholder="Load-in at 7, bring the capo…"></textarea></label>
        {#if gigError}<p class="err">{gigError}</p>{/if}
        <div class="gig-actions">
          {#if hasGig}<button type="button" class="btn ghost danger" onclick={() => ((gigDate = ''), (gigTime = ''), (gigVenue = ''), (gigNotes = ''))}>Clear</button>{/if}
          <span class="spacer"></span>
          <button type="button" class="btn" onclick={() => (gigEditing = false)}>Cancel</button>
          <button class="btn primary" disabled={gigSaving}>Save</button>
        </div>
      </form>
    {:else if hasGig}
      <div class="gig" class:past={gigPast}>
        {#if list.gig_date}
          <span class="gig-when"><Icon name="flag" size={14} /> {formatGig(list.gig_date, new Date())}</span>
          <span class="gig-count">{countdown(list.gig_date, new Date())}</span>
        {/if}
        {#if list.venue}<span class="gig-venue">{list.venue}</span>{/if}
        {#if canEdit}<button class="btn ghost gig-edit" onclick={editGig} disabled={!online} title={online ? 'Edit the gig' : needsNet}><Icon name="pencil" size={13} /> Edit</button>{/if}
        {#if list.notes}<p class="gig-notes">{list.notes}</p>{/if}
      </div>
    {:else if canEdit && online}
      <button class="add-gig" onclick={editGig}><Icon name="plus" size={13} /> Add a gig date</button>
    {/if}

    <BandBar setlistId={id} userId={auth.user!.id} titles={list.songs?.map((s) => s.title) ?? []} />

    {#if canEdit && !online}
      <p class="muted offline-note">You're offline: playing, stage mode and printing work; changing the setlist needs a connection.</p>
    {/if}
    {#if songs.length}
      <section class="summary" aria-label="Set summary">
        <div class="stat big">
          <b>{fmtLength(sum.seconds)}</b>
          <span>{sum.estimated ? `about · ${sum.estimated} estimated` : 'total'}</span>
        </div>
        <div class="stat"><b>{sum.count}</b><span>{sum.count === 1 ? 'song' : 'songs'}</span></div>
        <div class="stat keys"><b>{sum.keys.join(' ') || '—'}</b><span>{sum.keys.length === 1 ? 'key' : 'keys'}</span></div>
        <div class="stat"><b>{sum.capoChanges}</b><span>capo {sum.capoChanges === 1 ? 'change' : 'changes'}</span></div>
        <div class="stat" class:warn={sum.tuningChanges > 0}><b>{sum.tuningChanges}</b><span>{sum.tuningChanges === 1 ? 'retune' : 'retunes'}</span></div>
        <div class="stat"><b>{sum.avgBpm ?? '—'}</b><span>avg BPM</span></div>
        <div class="target">
          {#if targetEditing}
            <form onsubmit={saveTarget} class="target-form">
              <!-- svelte-ignore a11y_autofocus -->
              <input class="input" type="number" min="0" max="1440" step="5" bind:value={targetMin} autofocus aria-label="Target length in minutes" />
              <span class="muted">min</span>
              <button class="btn primary sm">Set</button>
              <button type="button" class="btn ghost sm" onclick={() => (targetEditing = false)}>Cancel</button>
            </form>
          {:else if list.target_sec}
            {@const over = sum.overBy ?? 0}
            <div class="meter" style:--fill="{Math.min(100, (sum.seconds / list.target_sec) * 100)}%" class:over={over > 60} class:under={over < -300}></div>
            <span class="target-text">
              Target {fmtLength(list.target_sec)} ·
              <b>{Math.abs(over) < 60 ? 'right on time' : over > 0 ? `${fmtLength(over)} over` : `${fmtLength(-over)} to spare`}</b>
            </span>
            {#if editable}<button class="link" onclick={() => ((targetMin = String(Math.round(list!.target_sec! / 60))), (targetEditing = true))}>Change</button>{/if}
          {:else if editable}
            <button class="link" onclick={() => ((targetMin = '45'), (targetEditing = true))}><Icon name="clock" size={13} /> Set a target length</button>
          {/if}
        </div>
        {#if sum.sets.length > 1}
          <div class="sets">
            {#each sum.sets as p (p.start)}<span><b>{p.label}</b> {fmtLength(p.seconds)} · {p.end - p.start}</span>{/each}
          </div>
        {/if}
      </section>
    {/if}

    {#if editable}
      <div class="tools">
        <button class="btn primary" onclick={() => (picking = true)}><Icon name="plus" size={14} /> Add songs</button>
        {#if songs.length > 2}
          <button class="btn soft" onclick={() => (preview = 'suggest')}><Icon name="wand" size={14} /> Suggest order</button>
          {#if sum.tuningChanges > 0}<button class="btn soft" onclick={() => (preview = 'tuning')}><Icon name="guitar" size={14} /> Group by tuning</button>{/if}
        {/if}
        {#if songs.length}<button class="btn soft" onclick={() => (keysOpen = true)}><Icon name="sliders" size={14} /> Set keys</button>{/if}
        <span class="spacer"></span>
        {#if songs.length}<a class="btn ghost" href="/setlists/{id}/print?sheet=run"><Icon name="list" size={14} /> Run sheet</a>{/if}
      </div>
    {:else if songs.length}
      <div class="tools">
        <span class="spacer"></span>
        <a class="btn ghost" href="/setlists/{id}/print?sheet=run"><Icon name="list" size={14} /> Run sheet</a>
      </div>
    {/if}
    {#if saveError}<p class="err">{saveError}</p>{/if}

    {#if !songs.length}
      <div class="empty-set">
        <p>No songs yet.</p>
        {#if editable}<button class="btn primary" onclick={() => (picking = true)}><Icon name="plus" size={14} /> Add songs</button>{/if}
      </div>
    {:else}
      <ol class="set" class:dragging={!!rows.drag} bind:this={listEl}>
        {#each songs as s, i (i + ':' + s.id)}
          {@const r = resolved[i]}
          {@const e = entries[i]}
          {@const t = trans[i]}
          {@const part = showSets ? setAt.get(i) : undefined}
          <li class:lifted={rows.drag?.from === i} style:transform={rows.drag ? `translateY(${rows.shift(i)}px)` : null}>
            {#if part}
              <div class="sethead" class:first={i === 0}>
                <span>{part.label}</span>
                <span class="muted">{fmtLength(part.seconds)} · {part.end - part.start} {part.end - part.start === 1 ? 'song' : 'songs'}</span>
                {#if i > 0}<span class="muted brk">— break —</span>{/if}
              </div>
            {:else if t}
              {@const notes = transitionNotes(t)}
              <div class="trans {t.tone}" title="{RELATION_LABELS[t.relation]}{notes.length ? ' · ' + notes.join(' · ') : ''}">
                <span class="tdot"></span>
                <span class="tlabel">{RELATION_LABELS[t.relation]}</span>
                {#if t.retune}<span class="tchip bad"><Icon name="alert" size={11} /> Retune: {t.retune.to}</span>{/if}
                {#if t.capoChange}<span class="tchip" class:hot={t.bigCapoMove}>Capo {t.capoFrom} → {t.capoTo}</span>{/if}
                {#if t.bpmDelta != null && Math.abs(t.bpmDelta) >= 15}<span class="tchip">{t.bpmDelta > 0 ? '+' : '−'}{Math.abs(t.bpmDelta)} BPM</span>{/if}
              </div>
            {/if}
            <div class="row">
              {#if editable}
                <button class="grip" onpointerdown={(ev) => rows.start(ev, i)} onkeydown={(ev) => rows.key(ev, i)} aria-label="Move {s.title} (drag, or use the arrow keys)"
                  ><Icon name="grip" size={18} /></button
                >
              {/if}
              <span class="num">{i + 1}</span>
              <a href="/song/{s.id}?setlist={list.id}&i={i}" class="t">
                <b>{s.title}</b>
                <span class="sub">
                  <span class="artist">{s.artist}</span>
                  {#if s.owner.id !== list.owner.id}<span class="by">added by {personName(s.owner)}</span>{/if}
                </span>
                <span class="meta">
                  {#if r.bpm}<span>{Math.round(r.bpm)} BPM</span>{/if}
                  <span title={r.estimated ? 'Estimated from the tempo and the length of the sheet' : ''}>{r.estimated ? '~' : ''}{fmtDuration(r.seconds)}</span>
                  {#if r.timeSignature && r.timeSignature !== '4/4'}<span>{r.timeSignature}</span>{/if}
                  {#if !r.standardTuning}<span class="tun">{r.tuning}</span>{/if}
                </span>
                {#if e.notes}<span class="cue">{e.notes}</span>{/if}
              </a>
              <button class="keyblock" class:set={e.transpose != null || e.capo != null} onclick={() => (sheetAt = i)} aria-label="Key and capo for {s.title}: {r.soundingName ? 'sounds ' + r.soundingName : 'key unknown'}, capo {r.capo}">
                <span class="kline">
                  {#if originals[i] && originals[i] !== r.soundingName}<span class="orig">{originals[i]} →</span>{/if}
                  {#if r.keyGuessed}<span class="orig" title="The sheet has no key: guessed from its chords">≈</span>{/if}
                  <b>{r.soundingName || '?'}</b>
                  {#if r.transpose}<span class="tp">{signed(r.transpose)}</span>{/if}
                </span>
                <span class="cline">{r.capo ? `Capo ${r.capo} · ${r.shapesName} shapes` : 'No capo'}</span>
              </button>
            </div>
          </li>
        {/each}
      </ol>
      <p class="muted legend">
        <span class="lg good"></span> same or relative key <span class="lg ok"></span> a fifth or a step away <span class="lg far"></span> distant key ·
        {editable ? 'tap a key to set it for this set' : 'keys as this set plays them'}
      </p>
    {/if}
  {:else}
    <p class="muted">Loading…</p>
  {/if}
</div>

{#if exporting && list}
  <ExportDialog
    title="Print or save setlist"
    hasNotes={true}
    onclose={() => (exporting = false)}
    onpdf={makePdf}
    onprint={() => router.go(`/setlists/${id}/print?autoprint=1`)}
  />
{/if}

{#if list && sheetAt !== null && songs[sheetAt]}
  {@const i = sheetAt}
  <EntrySheet
    song={songs[i]}
    entry={entries[i]}
    position={i + 1}
    prev={i > 0 ? resolved[i - 1] : null}
    prevTitle={i > 0 ? songs[i - 1].title : ''}
    canEdit={editable}
    href="/song/{songs[i].id}?setlist={id}&i={i}"
    onchange={(p) => setEntry(i, p)}
    onremove={() => {
      sheetAt = null;
      removeAt(i);
    }}
    onclose={() => (sheetAt = null)}
  />
{/if}

{#if picking && list}
  <SongPicker {allowed} {inSet} onadd={add} onclose={() => (picking = false)} />
{/if}

{#if preview && list}
  <OrderPreview
    {songs}
    {resolved}
    {entries}
    mode={preview}
    onclose={() => (preview = null)}
    onapply={(order) => {
      applyOrder(order, preview === 'tuning' ? 'Grouped by tuning' : 'New order applied');
      preview = null;
    }}
  />
{/if}

{#if keysOpen && list}
  <Sheet title="Keys for the whole set" subtitle="Changes every song's set key or capo; Undo puts them back" onclose={() => (keysOpen = false)}>
    <div class="keyops">
      <div class="op">
        <div><b>Transpose the set</b><span class="muted">Every song up or down, capos stay</span></div>
        <div class="pair">
          <button class="btn soft" onclick={() => applyInputs(transposeAll(entries, resolved, -1), 'Set down a semitone')}><Icon name="minus" size={14} /> 1</button>
          <button class="btn soft" onclick={() => applyInputs(transposeAll(entries, resolved, 1), 'Set up a semitone')}><Icon name="plus" size={14} /> 1</button>
        </div>
      </div>
      <button class="op btnlike" onclick={() => (applyInputs(easiestShapes(songs, entries, resolved, 0), 'Easiest capos'), (keysOpen = false))}>
        <div><b>Easiest capos</b><span class="muted">Same keys; each song gets the capo with the most open shapes</span></div>
        <Icon name="chevron-right" />
      </button>
      <button class="op btnlike" onclick={() => (applyInputs(easiestShapes(songs, entries, resolved, 2), 'Capo-friendly keys'), (keysOpen = false))}>
        <div><b>Capo-friendly keys</b><span class="muted">Moves a song up to 2 semitones when that makes the shapes much easier</span></div>
        <Icon name="chevron-right" />
      </button>
      <button
        class="op btnlike"
        onclick={() => (applyInputs(entries.map((e) => ({ ...toInput(e), transpose: null, capo: null })), 'Set keys cleared'), (keysOpen = false))}
      >
        <div><b>Let each player choose</b><span class="muted">Clear the set's keys and capos: everyone uses their own</span></div>
        <Icon name="chevron-right" />
      </button>
    </div>
    <p class="muted keynow">Now: {sum.keys.join(' · ') || 'no keys known'} · {sum.capoChanges} capo {sum.capoChanges === 1 ? 'change' : 'changes'}</p>
  </Sheet>
{/if}

{#if undo}
  <div class="undo" role="status">
    <span>{undo.label}</span>
    <button class="btn ghost sm" onclick={undoNow}><Icon name="undo" size={14} /> Undo</button>
  </div>
{/if}

{#if sharing && list}
  <ShareDialog kind="setlist" id={list.id} name={list.name} onclose={() => (sharing = false)} onchange={(n) => list && (list.share_count = n)} />
{/if}

<style>
  .gig {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    margin: -6px 0 18px;
    padding: 12px 14px;
    border-radius: 14px;
    background: linear-gradient(120deg, color-mix(in srgb, var(--accent) 12%, var(--surface)), var(--surface) 75%);
    font-size: 14px;
  }
  .gig.past {
    background: var(--surface);
    color: var(--muted);
  }
  .gig-when {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-weight: 650;
  }
  .gig-count {
    padding: 1px 9px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 650;
    font-size: 12.5px;
  }
  .gig.past .gig-count {
    background: var(--surface-2);
    color: var(--muted);
  }
  .gig-venue {
    color: var(--muted);
  }
  .gig-edit {
    margin-left: auto;
    height: 28px;
  }
  .gig-notes {
    flex-basis: 100%;
    margin: 2px 0 0;
    white-space: pre-wrap;
    color: var(--muted);
    font-size: 13.5px;
  }
  .add-gig {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin: -8px 0 16px;
    color: var(--muted);
    font-size: 13px;
    cursor: pointer;
  }
  .add-gig:hover {
    color: var(--accent);
  }
  .gig-form {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin: -6px 0 18px;
    padding: 14px;
    border-radius: 14px;
    background: var(--surface);
  }
  .gig-form label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1;
    min-width: 0;
    font-size: 13px;
    font-weight: 550;
  }
  .gig-form textarea {
    height: auto;
    padding: 8px 12px;
    resize: vertical;
    font: inherit;
  }
  .gig-row {
    display: flex;
    gap: 10px;
  }
  .gig-actions {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .offline-note {
    margin: 0 0 14px;
    font-size: 13px;
  }
  .back {
    text-decoration: none;
    font-size: 13px;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin: 8px 0 18px;
  }
  .head h1 {
    margin: 0;
  }
  .titles {
    min-width: 0;
  }
  .byline {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 4px;
    font-size: 13px;
    color: var(--muted);
  }
  .byline.link {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 4px;
    font-size: 13px;
    color: var(--accent);
    cursor: pointer;
  }
  .by {
    font-size: 12px;
    color: var(--accent);
  }
  .err {
    color: var(--danger);
    font-size: 13px;
  }
  .spacer {
    flex: 1;
  }
  .rename {
    display: flex;
    gap: 8px;
    flex: 1;
  }
  .rename .input {
    flex: 1;
  }
  .start {
    display: contents;
  }
  .btn.soft {
    background: var(--surface-2);
    color: var(--text);
  }
  .btn.soft:hover {
    background: var(--hover);
  }
  .btn.sm {
    height: 28px;
    padding: 0 10px;
    font-size: 13px;
  }
  .link {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--accent);
    font-size: 13px;
    cursor: pointer;
  }

  /* ---- Summary ---- */
  .summary {
    display: flex;
    flex-wrap: wrap;
    align-items: stretch;
    gap: 6px 22px;
    margin: 0 0 14px;
    padding: 14px 18px;
    border-radius: 16px;
    background: var(--surface);
  }
  .stat {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .stat b {
    font-size: 17px;
    font-weight: 700;
    line-height: 1.25;
    font-variant-numeric: tabular-nums;
  }
  .stat span {
    font-size: 12px;
    color: var(--muted);
  }
  .stat.big b {
    font-size: 26px;
    color: var(--accent);
    letter-spacing: -0.02em;
  }
  .stat.keys b {
    max-width: 220px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--chord);
  }
  .stat.warn b {
    color: var(--danger);
  }
  .target {
    flex-basis: 100%;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 12px;
    font-size: 13px;
  }
  .target:empty {
    display: none;
  }
  .meter {
    position: relative;
    flex: 1 1 160px;
    max-width: 280px;
    height: 6px;
    border-radius: 99px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .meter::after {
    content: '';
    position: absolute;
    inset: 0 auto 0 0;
    width: var(--fill);
    border-radius: inherit;
    background: var(--good);
  }
  .meter.over::after {
    background: var(--danger);
  }
  .meter.under::after {
    background: var(--accent);
  }
  .target-form {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .target-form .input {
    width: 80px;
    height: 30px;
  }
  .sets {
    flex-basis: 100%;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .sets span {
    padding: 3px 10px;
    border-radius: 999px;
    background: var(--surface-2);
    font-size: 12.5px;
    color: var(--muted);
  }
  .sets b {
    color: var(--text);
  }

  /* ---- Tools ---- */
  .tools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin: 0 0 14px;
  }
  .empty-set {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    padding: 36px 16px;
    border-radius: 16px;
    background: var(--surface);
    color: var(--muted);
  }
  .empty-set p {
    margin: 0;
  }

  /* ---- The set ---- */
  .set {
    list-style: none;
    margin: 0;
    padding: 4px 0;
    border-radius: 16px;
    background: var(--surface);
  }
  .set li {
    position: relative;
    background: var(--surface);
    border-radius: 12px;
  }
  .set.dragging li {
    transition: transform 0.15s ease;
  }
  .set.dragging li.lifted {
    z-index: 5;
    transition: none;
    box-shadow: 0 12px 34px rgb(0 0 0 / 0.28);
  }
  .set.dragging {
    user-select: none;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 60px;
    padding: 6px 12px 6px 6px;
  }
  .grip {
    all: unset;
    display: grid;
    place-items: center;
    width: 32px;
    height: 44px;
    flex: none;
    border-radius: 8px;
    color: var(--muted);
    opacity: 0.6;
    cursor: grab;
    touch-action: none;
  }
  .grip:hover,
  .grip:focus-visible {
    opacity: 1;
    background: var(--surface-2);
  }
  .grip:active {
    cursor: grabbing;
  }
  .num {
    width: 24px;
    flex: none;
    text-align: right;
    color: var(--muted);
    font: 600 13px var(--font-mono);
  }
  .set li:not(:has(.grip)) .row {
    padding-left: 12px;
  }
  .t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 4px 6px;
    text-decoration: none;
  }
  .t b {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .t:hover b {
    color: var(--accent);
  }
  .sub {
    display: flex;
    gap: 8px;
    font-size: 13px;
    color: var(--muted);
    overflow: hidden;
    white-space: nowrap;
  }
  .artist {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 10px;
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .tun {
    color: var(--danger);
    font-weight: 600;
  }
  .cue {
    font-size: 12.5px;
    color: var(--section);
  }
  .keyblock {
    all: unset;
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    min-width: 92px;
    padding: 6px 10px;
    border-radius: 12px;
    cursor: pointer;
    text-align: right;
  }
  .keyblock:hover,
  .keyblock:focus-visible {
    background: var(--surface-2);
  }
  .keyblock.set {
    background: var(--accent-soft);
  }
  .kline {
    display: flex;
    align-items: baseline;
    gap: 5px;
  }
  .kline b {
    font-size: 19px;
    color: var(--chord);
    letter-spacing: -0.01em;
  }
  .orig {
    font-size: 12.5px;
    color: var(--muted);
  }
  .tp {
    font: 600 11px var(--font-mono);
    color: var(--accent);
  }
  .cline {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
  }

  /* Between two songs */
  .trans {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 8px;
    margin: 0 12px 0 68px;
    padding: 3px 0;
    font-size: 11.5px;
    color: var(--muted);
  }
  .set li:not(:has(.grip)) .trans {
    margin-left: 44px;
  }
  .tdot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--line-strong);
  }
  .trans.good .tdot {
    background: var(--good);
  }
  .trans.ok .tdot {
    background: var(--accent);
  }
  .trans.far .tdot {
    background: var(--danger);
  }
  .trans.far .tlabel {
    color: var(--danger);
  }
  .tchip {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--surface-2);
    font-weight: 600;
  }
  .tchip.hot {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tchip.bad {
    background: color-mix(in srgb, var(--danger) 15%, transparent);
    color: var(--danger);
  }
  .sethead {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 4px 10px;
    margin: 10px 14px 0;
    padding: 10px 4px 2px;
    border-top: 1px dashed var(--line-strong);
    font-size: 12.5px;
  }
  .sethead.first {
    margin-top: 2px;
    border-top: 0;
    padding-top: 6px;
  }
  .sethead > span:first-child {
    font-weight: 750;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--accent);
  }
  .brk {
    margin-left: auto;
    font-size: 11.5px;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 6px;
    margin: 10px 4px 0;
    font-size: 12px;
  }
  .lg {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    margin-left: 4px;
  }
  .lg.good {
    background: var(--good);
  }
  .lg.ok {
    background: var(--accent);
  }
  .lg.far {
    background: var(--danger);
  }

  /* Whole-set keys */
  .keyops {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .op {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    border-radius: 14px;
    background: var(--surface-2);
  }
  .op > div:first-child {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .op span {
    font-size: 12.5px;
  }
  .btnlike {
    all: unset;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    border-radius: 14px;
    background: var(--surface-2);
    cursor: pointer;
  }
  .btnlike:hover {
    background: var(--hover);
  }
  .btnlike > div {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .pair {
    display: flex;
    gap: 6px;
  }
  .pair .btn {
    background: var(--surface);
  }
  .keynow {
    margin: 12px 0 0;
    font-size: 12.5px;
  }
  .undo {
    position: fixed;
    left: 50%;
    bottom: calc(24px + env(safe-area-inset-bottom));
    z-index: 65;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 8px 8px 16px;
    border-radius: 999px;
    background: var(--text);
    color: var(--bg);
    font-size: 14px;
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.3);
  }
  .undo .btn {
    color: var(--bg);
  }
  @media (max-width: 640px) {
    .head .titles {
      flex-basis: 100%;
    }
    .head .spacer {
      display: none;
    }
    .start {
      display: flex;
      gap: 8px;
      flex-basis: 100%;
    }
    .start .btn {
      flex: 1;
      height: 46px;
      font-size: 15px;
      border-radius: 12px;
    }
    .start .btn.ghost {
      background: var(--surface-2);
      color: var(--text);
    }
    .summary {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px 12px;
      padding: 14px;
    }
    .stat.big,
    .stat.keys,
    .target,
    .sets {
      grid-column: 1 / -1;
    }
    .stat.keys b {
      max-width: none;
      white-space: normal;
    }
    .tools .btn {
      height: 38px;
      border-radius: 10px;
    }
    .tools .btn.primary {
      flex-basis: 100%;
      height: 44px;
      font-size: 15px;
    }
    .tools .spacer {
      display: none;
    }
    .row {
      padding-right: 6px;
    }
    .keyblock {
      min-width: 0;
      padding: 6px 8px;
    }
    .cline {
      font-size: 11px;
    }
    .num {
      width: 18px;
    }
    .trans {
      margin-left: 60px;
    }
  }
</style>
