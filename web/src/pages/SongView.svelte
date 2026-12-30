<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { api, personName, type Setlist, type Song } from '../lib/api';
  import * as data from '../lib/offline/data.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import { router } from '../lib/router.svelte';
  import Icon from '../components/Icon.svelte';
  import ShareDialog from '../components/ShareDialog.svelte';
  import SongReader, { type ReaderSettings, type TempoChange } from '../components/SongReader.svelte';
  import ScoreReader from '../components/score/ScoreReader.svelte';
  import { isScore } from '../lib/parts';
  import BandBar from '../components/band/BandBar.svelte';
  import { band, setHere } from '../lib/band/band.svelte';
  import { auth } from '../lib/auth.svelte';
  import PartTabs from '../components/PartTabs.svelte';
  import { partLabel, partOf, preferredPart, preferredVersion, type Part } from '../lib/parts';
  import { prefs, savePrefs } from '../lib/settings.svelte';
  import { keyLine, nextHint as makeNextHint, resolveEntry, transition } from '../lib/setbuilder';

  let props: { id: number } = $props();
  // App remounts this page per id, so reading it once is intended.
  const id = untrack(() => props.id);

  let song = $state<Song | null>(null);
  let error = $state('');

  // Setlist context: /song/12?setlist=3&i=2
  let setlist = $state<Setlist | null>(null);
  const setlistId = Number(router.query.get('setlist')) || 0;
  const setlistPos = Number(router.query.get('i')) || 0;
  // Opened from a search's lyric or chord match: the line to show (?line=).
  const lineParam = router.query.get('line');
  const focusLine = lineParam !== null && /^\d+$/.test(lineParam) ? Number(lineParam) : null;
  // The reader waits for the setlist (usually saved on the device): its entry
  // can set the key and capo the song opens with.
  let setlistReady = $state(!setlistId);
  if (setlistId)
    data
      .setlist(setlistId, (l) => {
        setlist = l;
        setlistReady = true;
      })
      .catch(() => (setlistReady = true));
  // This song's entry in the setlist: the set's key and capo come before the
  // person's own (and band-mates following a leader see the same set key).
  let entry = $derived.by(() => {
    const e = setlist?.entries?.[setlistPos];
    return e && e.song_id === id && setlist?.songs?.[setlistPos]?.id === id ? e : undefined;
  });
  let setKey = $derived(song && entry && (entry.transpose != null || entry.capo != null) ? keyLine(resolveEntry(song, entry)) : '');
  // Stage mode's last page: what comes next ("Next: Creep · G · capo 0 → 3").
  let nextHint = $derived.by(() => {
    const l = setlist;
    const next = l?.songs?.[setlistPos + 1];
    if (!l || !next || !song) return null;
    const cur = resolveEntry(song, entry);
    const ne = l.entries?.[setlistPos + 1];
    const nr = resolveEntry(next, ne?.song_id === next.id ? ne : undefined);
    return makeNextHint(next.title, transition(cur, nr, song.tuning, next.tuning), nr);
  });

  // The saved copy shows at once; the server's replaces it when it comes.
  data
    .song(
      id,
      (s) => {
        // A song written offline has synced since: move to its real address.
        if (s.id !== id) {
          router.go(`/song/${s.id}${router.search}`, true);
          return;
        }
        const first = !song;
        song = s;
        // Don't overwrite notes being typed.
        if (first || notesState === '') {
          notes = s.notes;
          if (first) notesOpen = !!s.notes;
        }
        document.title = `${s.title}${s.artist ? ' · ' + s.artist : ''} — Tabernacle`;
      },
      true,
    )
    .catch((e) => (error = e.message));
  onDestroy(() => (document.title = 'Tabernacle'));

  // ---- Versions, by instrument ----
  // Every version of this song (same UG song, or same title and artist): the
  // server's answer, the saved song list until then (and offline).
  let versions = $state<Song[]>([]);
  let versionsFor = 0;
  $effect(() => {
    const s = song;
    if (!s || versionsFor === s.id) return;
    versionsFor = s.id;
    untrack(() => data.songVersions(s, (list) => {
      versions = list;
      maybeRedirect(list);
    }).catch(() => {}));
  });
  // A place in a setlist stays with the song when switching versions.
  let keepQuery = $derived(setlistId ? `?setlist=${setlistId}&i=${setlistPos}` : '');

  // Opened from a generic place (the library, an artist's song list: they
  // link with ?pick=1), a song lands on the person's instrument's version when
  // there is one: a bassist opening "Come Together" gets the bass version.
  // Never from a setlist, a version picker or a link to a specific version
  // (no ?pick), and only right after opening (not seconds later).
  const picking = router.query.has('pick') && !setlistId;
  const openedAt = performance.now();
  let decided = !picking;
  function maybeRedirect(list: Song[]) {
    if (decided || !song) return;
    decided = true;
    if (performance.now() - openedAt > 2500) return;
    const to = preferredVersion(song, list, preferredPart(prefs.part, prefs.instrument));
    if (to) {
      router.go(`/song/${to.id}?from=${song.id}`, true);
    } else if (router.query.has('pick')) {
      history.replaceState(history.state, '', location.pathname);
      router.sync();
    }
  }
  // Landed here instead of the version opened: say so, with the way back.
  const fromId = Number(router.query.get('from')) || 0;
  let fromSong = $derived(fromId ? versions.find((v) => v.id === fromId) : undefined);
  function pickPart(p: Part) {
    prefs.part = p;
    savePrefs();
  }

  let online = $derived(canReachServer());
  let isOwner = $derived(song?.access === 'owner');
  let canEdit = $derived(song?.access === 'owner' || song?.access === 'edit');

  function saveSettings(s: ReaderSettings) {
    if (!song) return;
    const patch: Parameters<typeof data.patchSong>[1] = {};
    // While the set decides the key or capo, changing it here is for now
    // only: the person's own setting for the song stays as it was.
    if (s.transpose !== undefined && entry?.transpose == null) patch.transpose = s.transpose;
    if (s.speed !== undefined) patch.scroll_speed = s.speed;
    if (s.capo !== undefined && entry?.capo == null) patch.my_capo = s.capo === song.capo ? null : s.capo;
    if (s.instrument !== undefined) {
      patch.instrument = s.instrument;
      song.instrument = s.instrument;
    }
    if (s.scrollMode !== undefined) patch.scroll_mode = s.scrollMode;
    if (s.nudge !== undefined) patch.scroll_nudge = s.nudge;
    if (s.barsPerLine !== undefined) patch.bars_per_line = s.barsPerLine;
    if (s.simplify !== undefined) patch.simplify = s.simplify;
    if (s.view !== undefined) patch.view_mode = s.view;
    data.patchSong(song.id, patch).catch(() => {});
  }

  // Tapped or set in the song view: song metadata, so only editors get here.
  async function saveTempo(t: TempoChange) {
    if (!song || !canEdit) return;
    try {
      const s = await data.patchSong(song.id, { bpm: t.bpm, bpm_source: t.bpm_source });
      if (s && s.id === song.id) {
        song.bpm = s.bpm;
        song.bpm_source = s.bpm_source;
      }
    } catch (e) {
      alert("Couldn't save the tempo: " + (e as Error).message);
    }
  }

  async function toggleFav() {
    if (!song) return;
    song.favorite = !song.favorite;
    await data.patchSong(song.id, { favorite: song.favorite }).catch(() => song && (song.favorite = !song.favorite));
  }

  // ---- Setlist navigation ----
  let prevHref = $derived(
    setlist?.songs && setlistPos > 0 ? `/song/${setlist.songs[setlistPos - 1].id}?setlist=${setlist.id}&i=${setlistPos - 1}` : null,
  );
  let nextHref = $derived(
    setlist?.songs && setlistPos + 1 < setlist.songs.length
      ? `/song/${setlist.songs[setlistPos + 1].id}?setlist=${setlist.id}&i=${setlistPos + 1}`
      : null,
  );

  // ---- Band mode: tell the session where this device is ----
  $effect(() => {
    if (band.ctx?.kind !== 'user' || band.ctx.setlistId !== setlistId || !setlistId) return;
    untrack(() => setHere({ pos: setlistPos, songId: id }));
    return () => untrack(() => setHere(null));
  });
  $effect(() => {
    band.startable = setlistId;
    return () => (band.startable = 0);
  });

  // ---- Copy / share ----
  let sharing = $state(false);
  let copying = $state(false);
  async function saveCopy() {
    if (!song) return;
    copying = true;
    try {
      const r = await api.copySong(song.id);
      router.go(`/song/${r.id}`);
    } catch (e) {
      alert('Copy failed: ' + (e as Error).message);
    }
    copying = false;
  }

  // ---- Setlists ----
  let setlists = $state<Setlist[] | null>(null);
  let addOpen = $state(false);
  let addMsg = $state('');
  async function openAdd() {
    addOpen = !addOpen;
    addMsg = '';
    if (addOpen) setlists = (await api.listSetlists()).filter((l) => l.access !== 'view');
  }
  async function addTo(l: Setlist) {
    if (!song) return;
    try {
      const full = await api.getSetlist(l.id);
      const ids = (full.songs ?? []).map((s) => s.id);
      await api.updateSetlist(l.id, { song_ids: [...ids, song.id] });
      addMsg = `Added to ${l.name}`;
      setTimeout(() => (addOpen = false), 900);
    } catch (e) {
      addMsg = (e as Error).message;
    }
  }
  async function addToNew() {
    const name = prompt('New setlist name');
    if (!name?.trim()) return;
    const { id: newId } = await api.createSetlist(name.trim());
    await addTo({ id: newId, name: name.trim() } as Setlist);
  }

  // ---- Private notes ----
  let notes = $state('');
  let notesOpen = $state(false);
  let notesState = $state<'' | 'saving' | 'saved'>('');
  let notesTimer: ReturnType<typeof setTimeout>;
  function onNotes() {
    clearTimeout(notesTimer);
    notesState = 'saving';
    notesTimer = setTimeout(async () => {
      if (!song) return;
      await data.patchSong(song.id, { notes }).catch(() => {});
      notesState = 'saved';
    }, 600);
  }
