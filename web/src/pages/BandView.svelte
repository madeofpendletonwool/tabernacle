<script lang="ts">
  // /bands/:id — a band's page: who's in it, its shared setlists (with "Start
  // band mode"), the band library (songs shared with the band plus members'
  // shared libraries) and, for admins, managing members and invite links.
  import { untrack } from 'svelte';
  import { api, personName, type GroupDetail, type GroupLibrary, type GroupMember, type Person } from '../lib/api';
  import { auth } from '../lib/auth.svelte';
  import * as data from '../lib/offline/data.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import { router } from '../lib/router.svelte';
  import { band, inviteGroup, startSession } from '../lib/band/band.svelte';
  import { hue, initials } from '../lib/band/logic';
  import {
    bandArtists,
    canManage,
    expiryLabel,
    filterBandLibrary,
    inviteURL,
    roleLabel,
    songsPerMember,
    type BandLibraryQuery,
  } from '../lib/groups';
  import Icon from '../components/Icon.svelte';
  import { newsLabel } from '../lib/write/news';
  import type { BandIdea } from '../lib/write/types';
  import { ago } from '../lib/backups';
  import GroupAvatar from '../components/bands/GroupAvatar.svelte';
  import PeopleStack from '../components/bands/PeopleStack.svelte';
  import BandForm from '../components/bands/BandForm.svelte';

  let { id }: { id: number } = $props();
  const me = auth.user!;

  let g = $state<GroupDetail | null>(null);
  let lib = $state<GroupLibrary | null>(null);
  let error = $state('');
  /** Songs being written with the band. */
  let ideas = $state<BandIdea[]>([]);
  $effect(() => {
    if (canReachServer())
      api.bandIdeas(id).then(
        (l) => (ideas = l),
        () => {},
      );
  });
  let online = $derived(canReachServer());

  const load = (network = true) => {
    data.group(id, (d) => (g = d)).catch((e) => (error = (e as Error).message));
    if (network) data.groupLibrary(id, (l) => (lib = l)).catch(() => {});
  };
  untrack(() => load());
  // Looking at the band: its news on the home screen is seen.
  if (untrack(() => canReachServer())) api.bandSeen(untrack(() => id)).catch(() => {});
  const seen = data.net.revision;
  $effect(() => {
    if (data.net.revision !== seen) untrack(() => load());
  });

  type Tab = 'library' | 'setlists' | 'members';
  let tab = $state<Tab>((router.query.get('tab') as Tab) || 'library');
  function setTab(t: Tab) {
    tab = t;
    router.go(`/bands/${id}${t === 'library' ? '' : '?tab=' + t}`, true);
  }

  let manage = $derived(canManage(g?.role));
  let owner = $derived(g?.role === 'owner');

  let busy = $state(false);
  let actionError = $state('');
  async function act(f: () => Promise<unknown>) {
    busy = true;
    actionError = '';
    try {
      await f();
    } catch (e) {
      actionError = (e as Error).message;
    }
    busy = false;
  }
  async function took(d: GroupDetail) {
    g = d;
    await data.cacheGroup(d);
  }

  // ---- Library sharing ----
  const toggleLibrary = () =>
    act(async () => {
      await took(await api.setShareLibrary(id, !g!.share_library));
      lib = await api.groupLibrary(id);
    });

  // ---- Band library ----
  let q = $state('');
  let member = $state(0);
  let artist = $state('');
  let source = $state<BandLibraryQuery['source']>('all');
  let shared = $derived(new Set(lib?.shared ?? []));
  let songs = $derived(lib ? filterBandLibrary(lib.songs, { q, member, artist, source }, shared) : []);
  let artists = $derived(lib ? bandArtists(lib.songs) : []);
  let perMember = $derived(lib ? songsPerMember(lib.songs) : new Map<number, number>());
  let copied = $state<Record<number, number>>({});
  const copy = (songId: number) =>
    act(async () => {
      const r = await api.copySong(songId);
      copied[songId] = r.id;
    });

  // ---- Setlists / band mode ----
  async function startBand(setlistId: number) {
    await act(async () => {
      await startSession(setlistId, me.id);
      // The band gets a "Live now" invitation.
      await inviteGroup(id).catch(() => {});
      band.panel = true;
      router.go(`/setlists/${setlistId}`);
    });
  }
  let liveHere = $derived(band.ctx?.kind === 'user' ? band.ctx.setlistId : 0);

  // ---- Members ----
  let pq = $state('');
  let people = $state<Person[]>([]);
  let timer: ReturnType<typeof setTimeout>;
  $effect(() => {
    const term = pq.trim();
    clearTimeout(timer);
    if (!term) {
      people = [];
      return;
    }
    timer = setTimeout(async () => {
      try {
        people = await api.people(term);
      } catch {
        people = [];
      }
    }, 150);
  });
  let candidates = $derived(people.filter((p) => !g?.members.some((m) => m.user.id === p.id)));
  const addMember = (p: Person) =>
    act(async () => {
      await took(await api.addGroupMember(id, p.id));
      pq = '';
    });

  let menu = $state(0);
  function canRemove(m: GroupMember): boolean {
    if (!g || m.user.id === me.id) return false;
    if (g.role === 'owner') return true;
    return g.role === 'admin' && m.role === 'member';
  }
  const setRole = (m: GroupMember, role: 'admin' | 'member') =>
    act(async () => {
      menu = 0;
      await took(await api.setGroupRole(id, m.user.id, role));
    });
  const transfer = (m: GroupMember) =>
    act(async () => {
      menu = 0;
      if (!confirm(`Make ${personName(m.user)} the owner of ${g!.name}? You'll stay on as an admin.`)) return;
      await took(await api.transferGroup(id, m.user.id));
    });
  const remove = (m: GroupMember) =>
    act(async () => {
      menu = 0;
      if (!confirm(`Remove ${personName(m.user)} from ${g!.name}? They'll lose access to what's shared with the band (copies they made stay).`)) return;
      await api.removeGroupMember(id, m.user.id);
      g!.members = g!.members.filter((x) => x.user.id !== m.user.id);
      g!.member_count--;
      await data.cacheGroup(g);
      lib = await api.groupLibrary(id);
    });
  const leave = () =>
    act(async () => {
      if (!confirm(`Leave ${g!.name}? You'll lose access to what's shared with the band. Copies you made stay in your library.`)) return;
      await api.removeGroupMember(id, me.id);
      await data.cacheGroup(null, id);
      router.go('/bands', true);
    });
  const del = () =>
    act(async () => {
      if (!confirm(`Delete ${g!.name}? Everything shared with the band stops being shared with it. Nobody's songs are deleted.`)) return;
      await api.deleteGroup(id);
      await data.cacheGroup(null, id);
      router.go('/bands', true);
    });

  // ---- Invite links ----
  let expiry = $state(168);
  let copiedToken = $state('');
  const createInvite = () =>
    act(async () => {
      const inv = await api.createGroupInvite(id, expiry);
      g!.invites = [inv, ...g!.invites];
      await copyInvite(inv.token);
    });
  const revokeInvite = (token: string) =>
    act(async () => {
      await api.deleteGroupInvite(id, token);
      g!.invites = g!.invites.filter((i) => i.token !== token);
    });
  async function copyInvite(token: string) {
    try {
      await navigator.clipboard.writeText(inviteURL(token));
      copiedToken = token;
      setTimeout(() => (copiedToken = ''), 1800);
    } catch {}
  }

  // ---- Edit ----
  let editing = $state(false);
  async function save(p: { name: string; description: string; emoji: string; color: string }) {
    await took(await api.updateGroup(id, p));
    editing = false;
  }

  const avatar = (p: Person) => ({ h: hue('u' + p.id), t: initials(personName(p)) });
