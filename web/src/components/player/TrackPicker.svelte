<script lang="ts">
  // "Wrong track?": the recordings the music server has that could be this
  // song, a search box, a preview of each, and (for the song's editors) the
  // choice, or "no recording".
  import { onDestroy } from 'svelte';
  import { media, type TrackCandidate } from '../../lib/api';
  import type { PracticePlayer } from '../../lib/player/player.svelte';
  import { fmtTime } from '../../lib/player/practice';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';

  let { player, title, artist, onclose }: { player: PracticePlayer; title: string; artist: string; onclose: () => void } = $props();

  let q = $state('');
  let list = $state<TrackCandidate[] | null>(null);
  let error = $state('');
  let busy = $state('');
  let previewing = $state<string | null>(null);
  let preview: HTMLAudioElement | null = null;
  let current = $derived(player.track?.id ?? null);
  let canEdit = $derived(player.canEdit);

  let seq = 0;
  async function search(query: string) {
    const n = ++seq;
    error = '';
    list = null;
    try {
      const r = await media.candidates(player.songId, query);
      if (n === seq) list = r;
    } catch (e) {
      if (n === seq) {
        error = (e as Error).message || "Couldn't reach the music server";
        list = [];
      }
    }
  }
  search('');

  let timer: ReturnType<typeof setTimeout>;
  function onInput() {
    clearTimeout(timer);
    timer = setTimeout(() => search(q.trim()), 400);
  }

  function togglePreview(c: TrackCandidate) {
    if (previewing === c.id) {
      stopPreview();
      return;
    }
    stopPreview();
    player.pause();
    preview = new Audio(media.streamUrl(c.id));
    // Skip the intro: most songs are recognisable a third of the way in.
    preview.addEventListener('loadedmetadata', () => {
      if (preview && Number.isFinite(preview.duration)) preview.currentTime = preview.duration * 0.3;
    });
    preview.addEventListener('ended', stopPreview);
    preview.play().catch(() => (previewing = null));
    previewing = c.id;
  }
  function stopPreview() {
    if (preview) {
      preview.pause();
      preview.removeAttribute('src');
      preview.load();
    }
    preview = null;
    previewing = null;
  }
  onDestroy(() => {
    stopPreview();
    clearTimeout(timer);
  });

  async function act(what: string, fn: () => Promise<Parameters<PracticePlayer['apply']>[0]>) {
    busy = what;
    error = '';
    try {
      player.apply(await fn());
      stopPreview();
      onclose();
    } catch (e) {
      error = (e as Error).message;
    }
    busy = '';
  }
  const choose = (c: TrackCandidate) => act(c.id, () => media.choose(player.songId, c.id));
  const none = () => act('none', () => media.noRecording(player.songId));
  const automatic = () => act('auto', () => media.automatic(player.songId));
</script>

