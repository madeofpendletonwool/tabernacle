<script lang="ts">
  // Search everything: a command-palette overlay on a desktop (/, ⌘K / Ctrl+K),
  // a full-screen sheet on a phone (the search button in the top bar).
  import { tick, untrack } from 'svelte';
  import { personName } from '../../lib/api';
  import { auth } from '../../lib/auth.svelte';
  import { chrome } from '../../lib/chrome.svelte';
  import { groupHue, viaLabel } from '../../lib/groups';
  import { kindChips } from '../../lib/library';
  import { partOf } from '../../lib/parts';
  import { router } from '../../lib/router.svelte';
  import { closeSearch, palette, runSearch } from '../../lib/search.svelte';
  import {
    clearRecent,
    emptyResult,
    groupHref,
    loadRecent,
    pushRecent,
    resultCount,
    type SearchGroup,
    type SearchResult,
    type Section,
  } from '../../lib/search';
  import ArtistAvatar from '../ArtistAvatar.svelte';
  import GroupAvatar from '../bands/GroupAvatar.svelte';
  import Icon from '../Icon.svelte';
  import Marked from './Marked.svelte';

  const DEBOUNCE_MS = 120;
  const me = auth.user!.id;

  let q = $state(untrack(() => palette.q));
  let scope = $state<'' | 'mine' | 'shared' | 'band'>('');
  let res = $state<SearchResult>(emptyResult());
  let loading = $state(false);
  let error = $state('');
  let recent = $state(loadRecent(me));
  let sel = $state(0);
  let inputEl = $state<HTMLInputElement>();
  let listEl = $state<HTMLElement>();

  // A new open (from the library or an artist page) brings its query.
  let lastOpen = untrack(() => palette.n);
  $effect(() => {
    if (palette.n !== lastOpen) {
      lastOpen = palette.n;
      q = untrack(() => palette.q);
      inputEl?.select();
    }
  });

  // Type-ahead: a short pause, and only the latest answer counts.
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const query = q.trim();
    const sc = scope;
    clearTimeout(timer);
    if (!query) {
      res = emptyResult();
      loading = false;
      error = '';
      return;
    }
    loading = true;
    const n = ++seq;
    timer = setTimeout(async () => {
      try {
        const r = await runSearch(query, { scope: sc || undefined, limit: 6 });
        if (n !== seq) return;
        res = r;
        error = '';
        sel = 0;
      } catch (e) {
        if (n === seq) error = (e as Error).message;
      } finally {
        if (n === seq) loading = false;
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  });

  // ---- Rows, in order, for the keyboard ----
  interface Row {
    id: string;
    href: string;
  }
  const songSections: { id: Section; label: string }[] = [
    { id: 'songs', label: 'Songs' },
    { id: 'lyrics', label: 'Lyrics' },
    { id: 'chords', label: 'Chords' },
  ];
  let rows = $derived.by((): Row[] => {
    const out: Row[] = [];
    if (!q.trim()) {
      recent.forEach((r, i) => out.push({ id: 'r' + i, href: '' }));
      return out;
    }
    for (const s of songSections) for (const g of res[s.id]) out.push({ id: s.id + g.key, href: groupHref(g, s.id) });
    for (const l of res.setlists) out.push({ id: 'l' + l.id, href: `/setlists/${l.id}` });
    for (const a of res.artists) out.push({ id: 'a' + a.id, href: `/artists/${a.id}` });
    for (const b of res.bands) out.push({ id: 'b' + b.id, href: `/bands/${b.id}` });
    for (const n of res.notes) out.push({ id: 'n' + n.song_id, href: `/song/${n.song_id}` });
    return out;
  });
  const indexOf = (id: string) => rows.findIndex((r) => r.id === id);

  function go(href: string) {
    if (q.trim()) recent = pushRecent(me, q);
    closeSearch();
    router.go(href);
  }

  function useRecent(r: string) {
    q = r;
    inputEl?.focus();
  }

  async function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeSearch();
      return;
    }
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!rows.length) return;
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      await tick();
      listEl?.querySelector('[data-sel="true"]')?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      const r = rows[sel];
      if (!r) return;
      e.preventDefault();
      if (r.href) go(r.href);
      else useRecent(recent[Number(r.id.slice(1))]);
    }
  }

  // ---- Phones: fit the sheet above the on-screen keyboard ----
  let vvh = $state(0);
  let vvTop = $state(0);
  $effect(() => {
    const vv = window.visualViewport;
    if (!chrome.phone || !vv) return;
    const fit = () => {
      vvh = vv.height;
      vvTop = vv.offsetTop;
    };
    fit();
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    return () => {
      vv.removeEventListener('resize', fit);
      vv.removeEventListener('scroll', fit);
    };
  });

  // The page under it doesn't scroll.
  $effect(() => {
    const html = document.documentElement;
    const prev = html.style.overflow;
    html.style.overflow = 'hidden';
    return () => {
      html.style.overflow = prev;
    };
  });

  $effect(() => {
    inputEl?.focus();
    inputEl?.select();
  });

  const SCOPES = [
    { id: '', label: 'Everything' },
    { id: 'mine', label: 'Mine' },
    { id: 'shared', label: 'Shared' },
    { id: 'band', label: 'Bands' },
  ] as const;

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  let total = $derived(resultCount(res));
  let showEmpty = $derived(!!q.trim() && !loading && !error && total === 0);
  const songIcon = (g: SearchGroup) => partOf(g.versions[0]?.type);
  const via = (g: SearchGroup) => g.versions.find((v) => v.access !== 'owner' && v.via_groups?.length)?.via_groups;
  const from = (g: SearchGroup) => g.versions.every((v) => v.access !== 'owner') && !via(g) ? g.versions[0]?.owner : null;
