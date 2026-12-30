<script lang="ts">
  // A song on the home screen: a big tile with its cover (the recording's
  // album art, else the artist's picture, else a soft gradient) for Continue
  // and Favorites, or a compact row for the lists.
  import type { HomeSong } from '../../lib/api';
  import { hueOf, prefBadges } from '../../lib/home';
  import { typeLabel } from '../../lib/library';
  import { initials } from '../../lib/artists';
  import { groupHue, viaLabel } from '../../lib/groups';

  let {
    song,
    href,
    variant = 'tile',
    meta = '',
    big = false,
  }: { song: HomeSong; href: string; variant?: 'tile' | 'row'; meta?: string; big?: boolean } = $props();

  let coverFailed = $state(false);
  let imageFailed = $state(false);
  let src = $derived(song.cover && !coverFailed ? song.cover + '?size=300' : song.image && !imageFailed ? song.image : '');
  let isCover = $derived(!!song.cover && !coverFailed);
  function onerror() {
    if (isCover) coverFailed = true;
    else imageFailed = true;
  }
  let hue = $derived(hueOf(song.artist || song.title));
  let badges = $derived(prefBadges(song));
  let kind = $derived(typeLabel(song.type));
  let band = $derived(song.access !== 'owner' && song.via_groups?.length ? song.via_groups : null);
</script>

<a {href} class={variant} class:big aria-label="{song.title}{song.artist ? ' by ' + song.artist : ''}">
  <span class="art" class:photo={!!src && !isCover} style:--h={hue}>
    {#if src}
      <img {src} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" {onerror} />
    {:else}
      <span class="glyph" aria-hidden="true">{initials(song.title) || '♪'}</span>
    {/if}
    {#if variant === 'tile'}
      {#if kind}<span class="chip kind">{kind}</span>{/if}
      {#if badges.length}
        <span class="chips">{#each badges as b}<span class="chip">{b}</span>{/each}</span>
      {/if}
    {/if}
  </span>
  <span class="text">
    <span class="title">{song.title}</span>
    <span class="artist">{song.artist || 'Unknown artist'}</span>
    {#if meta || band || (variant === 'row' && (badges.length || kind))}
      <span class="meta">
        {#if band}<span class="via" style:--g={groupHue(band[0])}>{band[0].emoji ? band[0].emoji + ' ' : ''}{viaLabel(band)}</span>{/if}
        {#if meta}<span>{meta}</span>{/if}
        {#if variant === 'row'}
          {#if kind}<span class="tag">{kind}</span>{/if}
          {#each badges as b}<span class="tag">{b}</span>{/each}
        {/if}
      </span>
    {/if}
  </span>
</a>

<style>
  a {
    text-decoration: none;
    color: inherit;
    -webkit-tap-highlight-color: transparent;
    touch-action: manipulation;
  }
  a:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
    border-radius: 16px;
  }
  .art {
    position: relative;
    display: grid;
    place-items: center;
    overflow: hidden;
    background:
      radial-gradient(120% 90% at 15% 10%, hsl(var(--h) 55% 46% / 0.9), transparent 60%),
      radial-gradient(110% 90% at 90% 100%, hsl(calc(var(--h) + 50) 50% 34% / 0.95), transparent 65%),
      hsl(calc(var(--h) + 20) 30% 20%);
    color: hsl(var(--h) 70% 92% / 0.9);
    flex: none;
  }
  :global(:root[data-theme='light']) .art {
    background:
      radial-gradient(120% 90% at 15% 10%, hsl(var(--h) 70% 82%), transparent 60%),
      radial-gradient(110% 90% at 90% 100%, hsl(calc(var(--h) + 50) 60% 74%), transparent 65%),
      hsl(calc(var(--h) + 20) 45% 88%);
    color: hsl(var(--h) 45% 26% / 0.75);
  }
  .art img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  /* Artist photos: a soft scrim so the chips stay legible. */
  .art.photo::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(180deg, rgb(0 0 0 / 0.18), transparent 35%, transparent 60%, rgb(0 0 0 / 0.35));
  }
  .glyph {
    font: 700 clamp(22px, 30%, 46px) / 1 var(--font-ui);
    letter-spacing: -0.03em;
  }
  .chip {
    padding: 2px 7px;
    border-radius: 999px;
    background: rgb(14 15 18 / 0.55);
    -webkit-backdrop-filter: blur(8px);
    backdrop-filter: blur(8px);
    color: #fff;
    font: 650 10.5px/1.5 var(--font-ui);
    letter-spacing: 0.02em;
    white-space: nowrap;
  }
  .chip.kind {
    position: absolute;
    z-index: 1;
    top: 8px;
    left: 8px;
  }
  .chips {
    position: absolute;
    z-index: 1;
    left: 8px;
    bottom: 8px;
    display: flex;
    gap: 4px;
  }
  .chips .chip {
    background: color-mix(in srgb, var(--accent) 88%, black);
  }
  .text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .title,
  .artist {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title {
    font-weight: 620;
    letter-spacing: -0.01em;
  }
  .artist,
  .meta {
    color: var(--muted);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 8px;
    font-size: 12px;
  }
  .via {
    color: hsl(var(--g) 55% 62%);
    font-weight: 600;
  }
  :global(:root[data-theme='light']) .via {
    color: hsl(var(--g) 55% 36%);
  }
  .tag {
    padding: 0 6px;
    border-radius: 999px;
    background: var(--surface-2);
    font-weight: 600;
    font-size: 11px;
  }

  /* ---- Tile ---- */
  .tile {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
  }
  .tile .art {
    aspect-ratio: 1;
    border-radius: 16px;
    box-shadow: 0 8px 22px rgb(0 0 0 / 0.16);
    transition: transform 0.18s ease, box-shadow 0.18s ease;
  }
  :global(:root[data-theme='light']) .tile .art {
    box-shadow: 0 6px 18px rgb(60 40 20 / 0.1);
  }
  .tile:hover .art {
    transform: translateY(-2px);
    box-shadow: 0 12px 28px rgb(0 0 0 / 0.22);
  }
  .tile:active .art {
    transform: scale(0.98);
  }
  .tile .text {
    padding: 0 2px;
    line-height: 1.3;
  }
  .tile .title {
    font-size: 14.5px;
  }
  .tile .artist {
    font-size: 13px;
  }
  .tile .meta {
    margin-top: 2px;
  }
  .tile.big .title {
    font-size: 15.5px;
  }

  /* ---- Row ---- */
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px;
    margin: 0 -8px;
    border-radius: 14px;
    transition: background 0.15s;
    min-height: 60px;
  }
  .row:hover {
    background: var(--surface-2);
  }
  .row:active {
    background: var(--hover);
  }
  .row .art {
    width: 48px;
    height: 48px;
    border-radius: 11px;
  }
  .row .glyph {
    font-size: 17px;
  }
  .row .text {
    flex: 1;
    line-height: 1.3;
  }
  .row .title {
    font-size: 15px;
  }
  .row .artist {
    font-size: 13px;
  }
  @media (prefers-reduced-motion: reduce) {
    .tile .art {
      transition: none;
    }
  }
</style>