</script>

<div class="page">
  {#if error && !g}
    <p class="empty">{error === 'not found' ? "This band doesn't exist, or you're not in it." : `Couldn't load the band: ${error}`}</p>
    <p><a href="/bands">← Bands</a></p>
  {:else if g}
    <a class="back muted" href="/bands"><Icon name="chevron-left" size={14} /> Bands</a>
    <header class="band">
      <GroupAvatar group={g} size={64} />
      <div class="title">
        <h1>{g.name}</h1>
        {#if g.description}<p class="desc muted">{g.description}</p>{/if}
        <div class="who">
          <PeopleStack people={g.members.map((m) => m.user)} size={24} max={6} />
          <span class="muted">{g.member_count} {g.member_count === 1 ? 'member' : 'members'}</span>
          <span class="role">{roleLabel[g.role]}</span>
        </div>
      </div>
      {#if manage}
        <button class="btn ghost" onclick={() => (editing = true)} disabled={!online}><Icon name="pencil" size={14} /> Edit</button>
      {/if}
    </header>

    <div class="libcard" class:on={g.share_library}>
      <div>
        <b>Let band members see songs I import</b>
        <p class="muted">
          {g.share_library
            ? 'Everyone in the band can view and practise every song in your library, including new ones. They can’t change them.'
            : 'Off. The band only sees what you share with it one by one.'}
        </p>
      </div>
      <button
        class="switch"
        role="switch"
        aria-checked={g.share_library}
        aria-label="Let band members see songs I import"
        onclick={toggleLibrary}
        disabled={busy || !online}><span></span></button
      >
    </div>

    {#if ideas.length}
      <section class="ideas">
        <h2>Being written</h2>
        <ul>
          {#each ideas as d (d.id)}
            <li>
              <a href="/write/{d.id}">
                <i class:on={!!d.news}></i>
                <b>{d.title || 'Untitled idea'}</b>
                <span class="muted">{d.owner.id === me.id ? 'yours' : personName(d.owner)} · {ago(d.updated_at)}</span>
                {#if d.news}<span class="news">{newsLabel(d.news)}</span>{/if}
              </a>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <div class="tabs" role="tablist">
      <button role="tab" aria-selected={tab === 'library'} class:on={tab === 'library'} onclick={() => setTab('library')}>
        Library{#if lib}<span class="n">{lib.songs.length}</span>{/if}
      </button>
      <button role="tab" aria-selected={tab === 'setlists'} class:on={tab === 'setlists'} onclick={() => setTab('setlists')}>
        Setlists<span class="n">{g.setlists.length}</span>
      </button>
      <button role="tab" aria-selected={tab === 'members'} class:on={tab === 'members'} onclick={() => setTab('members')}>
        Members<span class="n">{g.member_count}</span>
      </button>
    </div>

    {#if actionError}<p class="err">{actionError}</p>{/if}

    {#if tab === 'library'}
      <div class="filters">
        <input class="input search" type="search" placeholder="Search the band library…" bind:value={q} aria-label="Search the band library" />
        <select class="input" bind:value={member} aria-label="Member">
          <option value={0}>Everyone</option>
          {#each g.members as m (m.user.id)}
            {#if perMember.get(m.user.id)}
              <option value={m.user.id}>{m.user.id === me.id ? 'You' : personName(m.user)} · {perMember.get(m.user.id)}</option>
            {/if}
          {/each}
        </select>
        <select class="input" bind:value={artist} aria-label="Artist">
          <option value="">All artists</option>
          {#each artists as a}<option value={a}>{a}</option>{/each}
        </select>
      </div>
      <div class="chips">
        <button class="btn" class:on={source === 'all'} onclick={() => (source = 'all')}>All</button>
        <button class="btn" class:on={source === 'shared'} onclick={() => (source = 'shared')}>Shared with the band</button>
        <button class="btn" class:on={source === 'libraries'} onclick={() => (source = 'libraries')}>From members' libraries</button>
      </div>
      {#if !lib}
        <p class="muted">Loading…</p>
      {:else if lib.songs.length === 0}
        <div class="empty">
          <p>Nothing in the band library yet.</p>
          <p class="muted small">Share songs with the band from any song's Share button, or turn on “Let band members see songs I import” above.</p>
        </div>
      {:else if songs.length === 0}
        <p class="empty">Nothing matches.</p>
      {:else}
        <ul class="list">
          {#each songs as s (s.id)}
            <li>
              <a class="row" href="/song/{s.id}?pick=1">
                <span class="t">{s.title}</span>
                <span class="a muted">{s.artist}</span>
                <span class="o">
                  {#if s.owner.id === me.id}
                    <span class="mine">Yours</span>
                  {:else}
                    {@const av = avatar(s.owner)}
                    <span class="mini" style:--h={av.h}>{av.t}</span><span class="muted">{personName(s.owner)}</span>
                  {/if}
                  {#if shared.has(s.id)}<span class="badge">Shared</span>{/if}
                  {#if s.type}<span class="badge typ">{s.type}</span>{/if}
                </span>
              </a>
              {#if s.access !== 'owner'}
                {#if copied[s.id]}
                  <a class="btn ghost sm" href="/song/{copied[s.id]}" title="Open your copy">Copied</a>
                {:else}
                  <button class="btn ghost sm icon" onclick={() => copy(s.id)} disabled={busy || !online} title="Save a copy to your library" aria-label="Save a copy of {s.title} to your library"
                    ><Icon name="copy" size={15} /></button
                  >
                {/if}
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {:else if tab === 'setlists'}
      {#if g.setlists.length === 0}
        <div class="empty">
          <p>No setlists shared with the band.</p>
          <p class="muted small">Open a setlist, press Share and pick {g.name}.</p>
        </div>
      {:else}
        <ul class="list sets">
          {#each g.setlists as l (l.id)}
            <li>
              <a class="row" href="/setlists/{l.id}">
                <span class="t">{l.name}</span>
                <span class="a muted">{l.song_count} {l.song_count === 1 ? 'song' : 'songs'} · {l.owner.id === me.id ? 'yours' : `from ${personName(l.owner)}`}{l.access === 'edit' ? ' · can edit' : ''}</span>
              </a>
              <button class="btn sm live" onclick={() => startBand(l.id)} disabled={busy || !online} title="Start a live band-mode session and invite {g.name}">
                <Icon name="radio" size={14} />{liveHere === l.id ? 'Open band mode' : 'Start band mode'}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    {:else}
      {#if manage}
        <div class="adder">
          <div class="search">
            <Icon name="search" size={15} />
            <input bind:value={pq} placeholder="Add people by name" disabled={busy || !online} aria-label="Add people by name" />
          </div>
          {#if pq.trim()}
            <div class="results">
              {#each candidates as p (p.id)}
                {@const av = avatar(p)}
                <button class="person" onclick={() => addMember(p)} disabled={busy}>
                  <span class="av" style:--h={av.h}>{av.t}</span>
                  <span class="nm"><b>{personName(p)}</b>{#if p.display_name}<span class="muted">@{p.username}</span>{/if}</span>
                  <span class="add">Add</span>
                </button>
              {:else}
                <div class="none muted">No one matches “{pq.trim()}”.</div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}

      <ul class="members">
        {#each g.members as m (m.user.id)}
          {@const av = avatar(m.user)}
          <li>
            <span class="av" style:--h={av.h}>{av.t}</span>
            <span class="nm">
              <b>{personName(m.user)}{#if m.user.id === me.id}<span class="muted">{' · you'}</span>{/if}</b>
              <span class="muted small">
                {roleLabel[m.role]}{m.share_library ? ' · shares their library' : ''}
              </span>
            </span>
            {#if online && (owner || canRemove(m)) && m.user.id !== me.id}
              <div class="menu-wrap">
                <button class="btn ghost icon" onclick={() => (menu = menu === m.user.id ? 0 : m.user.id)} aria-label="Options for {personName(m.user)}" aria-expanded={menu === m.user.id}>⋯</button>
                {#if menu === m.user.id}
                  <div class="menu" role="menu">
                    {#if owner && m.role === 'member'}<button role="menuitem" onclick={() => setRole(m, 'admin')}>Make admin</button>{/if}
                    {#if owner && m.role === 'admin'}<button role="menuitem" onclick={() => setRole(m, 'member')}>Make member</button>{/if}
                    {#if owner}<button role="menuitem" onclick={() => transfer(m)}>Make owner</button>{/if}
                    {#if canRemove(m)}<button role="menuitem" class="danger" onclick={() => remove(m)}>Remove from band</button>{/if}
                  </div>
                {/if}
              </div>
            {/if}
          </li>
        {/each}
      </ul>

      {#if manage}
        <section class="invites">
          <h3>Invite links</h3>
          <p class="muted small">Anyone with an account on this server who opens the link can join the band.</p>
          <div class="mk">
            <select class="input" bind:value={expiry} aria-label="Link expires">
              <option value={24}>Expires in a day</option>
              <option value={168}>Expires in a week</option>
              <option value={720}>Expires in 30 days</option>
              <option value={0}>Never expires</option>
            </select>
            <button class="btn primary" onclick={createInvite} disabled={busy || !online}><Icon name="link" size={14} /> Create link</button>
          </div>
          {#each g.invites as inv (inv.token)}
            <div class="inv">
              <input readonly value={inviteURL(inv.token)} onfocus={(e) => (e.currentTarget as HTMLInputElement).select()} aria-label="Invite link" />
              <span class="muted small exp">{expiryLabel(inv.expires_at)}</span>
              <button class="btn sm" onclick={() => copyInvite(inv.token)}>{copiedToken === inv.token ? 'Copied' : 'Copy'}</button>
              <button class="btn ghost sm danger" onclick={() => revokeInvite(inv.token)} disabled={busy}>Revoke</button>
            </div>
          {/each}
        </section>
      {/if}

      <section class="danger-zone">
        {#if owner}
          <button class="btn ghost danger" onclick={del} disabled={busy || !online}>Delete band</button>
          {#if g.member_count > 1}<span class="muted small">To leave, make someone else the owner first.</span>{/if}
          {#if g.member_count === 1}<button class="btn ghost" onclick={leave} disabled={busy || !online}>Leave</button>{/if}
        {:else}
          <button class="btn ghost danger" onclick={leave} disabled={busy || !online}>Leave band</button>
        {/if}
      </section>
    {/if}
  {/if}
</div>

{#if editing && g}
  <BandForm title="Edit band" initial={g} onsubmit={save} onclose={() => (editing = false)} />
{/if}

<style>
  .back {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: 13px;
    text-decoration: none;
    margin-bottom: 12px;
  }
  .band {
    display: flex;
    gap: 16px;
    align-items: flex-start;
    --avatar-gap: var(--bg);
  }
  .title {
    flex: 1;
    min-width: 0;
  }
  .title h1 {
    overflow-wrap: anywhere;
  }
  .desc {
    margin: 2px 0 0;
    font-size: 14px;
  }
  .who {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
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
  .libcard {
    display: flex;
    align-items: center;
    gap: 16px;
    margin: 20px 0 6px;
    padding: 14px 16px;
    border-radius: 14px;
    background: var(--surface-2);
    font-size: 14px;
  }
  .libcard.on {
    background: var(--accent-soft);
  }
  .libcard > div {
    flex: 1;
    min-width: 0;
  }
  .libcard p {
    margin: 2px 0 0;
    font-size: 13px;
  }
  .switch {
    all: unset;
    flex: none;
    position: relative;
    width: 42px;
    height: 24px;
    border-radius: 999px;
    background: var(--line-strong);
    cursor: pointer;
    transition: background 0.15s;
  }
  .switch span {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: #fff;
    transition: transform 0.15s;
  }
  .switch[aria-checked='true'] {
    background: var(--accent);
  }
  .switch[aria-checked='true'] span {
    transform: translateX(18px);
  }
  .switch:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .switch:focus-visible {
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .tabs {
    display: flex;
    gap: 4px;
    margin: 18px 0 14px;
    border-bottom: 1px solid var(--line);
  }
  .tabs button {
    all: unset;
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 10px 12px;
    font-size: 14px;
    font-weight: 550;
    color: var(--muted);
    cursor: pointer;
  }
  .tabs button.on {
    color: var(--text);
  }
  .tabs button.on::after {
    content: '';
    position: absolute;
    left: 8px;
    right: 8px;
    bottom: -1px;
    height: 2px;
    border-radius: 2px;
    background: var(--accent);
  }
  .n {
    font-size: 11.5px;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--muted);
  }
  .err {
    color: var(--danger);
    font-size: 13px;
  }
  .small {
    font-size: 12.5px;
  }
  .filters {
    display: flex;
    gap: 8px;
  }
  .filters .search {
    flex: 1;
  }
  .filters select {
    max-width: 170px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 10px 0 14px;
  }
  .chips .btn {
    height: 30px;
    border-radius: 999px;
    font-size: 13px;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    overflow: hidden;
  }
  .list li {
    display: flex;
    align-items: center;
    gap: 6px;
    padding-right: 8px;
    border-top: 1px solid var(--line);
  }
  .list li:first-child {
    border-top: 0;
  }
  .row {
    flex: 1;
    min-width: 0;
    display: grid;
    /* A steady width for the owner and tags, so the artist column lines up. */
    grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) 15rem;
    gap: 12px;
    align-items: center;
    padding: 11px 6px 11px 16px;
    text-decoration: none;
  }
  .sets .row {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .row:hover {
    background: var(--surface-2);
  }
  .t {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .a {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .o {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    min-width: 0;
    font-size: 12.5px;
    white-space: nowrap;
  }
  .mine {
    color: var(--accent);
    font-weight: 600;
  }
  .mini,
  .av {
    display: inline-grid;
    place-items: center;
    flex: none;
    border-radius: 50%;
    background: hsl(var(--h) 45% 42%);
    color: #fff;
    font-weight: 650;
  }
  .mini {
    width: 20px;
    height: 20px;
    font-size: 9px;
  }
  .av {
    width: 34px;
    height: 34px;
    font-size: 13px;
  }
  .btn.sm {
    height: 30px;
    font-size: 13px;
  }
  .btn.sm.icon {
    width: 30px;
  }
  .live {
    flex: none;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .adder {
    position: relative;
    margin-bottom: 10px;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 40px;
    padding: 0 12px;
    border-radius: 10px;
    background: var(--surface-2);
    color: var(--muted);
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    outline: none;
    color: var(--text);
    font-size: 14px;
  }
  .results {
    position: absolute;
    left: 0;
    right: 0;
    top: 46px;
    z-index: 5;
    padding: 6px;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: 10px;
    box-shadow: 0 12px 32px rgb(0 0 0 / 0.3);
    max-height: 260px;
    overflow: auto;
  }
  .person {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 7px 8px;
    border-radius: 8px;
    cursor: pointer;
  }
  .person:hover {
    background: var(--surface-2);
  }
  .add {
    color: var(--accent);
    font-size: 13px;
    font-weight: 600;
  }
  .none {
    padding: 8px;
    font-size: 13px;
  }
  .members {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .members li {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 0;
  }
  .nm {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.3;
    font-size: 14px;
  }
  .nm b {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .menu-wrap {
    position: relative;
  }
  .menu {
    position: absolute;
    right: 0;
    top: 36px;
    z-index: 6;
    min-width: 180px;
    padding: 6px;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: 10px;
    box-shadow: 0 12px 32px rgb(0 0 0 / 0.3);
  }
  .menu button {
    all: unset;
    box-sizing: border-box;
    display: block;
    width: 100%;
    padding: 8px 10px;
    border-radius: 7px;
    font-size: 13.5px;
    cursor: pointer;
  }
  .menu button:hover {
    background: var(--surface-2);
  }
  .menu .danger {
    color: var(--danger);
  }
  .invites {
    margin-top: 24px;
    padding-top: 18px;
    border-top: 1px solid var(--line);
  }
  .invites h3 {
    margin: 0;
    font-size: 15px;
  }
  .invites p {
    margin: 2px 0 10px;
  }
  .mk {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }
  .inv {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 6px;
    flex-wrap: wrap;
  }
  .inv input {
    flex: 1 1 220px;
    min-width: 0;
    height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    background: var(--surface-2);
    color: var(--text);
    font: 12.5px var(--font-mono);
    outline: none;
  }
  .danger-zone {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin-top: 24px;
    padding-top: 16px;
    border-top: 1px solid var(--line);
  }
  @media (max-width: 640px) {
    .filters {
      flex-wrap: wrap;
    }
    .filters .search {
      flex-basis: 100%;
    }
    .filters select {
      flex: 1;
      max-width: none;
    }
    .row {
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 2px 10px;
    }
    .row .a {
      grid-row: 2;
      font-size: 13px;
    }
    .row .o {
      grid-row: 1 / span 2;
      grid-column: 2;
    }
    .o .badge.typ {
      display: none;
    }
    .sets .row .a {
      grid-row: 2;
    }
    .band {
      gap: 12px;
    }
    .tabs button {
      padding: 10px 8px;
    }
  }
  @media (max-width: 400px) {
    .o .muted {
      display: none;
    }
  }
  .ideas {
    margin: 0 0 16px;
  }
  .ideas h2 {
    margin: 0 0 6px;
    font-size: 15px;
  }
  .ideas ul {
    list-style: none;
    margin: 0;
    padding: 4px;
    border-radius: 14px;
    background: var(--surface);
  }
  .ideas a {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 9px;
    min-height: 42px;
    padding: 6px 10px;
    border-radius: 10px;
    color: var(--text);
    text-decoration: none;
    font-size: 14px;
  }
  .ideas a:hover {
    background: var(--surface-2);
  }
  .ideas i {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
  }
  .ideas i.on {
    background: var(--accent);
  }
  .news {
    margin-left: auto;
    font-size: 12.5px;
    font-weight: 650;
    color: var(--accent);
  }
</style>
