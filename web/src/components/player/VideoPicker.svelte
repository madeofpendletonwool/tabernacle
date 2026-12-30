<script lang="ts">
  // "Change video": YouTube videos that could be this song (when the server
  // can search: thumbnail, channel, length and why it ranked), a link to
  // YouTube's own search, and a box to paste a link. Editors choose the
  // song's video (everyone's) or one just for themselves; everyone else
  // only for themselves. Thumbnails load from YouTube once this opens.
  import { media, type VideoCandidate, type VideoChoice, type VideoInfo } from '../../lib/api';
  import type { PracticePlayer } from '../../lib/player/player.svelte';
  import { fmtDur, parseYouTubeUrl, ytThumb } from '../../lib/player/youtube';
  import { fmtTime } from '../../lib/player/practice';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';

  let { player, title, artist, onclose }: { player: PracticePlayer; title: string; artist: string; onclose: () => void } = $props();

  let v = $derived(player.video);
  let canSearch = $derived(!!v?.search);
  let canEdit = $derived(!!v?.can_edit);
  let current = $derived(player.isYouTube ? (v?.video?.id ?? null) : null);

  let q = $state('');
  let list = $state<VideoCandidate[] | null>(null);
  let error = $state('');
  let busy = $state('');

  let seq = 0;
  async function search(query: string) {
    const n = ++seq;
    error = '';
    list = null;
    try {
      const r = await media.videoCandidates(player.songId, query);
      if (n === seq) list = r.candidates;
    } catch (e) {
      if (n === seq) {
        error = (e as Error).message || "Couldn't reach YouTube";
        list = [];
      }
    }
  }
  $effect(() => {
    if (canSearch) search('');
  });

  function onSearch(e: SubmitEvent) {
    e.preventDefault();
    search(q.trim());
  }

  // ---- Paste a link ----
  let link = $state('');
  let parsed = $derived(link.trim() ? parseYouTubeUrl(link) : null);
  let checked = $state<VideoInfo | null>(null);
  let checking = $state(false);
  let linkError = $state('');
  let checkSeq = 0;
  async function check() {
    linkError = '';
    checked = null;
    if (!link.trim()) return;
    if (!parsed) {
      linkError = "That doesn't look like a YouTube link";
      return;
    }
    const n = ++checkSeq;
    checking = true;
    try {
      const got = await media.checkVideo(link.trim());
      if (n === checkSeq) checked = got;
    } catch (e) {
      if (n === checkSeq) linkError = (e as Error).message;
    }
    if (n === checkSeq) checking = false;
  }
  let pasteTimer: ReturnType<typeof setTimeout>;
  function onLinkInput() {
    clearTimeout(pasteTimer);
    checked = null;
    linkError = '';
    // A whole link pasted in: check it straight away.
    if (parsed) pasteTimer = setTimeout(check, 250);
  }

  async function act(what: string, fn: () => ReturnType<typeof media.chooseVideo>) {
    busy = what;
    error = '';
    try {
      const st = await fn();
      player.applyVideo(st);
      if (st.video && !player.isYouTube) player.applyVideo(await media.videoSource(player.songId, 'youtube'));
      player.expanded = true;
      onclose();
    } catch (e) {
      error = (e as Error).message;
    }
    busy = '';
  }
  const choose = (c: VideoChoice, key: string) => act(key, () => media.chooseVideo(player.songId, c));
  const none = () => act('none', () => media.noVideo(player.songId));
  const automatic = () => act('auto', () => media.videoAuto(player.songId));
  const mine = () => act('mine', () => media.clearMyVideo(player.songId));
</script>

