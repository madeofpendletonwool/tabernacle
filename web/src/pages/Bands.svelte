<script lang="ts">
  // /bands: the bands I'm in, and making a new one.
  import { untrack } from 'svelte';
  import { api, type Group } from '../lib/api';
  import * as data from '../lib/offline/data.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import { router } from '../lib/router.svelte';
  import { roleLabel } from '../lib/groups';
  import Icon from '../components/Icon.svelte';
  import GroupAvatar from '../components/bands/GroupAvatar.svelte';
  import PeopleStack from '../components/bands/PeopleStack.svelte';
  import BandForm from '../components/bands/BandForm.svelte';

  let groups = $state<Group[] | null>(null);
  let error = $state('');
  let creating = $state(false);
  data.groups((g) => (groups = g)).catch((e) => (error = (e as Error).message));
  const seen = data.net.revision;
  $effect(() => {
    if (data.net.revision !== seen) untrack(() => data.groups((g) => (groups = g), false).catch(() => {}));
  });
  let online = $derived(canReachServer());

  async function create(p: { name: string; description: string; emoji: string; color: string }) {
    const g = await api.createGroup(p);
    await data.cacheGroup(g);
    router.go(`/bands/${g.id}`);
  }
</script>

<div class="page">
  <div class="head">
    <h1>Bands</h1>
    <span class="grow"></span>
    <button class="btn primary" onclick={() => (creating = true)} disabled={!online}><Icon name="plus" size={14} /> New band</button>
  </div>
  <p class="intro muted">Share songs and setlists with everyone in a band at once, see each other's libraries to practise, and start band mode together.</p>

  {#if error && !groups}
    <p class="empty">Couldn't load bands: {error}</p>
  {:else if groups && groups.length === 0}
    <div class="empty">
      <p>You're not in a band yet.</p>
      <p class="muted small">Make one and add your bandmates, or open an invite link someone sent you.</p>
      <button class="btn primary" onclick={() => (creating = true)} disabled={!online}>Start a band</button>
    </div>
  {:else if groups}
    <div class="grid">
      {#each groups as g (g.id)}
        <a class="card" href="/bands/{g.id}">
          <GroupAvatar group={g} size={46} />
          <span class="body">
            <span class="name">{g.name}</span>
            {#if g.description}<span class="desc muted">{g.description}</span>{/if}
            <span class="meta">
              <PeopleStack people={g.members.map((m) => m.user)} size={22} max={4} />
              <span class="muted">{g.member_count} {g.member_count === 1 ? 'member' : 'members'}</span>
              {#if g.role !== 'member'}<span class="role">{roleLabel[g.role]}</span>{/if}
            </span>
            {#if g.share_library}<span class="lib"><Icon name="users" size={11} /> Your library is shared here</span>{/if}
          </span>
        </a>
      {/each}
    </div>
  {/if}
</div>

{#if creating}
  <BandForm title="New band" submitLabel="Create band" onsubmit={create} onclose={() => (creating = false)} />
{/if}

<style>
  .head {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .grow {
    flex: 1;
  }
  .intro {
    margin: 4px 0 20px;
    max-width: 60ch;
    font-size: 14px;
  }
  .small {
    font-size: 13px;
  }
  .empty .btn {
    margin-top: 6px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 12px;
  }
  .card {
    display: flex;
    gap: 14px;
    padding: 16px;
    border-radius: 14px;
    background: var(--surface);
    border: 1px solid var(--line);
    text-decoration: none;
    transition:
      background 0.15s,
      border-color 0.15s;
    --avatar-gap: var(--surface);
  }
  .card:hover {
    background: var(--surface-2);
    border-color: var(--line-strong);
    --avatar-gap: var(--surface-2);
  }
  .body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .name {
    font-weight: 650;
    font-size: 16px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .desc {
    font-size: 13px;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 6px;
    font-size: 13px;
  }
  .role {
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 11.5px;
    font-weight: 600;
  }
  .lib {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-top: 4px;
    font-size: 12px;
    color: var(--accent);
  }
</style>
