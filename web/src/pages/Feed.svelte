<script lang="ts">
  // /feed: what friends and bandmates have been up to, songs picked for me
  // ("For you"), and friends themselves (requests, people I play with,
  // everyone else). The last answers saved on this device show offline;
  // anything that changes something needs the server.
  import { untrack } from 'svelte';
  import { api, personName, type FeedCard, type FeedPage, type FriendEntry, type FriendsOverview, type Person, type Recommendations } from '../lib/api';
  import { auth } from '../lib/auth.svelte';
  import * as data from '../lib/offline/data.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import { router } from '../lib/router.svelte';
  import { appendPage, badge, byDay, profilePath, suggestionWhy } from '../lib/social';
  import { markFeedSeen, refreshCounts, social } from '../lib/social.svelte';
  import Icon from '../components/Icon.svelte';
  import Avatar from '../components/social/Avatar.svelte';
  import FeedCardView from '../components/social/FeedCardView.svelte';
  import RecCard from '../components/social/RecCard.svelte';
  import ArtistAvatar from '../components/ArtistAvatar.svelte';
  import PrivacySheet from '../components/social/PrivacySheet.svelte';

  type Tab = 'feed' | 'foryou' | 'friends';
  let tab = $derived<Tab>(router.path.startsWith('/friends') ? 'friends' : ((router.query.get('tab') as Tab) ?? 'feed'));
  const me = auth.user!.id;
  let online = $derived(canReachServer());
  let now = $state(new Date());
  $effect(() => {
    const t = setInterval(() => (now = new Date()), 60_000);
    return () => clearInterval(t);
  });

  // ---- Feed ----
  let cards = $state<FeedCard[] | null>(null);
  let next = $state('');
  let feedCached = $state(false);
  let feedError = $state('');
  let loadingMore = $state(false);
  function loadFeed() {
    data
      .feed((p: FeedPage, cached) => {
        cards = p.cards;
        next = p.next;
        feedCached = cached;
        feedError = '';
        if (!cached && p.unread) void markFeedSeen();
        else if (!cached) social.feed = 0;
      })
      .catch((e) => (feedError = (e as Error).message));
  }
  async function more() {
    if (!next || loadingMore) return;
    loadingMore = true;
    try {
      const p = await api.feed(next);
      cards = appendPage(cards ?? [], p);
      next = p.next;
    } catch (e) {
      feedError = (e as Error).message;
    }
    loadingMore = false;
  }
  function changed(c: FeedCard) {
    if (cards) cards = cards.map((x) => (x.id === c.id ? c : x));
  }

  // ---- For you ----
  let recs = $state<Recommendations | null>(null);
  let recsCached = $state(false);
  let recsError = $state('');
  function loadRecs() {
    data
      .recommendations((r, cached) => {
        recs = r;
        recsCached = cached;
        recsError = '';
      })
      .catch((e) => (recsError = (e as Error).message));
  }
  let undo = $state<{ key: string; artistKey: string; label: string } | null>(null);
  async function dismiss(i: number, artist: boolean) {
    if (!recs) return;
    const r = recs.songs[i];
    const key = artist ? 'artist:' + r.artist_key : r.key;
    recs = { ...recs, songs: recs.songs.filter((x, j) => j !== i && !(artist && x.artist_key === r.artist_key)) };
    undo = { key, artistKey: r.artist_key, label: artist ? `Less from ${r.song.artist}` : `Hid ${r.song.title}` };
    try {
      await api.dismissRec(key, r.artist_key);
    } catch {}
  }
  async function undoDismiss() {
    if (!undo) return;
    const u = undo;
    undo = null;
    try {
      await api.dismissRec(u.key, u.artistKey, true);
      loadRecs();
    } catch {}
  }

  // ---- Friends ----
  let ov = $state<FriendsOverview | null>(null);
  let ovCached = $state(false);
  let ovError = $state('');
  let busy = $state(0);
  let q = $state('');
  let privacy = $state(false);
  function loadFriends() {
    data
      .friends((o, cached) => {
        ov = o;
        ovCached = cached;
        ovError = '';
      })
      .catch((e) => (ovError = (e as Error).message));
  }
  async function act(p: Person, what: 'request' | 'accept' | 'remove' | 'hide' | 'unhide') {
    busy = p.id;
    try {
      if (what === 'request' || what === 'accept') await api.befriend(p.id);
      else if (what === 'remove') await api.unfriend(p.id);
      else await api.hidePerson(p.id, what === 'hide');
      loadFriends();
      void refreshCounts();
      if (what === 'accept' || what === 'remove') {
        loadFeed();
        loadRecs();
      }
    } catch (e) {
      alert((e as Error).message);
    }
    busy = 0;
  }
  function unfriend(p: FriendEntry) {
    if (confirm(`Unfriend ${personName(p)}? You'll stop seeing each other's activity${p.shares_library ? ' and library' : ''}.`)) void act(p, 'remove');
  }
  let everyone = $derived.by(() => {
    const t = q.trim().toLowerCase();
    // Not the ones already listed above (suggestions, friends, requests).
    const listed = new Set([...(ov?.suggestions ?? []), ...(ov?.friends ?? []), ...(ov?.incoming ?? []), ...(ov?.outgoing ?? [])].map((p) => p.id));
    const list = (ov?.people ?? []).filter((p) => !listed.has(p.id));
    return t ? list.filter((p) => p.username.toLowerCase().includes(t) || p.display_name.toLowerCase().includes(t)) : list;
  });

  // Load each tab when first shown; again when a sync changes things.
  let loaded = new Set<Tab>();
  $effect(() => {
    const t = tab;
    untrack(() => {
      if (loaded.has(t)) return;
      loaded.add(t);
      if (t === 'feed') loadFeed();
      else if (t === 'foryou') loadRecs();
      else loadFriends();
    });
  });
  // Friend requests are on the Friends tab: know about them from the start.
  if (untrack(() => tab) !== 'friends') {
    loaded.add('friends');
    loadFriends();
  }
  const seen = data.net.revision;
  $effect(() => {
    if (data.net.revision !== seen)
      untrack(() => {
        if (loaded.has('feed')) loadFeed();
        if (loaded.has('foryou')) loadRecs();
        if (loaded.has('friends')) loadFriends();
      });
  });

  const TABS: { id: Tab; label: string; href: string }[] = [
    { id: 'feed', label: 'Feed', href: '/feed' },
    { id: 'foryou', label: 'For you', href: '/feed?tab=foryou' },
    { id: 'friends', label: 'Friends', href: '/friends' },
  ];
  let groups = $derived(cards ? byDay(cards, now) : []);
  let requests = $derived(ov?.incoming.length ?? social.requests);
