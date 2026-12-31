<script lang="ts">
  import { untrack } from 'svelte';
  import { router, interceptLinks } from './lib/router.svelte';
  import { prefs, savePrefs } from './lib/settings.svelte';
  import Library from './pages/Library.svelte';
  import Home from './pages/Home.svelte';
  import SongView from './pages/SongView.svelte';
  import SongEditor from './pages/SongEditor.svelte';
  import Import from './pages/Import.svelte';
  import Setlists from './pages/Setlists.svelte';
  import SetlistView from './pages/SetlistView.svelte';
  import Icon from './components/Icon.svelte';
  import AccountMenu from './components/AccountMenu.svelte';
  import AuthScreen from './pages/AuthScreen.svelte';
  import Admin from './pages/Admin.svelte';
  import InvitePage from './pages/InvitePage.svelte';
  import AdminInvites from './components/admin/AdminInvites.svelte';
  import { adminTabFrom, inviteTokenFrom } from './lib/admin';
  import { auth, loadAuth } from './lib/auth.svelte';
  import { api } from './lib/api';
  import { migrateLocalCapos } from './lib/settings.svelte';
  import PublicView from './pages/PublicView.svelte';
  import SetlistPrint from './pages/SetlistPrint.svelte';
  import { loadSetlistForExport } from './lib/setlistexport';
  import SyncStatus from './components/SyncStatus.svelte';
  import UpdatePrompt from './components/UpdatePrompt.svelte';
  import { canReachServer, install as installOffline, start as startOffline } from './lib/offline/data.svelte';
  import BandLayer from './components/band/BandLayer.svelte';
  import JoinPage from './pages/JoinPage.svelte';
  import { resume as resumeBand } from './lib/band/band.svelte';
  import Artists from './pages/Artists.svelte';
  import ArtistView from './pages/ArtistView.svelte';
  import ImportBatch from './pages/ImportBatch.svelte';
  import { isBatchPath } from './lib/importbatch.svelte';
  import { net } from './lib/offline/data.svelte';
  import Bands from './pages/Bands.svelte';
  import BandView from './pages/BandView.svelte';
  import BandJoin from './pages/BandJoin.svelte';
  import LiveNow from './components/bands/LiveNow.svelte';
  import ToolLayer from './components/tools/ToolLayer.svelte';
  import HeaderTools from './components/tools/HeaderTools.svelte';
  import TunerPage from './pages/TunerPage.svelte';
  import MetronomePage from './pages/MetronomePage.svelte';
  import TabBar from './components/TabBar.svelte';
  import NavMenu from './components/NavMenu.svelte';
  import { metro } from './lib/metronome/metronome.svelte';
  import { canGoBack, chrome } from './lib/chrome.svelte';
  import SearchPalette from './components/search/SearchPalette.svelte';
  import { closeSearch, openSearch, palette } from './lib/search.svelte';
  import Feed from './pages/Feed.svelte';
  import Profile from './pages/Profile.svelte';
  // Write is loaded on first visit: most sessions never open it.
  const loadWrite = () => import('./pages/Write.svelte');
  const loadDraftEditor = () => import('./pages/DraftEditor.svelte');
  const loadAlbum = () => import('./pages/Album.svelte');
  const loadNoodle = () => import('./pages/Noodle.svelte');
  import { installDrafts } from './lib/write/drafts.svelte';
  import { session, watchSession } from './lib/write/session/session.svelte';
  import SessionChip from './components/write/session/SessionChip.svelte';
  const loadSession = () => import('./components/write/session/SessionSheet.svelte');
  import { social, watchCounts } from './lib/social.svelte';
  import { badge } from './lib/social';

  installOffline();
  installDrafts();

  let bootError = $state('');
  loadAuth().catch((e) => (bootError = e.message));

  // An SSO failure while already signed in (e.g. linking) comes back as ?auth_error.
  let authError = $state(new URLSearchParams(location.search).get('auth_error') ?? '');
  function dismissAuthError() {
    authError = '';
    const url = new URL(location.href);
    url.searchParams.delete('auth_error');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }

  $effect(() => {
    document.documentElement.dataset.theme = prefs.theme;
    // The browser/OS chrome around an installed app follows the app's theme.
    for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.setAttribute('content', prefs.theme === 'light' ? '#f7f6f3' : '#121417');
  });

  // The window an artist import from UG runs in: no app chrome, and no
  // offline sync (the main window does that).
  const batchWindow = isBatchPath(location.pathname);

  $effect(() => {
    if (batchWindow && auth.user && auth.verified) untrack(() => (net.sessionExpired = false));
  });

  // Open this person's saved copy and bring it up to date.
  $effect(() => {
    const user = auth.user;
    const verified = auth.verified;
    if (user && !batchWindow) untrack(() => startOffline(user, verified));
  });

  // Public share links (/s/<token>) work without signing in.
  let publicToken = $derived(router.path.match(/^\/s\/([A-Za-z0-9_-]+)\/?$/)?.[1] ?? null);
  // Band join links (/join/<code>) too: guests join without an account.
  let joinCode = $derived(router.path.match(/^\/join\/([^/]+)\/?$/)?.[1] ?? null);
  // Account invite links (/invite/<token>): sign up without open sign-up.
  let inviteToken = $derived(inviteTokenFrom(router.path));
  // The admin dashboard; the old /users and /backups pages are its tabs now.
  let adminTab = $derived(adminTabFrom(router.path));
  $effect(() => {
    const p = router.path.replace(/\/+$/, '');
    if (p === '/users' || p === '/backups') untrack(() => router.go('/admin' + p, true));
  });

  // Friend requests and new feed items: the badges.
  $effect(() => {
    const u = auth.user;
    if (u && !batchWindow) return untrack(() => watchCounts());
  });

  // A writing session goes on through a reload, and ends by itself if it's long over.
  $effect(() => {
    if (auth.user && !batchWindow) return watchSession();
  });

  // A reload rejoins the band session this tab was in.
  $effect(() => {
    const u = auth.user;
    if (u) untrack(() => resumeBand({ userId: u.id }));
  });

  // Capo positions used to be saved in this browser; move them to the account.
  let capoMigrated = false;
  $effect(() => {
    if (auth.user && auth.verified && canReachServer() && !capoMigrated) {
      capoMigrated = true;
      migrateLocalCapos((songId, capo) => api.patchSong(songId, { my_capo: capo }));
    }
  });

  function toggleTheme() {
    prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark';
    savePrefs();
  }

  let route = $derived.by(() => {
    const p = router.path;
    let m: RegExpMatchArray | null;
    // Songs written offline have negative ids until they sync.
    if ((m = p.match(/^\/song\/(-?\d+)\/?$/))) return { name: 'song', id: Number(m[1]) };
    if ((m = p.match(/^\/song\/(-?\d+)\/edit\/?$/))) return { name: 'edit', id: Number(m[1]) };
    if (p === '/new' || p === '/new/') return { name: 'edit', id: 0 };
    if ((m = p.match(/^\/setlists\/(\d+)\/?$/))) return { name: 'setlist', id: Number(m[1]) };
    if ((m = p.match(/^\/setlists\/(\d+)\/print\/?$/))) return { name: 'setlistprint', id: Number(m[1]) };
    if (p === '/setlists' || p === '/setlists/') return { name: 'setlists', id: 0 };
    if (p === '/import' || p === '/import/') return { name: 'import', id: 0 };
    if ((m = p.match(/^\/artists\/(\d+)\/?$/))) return { name: 'artist', id: Number(m[1]) };
    if (p === '/artists' || p === '/artists/') return { name: 'artists', id: 0 };
    if ((m = p.match(/^\/bands\/(\d+)\/?$/))) return { name: 'band', id: Number(m[1]) };
    if ((m = p.match(/^\/bands\/join\/([A-Za-z0-9_-]+)\/?$/))) return { name: 'bandjoin', id: 0, token: m[1] };
    if (p === '/bands' || p === '/bands/') return { name: 'bands', id: 0 };
    if (adminTab) return { name: 'admin', id: 0 };
    if (inviteToken) return { name: 'invite', id: 0 };
    if (p === '/invites' || p === '/invites/') return { name: 'invites', id: 0 };
    if (p === '/tuner' || p === '/tuner/') return { name: 'tuner', id: 0 };
    if (p === '/metronome' || p === '/metronome/') return { name: 'metronome', id: 0 };
    if (p.startsWith('/join/')) return { name: 'join', id: 0 };
    if (p === '/library' || p === '/library/') return { name: 'library', id: 0 };
    if (p === '/write' || p === '/write/') return { name: 'write', id: 0 };
    if (p === '/write/noodle' || p === '/write/noodle/') return { name: 'noodle', id: 0 };
    if ((m = p.match(/^\/write\/(\d+)\/?$/))) return { name: 'draft', id: Number(m[1]) };
    if ((m = p.match(/^\/write\/albums\/(\d+)\/?$/))) return { name: 'album', id: Number(m[1]) };
    if (p === '/feed' || p === '/feed/' || p === '/friends' || p === '/friends/') return { name: 'feed', id: 0 };
    if ((m = p.match(/^\/u\/([^/]+)\/?$/))) return { name: 'profile', id: 0, token: decodeURIComponent(m[1]) };
    // The home screen; also anything unknown.
    return { name: 'home', id: 0 };
  });

  // The header has the five sections used most, and More for the rest: a new
  // section goes in MORE unless it earns a place up here.
  const nav = [
    { href: '/', label: 'Home', icon: 'home', match: ['home'] },
    { href: '/library', label: 'Library', icon: 'library', match: ['library', 'edit'] },
    { href: '/write', label: 'Write', icon: 'notebook', match: ['write', 'draft', 'album', 'noodle'] },
    { href: '/setlists', label: 'Setlists', icon: 'list', match: ['setlists', 'setlist', 'setlistprint', 'join'] },
    { href: '/bands', label: 'Bands', icon: 'users', match: ['bands', 'band', 'bandjoin'] },
  ];
  // Friends: requests waiting (a number), or something new in the feed (a dot).
  let friendBadge = $derived(social.requests ? badge(social.requests) : social.feed ? '•' : '');

  // ---- Phones ----
  // The sections are a tab bar at the bottom (thumbs), except on the song
  // reader and the editor, which are full-screen views with a back button.
  // Five tabs: Home, Library, Setlists, Bands, and More (Write, Friends,
  // Artists, Import, Tuner, Metronome) in a sheet; More carries the Friends
  // badge. Writing is mostly a laptop thing, so Write lives in More on a
  // phone; a draft opens full-screen there (its own jam bar at the bottom).
  const FULLSCREEN = ['song', 'edit', 'setlistprint', 'draft', 'noodle'];
  const TABS = ['/', '/library', '/setlists', '/bands'];
  const MORE = [
    { href: '/feed', label: 'Friends', icon: 'heart', match: ['feed', 'profile'] },
    { href: '/artists', label: 'Artists', icon: 'mic', match: ['artists', 'artist'] },
    { href: '/import', label: 'Import', icon: 'download', match: ['import'] },
    { href: '/tuner', label: 'Tuner', icon: 'fork', match: ['tuner'] },
    { href: '/metronome', label: 'Metronome', icon: 'metronome', match: ['metronome'] },
  ];
  let tabs = $derived(chrome.phone && !FULLSCREEN.includes(route.name));
  let tabItems = $derived(
    nav.filter((n) => TABS.includes(n.href)).map((n) => ({ href: n.href, label: n.label, icon: n.icon, current: n.match.includes(route.name) })),
  );
  let moreItems = $derived(
    (chrome.phone ? [...nav.filter((n) => !TABS.includes(n.href)), ...MORE] : MORE).map((n) => ({ href: n.href, label: n.label, icon: n.icon, current: n.match.includes(route.name), badge: n.href === '/feed' ? friendBadge : '' })),
  );
  // Pages a level down get a back button on a phone, and in the installed app (no browser back button).
  let parent = $derived.by((): string | null => {
    switch (route.name) {
      case 'song': {
        const sl = router.query.get('setlist');
        return sl ? `/setlists/${sl}` : '/';
      }
      case 'edit':
        return route.id ? `/song/${route.id}` : '/library';
      case 'setlist':
        return '/setlists';
      case 'draft':
      case 'album':
      case 'noodle':
        return '/write';
      case 'artist':
        return '/artists';
      case 'band':
      case 'bandjoin':
        return '/bands';
      case 'profile':
        return '/friends';
      case 'admin':
      case 'invites':
      case 'invite':
      case 'tuner':
      case 'metronome':
        return '/';
      default:
        return null;
    }
  });
  let showBack = $derived(!!parent && (chrome.phone || chrome.standalone));
  function back() {
    if (canGoBack()) history.back();
    else if (parent) router.go(parent);
  }
  let reading = $derived(route.name === 'song');

  // ---- Search: the header button, / and ⌘K / Ctrl+K ----
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  function typing(t: EventTarget | null) {
    const el = t as HTMLElement | null;
    // An empty search box (the library's has focus on a desktop) can't want a "/" as its first character.
    if (el instanceof HTMLInputElement && el.type === 'search' && el.value === '') return false;
    return !!el?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
  }
  function onGlobalKey(e: KeyboardEvent) {
    if (!auth.user || publicToken || batchWindow) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      palette.open ? closeSearch() : openSearch();
      return;
    }
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !palette.open && !typing(e.target)) {
      // Not over stage mode or an open dialog.
      if (document.querySelector('.stage, [role="dialog"][aria-modal="true"]')) return;
      e.preventDefault();
      openSearch();
    }
  }
  // Leaving the page closes it (back button on a phone).
  $effect(() => {
    void router.path;
    untrack(() => palette.open && closeSearch());
  });
