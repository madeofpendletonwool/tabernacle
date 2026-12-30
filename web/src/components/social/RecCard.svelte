<script lang="ts">
  // A recommended song with why: a tile for the home screen's shelf, a row
  // with every reason, "Add" and "Not interested" on the For you tab.
  import { api, type Rec } from '../../lib/api';
  import { hueOf } from '../../lib/home';
  import { initials } from '../../lib/artists';
  import { typeLabel } from '../../lib/library';
  import { recReasons } from '../../lib/social';
  import Icon from '../Icon.svelte';

  let {
    rec,
    now,
    variant = 'row',
    online = true,
    ondismiss,
  }: { rec: Rec; now: Date; variant?: 'tile' | 'row'; online?: boolean; ondismiss?: (artist: boolean) => void } = $props();

  let s = $derived(rec.song);
  let why = $derived(recReasons(rec, now));
  let imgFailed = $state(false);
  let src = $derived(s.cover && !imgFailed ? s.cover + '?size=300' : s.image && !imgFailed ? s.image : '');
  let lead = $derived(rec.reasons[0]?.kind ?? 'source');
  let icon = $derived(
    ({ gig: 'flag', friend_favs: 'heart', friend_practice: 'guitar', top_artist: 'mic', fav_artist: 'star', chords_known: 'check', one_new_chord: 'sparkle', new: 'sparkle' } as Record<string, string>)[lead] ?? 'users',
  );

  let added = $state(0);
  let adding = $state(false);
  let menu = $state(false);
  async function add() {
    adding = true;
    try {
      added = (await api.copySong(s.id)).id;
    } catch (e) {
      alert("Couldn't add it: " + (e as Error).message);
    }
    adding = false;
  }
</script>

{#if variant === 'tile'}
  <a class="tile" href="/song/{s.id}" aria-label="{s.title} by {s.artist}. {why.lead}">
    <span class="art" style:--h={hueOf(s.artist || s.title)}>
      {#if src}<img {src} alt="" loading="lazy" referrerpolicy="no-referrer" onerror={() => (imgFailed = true)} />{:else}<span class="glyph">{initials(s.title) || '♪'}</span>{/if}
    </span>
    <span class="title">{s.title}</span>
    <span class="artist">{s.artist || 'Unknown artist'}</span>
    <span class="why"><Icon name={icon} size={11} />{why.lead}</span>
  </a>
{:else}
  <div class="row">
    <a class="main" href="/song/{s.id}">
      <span class="art sm" style:--h={hueOf(s.artist || s.title)}>
        {#if src}<img {src} alt="" loading="lazy" referrerpolicy="no-referrer" onerror={() => (imgFailed = true)} />{:else}<span class="glyph">{initials(s.title) || '♪'}</span>{/if}
      </span>
      <span class="text">
        <span class="title">{s.title}</span>
        <span class="artist">{s.artist || 'Unknown artist'}{s.type ? ' · ' + typeLabel(s.type) : ''}{rec.versions > 1 ? ` · ${rec.versions} versions` : ''}</span>
        <span class="why"><Icon name={icon} size={12} />{why.lead}</span>
        {#if why.more.length || why.source}
          <span class="more">{[...why.more, why.source].filter(Boolean).join(' · ')}</span>
        {/if}
      </span>
    </a>
    <span class="acts">
      {#if added}
        <a class="pill done" href="/song/{added}"><Icon name="check" size={14} /> Added</a>
      {:else}
        <button class="pill" onclick={add} disabled={!online || adding} title={online ? 'Add a copy to my library' : 'Offline'}><Icon name="plus" size={14} /> Add</button>
      {/if}
      {#if ondismiss}
        <span class="menu-wrap">
          <button class="ic" onclick={() => (menu = !menu)} aria-label="Not interested" aria-haspopup="menu" aria-expanded={menu} disabled={!online}
            ><Icon name="more" size={16} /></button
          >
          {#if menu}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <div class="scrim" onclick={() => (menu = false)}></div>
            <div class="menu" role="menu">
              <button role="menuitem" onclick={() => ((menu = false), ondismiss(false))}>Not interested</button>
              {#if s.artist}<button role="menuitem" onclick={() => ((menu = false), ondismiss(true))}>Less from {s.artist}</button>{/if}
            </div>
          {/if}
        </span>
      {/if}
    </span>
  </div>
{/if}

<style>
  .tile {
    display: flex;
    flex-direction: column;
    min-width: 0;
    color: inherit;
    text-decoration: none;
  }
  .art {
    position: relative;
    display: grid;
    place-items: center;
    aspect-ratio: 1;
    overflow: hidden;
    border-radius: 16px;
    background: linear-gradient(140deg, hsl(var(--h) 48% 48%), hsl(calc(var(--h) + 40) 42% 30%));
    color: #fff;
    margin-bottom: 8px;
    transition: transform 0.15s;
  }
  .tile:hover .art {
    transform: translateY(-2px);
  }
  .art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .glyph {
    font: 700 26px var(--font-ui);
    opacity: 0.9;
  }
  .art.sm {
    flex: none;
    width: 56px;
    height: 56px;
    margin: 0;
    border-radius: 14px;
  }
  .art.sm .glyph {
    font-size: 17px;
  }
  .title,
  .artist {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .title {
    font-weight: 620;
    font-size: 14px;
  }
  .artist {
    color: var(--muted);
    font-size: 12.5px;
  }
  .why {
    display: flex;
    align-items: flex-start;
    gap: 5px;
    margin-top: 4px;
    color: var(--accent);
    font-size: 12.5px;
    font-weight: 550;
    line-height: 1.3;
  }
  .why :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .tile .why {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .tile .why :global(svg) {
    display: inline;
    vertical-align: -1px;
    margin-right: 4px;
  }
  .more {
    margin-top: 2px;
    color: var(--muted);
    font-size: 12.5px;
    line-height: 1.35;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px;
    border-radius: 16px;
    transition: background 0.15s;
  }
  .row:hover {
    background: var(--surface);
  }
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 14px;
    color: inherit;
    text-decoration: none;
  }
  .text {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .acts {
    flex: none;
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .pill {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 32px;
    padding: 0 12px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font: 600 13px var(--font-ui);
    cursor: pointer;
    text-decoration: none;
  }
  .pill.done {
    background: var(--good-soft);
    color: var(--good);
  }
  .pill:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .ic {
    all: unset;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    color: var(--muted);
    cursor: pointer;
  }
  .ic:hover {
    background: var(--surface-2);
  }
  .ic:disabled {
    opacity: 0.4;
  }
  .pill:focus-visible,
  .ic:focus-visible {
    outline: 2px solid var(--accent);
  }
  .menu-wrap {
    position: relative;
  }
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 40;
  }
  .menu {
    position: absolute;
    right: 0;
    top: 38px;
    z-index: 41;
    min-width: 190px;
    padding: 6px;
    border-radius: 14px;
    background: var(--surface);
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.2),
      0 14px 40px rgb(0 0 0 / 0.3);
  }
  .menu button {
    all: unset;
    display: block;
    width: 100%;
    box-sizing: border-box;
    padding: 10px 12px;
    border-radius: 10px;
    font-size: 14px;
    cursor: pointer;
  }
  .menu button:hover {
    background: var(--surface-2);
  }
  @media (max-width: 640px) {
    .row {
      padding: 10px 0;
      align-items: flex-start;
    }
    .main {
      gap: 12px;
    }
    .art.sm {
      width: 52px;
      height: 52px;
    }
    .acts {
      flex-direction: column-reverse;
      align-items: flex-end;
    }
  }
</style>
