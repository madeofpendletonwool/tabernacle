<script lang="ts">
  // One card of the friend feed: who did what, the songs (a few, then "show
  // all"), the setlist, gig or band, and reactions. "Add" copies a friend's
  // song into my library (keeping where it came from); songs the owner only
  // lets friends see the title of have no link.
  import { api, personName, type FeedCard, type FeedSong } from '../../lib/api';
  import { formatGig, relTime } from '../../lib/home';
  import { hueOf } from '../../lib/home';
  import { typeLabel } from '../../lib/library';
  import { initials } from '../../lib/artists';
  import { REACTIONS, cardLine, cardSongs, profilePath, reactable, toggleReaction, who } from '../../lib/social';
  import Avatar from './Avatar.svelte';
  import Icon from '../Icon.svelte';

  let {
    card,
    me,
    now,
    online,
    compact = false,
    onchange,
  }: { card: FeedCard; me: number; now: Date; online: boolean; compact?: boolean; onchange?: (c: FeedCard) => void } = $props();

  let open = $state(false);
  let list = $derived(cardSongs(card, open));
  let added = $state<Record<number, number>>({});
  let adding = $state(0);
  let error = $state('');

  async function add(s: FeedSong) {
    if (!s.id) return;
    adding = s.id;
    error = '';
    try {
      const r = await api.copySong(s.id);
      added = { ...added, [s.id]: r.id };
    } catch (e) {
      error = (e as Error).message;
    }
    adding = 0;
  }

  let busy = false;
  async function react(e: (typeof REACTIONS)[number]['id']) {
    if (!online || busy) return;
    const on = !card.mine.includes(e);
    const before = card;
    onchange?.(toggleReaction(card, e));
    busy = true;
    try {
      await api.react(before, e, on);
    } catch {
      onchange?.(before);
    }
    busy = false;
  }

  let icon = $derived(
    { song_added: 'download', favorite: 'heart', practice: 'guitar', setlist_created: 'list', gig_scheduled: 'flag', band_joined: 'users', friends: 'user-check', files_imported: 'upload', idea_shared: 'notebook' }[card.kind] ??
      'music',
  );
  let canReact = $derived(reactable(card, me));
</script>

