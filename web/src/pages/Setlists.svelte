<script lang="ts">
  import { api, personName, type Setlist } from '../lib/api';
  import Icon from '../components/Icon.svelte';
  import { router } from '../lib/router.svelte';
  import { untrack } from 'svelte';
  import * as data from '../lib/offline/data.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import { parseCode } from '../lib/band/logic';
  import ViaBadge from '../components/bands/ViaBadge.svelte';
  import { countdown, formatGig } from '../lib/home';

  const now = new Date();

  let lists = $state<Setlist[] | null>(null);
  let name = $state('');
  let error = $state('');
  data.setlists((l) => (lists = l)).catch((e) => (error = (e as Error).message));
  const seen = data.net.revision;
  $effect(() => {
    if (data.net.revision !== seen) untrack(() => data.setlists((l) => (lists = l), false).catch(() => {}));
  });
  let online = $derived(canReachServer());
  let mine = $derived((lists ?? []).filter((l) => l.access === 'owner'));
  let shared = $derived((lists ?? []).filter((l) => l.access !== 'owner'));

  // Join a band session by its code.
  let code = $state('');
  let joinError = $state('');
  function joinBand(e: SubmitEvent) {
    e.preventDefault();
    const c = parseCode(code);
    if (!c) {
      joinError = 'Codes are 6 letters and numbers, like ABC 234.';
      return;
    }
    router.go(`/join/${c}`);
  }

  async function create(e: SubmitEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    const { id } = await api.createSetlist(name.trim());
    router.go(`/setlists/${id}`);
  }
</script>

<div class="page">
  <div class="top">
    <h1>Setlists</h1>
    <form class="join" onsubmit={joinBand} title="Join a band session someone else started">
      <Icon name="radio" size={15} />
      <input
        bind:value={code}
        oninput={() => (joinError = '')}
        placeholder="Band code"
        aria-label="Band session code"
        maxlength="40"
        autocomplete="off"
        autocapitalize="characters"
        spellcheck="false"
        disabled={!online}
      />
      <button class="btn primary" disabled={!code.trim() || !online}>Join</button>
    </form>
  </div>
  {#if joinError}<p class="join-err">{joinError}</p>{/if}
  <form class="new" onsubmit={create}>
    <input class="input" placeholder={online ? 'New setlist name, e.g. Friday jam' : 'New setlists need a connection'} bind:value={name} disabled={!online} />
    <button class="btn primary" disabled={!name.trim() || !online}>Create</button>
  </form>

  {#if error && !lists}
    <p class="empty">Couldn't load setlists: {error}</p>
  {:else if lists && mine.length === 0}
    <p class="empty">No setlists yet. Make one above, or use “Setlist” on any song.</p>
  {:else if lists}
    <div class="grid">
      {#each mine as l (l.id)}
        <a class="item" href="/setlists/{l.id}">
          <span class="name">{l.name}</span>
          {#if l.gig_date}<span class="gigd">{formatGig(l.gig_date, now)} · {countdown(l.gig_date, now)}{l.venue ? ` · ${l.venue}` : ''}</span>{/if}
          <span class="muted">
            {l.song_count} {l.song_count === 1 ? 'song' : 'songs'}
            {#if l.share_count > 0}<span class="shared"><Icon name="users" size={12} /> Shared</span>{/if}
          </span>
        </a>
      {/each}
    </div>
  {/if}

  {#if shared.length}
    <h2>Shared with you</h2>
    <div class="grid">
      {#each shared as l (l.id)}
        <a class="item" href="/setlists/{l.id}">
          <span class="name">{l.name}</span>
          {#if l.gig_date}<span class="gigd">{formatGig(l.gig_date, now)} · {countdown(l.gig_date, now)}{l.venue ? ` · ${l.venue}` : ''}</span>{/if}
          <span class="muted">
            {l.song_count} {l.song_count === 1 ? 'song' : 'songs'} · from {personName(l.owner)}{l.access === 'edit' ? ' · can edit' : ''}
          </span>
          {#if l.via_groups?.length}<ViaBadge groups={l.via_groups} />{/if}
        </a>
      {/each}
    </div>
  {/if}
</div>

<style>
  .gigd {
    color: var(--accent);
    font-size: 12.5px;
    font-weight: 600;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .top h1 {
    flex: 1;
  }
  .join {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 3px 3px 12px;
    border-radius: 10px;
    background: var(--surface-2);
    color: var(--muted);
  }
  .join input {
    all: unset;
    width: 110px;
    font: 600 14px var(--font-mono);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text);
  }
  .join input::placeholder {
    font-family: var(--font-ui);
    letter-spacing: 0;
    text-transform: none;
    color: var(--muted);
  }
  .join-err {
    margin: 6px 0 0;
    text-align: right;
    font-size: 13px;
    color: var(--danger);
  }
  .new {
    display: flex;
    gap: 8px;
    margin: 16px 0 20px;
  }
  .new .input {
    flex: 1;
  }
  .new .btn {
    height: 38px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 10px;
  }
  .item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 16px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    text-decoration: none;
  }
  .item:hover {
    border-color: var(--line-strong);
  }
  h2 {
    margin: 32px 0 12px;
    font-size: 15px;
    color: var(--muted);
    font-weight: 600;
  }
  .shared {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-left: 6px;
    color: var(--accent);
  }
  .name {
    font-weight: 600;
  }
</style>