</script>

{#snippet chips(g: SearchGroup)}
  {#each kindChips(g.versions) as c (c.kind + c.label)}
    <span class="chip">{c.label}{#if c.count > 1}<span class="n">{c.count}</span>{/if}</span>
  {/each}
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="backdrop" onclick={closeSearch}></div>
<div
  class="palette"
  class:phone={chrome.phone}
  role="dialog"
  aria-modal="true"
  aria-label="Search"
  tabindex="-1"
  onkeydown={onKey}
  style:height={chrome.phone && vvh ? `${vvh}px` : null}
  style:top={chrome.phone && vvh ? `${vvTop}px` : null}
>
  <div class="bar">
    <span class="lead" class:spin={loading}><Icon name="search" size={18} /></span>
    <input
      bind:this={inputEl}
      bind:value={q}
      type="search"
      enterkeyhint="search"
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      placeholder="Search songs, lyrics, chords, setlists…"
      aria-label="Search"
      aria-controls="search-results"
      aria-activedescendant={rows[sel] ? 'sr-' + rows[sel].id : undefined}
    />
    {#if q}
      <button class="clear" onclick={() => ((q = ''), inputEl?.focus())} aria-label="Clear"><Icon name="x" size={15} /></button>
    {/if}
    {#if chrome.phone}
      <button class="cancel" onclick={closeSearch}>Cancel</button>
    {:else}
      <kbd class="esc">esc</kbd>
    {/if}
  </div>
  <div class="scopes" role="radiogroup" aria-label="Whose songs">
    {#each SCOPES as s}
      <button class="scope" class:on={scope === s.id} role="radio" aria-checked={scope === s.id} onclick={() => ((scope = s.id), inputEl?.focus())}
        >{s.label}</button
      >
    {/each}
    {#if res.offline && q.trim()}
      <span class="offline"><Icon name="cloud-off" size={13} /> Offline · songs saved on this device</span>
    {/if}
  </div>

  <div class="body" id="search-results" bind:this={listEl} role="listbox" aria-label="Results">
    {#if !q.trim()}
      {#if recent.length}
        <div class="sec">
          <span>Recent</span>
          <button class="link" onclick={() => ((recent = []), clearRecent(me))}>Clear</button>
        </div>
        {#each recent as r, i (r)}
          {@const id = 'r' + i}
          <button
            class="row compact"
            id="sr-{id}"
            role="option"
            aria-selected={rows[sel]?.id === id}
            data-sel={rows[sel]?.id === id}
            onmousemove={() => (sel = indexOf(id))}
            onclick={() => useRecent(r)}
          >
            <span class="ic muted"><Icon name="rotate-back" size={15} /></span>
            <span class="main"><span class="t">{r}</span></span>
          </button>
        {/each}
      {/if}
      <div class="tips">
        <p>Search titles, artists, <b>lyrics</b> and <b>chords</b> (<code>Cadd9</code>, or a progression like <code>G D Em C</code>), plus setlists, artists, bands and your notes.</p>
        <p class="syntax">
          <code>"a phrase"</code> <code>artist:oasis</code> <code>lyrics:…</code> <code>chords:…</code> <code>type:bass</code> <code>key:Am</code>
          <code>in:band</code> <code>is:fav</code> <code>-word</code>
        </p>
      </div>
    {:else if error}
      <p class="note err">Couldn't search: {error}</p>
    {:else if showEmpty}
      <div class="none">
        <p class="big">Nothing found for “{q.trim()}”</p>
        <p class="muted">Check the spelling, try fewer words, or a part of a lyric you remember.</p>
      </div>
    {:else}
      {#if res.fuzzy}
        <div class="fuzzy">
          No exact matches.
          {#if res.suggestion}Did you mean <button class="link strong" onclick={() => ((q = res.suggestion!), inputEl?.focus())}>{res.suggestion}</button>?{/if}
        </div>
      {/if}
      {#each songSections as s (s.id)}
        {#if res[s.id].length}
          <div class="sec"><span>{res.fuzzy && s.id === 'songs' ? 'Close matches' : s.label}</span></div>
          {#each res[s.id] as g (g.key)}
            {@const id = s.id + g.key}
            {@const v = via(g)}
            {@const owner = from(g)}
            <a
              class="row"
              id="sr-{id}"
              href={groupHref(g, s.id)}
              role="option"
              aria-selected={rows[sel]?.id === id}
              data-sel={rows[sel]?.id === id}
              onmousemove={() => (sel = indexOf(id))}
              onclick={(e) => (e.preventDefault(), go(groupHref(g, s.id)))}
            >
              <span class="ic"><Icon name={s.id === 'chords' ? 'grid' : s.id === 'lyrics' ? 'mic' : songIcon(g)} size={16} /></span>
              <span class="main">
                <span class="t"><Marked text={g.title_hl || g.title} /></span>
                <span class="sub">
                  <span class="artist"><Marked text={g.artist_hl || g.artist} /></span>
                  {#if v}
                    <span class="via" style:--h={groupHue(v[0])}><span class="gdot">{v[0].emoji}</span>{viaLabel(v)}</span>
                  {:else if owner}
                    <span class="via plain"><Icon name="users" size={11} /> {personName(owner)}</span>
                  {/if}
                </span>
                {#if g.snippet}
                  <span class="snip" class:chords={s.id === 'chords'}><Marked text={g.snippet} /></span>
                {/if}
                {#if chrome.phone && g.versions.length > 1}
                  <span class="chips inline">{@render chips(g)}</span>
                {/if}
              </span>
              {#if !chrome.phone}<span class="chips">{@render chips(g)}</span>{/if}
            </a>
          {/each}
        {/if}
      {/each}

      {#if res.setlists.length}
        <div class="sec"><span>Setlists</span></div>
        {#each res.setlists as l (l.id)}
          {@const id = 'l' + l.id}
          <a class="row" id="sr-{id}" href="/setlists/{l.id}" role="option" aria-selected={rows[sel]?.id === id} data-sel={rows[sel]?.id === id}
            onmousemove={() => (sel = indexOf(id))} onclick={(e) => (e.preventDefault(), go(`/setlists/${l.id}`))}>
            <span class="ic"><Icon name="list" size={16} /></span>
            <span class="main">
              <span class="t"><Marked text={l.name_hl || l.name} /></span>
              <span class="sub">
                {l.song_count} {l.song_count === 1 ? 'song' : 'songs'}{#if l.contains} · has <b>{l.contains}</b>{/if}
                {#if l.via_groups?.length}<span class="via" style:--h={groupHue(l.via_groups[0])}>{viaLabel(l.via_groups)}</span>
                {:else if l.access !== 'owner'}<span class="via plain">{personName(l.owner)}</span>{/if}
              </span>
            </span>
          </a>
        {/each}
      {/if}

      {#if res.artists.length}
        <div class="sec"><span>Artists</span></div>
        {#each res.artists as a (a.id)}
          {@const id = 'a' + a.id}
          <a class="row" id="sr-{id}" href="/artists/{a.id}" role="option" aria-selected={rows[sel]?.id === id} data-sel={rows[sel]?.id === id}
            onmousemove={() => (sel = indexOf(id))} onclick={(e) => (e.preventDefault(), go(`/artists/${a.id}`))}>
            <span class="ic avatar"><ArtistAvatar name={a.name} src={a.image_url} size={30} /></span>
            <span class="main">
              <span class="t"><Marked text={a.name_hl || a.name} /></span>
              <span class="sub">{a.song_count} {a.song_count === 1 ? 'version' : 'versions'}</span>
            </span>
          </a>
        {/each}
      {/if}

      {#if res.bands.length}
        <div class="sec"><span>Bands</span></div>
        {#each res.bands as b (b.id)}
          {@const id = 'b' + b.id}
          <a class="row" id="sr-{id}" href="/bands/{b.id}" role="option" aria-selected={rows[sel]?.id === id} data-sel={rows[sel]?.id === id}
            onmousemove={() => (sel = indexOf(id))} onclick={(e) => (e.preventDefault(), go(`/bands/${b.id}`))}>
            <span class="ic avatar"><GroupAvatar group={b} size={30} /></span>
            <span class="main">
              <span class="t"><Marked text={b.name_hl || b.name} /></span>
              <span class="sub">{b.member_count} {b.member_count === 1 ? 'member' : 'members'}</span>
            </span>
          </a>
        {/each}
      {/if}

      {#if res.notes.length}
        <div class="sec"><span>Your notes</span></div>
        {#each res.notes as n (n.song_id)}
          {@const id = 'n' + n.song_id}
          <a class="row" id="sr-{id}" href="/song/{n.song_id}" role="option" aria-selected={rows[sel]?.id === id} data-sel={rows[sel]?.id === id}
            onmousemove={() => (sel = indexOf(id))} onclick={(e) => (e.preventDefault(), go(`/song/${n.song_id}`))}>
            <span class="ic"><Icon name="pencil" size={15} /></span>
            <span class="main">
              <span class="t">{n.title}<span class="muted"> · {n.artist}</span></span>
              <span class="snip"><Marked text={n.snippet} /></span>
            </span>
          </a>
        {/each}
      {/if}
    {/if}
  </div>

  {#if !chrome.phone}
    <div class="foot">
      <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
      <span><kbd>↵</kbd> open</span>
      <span><kbd>esc</kbd> close</span>
      <span class="grow"></span>
      <span class="muted">{isMac ? '⌘' : 'Ctrl+'}K or <kbd>/</kbd> anywhere</span>
    </div>
  {/if}
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 90;
    background: rgb(0 0 0 / 0.38);
    backdrop-filter: blur(3px);
    -webkit-backdrop-filter: blur(3px);
    animation: fade 0.14s ease-out;
  }
  .palette {
    position: fixed;
    z-index: 91;
    top: 11vh;
    left: 50%;
    width: min(680px, calc(100vw - 32px));
    max-height: min(640px, 78vh);
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    background: var(--surface);
    border-radius: 18px;
    box-shadow:
      0 24px 70px rgb(0 0 0 / 0.35),
      0 0 0 1px color-mix(in srgb, var(--line) 70%, transparent);
    overflow: hidden;
    animation: pop 0.16s cubic-bezier(0.2, 0.9, 0.3, 1.2);
  }
  .palette:focus {
    outline: none;
  }
  /* Phones: the whole screen, sized to what the keyboard leaves. */
  .palette.phone {
    inset: 0 0 auto 0;
    top: 0;
    left: 0;
    width: 100%;
    height: 100dvh;
    max-height: none;
    transform: none;
    border-radius: 0;
    box-shadow: none;
    padding-top: env(safe-area-inset-top);
    animation: rise 0.18s ease-out;
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: translateX(-50%) translateY(-6px) scale(0.985);
    }
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(14px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .palette,
    .backdrop {
      animation: none;
    }
  }

  .bar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 16px 10px max(16px, env(safe-area-inset-left));
  }
  .lead {
    display: grid;
    place-items: center;
    color: var(--accent);
    flex: none;
  }
  .lead.spin {
    animation: breathe 0.9s ease-in-out infinite alternate;
  }
  @keyframes breathe {
    to {
      opacity: 0.35;
    }
  }
  input {
    flex: 1;
    min-width: 0;
    height: 40px;
    border: 0;
    outline: none;
    background: transparent;
    font-size: 18px;
    font-weight: 500;
    letter-spacing: -0.01em;
  }
  input::placeholder {
    color: var(--muted);
    font-weight: 400;
  }
  input::-webkit-search-cancel-button {
    display: none;
  }
  .clear {
    all: unset;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    color: var(--muted);
    background: var(--surface-2);
    cursor: pointer;
  }
  .cancel {
    all: unset;
    padding: 8px 2px 8px 6px;
    color: var(--accent);
    font-weight: 600;
    font-size: 16px;
    cursor: pointer;
  }
  .esc {
    color: var(--muted);
  }

  .scopes {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 16px 12px;
    flex-wrap: wrap;
    row-gap: 8px;
    scrollbar-width: none;
    border-bottom: 1px solid var(--line);
  }
  .scopes::-webkit-scrollbar {
    display: none;
  }
  .scope {
    all: unset;
    display: inline-block;
    line-height: 1.5;
    flex: none;
    padding: 4px 11px;
    border-radius: 999px;
    font-size: 12.5px;
    font-weight: 550;
    color: var(--muted);
    background: var(--surface-2);
    cursor: pointer;
    transition: background 0.12s, color 0.12s;
  }
  .scope:hover {
    color: var(--text);
  }
  .scope.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .scope:focus-visible {
    outline: 2px solid var(--accent);
  }
  .offline {
    flex: none;
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 550;
    color: var(--accent);
    background: var(--accent-soft);
  }

  .body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 4px 8px 10px;
    -webkit-overflow-scrolling: touch;
  }
  .palette.phone .body {
    padding-bottom: calc(14px + env(safe-area-inset-bottom));
  }
  .sec {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding: 12px 10px 4px;
    font-size: 11.5px;
    font-weight: 650;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    box-sizing: border-box;
    padding: 8px 10px;
    border: 0;
    border-radius: 12px;
    background: none;
    text-align: left;
    text-decoration: none;
    color: inherit;
    cursor: pointer;
    font: inherit;
    -webkit-tap-highlight-color: transparent;
  }
  .row.compact {
    padding: 6px 10px;
  }
  .row[data-sel='true'] {
    background: var(--surface-2);
  }
  .row[data-sel='true'] .ic {
    color: var(--accent);
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    background: var(--surface-2);
    color: var(--muted);
    transition: color 0.12s;
  }
  .row[data-sel='true'] .ic:not(.avatar) {
    background: var(--accent-soft);
  }
  .ic.avatar {
    background: none;
    border-radius: 50%;
    overflow: hidden;
  }
  .row.compact .ic {
    width: 28px;
    height: 28px;
    background: none;
  }
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .t {
    font-weight: 600;
    font-size: 14.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    font-size: 13px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
  }
  .artist {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .via {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    padding: 0 7px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 550;
    background: hsl(var(--h, 24) 60% 55% / 0.14);
    color: hsl(var(--h, 24) 55% 50%);
  }
  .via.plain {
    background: var(--surface-2);
    color: var(--muted);
  }
  .gdot:empty {
    display: none;
  }
  .snip {
    margin-top: 3px;
    font-size: 13px;
    line-height: 1.4;
    color: color-mix(in srgb, var(--text) 78%, var(--muted));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .snip.chords {
    font-family: var(--font-mono);
    font-size: 12.5px;
    color: var(--chord);
  }
  .chips {
    flex: none;
    display: flex;
    gap: 4px;
  }
  .chip {
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 550;
    background: var(--surface-2);
    color: var(--muted);
  }
  .chip .n {
    margin-left: 4px;
    opacity: 0.7;
  }
  .tips {
    padding: 12px 10px 6px;
    color: var(--muted);
    font-size: 13.5px;
  }
  .tips p {
    margin: 0 0 10px;
  }
  .syntax {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  code {
    font: 12px var(--font-mono);
    padding: 2px 6px;
    border-radius: 6px;
    background: var(--surface-2);
    color: var(--text);
  }
  .link {
    all: unset;
    color: var(--accent);
    cursor: pointer;
    font-weight: 550;
    text-transform: none;
    letter-spacing: 0;
  }
  .link.strong {
    font-weight: 700;
  }
  .link:focus-visible {
    outline: 2px solid var(--accent);
  }
  .fuzzy {
    margin: 8px 6px 2px;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--accent-soft);
    font-size: 14px;
  }
  .none {
    padding: 34px 16px;
    text-align: center;
  }
  .none .big {
    margin: 0 0 6px;
    font-weight: 600;
  }
  .none p {
    margin: 0;
  }
  .note {
    padding: 16px 10px;
  }
  .err {
    color: var(--danger);
  }
  .foot {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 9px 16px;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--muted);
  }
  .foot kbd {
    margin-right: 3px;
  }
  .grow {
    flex: 1;
  }

  /* Phones: bigger rows for thumbs; chips under the text. */
  .palette.phone .row {
    padding: 11px 10px;
    align-items: flex-start;
  }
  .chips.inline {
    margin-top: 6px;
    flex-wrap: wrap;
  }
  .palette.phone .t {
    font-size: 16px;
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .palette.phone .sub {
    font-size: 14px;
  }
  .palette.phone .snip {
    font-size: 14px;
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .palette.phone .ic {
    width: 38px;
    height: 38px;
  }
  .palette.phone input {
    font-size: 17px;
  }
</style>
