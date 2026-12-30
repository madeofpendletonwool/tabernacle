<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { api } from '../lib/api';
  import { artistFacts, artistLinks, versionLabel, type ArtistDetail } from '../lib/artists';
  import { partOf } from '../lib/parts';
  import { auth } from '../lib/auth.svelte';
  import * as data from '../lib/offline/data.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import ArtistAvatar from '../components/ArtistAvatar.svelte';
  import Icon from '../components/Icon.svelte';
  import Marked from '../components/search/Marked.svelte';
  import { foldText, groupHref, type SearchGroup } from '../lib/search';
  import { openSearch, runSearch } from '../lib/search.svelte';

  let props: { id: number } = $props();
  const id = untrack(() => props.id);

  let a = $state<ArtistDetail | null>(null);
  let error = $state('');
  const load = () =>
    data
      .artist(id, (d) => {
        a = d;
        document.title = `${d.name} — Tabernacle`;
      })
      .catch((e) => (error = (e as Error).message));
  load();
  onDestroy(() => (document.title = 'Tabernacle'));

  let online = $derived(canReachServer());
  let facts = $derived(a ? artistFacts(a) : '');
  let links = $derived(a ? artistLinks(a) : []);
  let bioOpen = $state(false);
  let ugHref = $derived(
    a ? a.ug_url || 'https://www.ultimate-guitar.com/search.php?search_type=bands&value=' + encodeURIComponent(a.name) : '',
  );

  // Admins can look the artist up again now rather than in 30 days.
  let refreshing = $state(false);
  let refreshMsg = $state('');
  async function refresh() {
    if (!a) return;
    refreshing = true;
    refreshMsg = '';
    const before = a.enriched_at;
    try {
      await api.refreshArtist(id);
      refreshMsg = 'Looking it up…';
      // MusicBrainz allows one request a second, so this takes a few seconds.
      for (let i = 0; i < 20 && a?.enriched_at === before; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        a = await api.getArtist(id, { limit: data.ARTIST_PAGE });
      }
      refreshMsg = a?.enriched_at === before ? 'Still working on it; check back in a minute.' : 'Updated.';
      if (a?.enriched_at !== before) load();
    } catch (e) {
      refreshMsg = (e as Error).message;
    }
    refreshing = false;
  }

  // ---- Searching this artist's songs ----
  // Titles filter at once, here (offline too); lyrics and chords come from
  // the search (the server's, or the saved songs offline), scoped to this artist.
  let sq = $state('');
  let deep = $state<{ q: string; hits: Map<number, { g: SearchGroup; section: 'lyrics' | 'chords' }> } | null>(null);
  let searching = $state(false);
  let seq = 0;
  $effect(() => {
    const query = sq.trim();
    if (!query) {
      deep = null;
      searching = false;
      return;
    }
    searching = true;
    const n = ++seq;
    const t = setTimeout(async () => {
      try {
        const r = await runSearch(query, { artistId: id, limit: 50 });
        if (n !== seq) return;
        const hits = new Map<number, { g: SearchGroup; section: 'lyrics' | 'chords' }>();
        for (const section of ['lyrics', 'chords'] as const)
          for (const g of r[section]) for (const v of g.versions) if (!hits.has(v.id)) hits.set(v.id, { g, section });
        deep = { q: query, hits };
      } catch {
        if (n === seq) deep = null;
      } finally {
        if (n === seq) searching = false;
      }
    }, 140);
    return () => clearTimeout(t);
  });
  // A big artist comes a page of songs at a time; searching asks the server
  // for title matches among the rest.
  let total = $derived(a ? (a.groups_total ?? a.groups.length) : 0);
  let loadingMore = $state(false);
  async function more() {
    if (!a || loadingMore) return;
    loadingMore = true;
    try {
      const next = await api.getArtist(id, { limit: data.ARTIST_PAGE, offset: a.groups.length });
      const have = new Set(a.groups.map((g) => g.key));
      a.groups = [...a.groups, ...next.groups.filter((g) => !have.has(g.key))];
    } catch (e) {
      if (!(e instanceof Error)) throw e;
    }
    loadingMore = false;
  }
  let remote = $state<ArtistDetail['groups']>([]);
  $effect(() => {
    const query = sq.trim();
    remote = [];
    if (!query || !a || a.groups.length >= total || !online) return;
    const t = setTimeout(() => {
      api.getArtist(id, { q: query, limit: 100 }).then(
        (d) => {
          if (sq.trim() === query) remote = d.groups;
        },
        () => {},
      );
    }, 160);
    return () => clearTimeout(t);
  });
  let terms = $derived(foldText(sq).split(/\s+/).filter((w) => w && !w.includes(':')));
  let shownGroups = $derived.by(() => {
    if (!a) return [];
    if (!sq.trim()) return a.groups.map((g) => ({ g, hit: null }));
    const out = [];
    const have = new Set(a.groups.map((g) => g.key));
    for (const g of [...a.groups, ...remote.filter((g) => !have.has(g.key))]) {
      const titleHit = terms.length > 0 && g.versions.some((v) => terms.every((t) => foldText(v.title).includes(t)));
      const hit = g.versions.map((v) => deep?.hits.get(v.id)).find(Boolean) ?? null;
      if (titleHit || hit) out.push({ g, hit: titleHit ? null : hit });
    }
    return out;
  });

  async function dismissFailures() {
    if (!a) return;
    try {
      await api.dismissFailures(id);
      a.failures = [];
    } catch (e) {
      alert((e as Error).message);
    }
  }