</script>

<svelte:window onkeydown={onGlobalKey} />

<svelte:document onclick={interceptLinks} />

<UpdatePrompt />
<BandLayer />
<ToolLayer />
{#if session.sheet && auth.user}{#await loadSession() then m}<m.default />{:catch}<!-- (Not on this device: it's offline.) -->{/await}{/if}

{#if publicToken}
  {#key publicToken}<PublicView token={publicToken} />{/key}
{:else if bootError}
  <div class="page">
    <div class="empty">
      <p>Can't reach the Tabernacle server: {bootError}.</p>
      <p><button class="btn" onclick={() => location.reload()}>Try again</button></p>
    </div>
  </div>
{:else if !auth.loaded}
  <!-- loading -->
{:else if batchWindow}
  {#if !auth.user || net.sessionExpired}
    <div class="batch-note">Sign in to finish importing from Ultimate Guitar. The Ultimate Guitar tab will wait.</div>
    <AuthScreen />
  {:else}
    <ImportBatch />
  {/if}
{:else if !auth.user}
  {#if joinCode}
    {#key joinCode}<JoinPage code={joinCode} />{/key}
  {:else if inviteToken}
    {#key inviteToken}<InvitePage token={inviteToken} />{/key}
  {:else}
    <AuthScreen />
  {/if}
{:else}
  <header class="top" class:hidden={chrome.headerHidden} class:phone={chrome.phone} class:joined={reading && !chrome.compact}>
    <div class="inner">
      {#if showBack}
        <button class="back" onclick={back} aria-label="Back" title="Back"><Icon name="arrow-left" size={20} /></button>
      {/if}
      {#if chrome.phone && reading}
        <!-- The song's title, once its own heading has scrolled away. -->
        <div class="htitle" class:on={!!chrome.title} aria-hidden={!chrome.title}>{chrome.title}</div>
      {:else if !(showBack && chrome.phone)}
        <a href="/" class="brand">
          <img src="/logo-64.png" alt="" width="30" height="30" />
          <span>Tabernacle</span>
        </a>
      {/if}
      {#if !chrome.phone}
        <nav aria-label="Sections">
          {#each nav as n (n.href)}
            <a href={n.href} class:current={n.match.includes(route.name)} aria-current={n.match.includes(route.name) ? 'page' : undefined}>{n.label}</a>
          {/each}
          <NavMenu items={moreItems} badgeLabel={social.requests ? `${social.requests} friend requests` : 'New in your feed'} />
        </nav>
      {:else}
        <span class="grow"></span>
      {/if}
      {#if chrome.phone}
        <button class="search-btn icon" onclick={() => openSearch()} aria-label="Search" title="Search"><Icon name="search" size={20} /></button>
      {:else}
        <button class="search-btn" onclick={() => openSearch()} aria-label="Search" title="Search (/ or {isMac ? '⌘' : 'Ctrl+'}K)">
          <Icon name="search" size={15} /><span class="lbl">Search</span><kbd>{isMac ? '⌘' : 'Ctrl+'}K</kbd>
        </button>
      {/if}
      <SessionChip still={session.busy === 'recording'} />
      <SyncStatus />
      <!-- On a desktop the tools are under More and the theme in the account menu; a running metronome stays in sight. -->
      {#if !chrome.phone && metro.running}
        <a class="metro" href="/metronome" title="The metronome is playing"><Icon name="metronome" size={16} />{metro.bpm}</a>
      {:else if chrome.phone && !reading}
        <span class="header-tools"><HeaderTools /></span>
        <!-- (Its place goes to the time left.) -->
        {#if !session.active}
          <button class="btn ghost icon theme" onclick={toggleTheme} aria-label="Toggle light/dark theme" title="Toggle theme">
            <Icon name={prefs.theme === 'dark' ? 'sun' : 'moon'} />
          </button>
        {/if}
      {/if}
      <AccountMenu />
    </div>
  </header>

  {#if authError}
    <div class="banner" role="alert">
      <span>{authError}</span>
      <button class="btn ghost" onclick={dismissAuthError}>Dismiss</button>
    </div>
  {/if}

  <!-- The home screen has its own, bigger "Live now". -->
  {#if route.name !== 'home'}<LiveNow />{/if}

  <main>
    <!-- The setlist position is part of the key so a song that appears twice in a row still moves on. -->
    {#key `${auth.user.id}:${route.name}:${route.id}:${route.token ?? ''}:${route.name === 'song' ? (router.query.get('i') ?? '') : ''}`}
      {#if route.name === 'song'}
        <SongView id={route.id} />
      {:else if route.name === 'edit'}
        <SongEditor id={route.id} />
      {:else if route.name === 'setlist'}
        <SetlistView id={route.id} />
      {:else if route.name === 'setlistprint'}
        {@const id = route.id}
        <SetlistPrint load={() => loadSetlistForExport(id)} backHref="/setlists/{id}" />
      {:else if route.name === 'setlists'}
        <Setlists />
      {:else if route.name === 'import'}
        <Import />
      {:else if route.name === 'artists'}
        <Artists />
      {:else if route.name === 'artist'}
        <ArtistView id={route.id} />
      {:else if route.name === 'bands'}
        <Bands />
      {:else if route.name === 'band'}
        <BandView id={route.id} />
      {:else if route.name === 'bandjoin' && route.token}
        <BandJoin token={route.token} />
      {:else if route.name === 'join' && joinCode}
        <JoinPage code={joinCode} />
      {:else if route.name === 'admin' && auth.user.is_admin && adminTab}
        <Admin tab={adminTab} />
      {:else if route.name === 'invite' && inviteToken}
        <InvitePage token={inviteToken} />
      {:else if route.name === 'invites' && auth.can_invite}
        <div class="page">
          <h1>Invite people</h1>
          <AdminInvites />
        </div>
      {:else if route.name === 'tuner'}
        <TunerPage />
      {:else if route.name === 'metronome'}
        <MetronomePage />
      {:else if route.name === 'library'}
        <Library />
      {:else if route.name === 'write'}
        {#await loadWrite() then m}<m.default />{/await}
      {:else if route.name === 'draft'}
        {#await loadDraftEditor() then m}<m.default id={route.id} />{/await}
      {:else if route.name === 'album'}
        {#await loadAlbum() then m}<m.default id={route.id} />{/await}
      {:else if route.name === 'noodle'}
        {#await loadNoodle() then m}<m.default />{/await}
      {:else if route.name === 'feed'}
        <Feed />
      {:else if route.name === 'profile' && route.token}
        <Profile username={route.token} />
      {:else}
        <Home />
      {/if}
    {/key}
  </main>
  {#if tabs}<TabBar items={tabItems} more={moreItems} />{/if}
  {#if palette.open}<SearchPalette />{/if}
{/if}

<style>
  .top {
    position: sticky;
    top: 0;
    z-index: 30;
    /* Under the status bar in the installed app (black-translucent). */
    padding-top: env(safe-area-inset-top);
    background: color-mix(in srgb, var(--bg) 96%, transparent);
    backdrop-filter: saturate(1.4) blur(12px);
    -webkit-backdrop-filter: saturate(1.4) blur(12px);
    border-bottom: 1px solid var(--line);
    transition: transform 0.22s ease;
  }
  /* The song's toolbar sits right under it: one bar, not two. */
  .top.joined {
    border-bottom-color: transparent;
  }
  /* Reading on a phone: out of the way while scrolling down; the status bar strip stays. */
  .top.hidden {
    transform: translateY(calc(-100% + env(safe-area-inset-top)));
  }
  .inner {
    display: flex;
    align-items: stretch;
    gap: 16px;
    height: 52px;
    max-width: 980px;
    margin: 0 auto;
    padding: 0 max(20px, env(safe-area-inset-right)) 0 max(20px, env(safe-area-inset-left));
  }
  .back {
    all: unset;
    align-self: center;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    margin-left: -8px;
    border-radius: 12px;
    color: var(--text);
    cursor: pointer;
    flex: none;
    -webkit-tap-highlight-color: transparent;
  }
  .back:hover {
    background: var(--surface-2);
  }
  .back:focus-visible {
    outline: 2px solid var(--accent);
  }
  .htitle {
    flex: 1;
    min-width: 0;
    align-self: center;
    font: 650 15px var(--font-ui);
    letter-spacing: -0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    opacity: 0;
    transform: translateY(4px);
    transition: opacity 0.18s, transform 0.18s;
  }
  .htitle.on {
    opacity: 1;
    transform: none;
  }
  .grow {
    flex: 1;
  }
  @media (prefers-reduced-motion: reduce) {
    .top,
    .htitle {
      transition: none;
    }
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 15px;
    font-weight: 650;
    letter-spacing: -0.015em;
    text-decoration: none;
  }
  .brand img {
    border-radius: 50%;
    flex: none;
  }
  nav {
    display: flex;
    gap: 26px;
    flex: 1;
    margin-left: 20px;
  }
  @media (max-width: 900px) {
    nav {
      gap: 20px;
      margin-left: 6px;
    }
    .top:not(.phone) .brand span {
      display: none;
    }
  }
  .metro {
    align-self: center;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 10px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font: 600 12.5px var(--font-ui);
    font-variant-numeric: tabular-nums;
    text-decoration: none;
  }
  nav a {
    position: relative;
    display: flex;
    align-items: center;
    text-decoration: none;
    font-size: 14px;
    font-weight: 500;
    color: var(--muted);
    transition: color 0.15s;
  }
  nav a:hover {
    color: var(--text);
  }
  nav a.current {
    color: var(--text);
  }
  nav a.current::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: -1px;
    height: 2px;
    border-radius: 2px;
    background: var(--accent);
  }
  .inner > .btn {
    align-self: center;
  }
  .search-btn {
    align-self: center;
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 6px 0 11px;
    border: 0;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--muted);
    font: 500 13px var(--font-ui);
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .search-btn:hover {
    background: var(--hover);
    color: var(--text);
  }
  .search-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .search-btn .lbl {
    min-width: 96px;
    text-align: left;
  }
  .search-btn kbd {
    border: 0;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--surface);
    font: 600 11px var(--font-ui);
    color: var(--muted);
  }
  .search-btn.icon {
    all: unset;
    align-self: center;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    color: var(--text);
    cursor: pointer;
    flex: none;
    -webkit-tap-highlight-color: transparent;
  }
  .search-btn.icon:active {
    background: var(--surface-2);
  }
  @media (max-width: 900px) {
    .search-btn:not(.icon) .lbl,
    .search-btn:not(.icon) kbd {
      display: none;
    }
    .search-btn:not(.icon) {
      width: 32px;
      padding: 0;
      justify-content: center;
    }
  }
  .header-tools {
    display: flex;
    margin-right: -20px; /* sits close to the theme button */
  }
  .batch-note {
    max-width: 380px;
    margin: 18px auto -8px;
    padding: 10px 14px;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 14px;
    text-align: center;
  }
  .banner {
    max-width: 940px;
    margin: 14px auto 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 8px 8px 14px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    color: var(--danger);
    font-size: 14px;
  }
  .banner span {
    flex: 1;
  }
  @media (max-width: 560px) {
    .brand span {
      display: none;
    }
    .inner {
      gap: 12px;
      padding: 0 12px;
    }
  }
  /* Phones: the sections are in the tab bar, so the header has room. */
  .top.phone .inner {
    gap: 6px;
  }
  .top.phone .brand {
    margin-right: auto;
  }
  .top.phone .brand span {
    display: inline;
  }
  .top.phone .header-tools {
    margin-right: 0;
  }
  @media (max-width: 340px) {
    .top.phone .brand span {
      display: none;
    }
  }
  @media (max-width: 400px) {
    .inner {
      gap: 8px;
    }
    .inner {
      padding: 0 10px;
    }
  }
</style>
