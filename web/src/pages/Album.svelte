<script lang="ts">
  // An album: its goal and pace on top, then the board (tracks by stage),
  // the map (the running order) or the brief.
  import { onMount, untrack } from 'svelte';
  import '../components/write/album/album.css';
  import Icon from '../components/Icon.svelte';
  import SessionButton from '../components/write/session/SessionButton.svelte';
  import SongPicker from '../components/setlist/SongPicker.svelte';
  import AlbumMap from '../components/write/album/AlbumMap.svelte';
  import AlbumSheet from '../components/write/album/AlbumSheet.svelte';
  import Board from '../components/write/album/Board.svelte';
  import Brief from '../components/write/album/Brief.svelte';
  import Progress from '../components/write/album/Progress.svelte';
  import TrackSheet from '../components/write/album/TrackSheet.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import { router } from '../lib/router.svelte';
  import { albumApi, setStage } from '../lib/write/album/api';
  import { albums } from '../lib/write/album/albums.svelte';
  import { deadlineText, goalText, hasGoal, paceLines, timeLeft, trackTitle } from '../lib/write/album/goal';
  import type { Album, AlbumPatch, AlbumTrack } from '../lib/write/album/types';
  import { drafts } from '../lib/write/drafts.svelte';
  import type { DraftSummary, Stage } from '../lib/write/types';

  let { id }: { id: number } = $props();
  const albumId = untrack(() => id);

  let error = $state('');
  let loaded = $state(false);
  let online = $derived(canReachServer());
  let a = $derived(albums.get(albumId));
  let now = $state(new Date());

  albums
    .load()
    .catch((e) => (error = (e as Error).message))
    .finally(() => (loaded = true));
  onMount(() => {
    const t = setInterval(() => (now = new Date()), 60_000);
    return () => clearInterval(t);
  });

  type Tab = 'board' | 'map' | 'brief' | 'finish';
  const TABS: { id: Tab; label: string; icon: string }[] = [
    { id: 'board', label: 'Board', icon: 'columns' },
    { id: 'map', label: 'Map', icon: 'list' },
    { id: 'brief', label: 'Brief', icon: 'notebook' },
    { id: 'finish', label: 'Finish', icon: 'disc' },
  ];
  let tab = $state<Tab>((localStorage.getItem('tbn-album-tab') as Tab) || 'board');
  $effect(() => localStorage.setItem('tbn-album-tab', tab));

  // From a session: straight to finishing it.
  $effect(() => {
    if (router.path !== `/write/albums/${albumId}` || router.query.get('go') !== 'finish') return;
    untrack(() => {
      tab = 'finish';
      router.go(`/write/albums/${albumId}`, true);
    });
  });
  const loadFinish = () => import('../components/write/album/Finish.svelte');

  let time = $derived(a ? timeLeft(a, now) : '');
  let pace = $derived(a ? paceLines(a, now) : []);

  /** Sends a change; the album comes back as it is now. */
  async function run(f: () => Promise<Album>): Promise<Album | null> {
    error = '';
    try {
      const x = await f();
      albums.put(x);
      return x;
    } catch (e) {
      error = (e as Error).message;
      return null;
    }
  }
  const patch = (p: AlbumPatch) => run(() => albumApi.patch(albumId, p));

  // A new order shows at once; the last one asked for is what's sent.
  let want: number[] | null = null;
  let sending = false;
  async function move(from: number, to: number) {
    if (!a) return;
    const tracks = [...a.tracks];
    tracks.splice(to, 0, ...tracks.splice(from, 1));
    albums.put({ ...a, tracks });
    want = tracks.map((t) => t.id);
    if (sending) return;
    sending = true;
    try {
      while (want) {
        const ids: number[] = want;
        want = null;
        const x = await albumApi.order(albumId, ids);
        if (!want) albums.put(x);
      }
    } catch (e) {
      want = null;
      error = (e as Error).message;
      albums.load().catch(() => {});
    }
    sending = false;
  }

  let openId = $state<number | null>(null);
  let openAt = $derived(a?.tracks.findIndex((t) => t.id === openId) ?? -1);
  let editing = $state(false);
  let picking = $state(false);
  let mine = $state<DraftSummary[]>([]);
  let title = $state('');
  let undo = $state<{ track: AlbumTrack; at: number } | null>(null);
  let undoTimer: ReturnType<typeof setTimeout>;

  async function stage(t: AlbumTrack, s: Stage) {
    if (!t.song) return;
    if (!t.song.written) return void run(() => albumApi.patchTrack(albumId, t.id, { stage: s }));
    const song = t.song.id;
    await run(async () => {
      await setStage(song, s);
      return albumApi.get(albumId);
    });
  }
  async function start(t: AlbumTrack) {
    const x = await run(() => albumApi.start(albumId, t.id));
    const song = x?.tracks.find((k) => k.id === t.id)?.song;
    if (song) router.go(`/write/${song.id}`);
  }
  async function remove(t: AlbumTrack) {
    const at = a!.tracks.indexOf(t);
    openId = null;
    if (!(await run(() => albumApi.dropTrack(albumId, t.id)))) return;
    // (A song that isn't shared any more can't be put back.)
    undo = t.gone ? null : { track: t, at };
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => (undo = null), 12_000);
  }
  async function putBack() {
    if (!undo) return;
    const { track: t, at } = undo;
    undo = null;
    await run(() => albumApi.addTrack(albumId, { ...(t.song ? { song_id: t.song.id } : { title: t.title, key: t.key, bpm: t.bpm }), note: t.note, energy: t.energy, mood: t.mood, stage: t.stage, position: at, ...(t.finish ? { finish: t.finish } : {}), ...(t.master ? { master: t.master } : {}) }));
  }
  async function addPlace(e: SubmitEvent) {
    e.preventDefault();
    const v = title.trim();
    if (!v) return;
    title = '';
    if (!(await run(() => albumApi.addTrack(albumId, { title: v })))) title = v;
  }
  function pick() {
    picking = true;
    drafts.notebook((nb) => (mine = [...nb.drafts, ...nb.shared])).catch(() => {});
  }