</script>

{#if error}
  <div class="page"><p class="empty">Couldn't load this song: {error}</p></div>
{:else if !song || !setlistReady}
  {#if router.query.has('stage')}<div class="stage-wait"></div>{/if}
  <div class="page"><p class="muted">Loading…</p></div>
{:else}
  {#if isScore(song)}
    <ScoreReader
      {song}
      userId={auth.user?.id ?? 0}
      artistHref={song.artist_id ? `/artists/${song.artist_id}` : null}
      ontranspose={(t) => song && entry?.transpose == null && data.patchSong(song.id, { transpose: t }).catch(() => {})}
      above={aboveS}
      byline={bylineS}
      actions={actionsS}
      footer={footerS}
    />
  {:else}
    <SongReader
    {song}
    initial={{
      transpose: entry?.transpose ?? song.transpose,
      capo: entry?.capo ?? song.my_capo ?? song.capo,
      speed: song.scroll_speed,
      instrument: song.instrument ?? undefined,
      scrollMode: song.scroll_mode,
      nudge: song.scroll_nudge,
      barsPerLine: song.bars_per_line,
      simplify: song.simplify,
      view: song.view_mode,
    }}
    onchange={saveSettings}
    canEditTempo={canEdit}
    ontempo={saveTempo}
    songId={song.id}
    focusLine={focusLine}
    {prevHref}
    {nextHref}
    nextTitle={setlist?.songs?.[setlistPos + 1]?.title ?? null}
    {nextHint}
    prevTitle={setlist?.songs?.[setlistPos - 1]?.title ?? null}
    position={setlist?.songs ? `${setlistPos + 1} / ${setlist.songs.length}` : null}
    {notes}
    artistHref={song.artist_id ? `/artists/${song.artist_id}` : null}
      above={aboveS}
      byline={bylineS}
      actions={actionsS}
      footer={footerS}
    />
  {/if}

  {#if sharing}
    <ShareDialog
      kind="song"
      id={song.id}
      name={song.title}
      draft={!!song.written}
      onclose={() => (sharing = false)}
      onchange={(n) => song && (song.share_count = n)}
    />
  {/if}
{/if}

  {#snippet aboveS()}
    {#if setlist}
      <BandBar compact setlistId={setlist.id} userId={auth.user!.id} titles={setlist.songs?.map((s) => s.title) ?? []} />
      <div class="setnav">
        <a href="/setlists/{setlist.id}" class="muted">{setlist.name} · {setlistPos + 1}/{setlist.songs?.length}</a>
        {#if setKey}<span class="setkey" title="The key and capo this setlist plays the song in">Set · {setKey}</span>{/if}
        <span class="spacer"></span>
        {#if prevHref}<a class="btn ghost" href={prevHref}>← Prev</a>{/if}
        {#if nextHref}<a class="btn ghost" href={nextHref}>Next →</a>{/if}
      </div>
    {/if}
  {/snippet}

  {#snippet bylineS()}
    {#if song && versions.length}
      <PartTabs {song} {versions} query={keepQuery} onpart={pickPart} />
    {/if}
    {#if song && fromSong}
      <div class="shown-note">
        Showing the {partLabel(partOf(song.type))} version
        <span class="dot">·</span>
        <a href="/song/{fromSong.id}">switch to {partLabel(partOf(fromSong.type))}</a>
      </div>
    {/if}
    {#if song && !isOwner}
      <div class="byline">
        <Icon name="users" size={13} /> Shared by {personName(song.owner)}
        <span class="dot">·</span>
        {song.access === 'edit' ? 'You can edit' : song.access === 'suggest' ? 'You can suggest' : 'View only'}
      </div>
    {:else if song && song.share_count > 0}
      <button class="byline link" onclick={() => online && (sharing = true)}><Icon name="users" size={13} /> Shared</button>
    {/if}
  {/snippet}

  {#snippet actionsS()}
    {#if song}
      <button class="btn ghost icon" class:on={song.favorite} onclick={toggleFav} aria-label="Favorite" title="Favorite"
        ><Icon name="star" filled={song.favorite} /></button
      >
      <div class="add">
        <button class="btn ghost" onclick={openAdd} disabled={!online || song.id < 0} title={online ? '' : 'Needs a connection'}
          ><Icon name="list-plus" /> Setlist</button
        >
        {#if addOpen}
          <div class="menu">
            {#if addMsg}
              <div class="menu-msg">{addMsg}</div>
            {:else}
              {#each setlists ?? [] as l}
                <button onclick={() => addTo(l)}>{l.name}{#if l.access !== 'owner'}<span class="muted"> · {personName(l.owner)}</span>{/if}</button>
              {/each}
              <button onclick={addToNew} class="new">New setlist…</button>
            {/if}
          </div>
        {/if}
      </div>
      {#if isOwner}
        <button class="btn ghost" onclick={() => (sharing = true)} disabled={!online || song.id < 0} title={online ? '' : 'Needs a connection'}
          ><Icon name="share" size={14} /> Share</button
        >
      {:else}
        <button class="btn ghost" onclick={saveCopy} disabled={copying || !online} title={online ? 'Save your own copy to your library' : 'Needs a connection'}>
          <Icon name="copy" size={14} /> Save a copy
        </button>
      {/if}
      {#if song.written}
        <a class="btn ghost" href="/write/{song.id}" title="Written in the notebook: edit its sections there"><Icon name="notebook" size={14} /> {canEdit ? 'Edit' : 'Open'} in Write</a>
      {:else if canEdit}
        <a class="btn ghost" href="/song/{song.id}/edit"><Icon name="pencil" size={14} /> Edit</a>
      {/if}
    {/if}
  {/snippet}

  {#snippet footerS()}
    {#if song?.mix}
      <p class="mix"><Icon name="music" size={14} /> <b>Mixdown</b> <audio controls preload="none" src={song.mix.url}></audio></p>
    {/if}
    <details class="notes" bind:open={notesOpen}>
      <summary>My notes <span class="muted">· only you see these</span></summary>
      <textarea
        class="input"
        bind:value={notes}
        oninput={onNotes}
        placeholder="Strumming, reminders, who sings what…"
        rows="3"
      ></textarea>
      {#if notesState}<div class="saved muted">{notesState === 'saving' ? 'Saving…' : 'Saved'}</div>{/if}
    </details>
    {#if nextHref}
      <div class="next"><a class="btn primary" href={nextHref}>Next song →</a></div>
    {/if}
  {/snippet}

<style>
  .mix {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 12px;
    font-size: 13.5px;
  }
  .mix audio {
    flex: 1;
    min-width: 0;
    max-width: 460px;
    height: 34px;
  }
  .shown-note {
    margin-top: 8px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .shown-note .dot {
    opacity: 0.6;
    margin: 0 2px;
  }
  .shown-note a {
    color: var(--accent);
    text-decoration: none;
  }
  .shown-note a:hover {
    text-decoration: underline;
  }
  .setnav {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 12px;
    font-size: 13px;
  }
  .setnav a.muted {
    text-decoration: none;
  }
  .setkey {
    padding: 2px 9px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .spacer {
    flex: 1;
  }
  .byline {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 6px;
    font-size: 13px;
    color: var(--muted);
  }
  .byline .dot {
    opacity: 0.6;
  }
  .byline.link {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 6px;
    font-size: 13px;
    color: var(--accent);
    cursor: pointer;
  }
  .add {
    position: relative;
  }
  .menu {
    position: absolute;
    right: 0;
    top: 40px;
    z-index: 25;
    min-width: 220px;
    max-height: 320px;
    overflow: auto;
    padding: 6px;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius);
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.3);
  }
  .menu button {
    all: unset;
    display: block;
    width: 100%;
    box-sizing: border-box;
    padding: 7px 10px;
    border-radius: 6px;
    cursor: pointer;
  }
  .menu button:hover {
    background: var(--surface-2);
  }
  .menu .new {
    color: var(--accent);
  }
  .menu-msg {
    padding: 7px 10px;
    color: var(--accent);
  }
  .notes {
    margin-top: 36px;
    padding: 12px 14px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .notes summary {
    cursor: pointer;
    font-weight: 600;
    font-size: 14px;
  }
  .notes summary .muted {
    font-weight: 400;
    font-size: 12.5px;
  }
  .notes textarea {
    display: block;
    width: 100%;
    height: auto;
    margin-top: 10px;
    padding: 10px 12px;
    resize: vertical;
    line-height: 1.5;
  }
  .saved {
    margin-top: 4px;
    font-size: 12px;
  }
  .next {
    margin-top: 32px;
    text-align: center;
  }
</style>
