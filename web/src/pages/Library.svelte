<script lang="ts" module>
  import type { LibraryFacets as Facets } from '../lib/api';
  // The chips' counts from the last visit, so coming back the chips (and the
  // list below them) are where they were before the fresh counts arrive.
  let lastFacets: Facets | null = null;
</script>

<script lang="ts">
  import { api, isNetworkError, personName, type LibraryFacets, type LibraryQuery, type LibraryRow, type LibrarySection } from '../lib/api';
  import { canReachServer, net, offlineLibraryList, patchSong } from '../lib/offline/data.svelte';
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import { canonicalType, preferredPart } from '../lib/parts';
  import { kindChips, typeLabel } from '../lib/library';
  import { prefs } from '../lib/settings.svelte';
  import { groupHue, viaLabel } from '../lib/groups';
  import { openSearch } from '../lib/search.svelte';
  import { router } from '../lib/router.svelte';
  import { byNearness, Pages, pagesFor, scrollTopFor, scrubSection, sectionAt, visibleRange, type Range } from '../lib/virtual';

  // The library, a song a row (every version of it in the one row). The
  // server works out the list and sends it a page at a time as it scrolls
  // into view; only the rows on screen are in the page (see lib/virtual.ts),
  // so a library of 100,000 songs scrolls like one of 100. Offline, the
  // list comes from the index saved on this device (lib/libindex.ts).

  const PAGE = 100;
  const touch = matchMedia('(pointer: coarse)').matches;
  const phoneQuery = matchMedia('(max-width: 640px)');
  let phone = $state(phoneQuery.matches);
  // Rows are one height (CSS below), so where each one is is arithmetic.
  let rowH = $derived(phone ? 78 : 49);

  const savedQ = localStorage.getItem('sg.lib.q') ?? '';
  let q = $state(savedQ);
  let qd = $state(savedQ); // q, once typing pauses
  // ?filter=fav (the home screen's "See all" favorites) picks the filter.
  let filter = $state(router.query.get('filter') ?? localStorage.getItem('sg.lib.filter') ?? 'all');
  let sort = $state(localStorage.getItem('sg.lib.sort') ?? 'recent');

  const SPECIAL = ['all', 'fav', 'shared', 'bands', 'friends'];
  let pref = $derived(preferredPart(prefs.part, prefs.instrument));
  let typeFilter = $derived(SPECIAL.includes(filter) ? undefined : filter);
  let query = $derived<LibraryQuery>({
    scope: filter === 'fav' ? 'all' : filter === 'shared' ? 'shared' : filter === 'bands' ? 'groups' : filter === 'friends' ? 'friends' : 'mine',
    favorite: filter === 'fav' || undefined,
    type: typeFilter,
    sort,
    q: qd.trim() || undefined,
    part: pref || undefined,
  });
  let queryKey = $derived(JSON.stringify(query));

  // ---- The list: pages of rows, fetched as they come into view ----

  let pages = new Pages<LibraryRow>(PAGE);
  let version = $state(0); // bumped when pages change, for the rows below
  let total = $state(0);
  let versions = $state(0);
  let sections = $state<LibrarySection[]>([]);
  let loaded = $state(false);
  let error = $state('');
  let offline = $state(false);
  let facets = $state<LibraryFacets | null>(lastFacets);
  $effect(() => {
    lastFacets = facets;
  });
  let gen = 0; // a new query starts a new generation; older answers are dropped
  let snap = '';
  const cursors = new Map<number, string>(); // row index → cursor that starts there
  const inflight = new Set<number>();

  async function load() {
    const g = ++gen;
    pages = new Pages<LibraryRow>(PAGE);
    cursors.clear();
    inflight.clear();
    snap = '';
    error = '';
    if (canReachServer() && !offline) {
      try {
        await fetchPage(0, g);
        return;
      } catch (e) {
        if (g !== gen) return;
        if (!isNetworkError(e)) {
          error = (e as Error).message;
          loaded = true;
          return;
        }
      }
    }
    await loadOffline(g);
  }

  /** The whole list from the saved index: it's all here, so it's one page. */
  async function loadOffline(g: number) {
    const res = await offlineLibraryList(untrack(() => query), untrack(() => pref)).catch(() => null);
    if (g !== gen) return;
    if (!res) {
      error = "You're offline, and the library hasn't been saved on this device yet.";
      loaded = true;
      return;
    }
    offline = true;
    pages.put(0, res.list.rows);
    total = res.list.rows.length;
    versions = res.list.versions;
    sections = res.list.sections;
    facets = res.facets as LibraryFacets;
    loaded = true;
    version++;
  }

  async function fetchPage(p: number, g = gen) {
    if (inflight.has(p)) return;
    inflight.add(p);
    try {
      const at = p * PAGE;
      const cursor = cursors.get(at);
      const res = await api.library(untrack(() => query), { cursor, offset: cursor ? undefined : at, limit: PAGE });
      if (g !== gen) return;
      if (snap && res.snap !== snap) {
        // The list changed under us (a song added, a star): what's loaded
        // may have moved. Keep this page, fetch the rest again.
        pages = new Pages<LibraryRow>(PAGE);
        cursors.clear();
      }
      snap = res.snap;
      pages.put(res.start, res.rows);
      if (res.next) cursors.set(res.start + res.rows.length, res.next);
      total = res.total;
      versions = res.versions;
      sections = res.sections ?? [];
      loaded = true;
      version++;
    } finally {
      inflight.delete(p);
    }
    if (g === gen) queueMicrotask(fill);
  }

  /** Fetches the pages in view that aren't here yet, nearest first, two at a time. */
  function fill() {
    if (offline || !loaded) return;
    const r = range;
    const want = byNearness(
      pagesFor({ start: Math.max(0, r.start - PAGE / 2), end: Math.min(total, r.end + PAGE / 2) }, PAGE),
      r,
      PAGE,
    ).filter((p) => !pages.complete(p, total));
    for (const p of want) {
      if (inflight.size >= 2) break;
      fetchPage(p).catch((e) => {
        if (isNetworkError(e) && !offline) load();
      });
    }
  }

  async function loadFacets() {
    if (offline || !canReachServer()) return;
    facets = await api.libraryFacets().catch(() => facets);
  }

  // A new query: start again (search waits for a pause in typing).
  let qTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const v = q;
    clearTimeout(qTimer);
    qTimer = setTimeout(() => (qd = v), offline ? 60 : 150);
  });
  let lastKey = '';
  $effect(() => {
    const k = queryKey;
    if (k === lastKey) return;
    const first = lastKey === '';
    lastKey = k;
    untrack(() => {
      if (!first) window.scrollTo(0, 0);
      load();
    });
  });
  // Back online, or a sync changed the saved copy.
  const seenRev = net.revision;
  $effect(() => {
    const online = canReachServer();
    const rev = net.revision;
    untrack(() => {
      if (online && offline) {
        offline = false;
        load();
        loadFacets();
      } else if (offline && rev !== seenRev) load();
    });
  });

  $effect(() => {
    localStorage.setItem('sg.lib.q', q);
    localStorage.setItem('sg.lib.filter', filter);
    localStorage.setItem('sg.lib.sort', sort);
  });

  // ---- Where the window is ----

  let listEl = $state<HTMLElement>();
  let stickyEl = $state<HTMLElement>();
  let scrollY = $state(window.scrollY);
  let viewH = $state(window.innerHeight);
  let listTop = $state(0);
  let stickyH = $state(0);
  let raf = 0;

  function measure() {
    const was = listTop;
    if (listEl) listTop = listEl.getBoundingClientRect().top + window.scrollY;
    if (restoreAt && listTop !== was && Date.now() < restoreAt.until) window.scrollTo(0, listTop + restoreAt.off);
    // Where the sticky bar's bottom is once stuck (not where it is now, at the top).
    if (stickyEl) stickyH = (parseFloat(getComputedStyle(stickyEl).top) || 0) + stickyEl.offsetHeight;
    viewH = window.innerHeight;
    phone = phoneQuery.matches;
  }
  function onScroll() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      scrollY = window.scrollY;
      saveScrollSoon();
    });
  }
  let range = $derived<Range>(visibleRange(scrollY - listTop, viewH, rowH, total, phone ? 6 : 10));
  $effect(() => {
    void range;
    void version;
    untrack(fill);
  });
  let shown = $derived.by(() => {
    void version;
    const out: { i: number; r: LibraryRow | undefined }[] = [];
    for (let i = range.start; i < range.end; i++) out.push({ i, r: pages.get(i) });
    return out;
  });

  // Coming back from a song puts the list where it was (this history entry
  // keeps the spot, the query it was for too).
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  function saveScrollSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (location.pathname !== '/library') return;
      // Where in the list (not the page): the chips above may differ next time.
      history.replaceState({ ...(history.state ?? {}), lib: { y: window.scrollY - listTop, k: queryKey } }, '');
    }, 250);
  }
  let restoreAt: { off: number; until: number } | null = null;
  let restore = (history.state as { lib?: { y: number; k: string } } | null)?.lib;
  $effect(() => {
    if (!restore || !loaded || !total) return;
    const r = restore;
    restore = undefined;
    if (r.k !== queryKey) return;
    tick().then(() => {
      measure();
      window.scrollTo(0, listTop + r.y);
      scrollY = window.scrollY;
      // The chips may still change (fresh counts): keep the same rows in view.
      restoreAt = { off: r.y, until: Date.now() + 1500 };
    });
  });

  const ro = new ResizeObserver(() => measure());
  onMount(() => {
    measure();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', measure);
    phoneQuery.addEventListener('change', measure);
    if (stickyEl) ro.observe(stickyEl);
    loadFacets();
  });
  onDestroy(() => {
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', measure);
    phoneQuery.removeEventListener('change', measure);
    ro.disconnect();
    cancelAnimationFrame(raf);
    clearTimeout(saveTimer);
    clearTimeout(qTimer);
  });
  // The chips' row can wrap: the list moves.
  $effect(() => {
    void facets;
    void loaded;
    tick().then(measure);
  });

  // ---- Chips ----

  let filters = $derived([
    { id: 'all', label: 'All', n: facets?.scopes.mine },
    { id: 'fav', label: '★ Favorites', n: facets?.scopes.fav },
    ...((facets?.scopes.shared ?? 0) > 0 || filter === 'shared' ? [{ id: 'shared', label: 'Shared with me', n: facets?.scopes.shared }] : []),
    ...((facets?.scopes.groups ?? 0) > 0 || filter === 'bands' ? [{ id: 'bands', label: 'Bands', n: facets?.scopes.groups }] : []),
    ...((facets?.scopes.friends ?? 0) > 0 || filter === 'friends' ? [{ id: 'friends', label: 'Friends', n: facets?.scopes.friends }] : []),
    ...(facets?.types ?? []).map((t) => ({ id: t.id, label: typeLabel(t.id), n: t.count as number | undefined })),
    ...(typeFilter && !facets?.types.some((t) => t.id === typeFilter) ? [{ id: typeFilter, label: typeLabel(typeFilter), n: undefined }] : []),
  ]);

  /** Opening a row lands on the person's instrument (?pick); a type filter opens that type's version as it is. */
  const href = (r: LibraryRow) => `/song/${r.id}${typeFilter ? '' : '?pick=1'}`;

  /** A row's star: on for the version it opens; off for every favourited version. */
  function toggleFav(r: LibraryRow) {
    const to = !r.favorite;
    const targets = to ? [r.id] : (r.fav_ids ?? [r.id]);
    const set = (fav: boolean, ids: number[] | undefined) =>
      pages.update(
        (x) => x.group === r.group,
        (x) => ({ ...x, favorite: fav, fav_ids: ids }),
      );
    set(to, to ? [r.id] : undefined);
    version++;
    for (const id of targets)
      patchSong(id, { favorite: to }).catch(() => {
        set(!to, r.fav_ids);
        version++;
      });
    if (facets) facets.scopes.fav = Math.max(0, (facets.scopes.fav ?? 0) + (to ? 1 : -1));
  }

  // ---- A–Z: the scrubber (phones, title and artist sorts) and the letter in view ----

  let letters = $derived(sort === 'title' || sort === 'artist' ? sections : []);
  let current = $derived(sectionAt(letters, Math.max(0, Math.floor((scrollY + stickyH - listTop) / rowH))));
  let scrubbing = $state<string | null>(null);
  let scrubEl = $state<HTMLElement>();

  function jumpTo(index: number) {
    measure();
    window.scrollTo(0, scrollTopFor(index, rowH, listTop, stickyH));
    scrollY = window.scrollY;
  }
  function scrub(e: PointerEvent) {
    if (!scrubEl) return;
    const box = scrubEl.getBoundingClientRect();
    const s = scrubSection(letters, e.clientY - box.top, box.height);
    if (!s || s.label === scrubbing) return;
    scrubbing = s.label;
    jumpTo(s.index);
  }
  function scrubStart(e: PointerEvent) {
    e.preventDefault();
    scrubEl?.setPointerCapture(e.pointerId);
    scrubbing = '';
    scrub(e);
  }
  const scrubEnd = () => (scrubbing = null);

  // ---- Keyboard (desktop): ↑/↓ or j/k move, Enter opens, f stars, / searches ----

  let cursor = $state(-1);
  let searchEl = $state<HTMLInputElement>();
  function onKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement;
    const typing = t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA';
    if (e.key === '/' && !typing) {
      e.preventDefault();
      searchEl?.focus();
      return;
    }
    if (typing && e.key !== 'ArrowDown') return;
    if (typing && t !== searchEl) return;
    const move = (to: number) => {
      e.preventDefault();
      if (!total) return;
      cursor = Math.max(0, Math.min(total - 1, to));
      if (typing) searchEl?.blur();
      const top = listTop + cursor * rowH;
      if (top < window.scrollY + stickyH) window.scrollTo(0, top - stickyH);
      else if (top + rowH > window.scrollY + viewH) window.scrollTo(0, top + rowH - viewH);
    };
    if (e.key === 'ArrowDown' || e.key === 'j') move(cursor < 0 ? Math.max(range.start, Math.ceil((window.scrollY + stickyH - listTop) / rowH)) : cursor + 1);
    else if (e.key === 'ArrowUp' || e.key === 'k') move(cursor - 1);
    else if (e.key === 'Home' && cursor >= 0) move(0);
    else if (e.key === 'End' && cursor >= 0) move(total - 1);
    else if (e.key === 'Enter' && cursor >= 0) {
      const r = pages.get(cursor);
      if (r) router.go(href(r));
    } else if (e.key === 'f' && cursor >= 0) {
      const r = pages.get(cursor);
      if (r) toggleFav(r);
    } else if (e.key === 'Escape') cursor = -1;
  }
  $effect(() => {
    void queryKey;
    cursor = -1;
  });