</script>

<div class="page album">
  {#if a}
    <a class="back muted" href="/write">← Write</a>
    <header>
      <div class="t">
        <h1>{a.title}</h1>
        {#if a.artist}<p class="muted">{a.artist}</p>{/if}
      </div>
      <SessionButton album={a.id} />
      <button class="btn ghost" disabled={!online} onclick={() => (editing = true)}><Icon name="sliders" size={15} /> Details</button>
    </header>

    <section class="sum" aria-label="Where it stands">
      <div class="stats">
        <Progress album={a} />
        {#if a.deadline || time}
          <div class="time">
            {#if time}<b>{time[0].toUpperCase() + time.slice(1)}</b>{/if}
            {#if a.deadline}<span class="muted">{deadlineText(a.deadline)}</span>{/if}
          </div>
        {/if}
      </div>
      {#if hasGoal(a.goal) || pace.length}
        <p class="pace">{#if hasGoal(a.goal)}<span class="muted">Goal: {goalText(a.goal)}.</span>{/if} {pace.join(' ')}</p>
      {/if}
    </section>

    {#if error}<p class="msg">{error} <button class="btn ghost icon" aria-label="Dismiss" onclick={() => (error = '')}><Icon name="x" size={14} /></button></p>{/if}
    {#if !online}<p class="msg soft"><Icon name="cloud-off" size={14} /> Offline: you can read the album and write its songs; changing the album needs a connection.</p>{/if}

    <div class="bar">
      <div class="al-seg" role="tablist" aria-label="View">
        {#each TABS as t (t.id)}<button role="tab" aria-selected={tab === t.id} class:on={tab === t.id} onclick={() => (tab = t.id)}><Icon name={t.icon} size={14} /> {t.label}</button>{/each}
      </div>
      {#if tab !== 'brief' && tab !== 'finish' && online}
        <form onsubmit={addPlace}>
          <input class="al-field" bind:value={title} maxlength="120" placeholder="Add an idea: “slow closer”" aria-label="Add a track by working title" enterkeyhint="done" />
          {#if title.trim()}<button class="btn primary">Add</button>{:else}<button type="button" class="btn" onclick={pick}><Icon name="plus" size={14} /> Song</button>{/if}
        </form>
      {/if}
    </div>

    {#if tab === 'brief'}
      <Brief album={a} {online} onpatch={patch} />
    {:else if tab === 'finish'}
      {#await loadFinish()}<p class="muted">Loading…</p>{:then m}<m.default album={a} {online} {run} />{:catch}<p class="msg">This part couldn’t be loaded. Check the connection and try again.</p>{/await}
    {:else if !a.tracks.length}
      <p class="empty">No tracks yet. Add a song you’ve started, or a working title for one you haven’t.</p>
    {:else if tab === 'board'}
      <Board album={a} {online} onstage={stage} onopen={(t) => (openId = t.id)} onstart={start} />
    {:else}
      <AlbumMap album={a} {online} onmove={move} onopen={(t) => (openId = t.id)} onpatch={patch} />
    {/if}
  {:else if error}
    <p class="msg">{error}</p>
  {:else if loaded}
    <p class="empty">{online ? 'This album isn’t here any more.' : 'Offline, and this album isn’t saved here yet.'}</p>
    <a class="btn" href="/write">Back to Write</a>
  {:else}
    <p class="muted">Loading…</p>
  {/if}
</div>

{#if a && editing}
  <AlbumSheet album={a} onclose={() => (editing = false)} onsaved={() => (editing = false)} ondeleted={() => router.go('/write', true)} />
{/if}
{#if a && openAt >= 0}
  {@const t = a.tracks[openAt]}
  <TrackSheet track={t} position={openAt + 1} {online} onpatch={(p) => run(() => albumApi.patchTrack(albumId, t.id, p))} onstart={() => start(t)} onremove={() => remove(t)} onclose={() => (openId = null)} />
{/if}
{#if a && picking}
  <SongPicker
    title="Add songs to the album"
    where="On it"
    foot="Your drafts and songs, and ones shared with you."
    none="Nothing found."
    first={mine.map((d) => ({ id: d.id, title: d.title, artist: d.artist, type: d.draft ? 'Draft' : 'Song', key: d.key, bpm: d.bpm, duration_sec: null }))}
    firstLabel="Your drafts"
    inSet={new Map(a.tracks.filter((t) => t.song).map((t) => [t.song!.id, 1]))}
    onadd={(s) => !a!.tracks.some((t) => t.song?.id === s.id) && run(() => albumApi.addTrack(albumId, { song_id: s.id }))}
    onclose={() => (picking = false)}
  />
{/if}
{#if undo}
  <div class="undo" role="status">Took off {trackTitle(undo.track)}{undo.track.song ? ' (the song’s still in Write)' : ''}<button class="btn ghost" onclick={putBack}>Undo</button></div>
{/if}

<style>
  .album {
    max-width: 1240px;
  }
  .back {
    display: inline-block;
    margin-bottom: 8px;
    font-size: 13.5px;
    text-decoration: none;
  }
  header {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .t {
    flex: 1 1 220px;
    min-width: 0;
  }
  h1 {
    overflow-wrap: anywhere;
  }
  header p {
    margin: 0;
  }
  .sum {
    margin: 12px 0 14px;
    padding: 14px 18px 15px;
    border-radius: 16px;
    background: var(--surface);
  }
  .stats {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 12px 32px;
  }
  .stats > :global(:first-child) {
    flex: 1 1 320px;
    max-width: 580px;
  }
  .time {
    display: flex;
    flex-direction: column;
    font-size: 12.5px;
  }
  .time b {
    font-size: 15px;
    line-height: 28px;
  }
  .pace {
    margin: 12px 0 0;
    font-size: 14px;
  }
  .msg {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 12px;
    padding: 8px 12px;
    border-radius: 10px;
    background: var(--accent-soft);
    font-size: 13.5px;
  }
  .msg > :global(svg) {
    flex: none;
  }
  .msg.soft {
    background: var(--surface-2);
    color: var(--muted);
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 14px;
  }
  .bar form {
    display: flex;
    gap: 6px;
    flex: 0 1 380px;
  }
  .bar form .al-field {
    background: var(--surface);
  }
  .bar form .btn {
    height: auto;
    min-height: 38px;
  }
  .empty {
    border: 0;
    border-radius: 16px;
    background: var(--surface);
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
    width: max-content;
    max-width: calc(100vw - 24px);
    padding: 8px 8px 8px 18px;
    border-radius: 22px;
    background: var(--text);
    color: var(--bg);
    font-size: 14px;
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.3);
  }
  .undo .btn {
    color: var(--bg);
    font-weight: 650;
  }
  :global(html.phone) .undo {
    bottom: calc(76px + env(safe-area-inset-bottom));
  }
  @media (max-width: 640px) {
    .sum {
      padding: 13px 15px 14px;
    }
    .bar form,
    .bar .al-seg {
      flex: 1 1 100%;
    }
    .bar .al-seg button {
      flex: 1;
      padding: 0 8px;
    }
  }
</style>