<Modal title="Which recording?" {onclose} width={560}>
  <p class="lead muted">{title}{artist ? ` · ${artist}` : ''}</p>
  <div class="searchbox">
    <Icon name="search" size={15} />
    <!-- svelte-ignore a11y_autofocus -->
    <input class="input" type="search" placeholder="Search your music library" bind:value={q} oninput={onInput} autofocus={false} aria-label="Search recordings" />
  </div>

  <div class="list" aria-busy={list === null}>
    {#if list === null}
      {#each [0, 1, 2] as i (i)}<div class="row skeleton"><span class="cover"></span><span class="lines"><i></i><i></i></span></div>{/each}
    {:else if !list.length}
      <p class="empty muted">{error || 'Nothing found. Try another search.'}</p>
    {:else}
      {#each list as c (c.id)}
        <div class="row" class:current={c.id === current}>
          <button
            class="cover"
            class:on={previewing === c.id}
            onclick={() => togglePreview(c)}
            aria-label={previewing === c.id ? `Stop preview of ${c.title}` : `Preview ${c.title}`}
            title={previewing === c.id ? 'Stop' : 'Preview'}
          >
            {#if c.cover_id}<img src={media.coverUrl(c.cover_id, 96)} alt="" loading="lazy" />{/if}
            <span class="pv"><Icon name={previewing === c.id ? 'pause' : 'play'} size={14} /></span>
          </button>
          <span class="lines">
            <b>{c.title}</b>
            <small>{c.artist}{c.album ? ` · ${c.album}` : ''}{c.year ? ` · ${c.year}` : ''}</small>
          </span>
          <span class="dur">{fmtTime(c.duration)}</span>
          {#if c.id === current}
            <span class="pick cur"><Icon name="check" size={14} /> Playing</span>
          {:else if canEdit}
            <button class="btn pick" disabled={!!busy} onclick={() => choose(c)}>{busy === c.id ? '…' : 'Use'}</button>
          {/if}
        </div>
      {/each}
    {/if}
  </div>

  {#if error && list?.length}<p class="err">{error}</p>{/if}
  <div class="foot">
    {#if canEdit}
      <button class="btn ghost" disabled={!!busy} onclick={none}>No recording of this song</button>
      {#if player.state?.chosen_by === 'user'}
        <button class="btn ghost" disabled={!!busy} onclick={automatic}>Pick automatically</button>
      {/if}
    {:else}
      <span class="muted small">Only people who can edit this song can change its recording.</span>
    {/if}
    <span class="spacer"></span>
    <button class="btn" onclick={onclose}>Done</button>
  </div>
</Modal>

<style>
  .lead {
    margin: -8px 0 12px;
    font-size: 13px;
  }
  .searchbox {
    position: relative;
    display: flex;
    align-items: center;
    color: var(--muted);
  }
  .searchbox :global(svg) {
    position: absolute;
    left: 11px;
    pointer-events: none;
  }
  .searchbox .input {
    width: 100%;
    padding-left: 34px;
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 10px -8px 0;
    max-height: min(52dvh, 420px);
    overflow-y: auto;
  }
  .row {
    display: grid;
    grid-template-columns: 44px 1fr auto auto;
    align-items: center;
    gap: 12px;
    padding: 6px 8px;
    border-radius: 10px;
  }
  .row:hover {
    background: var(--surface-2);
  }
  .row.current {
    background: var(--accent-soft);
  }
  .cover {
    all: unset;
    position: relative;
    width: 44px;
    height: 44px;
    border-radius: 7px;
    overflow: hidden;
    background: var(--surface-2);
    cursor: pointer;
  }
  .cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .pv {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: #fff;
    background: rgb(0 0 0 / 0.35);
    opacity: 0;
    transition: opacity 0.15s;
  }
  .cover:hover .pv,
  .cover:focus-visible .pv,
  .cover.on .pv {
    opacity: 1;
  }
  @media (hover: none) {
    .pv {
      opacity: 0.85;
      background: rgb(0 0 0 / 0.25);
    }
  }
  .lines {
    min-width: 0;
  }
  .lines b,
  .lines small {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lines b {
    font-size: 14px;
    font-weight: 600;
  }
  .lines small {
    font-size: 12px;
    color: var(--muted);
  }
  .dur {
    font-size: 12.5px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .pick {
    height: 30px;
  }
  .pick.cur {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font: 600 12.5px var(--font-ui);
    color: var(--accent);
  }
  .skeleton .cover,
  .skeleton .lines i {
    animation: pulse 1.2s ease-in-out infinite;
  }
  .skeleton .lines i {
    display: block;
    height: 10px;
    margin: 5px 0;
    width: 60%;
    border-radius: 5px;
    background: var(--surface-2);
  }
  .skeleton .lines i + i {
    width: 40%;
  }
  @keyframes pulse {
    50% {
      opacity: 0.5;
    }
  }
  .empty {
    padding: 18px 8px;
    font-size: 13.5px;
  }
  .err {
    color: var(--danger);
    font-size: 13px;
  }
  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 14px;
  }
  .spacer {
    flex: 1;
  }
  .small {
    font-size: 12.5px;
  }
  @media (max-width: 520px) {
    .row {
      grid-template-columns: 44px 1fr auto;
    }
    .dur {
      display: none;
    }
  }
</style>