</script>

{#if error}
  <div class="page"><p class="empty">Couldn't load this artist: {error}</p></div>
{:else if !a}
  <div class="page"><p class="muted">Loading…</p></div>
{:else}
  <div class="page">
    <a href="/artists" class="back muted"><Icon name="chevron-left" size={14} /> Artists</a>

    <header class="hero">
      <ArtistAvatar name={a.name} src={a.image_url} size={148} />
      <div class="who">
        <h1>{a.name}</h1>
        {#if facts || a.kind}
          <div class="facts">{facts}{#if a.kind && a.kind !== 'Person' && a.kind !== 'Other'}{facts ? ' · ' : ''}{a.kind}{/if}</div>
        {/if}
        {#if a.genres.length}
          <div class="genres">
            {#each a.genres as g}<span class="genre">{g}</span>{/each}
          </div>
        {/if}
        {#if links.length}
          <div class="links">
            {#each links as l}
              <a href={l.url} target="_blank" rel="noreferrer external" class="link">{l.kind === 'homepage' ? 'Website' : l.label}<Icon name="external" size={11} /></a>
            {/each}
          </div>
        {/if}
      </div>
    </header>

    {#if a.bio}
      <section class="bio">
        <p class:clamped={!bioOpen}>{a.bio}</p>
        <div class="bio-foot">
          {#if a.bio.length > 320 && !bioOpen}<button class="more" onclick={() => (bioOpen = true)}>More</button>{/if}
          {#if a.wikipedia_url}<a href={a.wikipedia_url} target="_blank" rel="noreferrer external" class="more">Read more on Wikipedia →</a>{/if}
        </div>
        <p class="attrib">
          From <a href={a.wikipedia_url || 'https://en.wikipedia.org'} target="_blank" rel="noreferrer external">Wikipedia</a>, under
          <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer external">CC BY-SA 4.0</a
          >{#if a.image_source === 'wikipedia'}. Photo from Wikimedia Commons{/if}.
        </p>
      </section>
    {/if}

    <section>
      <div class="sec-head">
        <h2>Songs</h2>
        <span class="muted">
          {a.song_count}
          {a.song_count === 1 ? 'song' : 'songs'}{#if a.version_count > a.song_count}&nbsp;· {a.version_count} versions{/if}
        </span>
      </div>
      {#if a.groups.length === 0}
        <p class="muted none">None of this artist's songs are in your library yet.</p>
      {:else}
        <div class="asearch">
          <label class="box">
            <Icon name="search" size={15} />
            <input type="search" bind:value={sq} placeholder="Search {a.name}'s songs, lyrics, chords…" aria-label="Search this artist's songs" enterkeyhint="search" />
            {#if searching}<span class="dots" aria-hidden="true"></span>{/if}
          </label>
          {#if sq.trim()}
            <div class="ameta">
              <span class="muted">{shownGroups.length} of {total} {total === 1 ? 'song' : 'songs'}</span>
              <button class="everywhere" onclick={() => openSearch(sq)}>Search all of Tabernacle →</button>
            </div>
          {/if}
        </div>
        {#if sq.trim() && shownGroups.length === 0 && !searching}
          <p class="muted none nomatch">No song by {a.name} has “{sq.trim()}” in its title, lyrics or chords.</p>
        {/if}
        <ul class="songs" class:hidden={sq.trim() !== '' && shownGroups.length === 0}>
          {#each shownGroups as { g, hit } (g.key)}
            <li class:has-hit={!!hit}>
              <a class="title" href="/song/{g.versions[0].id}?pick=1">{g.title}</a>
              <span class="versions">
                {#each g.versions as v (v.id)}
                  {@const l = versionLabel(v, g.versions)}
                  <a class="chip" href="/song/{v.id}" title={v.access !== 'owner' ? `Shared by ${v.owner.display_name || v.owner.username}` : ''}>
                    <Icon name={partOf(v.type)} size={12} />{l.type}{#if l.version}<span class="v">{l.version}</span>{/if}{#if l.rating}<span class="r">{l.rating}</span>{/if}
                    {#if v.favorite}<span class="fav" aria-label="Favorite">★</span>{/if}
                  </a>
                {/each}
              </span>
              {#if hit}
                <a class="hit" class:chords={hit.section === 'chords'} href={groupHref(hit.g, hit.section)}>
                  <Icon name={hit.section === 'chords' ? 'grid' : 'mic'} size={12} />
                  <span class="snip"><Marked text={hit.g.snippet} /></span>
                </a>
              {/if}
            </li>
          {/each}
        </ul>
        {#if !sq.trim() && a.groups.length < total}
          <button class="btn more" onclick={more} disabled={loadingMore || !online}>
            {loadingMore ? 'Loading…' : `Show more (${(total - a.groups.length).toLocaleString()} to go)`}
          </button>
        {/if}
      {/if}
    </section>

    {#if a.failures.length}
      <section class="fails">
        <div class="sec-head">
          <h2>{a.failures.length} couldn't be imported</h2>
          <button class="btn ghost" onclick={dismissFailures} disabled={!online}>Dismiss</button>
        </div>
        <p class="muted small">Open one on Ultimate Guitar and click the bookmark there to import it on its own.</p>
        <ul class="fail-list">
          {#each a.failures as f (f.ug_id)}
            <li>
              {#if f.url}
                <a href={f.url} target="_blank" rel="noreferrer external">{f.song || 'Tab ' + f.ug_id}</a>
              {:else}
                <span>{f.song || 'Tab ' + f.ug_id}</span>
              {/if}
              {#if f.type}<span class="muted"> · {f.type}</span>{/if}
              <span class="why">{f.error}</span>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <section class="import">
      <div>
        <h2>Import from Ultimate Guitar</h2>
        <p class="muted small">
          Open the artist's page there and click the <b>Send to Tabernacle</b> bookmark. Songs you already have are updated,
          never duplicated.
        </p>
      </div>
      <a class="btn primary" href={ugHref} target="_blank" rel="noreferrer external" class:disabled={!online} aria-disabled={!online}
        >Open on Ultimate Guitar <Icon name="external" size={13} /></a
      >
    </section>

    {#if auth.user?.is_admin}
      <div class="admin">
        <button class="btn ghost" onclick={refresh} disabled={refreshing || !online}><Icon name="refresh" size={13} /> Refresh details</button>
        {#if refreshMsg}<span class="muted small">{refreshMsg}</span>{:else if a.enriched_at}<span class="muted small"
            >Details looked up {new Date(a.enriched_at).toLocaleDateString()}</span
          >{/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .more {
    margin-top: 12px;
    width: 100%;
  }
  .back {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 13px;
    text-decoration: none;
    margin-bottom: 14px;
  }
  .back:hover {
    color: var(--text);
  }
  .hero {
    display: flex;
    gap: 28px;
    align-items: center;
    margin-bottom: 26px;
  }
  .who {
    min-width: 0;
  }
  h1 {
    font-size: 34px;
    letter-spacing: -0.02em;
    margin-bottom: 6px;
  }
  .facts {
    color: var(--muted);
    font-size: 14.5px;
  }
  .genres {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 12px;
  }
  .genre {
    padding: 3px 10px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 12.5px;
    font-weight: 500;
  }
  .links {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    margin-top: 14px;
  }
  .link {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 13.5px;
    color: var(--muted);
    text-decoration: none;
  }
  .link:hover {
    color: var(--text);
  }
  .bio {
    max-width: 720px;
    margin: 0 0 34px;
    padding: 18px 20px;
    border-radius: 14px;
    background: var(--surface);
  }
  .bio p {
    margin: 0;
    line-height: 1.6;
  }
  .clamped {
    display: -webkit-box;
    -webkit-line-clamp: 5;
    line-clamp: 5;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .bio-foot {
    display: flex;
    gap: 16px;
    margin-top: 10px;
  }
  .more {
    all: unset;
    cursor: pointer;
    color: var(--accent);
    font-size: 13.5px;
    font-weight: 500;
  }
  .more:hover {
    text-decoration: underline;
  }
  .attrib {
    margin-top: 10px !important;
    font-size: 12px;
    color: var(--muted);
  }
  .attrib a {
    color: inherit;
  }
  section {
    margin-bottom: 32px;
  }
  .sec-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 10px;
  }
  h2 {
    font-size: 18px;
    margin: 0;
    letter-spacing: -0.01em;
  }
  .none {
    margin: 0;
  }
  .songs {
    list-style: none;
    margin: 0;
    padding: 6px;
    border-radius: 14px;
    background: var(--surface);
  }
  .songs li {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 8px 10px;
    border-radius: 10px;
  }
  .songs li:hover {
    background: var(--surface-2);
  }
  .title {
    flex: 1;
    min-width: 0;
    font-weight: 600;
    text-decoration: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .versions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding: 0 10px;
    border-radius: 999px;
    background: var(--surface-2);
    font-size: 12.5px;
    font-weight: 500;
    text-decoration: none;
    white-space: nowrap;
    transition: background 0.15s, color 0.15s;
  }
  .songs li:hover .chip {
    background: var(--hover);
  }
  .chip:hover {
    background: var(--accent-soft) !important;
    color: var(--accent);
  }
  .chip .v {
    color: var(--muted);
  }
  .chip .r {
    color: var(--accent);
    font-size: 12px;
  }
  .chip .fav {
    color: var(--accent);
  }
  /* Searching the artist's songs: stays under the header while scrolling. */
  .asearch {
    position: sticky;
    top: calc(52px + env(safe-area-inset-top));
    z-index: 5;
    margin: 0 -8px 8px;
    padding: 8px;
    background: color-mix(in srgb, var(--bg) 88%, transparent);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
  }
  .box {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 40px;
    padding: 0 12px;
    border-radius: 12px;
    background: var(--surface);
    color: var(--muted);
    box-shadow: 0 0 0 1px var(--line);
    transition: box-shadow 0.15s;
  }
  .box:focus-within {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .box input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--text);
  }
  .dots {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    animation: pulse 0.8s ease-in-out infinite alternate;
  }
  @keyframes pulse {
    to {
      opacity: 0.2;
    }
  }
  .ameta {
    display: flex;
    align-items: baseline;
    gap: 12px;
    padding: 8px 4px 0;
    font-size: 13.5px;
  }
  .everywhere {
    all: unset;
    margin-left: auto;
    color: var(--accent);
    font-weight: 550;
    cursor: pointer;
  }
  .everywhere:hover {
    text-decoration: underline;
  }
  .everywhere:focus-visible {
    outline: 2px solid var(--accent);
    border-radius: 4px;
  }
  .nomatch {
    padding: 14px 4px;
  }
  .songs.hidden {
    display: none;
  }
  .songs li.has-hit {
    flex-wrap: wrap;
  }
  .hit {
    flex-basis: 100%;
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    margin-top: -2px;
    color: var(--muted);
    font-size: 13.5px;
    text-decoration: none;
  }
  .hit .snip {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: color-mix(in srgb, var(--text) 78%, var(--muted));
  }
  .hit.chords .snip {
    font-family: var(--font-mono);
    font-size: 12.5px;
    color: var(--chord);
  }
  .hit:hover .snip {
    color: var(--text);
  }
  .hit :global(mark) {
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 650;
    border-radius: 4px;
  }
  .fails .btn {
    margin-left: auto;
  }
  .small {
    font-size: 13.5px;
  }
  .fail-list {
    list-style: none;
    margin: 10px 0 0;
    padding: 6px 14px;
    border-radius: 14px;
    background: color-mix(in srgb, var(--danger) 8%, var(--surface));
  }
  .fail-list li {
    padding: 7px 0;
    font-size: 14px;
  }
  .fail-list a {
    color: var(--accent);
    font-weight: 500;
  }
  .why {
    display: block;
    font-size: 12.5px;
    color: var(--muted);
  }
  .import {
    display: flex;
    align-items: center;
    gap: 20px;
    padding: 18px 20px;
    border-radius: 14px;
    background: var(--surface);
  }
  .import > div {
    flex: 1;
  }
  .import h2 {
    font-size: 16px;
    margin-bottom: 4px;
  }
  .import p {
    margin: 0;
  }
  .import .disabled {
    opacity: 0.4;
    pointer-events: none;
  }
  .admin {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: -14px;
  }
  @media (max-width: 640px) {
    .hero {
      flex-direction: column;
      text-align: center;
      gap: 16px;
    }
    .genres,
    .links {
      justify-content: center;
    }
    h1 {
      font-size: 28px;
    }
    .songs li {
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
    }
    .versions {
      justify-content: flex-start;
    }
    .hit .snip {
      white-space: normal;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      line-clamp: 2;
      -webkit-box-orient: vertical;
    }
    .ameta {
      flex-wrap: wrap;
    }
    .import {
      flex-direction: column;
      align-items: flex-start;
    }
  }
</style>
