<script lang="ts">
  // An album in brief: on Write, and the current one on Home.
  import type { Album } from '../../../lib/write/album/types';
  import { timeLeft } from '../../../lib/write/album/goal';
  import Icon from '../../Icon.svelte';
  import Progress from './Progress.svelte';

  let { album, now = new Date() }: { album: Album; now?: Date } = $props();
  let left = $derived(timeLeft(album, now));
</script>

<a class="card" href="/write/albums/{album.id}">
  <div class="top">
    <span class="disc"><Icon name="disc" size={18} /></span>
    <span class="t"><b>{album.title}</b>{#if album.artist}<span class="muted">{album.artist}</span>{/if}</span>
    {#if left}<span class="left">{left}</span>{/if}
  </div>
  <Progress {album} />
</a>

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 13px 15px 15px;
    border-radius: 16px;
    background: var(--surface);
    text-decoration: none;
    transition: background 0.15s;
  }
  .card:hover {
    background: color-mix(in srgb, var(--surface) 60%, var(--surface-2));
  }
  .top {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .disc {
    display: grid;
    place-items: center;
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.3;
  }
  .t b,
  .t .muted {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .t .muted,
  .left {
    font-size: 12.5px;
  }
  .left {
    flex: none;
    color: var(--muted);
  }
</style>
