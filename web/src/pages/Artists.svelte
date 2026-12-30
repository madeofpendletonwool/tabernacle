<script lang="ts">
  import { untrack } from 'svelte';
  import type { Artist } from '../lib/artists';
  import * as data from '../lib/offline/data.svelte';
  import ArtistAvatar from '../components/ArtistAvatar.svelte';

  // Artists of every song I can see, from the saved copy first.
  let list = $state<Artist[] | null>(null);
  let error = $state('');
  let q = $state(localStorage.getItem('sg.artists.q') ?? '');
  data.artists((l) => (list = l)).catch((e) => (error = (e as Error).message));
  const seen = data.net.revision;
  $effect(() => {
    if (data.net.revision !== seen) untrack(() => data.artists((l) => (list = l), false).catch(() => {}));
  });
  $effect(() => localStorage.setItem('sg.artists.q', q));

  const fold = (s: string) => s.toLocaleLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  let shown = $derived.by(() => {
    const terms = fold(q).split(/\s+/).filter(Boolean);
    return (list ?? []).filter((a) => terms.every((t) => fold(a.name).includes(t) || a.genres.some((g) => fold(g).includes(t))));
  });
</script>

<div class="page">
  <div class="head">
    <h1>Artists</h1>
    {#if list}<span class="muted">{list.length}</span>{/if}
  </div>
  {#if list && list.length > 6}
    <input class="input search" type="search" placeholder="Search artists or genres…" bind:value={q} aria-label="Search artists" />
  {/if}

  {#if error}
    <p class="empty">Couldn't load artists: {error}</p>
  {:else if list && list.length === 0}
    <div class="empty">
      <p>No artists yet.</p>
      <p class="small">
        Songs you import or write show up here by artist. To bring in a whole artist, open their page on Ultimate Guitar and
        click the <a href="/import">Send to Tabernacle</a> bookmark.
      </p>
    </div>
  {:else if list && shown.length === 0}
    <p class="empty">No artist matches “{q}”.</p>
  {:else if list}
    <ul class="grid">
      {#each shown as a (a.id)}
        <li>
          <a href="/artists/{a.id}" class="card">
            <ArtistAvatar name={a.name} src={a.image_url} size={112} />
            <span class="name">{a.name}</span>
            <span class="count">{a.song_count} {a.song_count === 1 ? 'song' : 'songs'}</span>
          </a>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 16px;
  }
  .search {
    width: 100%;
    max-width: 420px;
    margin-bottom: 22px;
  }
  .small {
    font-size: 14px;
    max-width: 460px;
    margin: 8px auto 0;
  }
  .small a {
    color: var(--accent);
  }
  .grid {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 10px;
  }
  .card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding: 20px 10px 16px;
    border-radius: 16px;
    text-decoration: none;
    text-align: center;
    transition: background 0.15s;
  }
  .card:hover {
    background: var(--surface);
  }
  .card :global(.av) {
    margin-bottom: 10px;
    transition: transform 0.2s;
  }
  .card:hover :global(.av) {
    transform: scale(1.04);
  }
  .name {
    font-weight: 600;
    line-height: 1.25;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .count {
    font-size: 13px;
    color: var(--muted);
  }
  @media (max-width: 560px) {
    .grid {
      grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
      gap: 4px;
    }
    .card {
      padding: 14px 6px 12px;
    }
    .card :global(.av) {
      width: 88px !important;
      height: 88px !important;
    }
  }
</style>