<article class="card" class:compact class:unread={card.unread}>
  <div class="head">
    <span class="who">
      <Avatar person={card.actor} size={compact ? 34 : 40} link />
      <span class="badge" aria-hidden="true"><Icon name={icon} size={11} /></span>
    </span>
    <p class="line">
      <a class="name" href={profilePath(card.actor)}>{who(card.actor, me)}</a>
      {#if card.kind === 'friends' && card.other && card.other.id !== me}
        and <a class="name" href={profilePath(card.other)}>{personName(card.other)}</a> are now friends
      {:else}
        {cardLine(card, me, now)}
      {/if}
      <span class="time" title={new Date(card.at).toLocaleString()}>{relTime(card.at, now)}</span>
    </p>
    {#if card.unread}<span class="dot" aria-label="New"></span>{/if}
  </div>

  {#if list.shown.length && !compact}
    <ul class="songs">
      {#each list.shown as s (s.activity_id)}
        <li>
          {#if s.id}
            <a class="song" href={card.kind === 'idea_shared' ? `/write/${s.id}` : `/song/${s.id}`}>
              {@render art(s)}
              <span class="st"><b>{s.title}</b><span>{s.artist || 'Unknown artist'}{s.type ? ' · ' + typeLabel(s.type) : ''}</span></span>
            </a>
            {#if card.actor.id !== me}
              {#if added[s.id]}
                <a class="add done" href="/song/{added[s.id]}"><Icon name="check" size={14} /> Added</a>
              {:else if s.have}
                <span class="add have" title="You have a version of this">In your library</span>
              {:else}
                <button class="add" onclick={() => add(s)} disabled={!online || adding === s.id} title={online ? 'Add a copy to my library' : 'Offline'}>
                  <Icon name="plus" size={14} /> Add
                </button>
              {/if}
            {/if}
          {:else}
            <span class="song private">
              {@render art(s)}
              <span class="st"><b>{s.title}</b><span>{s.artist || 'Unknown artist'}</span></span>
            </span>
            <span class="add have" title="{personName(card.actor)} keeps this one private"><Icon name="lock" size={12} /> Private</span>
          {/if}
        </li>
      {/each}
    </ul>
    {#if list.more}
      <button class="all" onclick={() => (open = true)}>Show all {card.songs?.length}</button>
    {:else if card.kind === 'files_imported' && (card.songs?.length ?? 0) < card.count}
      <p class="also">and {card.count - (card.songs?.length ?? 0)} more</p>
    {:else if (card.songs?.length ?? 0) < card.count}
      <p class="also">and {card.count - (card.songs?.length ?? 0)} more you can't open</p>
    {/if}
  {:else if compact && list.shown.length}
    <p class="titles">
      {#each list.shown.slice(0, 3) as s, i (s.activity_id)}{#if i}<span class="sep">·</span>{/if}{#if s.id}<a href="/song/{s.id}">{s.title}</a>{:else}<span>{s.title}</span>{/if}{/each}{#if card.count > 3}<span class="sep">·</span><span class="muted">+{card.count - 3}</span>{/if}
    </p>
  {/if}

  {#if card.setlist && !compact}
    <a class="obj" href="/setlists/{card.setlist.id}">
      <span class="oi" class:gig={card.kind === 'gig_scheduled'}><Icon name={card.kind === 'gig_scheduled' ? 'flag' : 'list'} size={16} /></span>
      <span class="st">
        <b>{card.setlist.name}</b>
        <span
          >{card.setlist.gig_date ? formatGig(card.setlist.gig_date, now) + ' · ' : ''}{card.setlist.venue ? card.setlist.venue + ' · ' : ''}{card.setlist.song_count}
          {card.setlist.song_count === 1 ? 'song' : 'songs'}</span
        >
      </span>
      <Icon name="chevron-right" size={16} />
    </a>
  {/if}
  {#if card.group && !compact}
    <a class="obj" href="/bands/{card.group.id}">
      <span class="oi">{card.group.emoji || ''}{#if !card.group.emoji}<Icon name="users" size={16} />{/if}</span>
      <span class="st"><b>{card.group.name}</b><span>Your band</span></span>
      <Icon name="chevron-right" size={16} />
    </a>
  {/if}

  {#if !compact && (canReact || Object.keys(card.reactions).length)}
    <div class="reacts">
      {#each REACTIONS as r (r.id)}
        {@const count = card.reactions[r.id] ?? 0}
        {#if canReact || count}
          <button
            class="react"
            class:on={card.mine.includes(r.id)}
            onclick={() => react(r.id)}
            disabled={!canReact || !online}
            aria-pressed={card.mine.includes(r.id)}
            aria-label="{r.label}{count ? ` (${count})` : ''}"
            ><span class="em">{r.emoji}</span>{#if count}<span class="n">{count}</span>{/if}</button
          >
        {/if}
      {/each}
    </div>
  {/if}
  {#if error}<p class="err" role="alert">{error}</p>{/if}
</article>

{#snippet art(s: FeedSong)}
  <span class="art" style:--h={hueOf(s.artist || s.title)}>
    {#if s.image}<img src={s.image} alt="" loading="lazy" referrerpolicy="no-referrer" />{:else}{initials(s.title) || '♪'}{/if}
  </span>
{/snippet}

<style>
  .card {
    position: relative;
    padding: 16px 16px 14px;
    border-radius: 18px;
    background: var(--surface);
    box-shadow:
      0 1px 0 color-mix(in srgb, var(--line) 70%, transparent),
      0 6px 24px rgb(0 0 0 / 0.06);
  }
  .card.compact {
    padding: 12px 14px;
    border-radius: 16px;
  }
  .head {
    display: flex;
    align-items: flex-start;
    gap: 12px;
  }
  .who {
    position: relative;
    flex: none;
  }
  .badge {
    position: absolute;
    right: -6px;
    bottom: -5px;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--accent-ink);
    box-shadow: 0 0 0 2px var(--surface);
  }
  .line {
    flex: 1;
    min-width: 0;
    margin: 0;
    padding-top: 2px;
    font-size: 14.5px;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .compact .line {
    font-size: 14px;
    padding-top: 0;
  }
  .name {
    color: var(--text);
    font-weight: 650;
    text-decoration: none;
  }
  .name:hover {
    color: var(--accent);
  }
  .time {
    display: block;
    color: var(--muted);
    font-size: 12.5px;
    margin-top: 1px;
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    margin-top: 8px;
    border-radius: 50%;
    background: var(--accent);
  }
  .songs {
    list-style: none;
    margin: 12px 0 0;
    padding: 0 0 0 52px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .songs li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .song {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 8px;
    margin-left: -8px;
    border-radius: 12px;
    color: inherit;
    text-decoration: none;
    transition: background 0.15s;
  }
  a.song:hover {
    background: var(--surface-2);
  }
  .song.private {
    opacity: 0.75;
  }
  .art {
    flex: none;
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    overflow: hidden;
    border-radius: 10px;
    background: linear-gradient(140deg, hsl(var(--h) 45% 46%), hsl(calc(var(--h) + 40) 40% 32%));
    color: #fff;
    font: 650 13px var(--font-ui);
  }
  .art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .st {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .st b,
  .st span {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .st b {
    font-size: 14px;
    font-weight: 600;
  }
  .st span {
    color: var(--muted);
    font-size: 12.5px;
  }
  .add {
    all: unset;
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 30px;
    padding: 0 11px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font: 600 12.5px var(--font-ui);
    cursor: pointer;
    text-decoration: none;
    -webkit-tap-highlight-color: transparent;
  }
  .add:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .add.have {
    background: none;
    color: var(--muted);
    font-weight: 500;
    cursor: default;
    padding: 0 4px;
  }
  .add.done {
    background: var(--good-soft);
    color: var(--good);
  }
  .add:focus-visible {
    outline: 2px solid var(--accent);
  }
  .all {
    all: unset;
    margin: 6px 0 0 52px;
    color: var(--accent);
    font: 600 13px var(--font-ui);
    cursor: pointer;
  }
  .also {
    margin: 6px 0 0 52px;
    color: var(--muted);
    font-size: 12.5px;
  }
  .titles {
    margin: 6px 0 0 46px;
    font-size: 13px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .titles a {
    color: var(--text);
    text-decoration: none;
    font-weight: 550;
  }
  .sep {
    margin: 0 6px;
    color: var(--muted);
  }
  .obj {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 12px 0 0 52px;
    padding: 10px 12px;
    border-radius: 14px;
    background: var(--surface-2);
    color: inherit;
    text-decoration: none;
    transition: background 0.15s;
  }
  .obj:hover {
    background: var(--hover);
  }
  .obj .st {
    flex: 1;
  }
  .obj > :global(svg) {
    color: var(--muted);
  }
  .oi {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    flex: none;
    border-radius: 11px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 18px;
  }
  .reacts {
    display: flex;
    gap: 6px;
    margin: 12px 0 0 52px;
  }
  .react {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 32px;
    min-width: 32px;
    padding: 0 10px;
    box-sizing: border-box;
    justify-content: center;
    border-radius: 999px;
    background: var(--surface-2);
    font: 600 13px var(--font-ui);
    color: var(--muted);
    cursor: pointer;
    transition: background 0.15s, transform 0.1s;
    -webkit-tap-highlight-color: transparent;
  }
  .react:not(:disabled):active {
    transform: scale(0.94);
  }
  .react.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .react:disabled {
    cursor: default;
  }
  .react:focus-visible {
    outline: 2px solid var(--accent);
  }
  .em {
    font-size: 15px;
    line-height: 1;
  }
  .err {
    margin: 8px 0 0 52px;
    color: var(--danger);
    font-size: 13px;
  }
  .muted {
    color: var(--muted);
  }
  @media (max-width: 640px) {
    .card {
      padding: 14px 14px 12px;
    }
    .songs,
    .all,
    .also,
    .obj,
    .reacts,
    .err {
      margin-left: 0;
      padding-left: 0;
    }
    .song {
      margin-left: -6px;
      padding: 6px;
    }
  }
</style>