</script>

{#snippet offlineNote(cached: boolean)}
  {#if cached && !online}
    <p class="offline"><Icon name="cloud-off" size={14} /> Offline · showing what was saved on this device. Friend actions need the server.</p>
  {/if}
{/snippet}

{#snippet person(p: FriendEntry, sub: string)}
  <a class="pmain" href={profilePath(p)}>
    <Avatar person={p} size={44} />
    <span class="ptext">
      <b>{personName(p)}</b>
      <span>@{p.username}{sub ? ' · ' + sub : ''}</span>
    </span>
  </a>
{/snippet}

<div class="page feed">
  <div class="top">
    <h1>Friends</h1>
    <button class="btn ghost" onclick={() => (privacy = true)} disabled={!online}><Icon name="lock" size={14} /> Privacy</button>
  </div>
  <div class="tabs" role="tablist" aria-label="Friends">
    {#each TABS as t (t.id)}
      <a href={t.href} role="tab" aria-selected={tab === t.id} class:on={tab === t.id}>
        {t.label}
        {#if t.id === 'friends' && requests}<span class="count">{badge(requests)}</span>{/if}
        {#if t.id === 'feed' && social.feed && tab !== 'feed'}<span class="dot" aria-label="New"></span>{/if}
      </a>
    {/each}
  </div>

  {#if tab === 'feed'}
    {@render offlineNote(feedCached)}
    {#if feedError && !cards}
      <p class="empty">Couldn't load the feed: {feedError}</p>
    {:else if !cards}
      <div class="skel" aria-hidden="true">{#each [0, 1, 2] as i (i)}<div class="sk"></div>{/each}</div>
    {:else if !cards.length}
      <div class="blank">
        <span class="bi"><Icon name="users" size={26} /></span>
        <h2>Nothing here yet</h2>
        <p>When friends and bandmates add songs, star favorites or plan gigs, it shows up here.</p>
        <a class="btn primary" href="/friends"><Icon name="user-plus" size={15} /> Find friends</a>
      </div>
    {:else}
      {#each groups as g (g.heading + g.cards[0].id)}
        <h2 class="day">{g.heading}</h2>
        <div class="cards">
          {#each g.cards as c (c.id)}
            <FeedCardView card={c} {me} {now} {online} onchange={changed} />
          {/each}
        </div>
      {/each}
      {#if next}
        <div class="moreb"><button class="btn" onclick={more} disabled={loadingMore || !online}>{loadingMore ? 'Loading…' : 'Show older'}</button></div>
      {:else}
        <p class="end muted">That's everything from the last six months.</p>
      {/if}
    {/if}
  {:else if tab === 'foryou'}
    {@render offlineNote(recsCached)}
    {#if recsError && !recs}
      <p class="empty">Couldn't load recommendations: {recsError}</p>
    {:else if !recs}
      <div class="skel" aria-hidden="true">{#each [0, 1, 2, 3] as i (i)}<div class="sk short"></div>{/each}</div>
    {:else if !recs.songs.length && !recs.artists.length}
      <div class="blank">
        <span class="bi"><Icon name="sparkle" size={26} /></span>
        <h2>No picks yet</h2>
        <p>Recommendations come from songs friends and bandmates share with you. Add friends who share their library, or join a band.</p>
        <a class="btn primary" href="/friends"><Icon name="user-plus" size={15} /> Find friends</a>
      </div>
    {:else}
      <p class="lede muted">From what friends and bandmates share, picked by what you play. Each says why.</p>
      {#if undo}
        <div class="undo" role="status"><span>{undo.label}</span><button class="btn ghost" onclick={undoDismiss}>Undo</button></div>
      {/if}
      <div class="recs">
        {#each recs.songs as r, i (r.key)}
          <RecCard rec={r} {now} {online} ondismiss={(artist) => dismiss(i, artist)} />
        {/each}
      </div>
      {#if recs.artists.length}
        <h2 class="day">Artists you might like</h2>
        <div class="artists">
          {#each recs.artists as a (a.key)}
            <a class="artist" href={a.id ? `/artists/${a.id}` : `/library?q=${encodeURIComponent(a.name)}`}>
              <ArtistAvatar name={a.name} src={a.image} size={72} />
              <b>{a.name}</b>
              <span class="muted">{a.because.length ? `Played alongside ${a.because.slice(0, 2).join(' and ')}` : `${a.song_count} ${a.song_count === 1 ? 'song' : 'songs'}`}</span>
            </a>
          {/each}
        </div>
      {/if}
    {/if}
  {:else}
    {@render offlineNote(ovCached)}
    {#if ovError && !ov}
      <p class="empty">Couldn't load friends: {ovError}</p>
    {:else if !ov}
      <div class="skel" aria-hidden="true">{#each [0, 1, 2] as i (i)}<div class="sk short"></div>{/each}</div>
    {:else}
      {#if ov.incoming.length}
        <section>
          <h2 class="day">Requests</h2>
          <div class="plist">
            {#each ov.incoming as p (p.id)}
              <div class="prow hi">
                {@render person(p, suggestionWhy(p.reason, p.bands) || 'wants to be friends')}
                <span class="pacts">
                  <button class="btn primary" onclick={() => act(p, 'accept')} disabled={!online || busy === p.id}>Accept</button>
                  <button class="btn ghost" onclick={() => act(p, 'remove')} disabled={!online || busy === p.id}>Decline</button>
                </span>
              </div>
            {/each}
          </div>
        </section>
      {/if}

      {#if ov.suggestions.length}
        <section>
          <h2 class="day">People you play with</h2>
          <div class="plist">
            {#each ov.suggestions as p (p.id)}
              <div class="prow">
                {@render person(p, suggestionWhy(p.reason, p.bands))}
                <span class="pacts">
                  {#if p.status === 'outgoing'}
                    <button class="btn" onclick={() => act(p, 'remove')} disabled={!online || busy === p.id}>Requested</button>
                  {:else}
                    <button class="btn on" onclick={() => act(p, 'request')} disabled={!online || busy === p.id}><Icon name="user-plus" size={14} /> Add</button>
                  {/if}
                  <button class="btn ghost icon" onclick={() => act(p, 'hide')} disabled={!online || busy === p.id} aria-label="Hide {personName(p)} from suggestions" title="Don't suggest"
                    ><Icon name="x" size={15} /></button
                  >
                </span>
              </div>
            {/each}
          </div>
        </section>
      {/if}

      <section>
        <h2 class="day">Your friends{ov.friends.length ? ` · ${ov.friends.length}` : ''}</h2>
        {#if ov.friends.length}
          <div class="plist">
            {#each ov.friends as p (p.id)}
              <div class="prow">
                {@render person(p, p.shares_library ? 'shares their library' : p.bands.length ? suggestionWhy('', p.bands) : '')}
                <span class="pacts">
                  <button class="btn ghost" onclick={() => unfriend(p)} disabled={!online || busy === p.id}>Unfriend</button>
                </span>
              </div>
            {/each}
          </div>
        {:else}
          <p class="muted small">No friends yet. Ask someone below, or send an invite link with "Become friends" on.</p>
        {/if}
      </section>

      {#if ov.outgoing.length}
        <section>
          <h2 class="day">Sent</h2>
          <div class="plist">
            {#each ov.outgoing as p (p.id)}
              <div class="prow">
                {@render person(p, 'waiting for them')}
                <span class="pacts"><button class="btn ghost" onclick={() => act(p, 'remove')} disabled={!online || busy === p.id}>Cancel</button></span>
              </div>
            {/each}
          </div>
        </section>
      {/if}

      {#if everyone.length || q}
        <section>
          <h2 class="day">Everyone on this server</h2>
          {#if ov.people.length > 6}
            <input class="input find" type="search" bind:value={q} placeholder="Find someone" aria-label="Find someone" />
          {/if}
          <div class="plist">
            {#each everyone.slice(0, q ? 50 : 12) as p (p.id)}
              <div class="prow">
                {@render person(p, '')}
                <span class="pacts">
                  <button class="btn on" onclick={() => act(p, 'request')} disabled={!online || busy === p.id}><Icon name="user-plus" size={14} /> Add</button>
                </span>
              </div>
            {/each}
          </div>
          {#if !q && everyone.length > 12}<p class="muted small">And {everyone.length - 12} more: search to find them.</p>{/if}
        </section>
      {/if}

      {#if ov.hidden.length}
        <details class="hidden">
          <summary>Not suggested ({ov.hidden.length})</summary>
          <div class="plist">
            {#each ov.hidden as p (p.id)}
              <div class="prow">
                <a class="pmain" href={profilePath(p)}><Avatar person={p} size={36} /><span class="ptext"><b>{personName(p)}</b><span>@{p.username}</span></span></a>
                <span class="pacts"><button class="btn ghost" onclick={() => act(p, 'unhide')} disabled={!online || busy === p.id}>Show again</button></span>
              </div>
            {/each}
          </div>
        </details>
      {/if}
    {/if}
  {/if}
</div>

{#if privacy}<PrivacySheet onclose={() => (privacy = false)} />{/if}

<style>
  .feed {
    max-width: 720px;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .top h1 {
    flex: 1;
    margin: 4px 0;
  }
  .tabs {
    display: flex;
    gap: 4px;
    margin: 12px 0 18px;
    padding: 4px;
    border-radius: 14px;
    background: var(--surface-2);
  }
  .tabs a {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 36px;
    border-radius: 10px;
    color: var(--muted);
    font: 600 14px var(--font-ui);
    text-decoration: none;
    transition: background 0.15s, color 0.15s;
  }
  .tabs a.on {
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.12);
  }
  .tabs a:focus-visible {
    outline: 2px solid var(--accent);
  }
  .count {
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    box-sizing: border-box;
    border-radius: 999px;
    background: var(--accent);
    color: var(--accent-ink);
    font-size: 11px;
    line-height: 18px;
    text-align: center;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent);
  }
  .offline {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 14px;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 13px;
  }
  .day {
    margin: 22px 0 10px;
    color: var(--muted);
    font: 650 12px var(--font-ui);
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .day:first-of-type,
  .offline + .day {
    margin-top: 4px;
  }
  .cards {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .moreb {
    display: flex;
    justify-content: center;
    margin-top: 20px;
  }
  .end {
    margin-top: 22px;
    text-align: center;
    font-size: 13px;
  }
  .muted {
    color: var(--muted);
  }
  .small {
    font-size: 13.5px;
  }
  .blank {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 40px 20px;
    border-radius: 22px;
    background: var(--surface);
  }
  .blank h2 {
    margin: 14px 0 6px;
    font-size: 19px;
  }
  .blank p {
    margin: 0 0 18px;
    max-width: 42ch;
    color: var(--muted);
    font-size: 14px;
    line-height: 1.45;
  }
  .bi {
    display: grid;
    place-items: center;
    width: 60px;
    height: 60px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .lede {
    margin: 0 0 8px;
    font-size: 14px;
  }
  .recs {
    display: flex;
    flex-direction: column;
    margin: 0 -10px;
  }
  .undo {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin: 6px 0 8px;
    padding: 6px 6px 6px 14px;
    border-radius: 12px;
    background: var(--surface-2);
    font-size: 13.5px;
  }
  .artists {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
    gap: 16px 12px;
  }
  .artist {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding: 14px 8px;
    border-radius: 18px;
    color: inherit;
    text-align: center;
    text-decoration: none;
    transition: background 0.15s;
  }
  .artist:hover {
    background: var(--surface);
  }
  .artist b {
    margin-top: 6px;
    font-size: 14px;
  }
  .artist span {
    font-size: 12px;
    line-height: 1.3;
  }
  section {
    margin-bottom: 8px;
  }
  .plist {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .prow {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    margin: 0 -10px;
    border-radius: 16px;
  }
  .prow.hi {
    background: var(--accent-soft);
  }
  .pmain {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    color: inherit;
    text-decoration: none;
  }
  .ptext {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .ptext b {
    font-size: 15px;
    font-weight: 620;
  }
  .ptext span {
    color: var(--muted);
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pacts {
    flex: none;
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .pacts .btn {
    border-radius: 999px;
  }
  .find {
    width: 100%;
    box-sizing: border-box;
    margin-bottom: 8px;
  }
  .hidden {
    margin-top: 18px;
    color: var(--muted);
    font-size: 14px;
  }
  .hidden summary {
    cursor: pointer;
    margin-bottom: 8px;
  }
  .skel {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .sk {
    height: 120px;
    border-radius: 18px;
    background: var(--surface);
    animation: sk 1.2s ease-in-out infinite alternate;
  }
  .sk.short {
    height: 64px;
  }
  @keyframes sk {
    to {
      opacity: 0.55;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .sk {
      animation: none;
    }
  }
  @media (max-width: 640px) {
    .recs {
      margin: 0;
    }
    .artists {
      display: flex;
      overflow-x: auto;
      margin: 0 -14px;
      padding: 0 14px;
      scrollbar-width: none;
    }
    .artist {
      flex: none;
      width: 118px;
    }
    .prow {
      margin: 0 -6px;
      padding: 8px 6px;
    }
  }
</style>
