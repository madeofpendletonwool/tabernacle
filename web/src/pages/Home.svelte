<script lang="ts">
  // The home screen: the first thing you see, built to get you playing in
  // one tap. Sections, in order of "what am I about to play": a live band
  // session to join, the songs you were just playing, upcoming gigs and
  // setlists, favorites, what's new in your bands, what's new in the
  // library, and a few songs you haven't played in a while. Each hides when
  // it's empty. On a desktop: songs on the left, setlists and bands on the right.
  import { untrack } from 'svelte';
  import { api, personName, type HomeBand, type HomeData, type HomeSetlist } from '../lib/api';
  import { auth } from '../lib/auth.svelte';
  import { canReachServer, home as loadHome, net } from '../lib/offline/data.svelte';
  import { router } from '../lib/router.svelte';
  import { openSearch } from '../lib/search.svelte';
  import { band, join, liveInvites, startSession } from '../lib/band/band.svelte';
  import { visibleInvites, type LiveInvite } from '../lib/band/logic';
  import { countdown, gigWhen, greeting, isEmptyHome, newsLine, parseGig, relTime, splitGigs } from '../lib/home';
  import SessionButton from '../components/write/session/SessionButton.svelte';
  import Icon from '../components/Icon.svelte';
  import SongCard from '../components/home/SongCard.svelte';
  import GroupAvatar from '../components/bands/GroupAvatar.svelte';
  import PeopleStack from '../components/bands/PeopleStack.svelte';
  import ViaBadge from '../components/bands/ViaBadge.svelte';
  import FeedCardView from '../components/social/FeedCardView.svelte';
  import RecCard from '../components/social/RecCard.svelte';
  import { social } from '../lib/social.svelte';
  import { badge } from '../lib/social';

  let data = $state<HomeData | null>(null);
  let fromCache = $state(false);
  let error = $state('');
  let now = $state(new Date());

  function load(network = true) {
    loadHome((h, cached) => {
      data = h;
      fromCache = cached;
      error = '';
      now = new Date();
    }).catch((e) => {
      if (!data || network) error = (e as Error).message;
    });
  }
  load();
  // A background sync changed the saved copy, or the server is back: refresh.
  const seen = net.revision;
  $effect(() => {
    if (net.revision !== seen) untrack(() => load());
  });
  // The clock moves on (countdowns, "2 h ago").
  $effect(() => {
    const t = setInterval(() => (now = new Date()), 60_000);
    return () => clearInterval(t);
  });

  // ---- Live now: polled like the banner it replaces here ----
  let live = $state<LiveInvite[] | null>(null);
  async function pollLive() {
    if (!canReachServer() || document.visibilityState !== 'visible') return;
    try {
      live = await liveInvites();
    } catch {}
  }
  $effect(() => {
    const t = setInterval(pollLive, 30_000);
    const vis = () => document.visibilityState === 'visible' && pollLive();
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', vis);
    };
  });
  let inSid = $derived(band.ctx?.kind === 'user' ? band.ctx.sid : null);
  let liveShown = $derived(canReachServer() ? visibleInvites(live ?? data?.live ?? [], new Set(), inSid) : []);
  function joinLive(l: LiveInvite) {
    join(l.session_id, l.setlist_id, auth.user!.id);
    router.go(`/setlists/${l.setlist_id}`);
  }

  // ---- Sections ----
  let name = $derived((auth.user?.display_name || auth.user?.username || '').trim().split(/\s+/)[0]);
  let gigs = $derived(splitGigs(data?.setlists ?? [], now));
  let upcoming = $derived(gigs.upcoming);
  let otherLists = $derived(gigs.undated);
  let empty = $derived(!!data && isEmptyHome(data) && !liveShown.length);
  let online = $derived(canReachServer());
  let friends = $derived(data?.friends);
  let forYou = $derived(data?.for_you ?? []);
  // The badge store is fresher than a saved home screen.
  let requests = $derived(social.loaded ? social.requests : (friends?.requests ?? 0));
  let unread = $derived(social.loaded ? social.feed : (friends?.unread ?? 0));

  const sub = $derived.by(() => {
    if (net.sessionExpired) return 'Signed out · showing what’s saved on this device';
    if (!net.online) return fromCache ? 'Offline · showing what’s saved on this device' : 'Offline';
    const d = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    const next = upcoming[0];
    if (next?.gig_date) return `${d} · next gig ${countdown(next.gig_date, now).toLowerCase()}`;
    return d;
  });

  // Band mode straight from a setlist card.
  let starting = $state(0);
  async function bandMode(l: HomeSetlist) {
    starting = l.id;
    try {
      await startSession(l.id, auth.user!.id);
      band.panel = true;
      router.go(`/setlists/${l.id}`);
    } catch (e) {
      alert("Couldn't start a band session: " + (e as Error).message);
    }
    starting = 0;
  }

  // Opening a band marks its news seen (the band page does too).
  function openBand(b: HomeBand) {
    if (b.new_songs || b.new_setlists) {
      b.new_songs = 0;
      b.new_setlists = 0;
      b.latest = [];
      if (online) api.bandSeen(b.id).catch(() => {});
    }
  }

  const play = (l: HomeSetlist, stage = false) => `/song/${l.first_song_id}?setlist=${l.id}&i=0${stage ? '&stage=1' : ''}`;
  const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`;
  const gigDay = (g: string) => parseGig(g);
</script>

{#snippet head(title: string, href?: string, more?: string)}
  <div class="shead">
    <h2>{title}</h2>
    {#if href}<a class="more" {href}>{more ?? 'See all'}<Icon name="chevron-right" size={14} /></a>{/if}
  </div>
{/snippet}

{#snippet setlistCard(l: HomeSetlist, gig: boolean)}
  {@const d = l.gig_date ? gigDay(l.gig_date) : null}
  <div class="setlist" class:gig>
    <a class="sl-main" href="/setlists/{l.id}">
      {#if gig && d}
        <span class="cal" aria-hidden="true">
          <span class="mon">{d.toLocaleDateString(undefined, { month: 'short' })}</span>
          <span class="dd">{d.getDate()}</span>
        </span>
      {:else}
        <span class="cal list" aria-hidden="true"><Icon name="list" size={18} /></span>
      {/if}
      <span class="sl-text">
        <span class="sl-name">{l.name}</span>
        <span class="sl-meta">
          {#if gig && l.gig_date}
            <span class="when">{countdown(l.gig_date, now)}</span>
            <span>{gigWhen(l.gig_date)}</span>
          {/if}
          {#if l.venue}<span class="venue">{l.venue}</span>{/if}
          <span>{plural(l.song_count, 'song')}</span>
          {#if l.access !== 'owner' && !l.via_groups?.length}<span>from {personName(l.owner)}</span>{/if}
        </span>
        {#if l.via_groups?.length}<ViaBadge groups={l.via_groups} />{/if}
      </span>
    </a>
    {#if l.first_song_id}
      <span class="sl-actions">
        <a class="act primary" href={play(l)} aria-label="Play {l.name}" title="Play"><Icon name="play" size={15} /></a>
        <a class="act" href={play(l, true)} aria-label="Stage mode" title="Stage: full screen, one song after another"><Icon name="maximize" size={15} /></a>
        {#if online}
          <button class="act" onclick={() => bandMode(l)} disabled={starting === l.id} aria-label="Band mode" title="Band mode: your device leads everyone else's"
            ><Icon name="radio" size={15} /></button
          >
        {/if}
      </span>
    {/if}
  </div>
{/snippet}

<div class="page home">
  <header class="hello">
    <div>
      <h1>{greeting(now)}{name ? `, ${name}` : ''}</h1>
      <p class="sub" class:off={!net.online || net.sessionExpired}>
        {#if !net.online || net.sessionExpired}<Icon name="cloud-off" size={13} />{/if}{sub}
      </p>
    </div>
  </header>

  <nav class="tools" aria-label="Quick actions">
    <button class="tool" onclick={() => openSearch()}><span class="ti"><Icon name="search" size={18} /></span>Search</button>
    <SessionButton tool />
    <a class="tool" href="/write/noodle" title="Listens while you play, and keeps the good bits"><span class="ti"><Icon name="mic" size={18} /></span>Noodle</a>
    <a class="tool" href="/tuner"><span class="ti"><Icon name="fork" size={18} /></span>Tuner</a>
    <a class="tool" href="/metronome"><span class="ti"><Icon name="metronome" size={18} /></span>Metronome</a>
    <a class="tool" href="/import"><span class="ti"><Icon name="download" size={18} /></span>Import</a>
    <a class="tool" href="/new"><span class="ti"><Icon name="plus" size={18} /></span>New song</a>
  </nav>

  {#if error && !data}
    <p class="empty">Couldn't load your home screen: {error}</p>
  {:else if !data}
    <!-- Skeleton: the same shapes as what's coming, so nothing jumps. -->
    <div class="skel" aria-hidden="true">
      <div class="sk sk-h"></div>
      <div class="sk-row">
        {#each [0, 1, 2, 3] as i (i)}<div class="sk-tile"><div class="sk sk-art"></div><div class="sk sk-l"></div><div class="sk sk-s"></div></div>{/each}
      </div>
      <div class="sk sk-h"></div>
      {#each [0, 1] as i (i)}<div class="sk sk-card"></div>{/each}
    </div>
  {:else if empty}
    <section class="welcome">
      <img src="/logo-128.png" alt="" width="56" height="56" />
      <h2>Welcome to Tabernacle</h2>
      <p class="muted">Bring in the songs you play, and they'll be waiting here, ready to pick up where you left off.</p>
      <div class="welcome-actions">
        <a class="wa" href="/import"><Icon name="download" size={20} /><b>Import from Ultimate Guitar</b><span>One click from any tab page</span></a>
        <a class="wa" href="/new"><Icon name="pencil" size={20} /><b>Write a song</b><span>Chords over lyrics, or a tab</span></a>
        <a class="wa" href="/bands"><Icon name="users" size={20} /><b>Join or start a band</b><span>Share songs and setlists</span></a>
      </div>
    </section>
  {:else}
    {#if liveShown.length}
      <section class="live-wrap" aria-label="Live now">
        {#each liveShown.slice(0, 3) as l (l.session_id)}
          <div class="live">
            <div class="live-top">
              <span class="pulse" aria-hidden="true"></span>
              <span class="live-label">Live now</span>
              <span class="live-band"><GroupAvatar group={l.group} size={22} />{l.group.name}</span>
            </div>
            <div class="live-name">{l.setlist_name}</div>
            <div class="live-who">{l.leader_name} is leading{l.connected > 1 ? ` · ${l.connected} playing` : ''}</div>
            <button class="join" onclick={() => joinLive(l)}><Icon name="radio" size={17} /> Join the session</button>
          </div>
        {/each}
      </section>
    {/if}

    <div class="cols">
      <div class="col main">
        {#if data.continue.length}
          <section class="s-continue">
            {@render head('Continue', '/library', 'Library')}
            <div class="shelf big">
              {#each data.continue as s (s.id)}
                <SongCard song={s} href="/song/{s.id}" big meta={s.last_opened_at ? `Played ${relTime(s.last_opened_at, now)}` : ''} />
              {/each}
            </div>
          </section>
        {/if}

        {#if data.favorites.length}
          <section class="s-favs">
            {@render head('Favorites', data.counts.favorites > data.favorites.length ? '/library?filter=fav' : undefined)}
            <div class="shelf">
              {#each data.favorites as s (s.id)}
                <SongCard song={s} href="/song/{s.id}?pick=1" />
              {/each}
            </div>
          </section>
        {/if}

        {#if forYou.length}
          <section class="s-foryou">
            {@render head('For you', '/feed?tab=foryou')}
            <div class="shelf">
              {#each forYou as r (r.key)}
                <RecCard rec={r} {now} variant="tile" />
              {/each}
            </div>
          </section>
        {/if}

        {#if data.recent.length}
          <section class="s-recent">
            {@render head('Recently added', '/library')}
            <div class="rows">
              {#each data.recent as s (s.id)}
                <SongCard song={s} href="/song/{s.id}?pick=1" variant="row" meta={relTime(s.added_at || s.created_at, now)} />
              {/each}
            </div>
          </section>
        {/if}

        {#each data.imports ?? [] as im (im.id)}
          <section class="s-recent s-import">
            {@render head(`Imported ${im.count.toLocaleString('en')} scores`, '/library?filter=Guitar%20Pro', 'Open')}
            <p class="imp-sub muted">
              {im.source === 'cli' ? 'From the server' : im.source === 'library' ? 'From a library export' : 'Uploaded'} · {relTime(im.at, now)}
            </p>
            <div class="rows">
              {#each im.songs as s (s.id)}
                <SongCard song={s} href="/song/{s.id}" variant="row" />
              {/each}
            </div>
          </section>
        {/each}

        {#if data.rediscover.length}
          <section class="s-rediscover">
            {@render head('Haven’t played in a while')}
            <div class="rows">
              {#each data.rediscover as s (s.id)}
                <SongCard
                  song={s}
                  href="/song/{s.id}?pick=1"
                  variant="row"
                  meta={s.last_opened_at ? `Last played ${relTime(s.last_opened_at, now)}` : s.favorite ? 'A favorite, never played' : `Added ${relTime(s.created_at, now)}`}
                />
              {/each}
            </div>
          </section>
        {/if}
      </div>

      <div class="col side">
        {#if data.album}
          {@const album = data.album}
          <section class="s-album">
            {@render head('Your album', '/write', 'Write')}
            {#await import('../components/write/album/AlbumCard.svelte') then m}<m.default {album} {now} />{:catch}<a href="/write/albums/{album.id}">{album.title}</a>{/await}
          </section>
        {/if}
        {#if upcoming.length || otherLists.length}
          <section class="s-setlists">
            {@render head(upcoming.length ? 'Upcoming' : 'Setlists', '/setlists')}
            <div class="cards">
              {#each upcoming as l (l.id)}{@render setlistCard(l, true)}{/each}
              {#if upcoming.length && otherLists.length}<div class="minor">Setlists</div>{/if}
              {#each otherLists.slice(0, upcoming.length ? 3 : 5) as l (l.id)}{@render setlistCard(l, false)}{/each}
            </div>
          </section>
        {/if}

        {#if data.bands.length}
          <section class="s-bands">
            {@render head('Your bands', '/bands')}
            <div class="cards">
              {#each data.bands as b (b.id)}
                <a class="bandc" class:news={b.new_songs || b.new_setlists} href="/bands/{b.id}" onclick={() => openBand(b)}>
                  <span class="bc-top">
                    <GroupAvatar group={b} size={40} />
                    <span class="bc-name">
                      <b>{b.name}</b>
                      <span class="muted">{plural(b.member_count, 'member')}</span>
                    </span>
                    {#if b.members.length}<PeopleStack people={b.members} max={3} size={24} />{/if}
                  </span>
                  {#if b.new_songs || b.new_setlists}
                    <span class="bc-news"><span class="dot" aria-hidden="true"></span>{newsLine(b)}</span>
                    <span class="bc-latest">
                      {#each b.latest as it (it.kind + it.id)}
                        <span class="li"
                          ><Icon name={it.kind === 'setlist' ? 'list' : 'music'} size={12} /><span class="lt"
                            ><b>{it.title}</b>{it.artist ? ` · ${it.artist}` : ''}</span
                          ><span class="lw">{personName(it.by)} · {relTime(it.at, now)}</span></span
                        >
                      {/each}
                    </span>
                  {:else}
                    <span class="bc-quiet">Nothing new since you last looked</span>
                  {/if}
                </a>
              {/each}
            </div>
          </section>
        {/if}

        {#if friends && (friends.cards.length || requests || friends.friends === 0)}
          <section class="s-friends">
            <div class="shead">
              <h2>Friends{#if unread}<span class="udot" aria-label="New"></span>{/if}</h2>
              <a class="more" href="/feed">Feed<Icon name="chevron-right" size={14} /></a>
            </div>
            {#if requests}
              <a class="req" href="/friends"
                ><span class="rq-n">{badge(requests)}</span>{requests === 1 ? 'friend request' : 'friend requests'}<Icon name="chevron-right" size={15} /></a
              >
            {/if}
            {#if friends.cards.length}
              <div class="cards">
                {#each friends.cards as c (c.id)}
                  <FeedCardView card={c} me={auth.user!.id} {now} {online} compact />
                {/each}
              </div>
            {:else if friends.friends === 0}
              <a class="invite-f" href="/friends">
                <span class="ti"><Icon name="user-plus" size={18} /></span>
                <span><b>Add friends</b><span class="muted">See what they're playing, and share songs.</span></span>
              </a>
            {:else}
              <p class="muted quiet">Nothing new from friends.</p>
            {/if}
          </section>
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  .imp-sub {
    margin: -6px 0 8px;
    font-size: 13px;
  }
  .home {
    padding-bottom: 40px;
  }
  .hello h1 {
    font-size: 28px;
    letter-spacing: -0.02em;
    margin: 4px 0 2px;
  }
  .sub {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    color: var(--muted);
    font-size: 14px;
  }
  .sub.off {
    color: var(--accent);
  }

  /* ---- Quick tools ---- */
  .tools {
    display: flex;
    gap: 8px;
    margin: 18px -2px 22px;
    padding: 2px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tools::-webkit-scrollbar {
    display: none;
  }
  .tool {
    all: unset;
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 40px;
    padding: 0 14px 0 6px;
    border-radius: 999px;
    background: var(--surface-2);
    font: 550 13.5px var(--font-ui);
    cursor: pointer;
    transition: background 0.15s;
    -webkit-tap-highlight-color: transparent;
  }
  .tool:hover {
    background: var(--hover);
  }
  .tool:focus-visible {
    outline: 2px solid var(--accent);
  }
  .ti {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }

  /* ---- Layout ---- */
  section {
    margin-bottom: 30px;
    /* Flex/grid children: the sideways shelves mustn't widen the page. */
    min-width: 0;
  }
  .cols {
    display: grid;
    grid-template-columns: minmax(0, 1.65fr) minmax(0, 1fr);
    gap: 0 36px;
    align-items: start;
  }
  .shead {
    display: flex;
    align-items: baseline;
    gap: 12px;
    margin-bottom: 12px;
  }
  .shead h2 {
    flex: 1;
    margin: 0;
    font-size: 18px;
    letter-spacing: -0.015em;
  }
  .more {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    color: var(--muted);
    font-size: 13px;
    font-weight: 550;
    text-decoration: none;
  }
  .more:hover {
    color: var(--accent);
  }
  .minor {
    margin: 6px 0 -2px;
    color: var(--muted);
    font: 650 11.5px var(--font-ui);
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  /* Song shelves: a grid on a desktop, a sideways scroller on a phone. */
  .shelf {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(124px, 1fr));
    gap: 18px 14px;
  }
  .shelf.big {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .shelf.big :global(.art) {
    aspect-ratio: 4 / 3;
  }
  .rows {
    display: flex;
    flex-direction: column;
  }
  .cards {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .udot {
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-left: 8px;
    vertical-align: 3px;
    border-radius: 50%;
    background: var(--accent);
  }
  .req {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 10px;
    padding: 10px 12px;
    border-radius: 14px;
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
    font-size: 14px;
    text-decoration: none;
  }
  .req :global(svg) {
    margin-left: auto;
  }
  .rq-n {
    min-width: 22px;
    height: 22px;
    padding: 0 6px;
    box-sizing: border-box;
    border-radius: 999px;
    background: var(--accent);
    color: var(--accent-ink);
    font-size: 12px;
    line-height: 22px;
    text-align: center;
  }
  .invite-f {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 14px;
    border-radius: 16px;
    background: var(--surface);
    color: inherit;
    text-decoration: none;
  }
  .invite-f > span:last-child {
    display: flex;
    flex-direction: column;
    font-size: 14px;
  }
  .invite-f .muted {
    font-size: 13px;
  }
  .quiet {
    margin: 0;
    font-size: 13.5px;
  }

  /* ---- Live now ---- */
  .live-wrap {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
    gap: 12px;
  }
  .live {
    position: relative;
    overflow: hidden;
    padding: 18px 18px 16px;
    border-radius: 22px;
    background:
      radial-gradient(120% 120% at 100% 0%, color-mix(in srgb, var(--accent) 38%, transparent), transparent 60%),
      linear-gradient(140deg, color-mix(in srgb, var(--accent) 22%, var(--surface)), var(--surface));
    box-shadow: 0 10px 30px color-mix(in srgb, var(--accent) 16%, transparent);
  }
  .live-top {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
  }
  .live-label {
    color: var(--accent);
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    font-size: 12px;
  }
  .live-band {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
    font-weight: 550;
  }
  .pulse {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--accent);
    animation: pulse 1.6s ease-out infinite;
  }
  @keyframes pulse {
    0% {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 60%, transparent);
    }
    100% {
      box-shadow: 0 0 0 10px transparent;
    }
  }
  .live-name {
    margin-top: 12px;
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.02em;
    line-height: 1.2;
  }
  .live-who {
    color: var(--muted);
    font-size: 14px;
    margin-top: 2px;
  }
  .join {
    all: unset;
    box-sizing: border-box;
    margin-top: 16px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: 100%;
    height: 50px;
    border-radius: 14px;
    background: var(--accent);
    color: var(--accent-ink);
    font: 700 16px var(--font-ui);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .join:hover {
    filter: brightness(1.06);
  }
  .join:focus-visible {
    outline: 2px solid var(--text);
    outline-offset: 2px;
  }

  /* ---- Setlists ---- */
  .setlist {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 6px 6px 8px;
    border-radius: 16px;
    background: var(--surface);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.08);
  }
  .setlist.gig {
    background: linear-gradient(120deg, color-mix(in srgb, var(--accent) 9%, var(--surface)), var(--surface) 70%);
  }
  .sl-main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 4px 0;
    text-decoration: none;
    -webkit-tap-highlight-color: transparent;
  }
  .cal {
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 52px;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent);
    line-height: 1;
  }
  .cal.list {
    background: var(--surface-2);
    color: var(--muted);
    height: 48px;
  }
  .mon {
    font: 700 10.5px var(--font-ui);
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .dd {
    font: 700 21px var(--font-ui);
    letter-spacing: -0.02em;
    margin-top: 3px;
  }
  .sl-text {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .sl-name {
    font-weight: 650;
    font-size: 15px;
    line-height: 1.3;
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .sl-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0 8px;
    color: var(--muted);
    font-size: 12.5px;
  }
  .when {
    color: var(--accent);
    font-weight: 650;
  }
  .venue {
    color: var(--text);
  }
  .sl-actions {
    display: flex;
    gap: 4px;
    flex: none;
  }
  .act {
    all: unset;
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 12px;
    color: var(--muted);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .act:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  .act.primary {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .act:focus-visible {
    outline: 2px solid var(--accent);
  }
  .act:disabled {
    opacity: 0.4;
  }

  /* ---- Bands ---- */
  .bandc {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    border-radius: 18px;
    background: var(--surface);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.08);
    text-decoration: none;
    -webkit-tap-highlight-color: transparent;
    transition: background 0.15s;
  }
  .bandc:hover {
    background: color-mix(in srgb, var(--surface) 80%, var(--surface-2));
  }
  .bc-top {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .bc-name {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.25;
  }
  .bc-name b {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bc-name .muted {
    font-size: 12.5px;
  }
  .bc-news {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--accent);
    font-weight: 650;
    font-size: 13.5px;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
  }
  .bc-latest {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: -2px;
  }
  .li {
    display: grid;
    grid-template-columns: 14px minmax(0, 1fr);
    column-gap: 8px;
    align-items: center;
    color: var(--muted);
    font-size: 13px;
    line-height: 1.3;
  }
  .lt {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text);
  }
  .lt b {
    font-weight: 600;
  }
  .lw {
    grid-column: 2;
    font-size: 12px;
  }
  .bc-quiet {
    color: var(--muted);
    font-size: 13px;
  }

  /* ---- Welcome ---- */
  .welcome {
    padding: 34px 24px 26px;
    border-radius: 24px;
    text-align: center;
    background:
      radial-gradient(90% 80% at 50% 0%, color-mix(in srgb, var(--accent) 16%, transparent), transparent 70%),
      var(--surface);
  }
  .welcome img {
    border-radius: 50%;
  }
  .welcome h2 {
    margin: 12px 0 6px;
    font-size: 22px;
    letter-spacing: -0.02em;
  }
  .welcome p {
    max-width: 420px;
    margin: 0 auto;
  }
  .welcome-actions {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    margin-top: 22px;
    text-align: left;
  }
  .wa {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 16px;
    border-radius: 16px;
    background: var(--surface-2);
    text-decoration: none;
    color: var(--accent);
  }
  .wa:hover {
    background: var(--hover);
  }
  .wa b {
    margin-top: 6px;
    color: var(--text);
    font-size: 14.5px;
  }
  .wa span {
    color: var(--muted);
    font-size: 13px;
  }

  /* ---- Skeleton ---- */
  .sk {
    border-radius: 12px;
    background: linear-gradient(90deg, var(--surface-2), color-mix(in srgb, var(--surface-2) 55%, var(--surface)), var(--surface-2));
    background-size: 200% 100%;
    animation: shimmer 1.4s ease-in-out infinite;
  }
  @keyframes shimmer {
    from {
      background-position: 100% 0;
    }
    to {
      background-position: -100% 0;
    }
  }
  .sk-h {
    width: 130px;
    height: 20px;
    margin-bottom: 14px;
  }
  .sk-row {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 14px;
    margin-bottom: 30px;
  }
  .sk-art {
    aspect-ratio: 1;
    border-radius: 16px;
  }
  .sk-l {
    height: 14px;
    margin-top: 10px;
    width: 80%;
  }
  .sk-s {
    height: 12px;
    margin-top: 6px;
    width: 55%;
  }
  .sk-card {
    height: 64px;
    margin-bottom: 10px;
    border-radius: 16px;
  }
  @media (prefers-reduced-motion: reduce) {
    .sk,
    .pulse {
      animation: none;
    }
  }

  /* ---- Tablets ---- */
  @media (max-width: 820px) {
    /* One column: setlists right after Continue, bands after favorites. */
    .col {
      display: contents;
    }
    .s-continue {
      order: 1;
    }
    .s-album {
      order: 2;
    }
    .s-setlists {
      order: 2;
    }
    .s-favs {
      order: 3;
    }
    .s-bands {
      order: 4;
    }
    .s-foryou {
      order: 5;
    }
    .s-friends {
      order: 6;
    }
    .s-recent {
      order: 7;
    }
    .s-rediscover {
      order: 8;
    }
    .cols {
      display: flex;
      flex-direction: column;
      align-items: stretch;
    }
  }

  /* ---- Phones ---- */
  @media (max-width: 640px) {
    .hello h1 {
      font-size: 25px;
    }
    .tools {
      margin: 14px -14px 22px;
      padding: 2px 14px;
    }
    .shelf,
    .shelf.big {
      display: flex;
      gap: 12px;
      margin: 0 -14px;
      padding: 0 14px 6px;
      overflow-x: auto;
      scroll-snap-type: x mandatory;
      scroll-padding: 0 14px;
      scrollbar-width: none;
      -webkit-overflow-scrolling: touch;
    }
    .shelf::-webkit-scrollbar {
      display: none;
    }
    .shelf > :global(a) {
      flex: none;
      width: 128px;
      scroll-snap-align: start;
    }
    .shelf.big > :global(a) {
      width: 156px;
    }
    .shelf.big :global(.art) {
      aspect-ratio: 1;
    }
    .sk-row {
      grid-template-columns: repeat(3, 156px);
      overflow: hidden;
    }
    .welcome {
      padding: 26px 18px 18px;
    }
    .welcome-actions {
      grid-template-columns: minmax(0, 1fr);
    }
    .wa {
      display: grid;
      grid-template-columns: 24px minmax(0, 1fr);
      column-gap: 12px;
      align-items: center;
      padding: 14px;
    }
    .wa b {
      margin: 0;
    }
    .wa span {
      grid-column: 2;
    }
    .live-name {
      font-size: 20px;
    }
  }
</style>