<Modal title="Choose a video" {onclose} width={580}>
  <p class="lead muted">{title}{artist ? ` · ${artist}` : ''}</p>

  {#if canSearch}
    <form class="searchbox" onsubmit={onSearch}>
      <Icon name="search" size={15} />
      <input class="input" type="search" placeholder="Search YouTube" bind:value={q} aria-label="Search YouTube" enterkeyhint="search" />
    </form>
    <div class="list" aria-busy={list === null}>
      {#if list === null}
        {#each [0, 1, 2] as i (i)}<div class="row skeleton"><span class="thumb"></span><span class="lines"><i></i><i></i></span></div>{/each}
      {:else if !list.length}
        <p class="empty muted">{error || 'Nothing found. Try another search, or paste a link below.'}</p>
      {:else}
        {#each list as c, i (c.id)}
          <div class="row" class:current={c.id === current}>
            <a class="thumb" href="https://www.youtube.com/watch?v={c.id}" target="_blank" rel="noreferrer external" title="Watch on YouTube">
              <img src={ytThumb(c.id)} alt="" loading="lazy" referrerpolicy="no-referrer" />
              {#if c.duration}<span class="len">{fmtDur(c.duration)}</span>{/if}
            </a>
            <span class="lines">
              <b>{c.title}</b>
              <small>{c.channel}</small>
              {#if c.reasons.length}
                <span class="why" class:best={i === 0 && c.score >= 0.72}>{c.reasons.join(' · ')}</span>
              {/if}
            </span>
            <span class="acts">
              {#if c.id === current}
                <span class="cur"><Icon name="check" size={14} /> Playing</span>
              {:else if canEdit}
                <button class="btn primary pick" disabled={!!busy} onclick={() => choose({ video_id: c.id, for: 'song' }, c.id)}>{busy === c.id ? '…' : 'Use'}</button>
                <button class="linkish" disabled={!!busy} onclick={() => choose({ video_id: c.id, for: 'me' }, c.id + ':me')}>Just for me</button>
              {:else}
                <button class="btn pick" disabled={!!busy} onclick={() => choose({ video_id: c.id, for: 'me' }, c.id + ':me')}>{busy === c.id + ':me' ? '…' : 'Use for me'}</button>
              {/if}
            </span>
          </div>
        {/each}
      {/if}
    </div>
  {:else}
    <div class="nokey">
      <span class="ic"><Icon name="search" size={18} /></span>
      <span>
        <b>Find it on YouTube, then paste the link here.</b>
        <small class="muted">This server doesn't search YouTube itself (no API key set up).</small>
      </span>
    </div>
  {/if}

  <div class="paste">
    <div class="paste-head">
      <label for="yt-link">Paste a YouTube link</label>
      {#if v?.search_url}
        <a class="find" href={v.search_url} target="_blank" rel="noreferrer external"><Icon name="external" size={13} /> Find on YouTube</a>
      {/if}
    </div>
    <form
      class="paste-row"
      onsubmit={(e) => {
        e.preventDefault();
        check();
      }}
    >
      <input
        id="yt-link"
        class="input"
        type="url"
        inputmode="url"
        autocomplete="off"
        placeholder="youtube.com/watch?v=… or youtu.be/…"
        bind:value={link}
        oninput={onLinkInput}
        aria-invalid={!!linkError}
      />
      <button class="btn" type="submit" disabled={!link.trim() || checking}>{checking ? 'Checking…' : 'Check'}</button>
    </form>
    {#if linkError}<p class="err">{linkError}</p>{/if}
    {#if checked}
      {@const c = checked}
      <div class="row found">
        <span class="thumb"><img src={ytThumb(c.id)} alt="" referrerpolicy="no-referrer" />{#if c.duration}<span class="len">{fmtDur(c.duration)}</span>{/if}</span>
        <span class="lines">
          <b>{c.title}</b>
          <small>{c.channel}{c.start ? ` · starts at ${fmtTime(c.start)}` : ''}</small>
        </span>
        <span class="acts">
          {#if canEdit}
            <button class="btn primary pick" disabled={!!busy} onclick={() => choose({ url: link.trim(), for: 'song' }, 'link')}>{busy === 'link' ? '…' : 'Use'}</button>
            <button class="linkish" disabled={!!busy} onclick={() => choose({ url: link.trim(), for: 'me' }, 'link:me')}>Just for me</button>
          {:else}
            <button class="btn primary pick" disabled={!!busy} onclick={() => choose({ url: link.trim(), for: 'me' }, 'link:me')}>{busy === 'link:me' ? '…' : 'Use for me'}</button>
          {/if}
        </span>
      </div>
    {/if}
  </div>

  {#if error && list?.length}<p class="err">{error}</p>{/if}
  <div class="foot">
    {#if v?.personal}
      <button class="btn ghost" disabled={!!busy} onclick={mine}>Back to the song's video</button>
    {/if}
    {#if canEdit}
      {#if v?.chosen_by === 'user' && v.search}
        <button class="btn ghost" disabled={!!busy} onclick={automatic}>Pick automatically</button>
      {/if}
      {#if v?.song_video}
        <button class="btn ghost" disabled={!!busy} onclick={none}>No video for this song</button>
      {/if}
    {:else}
      <span class="muted small">Your pick is just for you: the song's editors choose everyone's.</span>
    {/if}
    <span class="spacer"></span>
    <button class="btn" onclick={onclose}>Done</button>
  </div>
  <p class="fine muted">Videos play from YouTube in a privacy-enhanced player, only once you press play.</p>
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
    max-height: min(44dvh, 400px);
    overflow-y: auto;
  }
  .row {
    display: grid;
    grid-template-columns: 112px 1fr auto;
    align-items: center;
    gap: 12px;
    padding: 6px 8px;
    border-radius: 12px;
  }
  .row:hover {
    background: var(--surface-2);
  }
  .row.current {
    background: var(--accent-soft);
  }
  .thumb {
    position: relative;
    display: block;
    width: 112px;
    aspect-ratio: 16 / 9;
    border-radius: 8px;
    overflow: hidden;
    background: var(--surface-2);
  }
  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .len {
    position: absolute;
    right: 4px;
    bottom: 4px;
    padding: 1px 5px;
    border-radius: 4px;
    background: rgb(0 0 0 / 0.75);
    color: #fff;
    font: 600 11px var(--font-ui);
    font-variant-numeric: tabular-nums;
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
  .why {
    display: inline-block;
    margin-top: 4px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--muted);
    font: 600 11px var(--font-ui);
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .row:hover .why {
    background: var(--bg);
  }
  .why.best {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .acts {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
  }
  .pick {
    height: 30px;
  }
  .cur {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font: 600 12.5px var(--font-ui);
    color: var(--accent);
  }
  .linkish {
    all: unset;
    font: 600 12px var(--font-ui);
    color: var(--muted);
    cursor: pointer;
  }
  .linkish:hover:not(:disabled) {
    color: var(--accent);
  }
  .skeleton .thumb,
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
  .nokey {
    display: flex;
    gap: 12px;
    align-items: center;
    padding: 12px 14px;
    border-radius: 12px;
    background: var(--surface-2);
    font-size: 13.5px;
  }
  .nokey b,
  .nokey small {
    display: block;
  }
  .nokey small {
    margin-top: 2px;
    font-size: 12.5px;
  }
  .nokey .ic {
    display: grid;
    place-items: center;
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .paste {
    margin-top: 16px;
  }
  .paste-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 6px;
  }
  .paste-head label {
    font: 650 13px var(--font-ui);
  }
  .find {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font: 600 12.5px var(--font-ui);
    color: var(--accent);
    text-decoration: none;
  }
  .paste-row {
    display: flex;
    gap: 8px;
  }
  .paste-row .input {
    flex: 1;
    min-width: 0;
  }
  .found {
    margin: 10px -8px 0;
    background: var(--surface-2);
  }
  .found:hover {
    background: var(--surface-2);
  }
  .err {
    margin: 8px 0 0;
    color: var(--danger);
    font-size: 13px;
  }
  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 16px;
  }
  .spacer {
    flex: 1;
  }
  .small {
    font-size: 12.5px;
  }
  .fine {
    margin: 10px 0 0;
    font-size: 11.5px;
  }
  @media (max-width: 520px) {
    .row {
      grid-template-columns: 88px 1fr;
      gap: 10px;
    }
    .thumb {
      width: 88px;
    }
    .acts {
      grid-column: 2;
      flex-direction: row;
      align-items: center;
      justify-content: flex-start;
      gap: 12px;
    }
    .foot .small {
      flex: 1 1 100%;
    }
  }
</style>