</script>

<svelte:window onkeydown={onKey} />

<div class="page">
  <div class="head">
    <h1>Library</h1>
    <span class="muted count"
      >{#if loaded}{total.toLocaleString()} {total === 1 ? 'song' : 'songs'}{#if versions > total}<span class="vcount">{` · ${versions.toLocaleString()} versions`}</span>{/if}{/if}{#if offline}<span class="off">{' · saved on this device'}</span>{/if}</span
    >
    <span class="grow"></span>
    <a class="btn primary" href="/new"><Icon name="plus" size={14} /> New song</a>
  </div>

  <div class="sticky" bind:this={stickyEl}>
    <div class="controls">
      <!-- svelte-ignore a11y_autofocus -->
      <!-- Not on a phone: the keyboard would cover the library as it opens. -->
      <input
        class="input search"
        type="search"
        placeholder="Search title or artist…"
        bind:value={q}
        bind:this={searchEl}
        autofocus={!touch}
        enterkeyhint="search"
      />
      <select class="input" bind:value={sort} aria-label="Sort">
        <option value="recent">Recently added</option>
        <option value="opened">Recently played</option>
        <option value="played">Most played</option>
        <option value="title">Title</option>
        <option value="artist">Artist</option>
      </select>
    </div>
    <div class="chips">
      {#each filters as f (f.id)}
        <button class="btn" class:on={filter === f.id} onclick={() => (filter = f.id)}
          >{f.label}{#if f.n !== undefined && f.id !== 'all'}<span class="n">{f.n.toLocaleString()}</span>{/if}</button
        >
      {/each}
      <button class="everything" onclick={() => openSearch(q)}>
        <Icon name="search" size={13} />{q.trim() ? `Search lyrics & everything for “${q.trim()}”` : 'Search lyrics & everything'} →
      </button>
    </div>
  </div>

  {#if error}
    <p class="empty">Couldn't load songs: {error}</p>
  {:else if loaded && total === 0}
    <div class="empty">
      {#if filter === 'shared' && !qd}
        Nothing has been shared with you yet.
      {:else if filter === 'bands' && !qd}
        Nothing from your bands yet. <a href="/bands">Bands</a>
      {:else if filter === 'friends' && !qd}
        No friend shares their library with you yet. <a href="/friends">Friends</a>
      {:else if qd || filter !== 'all'}
        Nothing matches.
      {:else}
        <p>Your library is empty.</p>
        <p class="empty-actions">
          <a class="btn primary" href="/import">Set up importing</a>
          <a class="btn" href="/new">Write a song</a>
        </p>
      {/if}
    </div>
  {:else}
    <div class="list" id="library" class:lettered={letters.length > 1 && total > 30} bind:this={listEl} style:height="{(loaded ? total : 12) * rowH}px" style:--row-h="{rowH}px">
      <ul style:transform="translateY({(loaded ? range.start : 0) * rowH}px)">
        {#if !loaded}
          {#each { length: 12 } as _, i (i)}
            <li class="skel" aria-hidden="true"><span class="bar t"></span><span class="bar a"></span></li>
          {/each}
        {:else}
          {#each shown as { i, r } (r ? r.group : 'i' + i)}
            {#if r}
              <li class:cursor={cursor === i}>
                <a href={href(r)} class="row">
                  <span class="title">{r.title}</span>
                  <span class="artist">
                    {r.artist}
                    {#if !r.mine && r.via_groups?.length}
                      <span class="from band" style:--h={groupHue(r.via_groups[0])} title="{r.owner ? personName(r.owner) : 'Someone'}'s song, {viaLabel(r.via_groups)}"
                        ><span class="gdot">{r.via_groups[0].emoji}</span>{viaLabel(r.via_groups)}</span
                      >
                    {:else if !r.mine && r.owner}<span class="from"><Icon name="users" size={12} /> from {personName(r.owner)}</span>{/if}
                  </span>
                  <span class="meta">
                    {#each kindChips(r.types.map((type) => ({ type }))) as c (c.kind + c.label)}
                      <span
                        class="badge kind"
                        class:on={r.types.length > 1 && canonicalType(c.label) === canonicalType(r.type)}
                        title="{c.count} {c.label} {c.count === 1 ? 'version' : 'versions'}">{c.label}{#if c.count > 1}<span class="n">{c.count}</span>{/if}</span
                      >
                    {/each}
                    {#if r.key}<span class="badge">{r.key}</span>{/if}
                    {#if r.capo}<span class="badge">Capo {r.capo}</span>{/if}
                    {#if r.shared}<span class="badge shared" title="Shared"><Icon name="users" size={11} /></span>{/if}
                    {#if r.draft}<span class="badge draft" title="A draft in your notebook (Write)">Draft</span>{/if}
                  </span>
                </a>
                <button class="star" class:fav={r.favorite} onclick={() => toggleFav(r)} aria-label={r.favorite ? 'Remove from favorites' : 'Add to favorites'}
                  >{r.favorite ? '★' : '☆'}</button
                >
              </li>
            {:else}
              <li class="skel" aria-hidden="true"><span class="bar t"></span><span class="bar a"></span></li>
            {/if}
          {/each}
        {/if}
      </ul>
    </div>
  {/if}
</div>

{#if letters.length > 1 && loaded && total > 30}
  <!-- A–Z: drag along it to fly through the list. -->
  <div
    class="scrubber"
    class:active={scrubbing !== null}
    bind:this={scrubEl}
    role="scrollbar"
    aria-controls="library"
    aria-valuenow={range.start}
    aria-valuemin={0}
    aria-valuemax={total}
    aria-orientation="vertical"
    tabindex="-1"
    onpointerdown={scrubStart}
    onpointermove={(e) => scrubbing !== null && scrub(e)}
    onpointerup={scrubEnd}
    onpointercancel={scrubEnd}
  >
    {#each letters as s (s.label)}
      <span class:on={current?.label === s.label}>{s.label}</span>
    {/each}
  </div>
  {#if scrubbing}
    <div class="bubble" aria-hidden="true">{scrubbing}</div>
  {/if}
{/if}

<style>
  .head {
    display: flex;
    align-items: baseline;
    gap: 12px;
    margin-bottom: 16px;
  }
  .grow {
    flex: 1;
  }
  .head .btn {
    align-self: center;
  }
  .empty-actions {
    display: flex;
    gap: 8px;
    justify-content: center;
  }
  .controls {
    display: flex;
    gap: 8px;
  }
  /* The search and the chips stay in reach while scrolling a long library. */
  .sticky {
    position: sticky;
    top: calc(52px + env(safe-area-inset-top));
    z-index: 5;
    margin: 0 -8px 8px;
    padding: 8px 8px 0;
    background: var(--bg);
  }
  .count {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .off {
    color: var(--accent);
  }
  @media (max-width: 400px) {
    .count .vcount {
      display: none;
    }
  }
  .badge.kind {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .badge.kind.on {
    color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 35%, transparent);
  }
  .badge.kind .n,
  .chips .n {
    font-variant-numeric: tabular-nums;
    opacity: 0.75;
  }
  .chips .n {
    margin-left: 6px;
    font-size: 12px;
  }
  .search {
    flex: 1;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 6px 0 10px;
  }
  .chips .btn {
    height: 30px;
    border-radius: 999px;
    font-size: 13px;
  }
  /* The library's box filters titles and artists; this hands the words to the full search. */
  .everything {
    all: unset;
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 4px;
    max-width: 100%;
    color: var(--accent);
    font-size: 13px;
    font-weight: 550;
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .everything:hover {
    text-decoration: underline;
  }
  .everything:focus-visible {
    outline: 2px solid var(--accent);
    border-radius: 6px;
  }
  .list {
    position: relative;
    border-radius: var(--radius);
    background: var(--surface);
    overflow: hidden;
    contain: layout paint;
    box-sizing: content-box;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    will-change: transform;
  }
  li {
    display: flex;
    align-items: center;
    height: var(--row-h);
    box-sizing: border-box;
    border-bottom: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
    overflow: hidden;
  }
  li.cursor {
    background: var(--surface-2);
    box-shadow: inset 3px 0 0 var(--accent);
  }
  .row {
    flex: 1;
    min-width: 0;
    height: 100%;
    box-sizing: border-box;
    display: grid;
    /* A steady width for the tags, so the artist column lines up row to row. */
    grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) minmax(15rem, auto);
    gap: 12px;
    align-items: center;
    padding: 0 6px 0 16px;
    text-decoration: none;
  }
  .row:hover {
    background: var(--surface-2);
  }
  .title {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .artist {
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .from {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-left: 8px;
    font-size: 12px;
    color: var(--accent);
  }
  .from.band {
    color: var(--muted);
  }
  .gdot {
    display: inline-grid;
    place-items: center;
    min-width: 8px;
    height: 8px;
    border-radius: 3px;
    background: hsl(var(--h) 60% 55% / 0.75);
    font-size: 11px;
  }
  .gdot:not(:empty) {
    background: none;
    height: auto;
  }
  .badge.draft {
    background: var(--accent-soft);
    color: var(--accent);
    border-color: transparent;
  }
  .badge.shared {
    display: inline-flex;
    align-items: center;
    color: var(--accent);
  }
  .meta {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 4px;
    overflow: hidden;
  }
  .star {
    all: unset;
    cursor: pointer;
    padding: 0 16px;
    align-self: stretch;
    display: grid;
    place-items: center;
    font-size: 18px;
    color: var(--muted);
  }
  .star.fav {
    color: var(--accent);
  }
  /* Rows not here yet. */
  .skel {
    gap: 16px;
    padding: 0 16px;
  }
  .bar {
    height: 12px;
    border-radius: 6px;
    background: linear-gradient(90deg, var(--surface-2), color-mix(in srgb, var(--surface-2) 40%, var(--surface)), var(--surface-2));
    background-size: 200% 100%;
    animation: shimmer 1.2s linear infinite;
  }
  .bar.t {
    width: 34%;
  }
  .bar.a {
    width: 22%;
    opacity: 0.7;
  }
  @keyframes shimmer {
    to {
      background-position: -200% 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bar {
      animation: none;
    }
  }

  /* The A–Z scrubber: a strip of letters at the right edge. */
  .scrubber {
    position: fixed;
    right: max(2px, env(safe-area-inset-right));
    top: calc(52px + env(safe-area-inset-top) + 120px);
    bottom: calc(var(--dock-h, 0px) + 24px);
    z-index: 6;
    width: 22px;
    display: flex;
    flex-direction: column;
    justify-content: space-evenly;
    align-items: center;
    font-size: 10px;
    font-weight: 650;
    color: var(--accent);
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    border-radius: 11px;
    cursor: ns-resize;
  }
  .scrubber span {
    line-height: 1;
    padding: 1px 0;
    opacity: 0.8;
  }
  .scrubber span.on {
    opacity: 1;
    color: var(--text);
  }
  .scrubber.active {
    background: color-mix(in srgb, var(--surface-2) 85%, transparent);
  }
  .bubble {
    position: fixed;
    top: 40%;
    left: 50%;
    translate: -50% -50%;
    z-index: 7;
    width: 84px;
    height: 84px;
    border-radius: 20px;
    display: grid;
    place-items: center;
    font-size: 44px;
    font-weight: 700;
    background: color-mix(in srgb, var(--surface) 92%, transparent);
    border: 1px solid var(--line);
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.25);
    pointer-events: none;
  }
  /* Desktop: the list leaves room for the letters. */
  @media (min-width: 641px) {
    .scrubber {
      right: max(8px, calc((100vw - 980px) / 2 - 30px));
    }
  }

  @media (max-width: 640px) {
    .row {
      grid-template-columns: 1fr;
      grid-template-rows: auto auto auto;
      align-content: center;
      gap: 2px;
      padding-right: 22px;
    }
    /* Filter chips in one line that scrolls sideways, not three lines of them. */
    .chips {
      flex-wrap: nowrap;
      overflow-x: auto;
      scrollbar-width: none;
      margin: 0 -6px;
      padding: 6px 6px 10px;
    }
    .chips::-webkit-scrollbar {
      display: none;
    }
    .chips .btn {
      flex: none;
      height: 34px;
    }
    .everything {
      flex: none;
    }
    .controls .input:not(.search) {
      width: 9.5rem;
      flex: none;
    }
    .meta {
      margin-top: 2px;
      justify-content: flex-start;
    }
    .star {
      padding: 0 12px;
    }
    .list.lettered {
      margin-right: 14px;
    }
  }
</style>
