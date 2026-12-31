<script lang="ts">
  // The songwriter's notebook: catch an idea (tap chords in a key, type
  // them, record a riff, jot words), keep ideas in the inbox, and work them
  // up into drafts. Everything here is private until shared.
  import { untrack } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import Recorder from '../components/write/Recorder.svelte';
  import ClipList from '../components/write/ClipList.svelte';
  import '../components/write/album/album.css';
  import AlbumCard from '../components/write/album/AlbumCard.svelte';
  import AlbumSheet from '../components/write/album/AlbumSheet.svelte';
  import { albums } from '../lib/write/album/albums.svelte';
  import { songStage, stageLabel, STAGES, type RealStage } from '../lib/write/album/stage';
  import SessionButton from '../components/write/session/SessionButton.svelte';
  import RhymeLookup from '../components/write/RhymeLookup.svelte';
  import { personName, write, type DraftInput } from '../lib/api';
  import { router } from '../lib/router.svelte';
  import { canReachServer, net } from '../lib/offline/data.svelte';
  import { playChord, pulse } from '../lib/audio/play';
  import { formatBytes, ago } from '../lib/backups';
  import { countChords, estimateKey, keyName, parseKey } from '../lib/keys';
  import { newsLabel } from '../lib/write/news';
  import { drafts, draftSync } from '../lib/write/drafts.svelte';
  import { diatonic } from '../lib/write/theory';
  import { beatsPerBar, parseProgression } from '../lib/write/grid';
  import { KIND_COLORS, SECTION_KINDS, type DraftSummary, type Idea, type Notebook, type Section } from '../lib/write/types';
  import type { Recording } from '../lib/write/capture.svelte';
  import type { HeardDraft, ListenSource } from '../components/listen/ListenPanel.svelte';

  let nb = $state<Notebook | null>(null);
  let error = $state('');
  let online = $derived(canReachServer());
  function load() {
    drafts.notebook((n) => {
      nb = n;
      fromNoodle();
    }).catch((e) => (error = (e as Error).message));
  }
  // From Noodle, with something kept: ?draft=<idea> starts a draft from it, ?listen=<idea> listens to it.
  let asked = untrack(() => ({ draft: Number(router.query.get('draft')), listen: Number(router.query.get('listen')) }));
  function fromNoodle() {
    const id = asked.draft || asked.listen;
    const i = id && nb?.ideas.find((x) => x.id === id);
    if (!i) return;
    const { draft } = asked;
    asked = { draft: 0, listen: 0 };
    router.go('/write', true);
    if (draft) void ideaToNewDraft(i);
    else void openListen(i);
  }
  load();
  // (Asked for from this very page, by a session.)
  $effect(() => {
    const q = router.query;
    if (!q.has('draft') && !q.has('listen')) return;
    asked = { draft: Number(q.get('draft')), listen: Number(q.get('listen')) };
    untrack(fromNoodle);
  });

  // From a session, to start something new: the card, ready.
  $effect(() => {
    if (!router.query.has('new')) return;
    router.go('/write', true);
    setTimeout(() => newCard?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300);
  });
  let newCard = $state<HTMLElement>();

  // ---- albums ----
  let making = $state(false);
  let showPutAway = $state(false);
  albums.load().catch(() => {});
  let current = $derived((albums.list ?? []).filter((a) => !a.archived));
  let putAway = $derived((albums.list ?? []).filter((a) => a.archived));

  // ---- the new-idea card ----
  type Mode = 'chords' | 'type' | 'record' | 'note';
  let mode = $state<Mode>('chords');
  let title = $state('');
  let tonic = $state('G');
  let minor = $state(false);
  let key = $derived(minor ? keyName({ pc: parseKey(tonic)!.pc, minor: true }) : tonic);
  let tapped = $state<string[]>([]);
  let typed = $state('');
  let note = $state('');
  let busy = $state(false);
  let filter = $state<RealStage | ''>('');

  const TONICS = ['C', 'G', 'D', 'A', 'E', 'B', 'F', 'Bb', 'Eb', 'Ab'];
  let keyChords = $derived(diatonic(key));
  let parsed = $derived(parseProgression(typed, 4));
  let typedChords = $derived(parsed.bars.map((b) => b.find(Boolean) ?? '').filter(Boolean));
  let typedKey = $derived(typedChords.length ? estimateKey(countChords(typedChords), typedChords.at(-1)) : null);
  let progression = $derived(mode === 'chords' ? tapped : mode === 'type' ? typedChords : []);
  let ideaKey = $derived(mode === 'type' ? (typedKey ?? '') : mode === 'chords' ? key : '');
  let canStart = $derived(online && !busy && (mode === 'note' ? note.trim() !== '' : mode === 'record' ? false : progression.length > 0));

  function tap(c: string, el: Element) {
    if (playChord(c, 'guitar')) pulse(el);
    tapped = [...tapped, c].slice(0, 32);
  }

  function sectionFrom(kind: Section['kind'], chords: string[], lyrics: string[], beats = 4): Section {
    return {
      id: Math.random().toString(36).slice(2, 8),
      name: '',
      kind,
      repeat: 1,
      chords: chords.map((c) => [c, ...Array.from({ length: beats - 1 }, () => '')]),
      lyrics: lyrics.map((t) => ({ text: t, chords: [] })),
    };
  }

  async function startDraft() {
    if (!canStart) return;
    busy = true;
    try {
      const lines = mode === 'note' ? note.split('\n').slice(0, 60) : [];
      const sec = sectionFrom('verse', progression, lines);
      const body: DraftInput = { title: title.trim() || undefined, key: ideaKey || undefined, structure: { v: 2, sections: [sec] } };
      const d = await write.createDraft(body);
      router.go(`/write/${d.id}`);
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  async function keepIdea() {
    if (!online || busy) return;
    busy = true;
    try {
      if (mode === 'note') await write.createIdea({ kind: 'text', title: title.trim(), body: note });
      else await write.createIdea({ kind: 'progression', title: title.trim(), body: progression.join(' '), key: ideaKey });
      title = note = typed = '';
      tapped = [];
      load();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  async function saveRecording(r: Recording): Promise<Idea> {
    const idea = await write.createIdea({ kind: 'audio', title: title.trim() || 'Riff' });
    await write.uploadClip(r.blob, { idea_id: idea.id, duration_ms: r.durationMs });
    title = '';
    load();
    return idea;
  }

  // ---- Listen: a recording into a new draft (the panel loads on first use) ----

  let ListenPanel = $state<typeof import('../components/listen/ListenPanel.svelte').default | null>(null);
  let listening = $state<{ start: ListenSource | null; idea: Idea | null } | null>(null);
  let inboxSources = $derived(
    (nb?.ideas ?? [])
      .filter((i) => i.kind === 'audio')
      .flatMap((i) => i.clips.map((c) => ({ id: `${i.id}:${c.id}`, name: `${i.title || 'Riff'} · ${Math.round(c.duration_ms / 1000)} s`, url: c.url, group: 'Inbox' }))),
  );

  async function openListen(idea: Idea | null = null) {
    try {
      ListenPanel ??= (await import('../components/listen/ListenPanel.svelte')).default;
      const c = idea?.clips[0];
      listening = { idea, start: c ? { id: `${idea!.id}:${c.id}`, name: idea!.title || 'Riff', url: c.url, group: 'Inbox' } : null };
    } catch (e) {
      error = (e as Error).message;
    }
  }

  async function draftFromHeard(h: HeardDraft) {
    const beats = beatsPerBar(h.timeSig);
    const sec = sectionFrom('verse', [], [], beats);
    sec.chords = h.chords.length ? h.chords : h.riff ? Array.from({ length: h.riff.bars }, () => Array.from({ length: beats }, () => '')) : [];
    if (h.riff) sec.riffs = [h.riff];
    const idea = listening?.idea;
    const d = await write.createDraft({
      title: (idea?.title || title.trim()) || undefined,
      key: h.key || undefined,
      bpm: Math.round(h.bpm),
      time_signature: h.timeSig,
      structure: { v: 2, sections: [sec] },
    });
    // The recording comes along, into the section.
    if (idea) await write.useIdea(idea.id, d.id, sec.id).catch(() => {});
    listening = null;
    router.go(`/write/${d.id}`);
  }

  // ---- ideas → drafts ----

  function ideaSection(i: Idea, beats: number): Section | null {
    if (i.kind === 'progression') {
      const p = parseProgression(i.body, beats);
      const s = sectionFrom('verse', [], [], beats);
      s.chords = p.bars;
      s.name = i.title;
      return s;
    }
    if (i.kind === 'text') {
      const s = sectionFrom('verse', [], i.body.split('\n').slice(0, 60), beats);
      s.chords = [];
      s.name = i.title;
      return s;
    }
    return null;
  }

  async function ideaToNewDraft(i: Idea) {
    busy = true;
    try {
      const sec = ideaSection(i, 4);
      const d = await write.createDraft({ title: i.title || undefined, key: i.key || undefined, structure: { v: 2, sections: sec ? [sec] : [] } });
      await write.useIdea(i.id, d.id, sec?.id ?? '');
      router.go(`/write/${d.id}`);
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  async function ideaIntoDraft(i: Idea, draftId: number) {
    busy = true;
    try {
      const d = await write.getDraft(draftId);
      const sec = ideaSection(i, beatsPerBar(d.time_signature));
      if (sec) {
        sec.id = (() => {
          for (;;) {
            const s = Math.random().toString(36).slice(2, 8);
            if (!d.structure.sections.some((x) => x.id === s)) return s;
          }
        })();
        await write.saveDraft(draftId, { base_rev: d.rev, structure: { ...d.structure, sections: [...d.structure.sections, sec] } });
      }
      await write.useIdea(i.id, draftId, sec?.id ?? '');
      await drafts.forget(draftId);
      load();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  async function deleteIdea(i: Idea) {
    if (!confirm(`Delete this idea${i.clips.length ? ' and its recording' : ''}?`)) return;
    await write.deleteIdea(i.id).catch((e) => (error = (e as Error).message));
    load();
  }

  let dragIdea = $state<Idea | null>(null);
  let dropOn = $state(0);

  let shown = $derived((nb?.drafts ?? []).filter((d) => !filter || stageOf(d).stage === filter));
  const LETTER_KIND = Object.fromEntries(SECTION_KINDS.map((k) => [k.letter, k.id]));
  const stageOf = (d: DraftSummary) => songStage({ stage: d.stage ?? '', facts: d.facts ?? null });
</script>

{#snippet card(d: DraftSummary)}
  <a
    class="draft"
    class:drop={dropOn === d.id}
    href="/write/{d.id}"
    ondragover={(e) => {
      if (!dragIdea || !d.mine) return;
      e.preventDefault();
      dropOn = d.id;
    }}
    ondragleave={() => (dropOn = 0)}
    ondrop={(e) => {
      e.preventDefault();
      dropOn = 0;
      if (dragIdea) ideaIntoDraft(dragIdea, d.id);
      dragIdea = null;
    }}
  >
    <div class="row1">
      <span class="name">{d.title}</span>
      <span class="al-stage s-{stageOf(d).stage}">{stageLabel(stageOf(d).stage)}</span>
    </div>
    <div class="facts">
      {#if d.key}<span>{d.key}</span>{/if}
      {#if d.bpm}<span>{Math.round(d.bpm)} BPM</span>{/if}
      {#if d.time_signature && d.time_signature !== '4/4'}<span>{d.time_signature}</span>{/if}
      {#if d.feel !== 'straight'}<span>{d.feel}</span>{/if}
      {#if d.clips}<span title="Recordings"><Icon name="mic" size={12} /> {d.clips}</span>{/if}
      {#if d.shared}<span title="Shared"><Icon name="share" size={12} /></span>{/if}
      {#if !d.draft}<span class="song" title="Promoted to a song">Song</span>{/if}
    </div>
    <div class="prog">
      {#each d.preview as c, i (i)}<span>{c}</span>{/each}
      {#if !d.preview.length}<span class="none">{d.lines ? `${d.lines} lines of words` : 'Empty'}</span>{/if}
    </div>
    <div class="mini" aria-hidden="true">
      {#each d.strip.split('') as l, i (i)}<i style="background:{KIND_COLORS[LETTER_KIND[l] ?? 'other']}"></i>{/each}
    </div>
    {#if d.news}<div class="news"><i></i>{newsLabel(d.news)}</div>{/if}
    <div class="when">{d.mine ? '' : `${personName(d.owner)} · `}edited {ago(d.updated_at)}</div>
  </a>
{/snippet}

<div class="page wide">
  <div class="head">
    <div>
      <h1>Write</h1>
      <p class="muted sub">Your notebook. Ideas and drafts stay private until you share them.</p>
    </div>
    <div class="go">
      <SessionButton />
      <a class="btn noodle" href="/write/noodle" title="Listens while you play, and keeps the good bits"><Icon name="mic" size={15} /> Noodle</a>
    </div>
    {#if nb}
      <span class="usage" title="Recordings">{formatBytes(nb.usage.bytes)} of {formatBytes(nb.usage.quota)} recordings</span>
    {/if}
  </div>

  {#if error}<p class="note">{error} <button class="btn ghost icon" aria-label="Dismiss" onclick={() => (error = '')}><Icon name="x" size={14} /></button></p>{/if}
  {#if draftSync.pending}<p class="note soft"><Icon name="cloud-off" size={14} /> {draftSync.pending} {draftSync.pending === 1 ? 'draft has' : 'drafts have'} edits waiting to sync.</p>{/if}

  {#if albums.list}
    <section class="albums" aria-label="Albums">
      <div class="al-head">
        <h2>Albums</h2>
        {#if putAway.length}<button class="btn ghost" onclick={() => (showPutAway = !showPutAway)}>{showPutAway ? 'Hide' : 'Show'} {putAway.length} put away</button>{/if}
        <button class="btn" disabled={!online} onclick={() => (making = true)}><Icon name="plus" size={14} /> New album</button>
      </div>
      {#if current.length || (showPutAway && putAway.length)}
        <div class="al-grid">{#each showPutAway ? [...current, ...putAway] : current as a (a.id)}<AlbumCard album={a} />{/each}</div>
      {/if}
    </section>
  {/if}

  <section class="new" aria-label="New idea" bind:this={newCard}>
    <div class="new-head">
      <h2>New idea</h2>
      <div class="modes" role="tablist">
        <button role="tab" aria-selected={mode === 'chords'} class:on={mode === 'chords'} onclick={() => (mode = 'chords')}><Icon name="guitar" size={14} /> Chords</button>
        <button role="tab" aria-selected={mode === 'type'} class:on={mode === 'type'} onclick={() => (mode = 'type')}><Icon name="type" size={14} /> Type</button>
        <button role="tab" aria-selected={mode === 'record'} class:on={mode === 'record'} onclick={() => (mode = 'record')}><Icon name="mic" size={14} /> Record</button>
        <button role="tab" aria-selected={mode === 'note'} class:on={mode === 'note'} onclick={() => (mode = 'note')}><Icon name="pencil" size={14} /> Words</button>
      </div>
    </div>
    <input class="input wtitle" bind:value={title} placeholder="Working title (optional)" maxlength="120" />

    {#if mode === 'chords'}
      <div class="keys" role="group" aria-label="Key">
        {#each TONICS as t (t)}
          <button class="k" class:on={tonic === t} onclick={() => (tonic = t)}>{t}{minor ? 'm' : ''}</button>
        {/each}
        <button class="k mm" class:on={minor} onclick={() => (minor = !minor)}>{minor ? 'Minor' : 'Major'}</button>
      </div>
      <div class="diatonic">
        {#each keyChords as c, i (c.name)}
          <button class="dchord fn-{c.fn}" onclick={(e) => tap(c.name, e.currentTarget)}>
            <small>{c.roman}</small><b>{c.name}</b><kbd>{i + 1}</kbd>
          </button>
        {/each}
      </div>
      <div class="tapped">
        {#if tapped.length}
          {#each tapped as c, i (i)}
            <button class="tc" title="Remove" onclick={() => (tapped = tapped.filter((_, k) => k !== i))}>{c}</button>
          {/each}
          <button class="btn ghost" onclick={() => (tapped = [])}>Clear</button>
        {:else}
          <span class="muted">Tap chords to hear them and build a progression, a bar each.</span>
        {/if}
      </div>
    {:else if mode === 'type'}
      <input class="input" bind:value={typed} placeholder="G D Em C   or   G . D . | Em C" spellcheck="false" autocomplete="off" />
      <div class="tapped">
        {#each typedChords as c, i (i)}<span class="tc static">{c}</span>{/each}
        {#if parsed.bad.length}<span class="bad">Not chords: {parsed.bad.join(', ')}</span>{/if}
        {#if typedKey}<span class="muted">Sounds like {typedKey}</span>{/if}
      </div>
    {:else if mode === 'record'}
      <p class="muted">Play the riff, hum the tune. It lands in the inbox below; drag it into a draft later.</p>
      <div class="rec-row">
        <Recorder id="new-idea" bpm={90} disabled={!online} label="Record a riff" onsave={async (r) => void (await saveRecording(r))} />
        <button class="btn listen" disabled={!online} title="Hear a recording: chords, notes and tab, into a new draft" onclick={() => openListen()}><Icon name="ear" size={14} /> Listen</button>
      </div>
    {:else}
      <textarea class="input words" bind:value={note} rows="4" placeholder="A line, a title, a verse…"></textarea>
    {/if}

    {#if mode !== 'record'}
      <div class="actions">
        <button class="btn primary" disabled={!canStart} onclick={startDraft}><Icon name="pencil" size={15} /> Start a draft</button>
        <button class="btn" disabled={!canStart} onclick={keepIdea}>Keep in the inbox</button>
        {#if !online}<span class="muted small">New ideas need a connection.</span>{/if}
      </div>
    {/if}
  </section>

  <RhymeLookup />

  <div class="sec-head">
    <h2>Drafts</h2>
    <div class="filters">
      <button class:on={!filter} onclick={() => (filter = '')}>All</button>
      {#each STAGES as s (s.id)}<button class:on={filter === s.id} onclick={() => (filter = s.id)}>{s.label}</button>{/each}
    </div>
  </div>
  {#if !nb}
    <p class="muted">{net.online ? 'Loading…' : 'Offline, and nothing saved here yet.'}</p>
  {:else if !nb.drafts.length}
    <p class="empty">No drafts yet. Tap some chords above and start one.</p>
  {:else}
    <div class="grid">
      {#each shown as d (d.id)}{@render card(d)}{/each}
    </div>
  {/if}

  {#if nb?.ideas.length}
    <h2>Inbox</h2>
    <p class="muted small">Drag an idea onto a draft to add it as a section (recordings come along), or start a draft from it.</p>
    <ul class="ideas">
      {#each nb.ideas as i (i.id)}
        <li draggable={online} ondragstart={() => (dragIdea = i)} ondragend={() => (dragIdea = null)}>
          <span class="grip" aria-hidden="true"><Icon name="grip" size={14} /></span>
          <div class="idea-body">
            <div class="idea-top">
              <Icon name={i.kind === 'audio' ? 'mic' : i.kind === 'progression' ? 'guitar' : 'pencil'} size={14} />
              <b>{i.title || (i.kind === 'audio' ? 'Riff' : i.kind === 'progression' ? 'Progression' : 'Words')}</b>
              {#if i.key}<span class="muted">{i.key}</span>{/if}
              <span class="muted small">{ago(i.created_at)}</span>
            </div>
            {#if i.kind === 'progression'}
              <div class="tapped">{#each i.body.split(/\s+/).filter(Boolean) as c, k (k)}<span class="tc static">{c}</span>{/each}</div>
            {:else if i.body}
              <p class="text">{i.body}</p>
            {/if}
            {#if i.clips.length}<ClipList clips={i.clips} onchange={() => load()} />{/if}
          </div>
          <div class="idea-actions">
            {#if i.kind === 'audio' && i.clips.length}
              <button class="btn listen" disabled={!online || busy} title="Hear it: chords, notes and tab" onclick={() => openListen(i)}><Icon name="ear" size={14} /> Listen</button>
            {/if}
            <button class="btn" disabled={!online || busy} onclick={() => ideaToNewDraft(i)}>Start a draft</button>
            {#if nb.drafts.some((d) => d.mine)}
              <select
                aria-label="Add to a draft"
                disabled={!online || busy}
                value=""
                onchange={(e) => {
                  const v = Number((e.currentTarget as HTMLSelectElement).value);
                  if (v) ideaIntoDraft(i, v);
                }}
              >
                <option value="">Add to…</option>
                {#each nb.drafts.filter((d) => d.mine) as d (d.id)}<option value={d.id}>{d.title}</option>{/each}
              </select>
            {/if}
            <button class="btn ghost icon" title="Delete" disabled={!online} onclick={() => deleteIdea(i)}><Icon name="trash" size={15} /></button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}

  {#if nb?.shared.length}
    <h2>Shared with you</h2>
    <div class="grid">
      {#each nb.shared as d (d.id)}{@render card(d)}{/each}
    </div>
  {/if}
  {#if making}
    <AlbumSheet onclose={() => (making = false)} onsaved={(a) => router.go(`/write/albums/${a.id}`)} />
  {/if}
  {#if ListenPanel && listening}
    <ListenPanel
      title="Listen"
      sources={inboxSources}
      start={listening.start}
      target="new"
      canRecord={online}
      onrecorded={async (r) => {
        const idea = await saveRecording(r);
        if (listening) listening.idea = idea;
      }}
      onnew={draftFromHeard}
      onclose={() => (listening = null)}
    />
  {/if}
</div>

<style>
  .rec-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .listen :global(svg) {
    color: var(--accent);
  }
  .wide {
    max-width: 1100px;
  }
  .head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
  }
  .sub {
    margin: 0;
  }
  .go {
    display: flex;
    gap: 8px;
    margin: 0 4px -6px auto;
  }
  .noodle :global(svg) {
    color: var(--accent);
  }
  .usage {
    font-size: 12.5px;
    color: var(--muted);
  }
  h2 {
    font-size: 17px;
    margin: 26px 0 8px;
  }
  .note {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 12px;
    border-radius: 10px;
    background: var(--accent-soft);
    font-size: 13.5px;
  }
  .note.soft {
    background: var(--surface-2);
    color: var(--muted);
  }
  .albums {
    margin-bottom: 16px;
  }
  .al-head {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
  }
  .al-head h2 {
    flex: 1;
    margin: 0;
  }
  .al-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr));
    gap: 10px;
  }
  .new {
    background: var(--surface);
    border-radius: 16px;
    padding: 14px 16px 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .new-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .new h2 {
    margin: 0;
  }
  .modes,
  .filters {
    display: inline-flex;
    background: var(--surface-2);
    border-radius: 10px;
    padding: 2px;
    flex-wrap: wrap;
  }
  .modes button,
  .filters button {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    border: 0;
    background: transparent;
    border-radius: 8px;
    padding: 5px 11px;
    font-size: 13px;
    cursor: pointer;
    color: var(--muted);
  }
  .modes button.on,
  .filters button.on {
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.15);
  }
  .wtitle {
    max-width: 420px;
  }
  .keys {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .k {
    border: 0;
    background: var(--surface-2);
    border-radius: 8px;
    min-width: 38px;
    height: 32px;
    font-weight: 600;
    cursor: pointer;
  }
  .k.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .k.mm {
    padding: 0 10px;
    margin-left: 6px;
  }
  .diatonic {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .dchord {
    position: relative;
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    min-width: 64px;
    padding: 8px 10px;
    border: 0;
    border-radius: 12px;
    cursor: pointer;
    background: var(--surface-2);
    transition: transform 0.08s;
  }
  .dchord:active {
    transform: scale(0.96);
  }
  .dchord small {
    font-size: 11px;
    color: var(--muted);
    font-weight: 600;
  }
  .dchord b {
    font-size: 18px;
    color: var(--chord);
  }
  .dchord kbd {
    position: absolute;
    top: 3px;
    right: 4px;
    font-size: 9px;
    border: 0;
    opacity: 0.4;
  }
  .fn-tonic {
    background: color-mix(in srgb, #5fb38f 16%, var(--surface-2));
  }
  .fn-subdominant {
    background: color-mix(in srgb, #5f9ed3 16%, var(--surface-2));
  }
  .fn-dominant {
    background: color-mix(in srgb, #e08a4f 18%, var(--surface-2));
  }
  .dchord:global(.sounding) {
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .tapped {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    min-height: 32px;
  }
  .tc {
    border: 0;
    border-radius: 8px;
    background: var(--accent-soft);
    color: var(--chord);
    font-weight: 700;
    padding: 4px 10px;
    cursor: pointer;
    font-size: 14px;
  }
  .tc.static {
    cursor: default;
    background: var(--surface-2);
  }
  .bad {
    color: var(--danger);
    font-size: 13px;
  }
  .words {
    height: auto;
    padding: 10px 12px;
    resize: vertical;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .small {
    font-size: 12.5px;
  }
  .sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin: 26px 0 8px;
  }
  .sec-head h2 {
    margin: 0;
  }
  .empty {
    border: 0;
    background: var(--surface);
    border-radius: 14px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
    gap: 10px;
  }
  .draft {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 14px;
    border-radius: 14px;
    background: var(--surface);
    text-decoration: none;
    transition: background 0.15s, transform 0.1s;
  }
  .draft:hover {
    background: var(--surface-2);
  }
  .draft.drop {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .row1 {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }
  .name {
    font-weight: 650;
    font-size: 15px;
    line-height: 1.3;
  }
  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 10px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .facts span {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }
  .facts .song {
    color: var(--good);
    font-weight: 600;
  }
  .prog {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    font-weight: 700;
    color: var(--chord);
    font-size: 13.5px;
  }
  .prog span {
    background: var(--surface-2);
    border-radius: 6px;
    padding: 1px 6px;
  }
  .draft:hover .prog span {
    background: var(--surface);
  }
  .prog .none {
    background: none !important;
    color: var(--muted);
    font-weight: 400;
    padding: 0;
  }
  .mini {
    display: flex;
    gap: 2px;
    height: 5px;
  }
  .mini i {
    flex: 1;
    border-radius: 3px;
    opacity: 0.8;
  }
  .when {
    font-size: 12px;
    color: var(--muted);
  }
  .ideas {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .ideas li {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 14px;
    background: var(--surface);
  }
  .grip {
    color: var(--muted);
    cursor: grab;
    padding-top: 2px;
  }
  .idea-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .idea-top {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .text {
    margin: 0;
    white-space: pre-wrap;
    font-size: 14px;
    color: var(--muted);
    max-height: 6.5em;
    overflow: hidden;
  }
  .idea-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .idea-actions select {
    border: 0;
    background: var(--surface-2);
    border-radius: 8px;
    height: 32px;
    padding: 0 8px;
    font-size: 13px;
    max-width: 160px;
  }
  @media (max-width: 640px) {
    .ideas li {
      flex-wrap: wrap;
    }
    .grip {
      display: none;
    }
    .idea-actions {
      width: 100%;
      justify-content: flex-start;
    }
    .head {
      flex-direction: column;
      align-items: flex-start;
    }
    .go {
      margin: 0;
    }
  }
  .news {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    font-weight: 650;
    color: var(--accent);
  }
  .news i {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent);
  }
</style>
