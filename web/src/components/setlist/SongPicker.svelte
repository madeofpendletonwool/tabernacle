<script lang="ts">
  // Adding songs to a set: the app's search (titles, artists, lyrics, chords)
  // in a picker. Stays open so several songs go in one after another.
  import { api, type Song } from '../../lib/api';
  import { runSearch } from '../../lib/search.svelte';
  import { plainText, type SearchGroup } from '../../lib/search';
  import { fmtDuration } from '../../lib/tempo';
  import Icon from '../Icon.svelte';
  import Sheet from './Sheet.svelte';

  let {
    allowed,
    inSet,
    onadd,
    onclose,
    title = 'Add songs',
    where = 'In set',
    first = [],
    firstLabel = '',
    foot = "Only songs in your library (or the setlist owner's) can be added; save a copy of anyone else's first.",
    none = 'Nothing found that can go in this setlist.',
  }: {
    /** Owners whose songs can go in (yours and the setlist owner's); absent: anyone's you can see. */
    allowed?: number[];
    /** How often each song is already in the set. */
    inSet: Map<number, number>;
    onadd: (s: Song) => void;
    onclose: () => void;
    title?: string;
    /** On a song that's in already. */
    where?: string;
    /** Shown before anything's typed, and searched by title first (an album's drafts). */
    first?: Pickable[];
    firstLabel?: string;
    foot?: string;
    none?: string;
  } = $props();

  type Pickable = Pick<Song, 'id' | 'title' | 'artist' | 'type' | 'key' | 'bpm' | 'duration_sec'>;

  let q = $state('');
  let results = $state<Song[]>([]);
  let recent = $state<Song[]>([]);
  let busy = $state(false);
  let error = $state('');
  let input = $state<HTMLInputElement>();

  const ok = (s: Song) => !allowed || allowed.includes(s.owner_id ?? s.owner.id);
  // The last few opened (not the whole library, sorted).
  api.recentSongs(40).then(
    (list) => (recent = list.filter(ok).slice(0, 12)),
    () => {},
  );
  $effect(() => input?.focus());

  /** The version a search group opens on, if it can go in this set. */
  function pick(g: SearchGroup): Song | null {
    const open = g.versions.find((v) => v.id === g.open);
    if (open && ok(open)) return open;
    return g.versions.find(ok) ?? null;
  }

  let timer: ReturnType<typeof setTimeout>;
  let seq = 0;
  $effect(() => {
    const term = q.trim();
    clearTimeout(timer);
    error = '';
    if (!term) {
      results = [];
      return;
    }
    timer = setTimeout(async () => {
      const n = ++seq;
      busy = true;
      try {
        const r = await runSearch(term, { limit: 20 });
        if (n !== seq) return;
        const seen = new Set<number>();
        const out: Song[] = [];
        for (const g of [...r.songs, ...r.lyrics, ...r.chords]) {
          const s = pick(g);
          if (s && !seen.has(s.id)) {
            seen.add(s.id);
            out.push(s);
          }
        }
        results = out.slice(0, 20);
      } catch (e) {
        if (n === seq) error = (e as Error).message;
      }
      if (n === seq) busy = false;
    }, 160);
  });

  let mine = $derived(first.filter((s) => s.title.toLowerCase().includes(q.trim().toLowerCase())));
  let shown = $derived<Pickable[]>(q.trim() ? [...mine, ...results.filter((r) => !mine.some((s) => s.id === r.id))] : first.length ? first : recent);
  let added = $state(0);
  function add(s: Pickable) {
    onadd(s as Song);
    added++;
  }
</script>

<Sheet {title} subtitle={added ? `${added} added` : 'Search your library: titles, artists, lyrics or chords'} {onclose}>
  <div class="search">
    <Icon name="search" size={16} />
    <input bind:this={input} bind:value={q} placeholder="Wonderwall, Oasis, “bring it home”…" enterkeyhint="search" />
    {#if q}<button class="clear" onclick={() => (q = '')} aria-label="Clear"><Icon name="x" size={14} /></button>{/if}
  </div>
  {#if !q.trim() && shown.length}<p class="muted hint">{first.length ? firstLabel : 'Played lately'}</p>{/if}
  {#if error}<p class="err">{error}</p>{/if}
  <ul>
    {#each shown as s (s.id)}
      {@const n = inSet.get(s.id) ?? 0}
      <li>
        <button class="row" onclick={() => add(s)}>
          <span class="t">
            <b>{plainText(s.title)}</b>
            <span class="muted">{[s.artist, s.type].filter(Boolean).join(' · ')}</span>
          </span>
          <span class="meta">
            {#if s.key}<span class="k">{s.key}</span>{/if}
            {#if s.bpm}<span>{Math.round(s.bpm)} BPM</span>{/if}
            {#if s.duration_sec}<span>{fmtDuration(s.duration_sec)}</span>{/if}
          </span>
          <span class="add" class:has={n > 0}>
            {#if n > 0}<Icon name="check" size={14} /> {n > 1 ? `×${n}` : where}{:else}<Icon name="plus" size={15} />{/if}
          </span>
        </button>
      </li>
    {:else}
      {#if q.trim() && !busy}<li class="muted none">{none}</li>{/if}
    {/each}
  </ul>
  {#if foot}<p class="muted foot">{foot}</p>{/if}
  {#snippet footer()}
    <span class="spacer"></span>
    <button class="btn primary" onclick={onclose}>Done</button>
  {/snippet}
</Sheet>

<style>
  .search {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 44px;
    padding: 0 12px;
    border-radius: 12px;
    background: var(--surface-2);
    color: var(--muted);
  }
  .search input {
    all: unset;
    flex: 1;
    min-width: 0;
    color: var(--text);
    font-size: 16px;
  }
  .clear {
    all: unset;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    cursor: pointer;
  }
  .hint {
    margin: 14px 0 4px;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  ul {
    list-style: none;
    margin: 6px -8px 0;
    padding: 0;
  }
  .row {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-height: 54px;
    padding: 6px 8px;
    border-radius: 12px;
    cursor: pointer;
  }
  .row:hover {
    background: var(--surface-2);
  }
  .t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .t b,
  .t span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .t span {
    font-size: 13px;
  }
  .meta {
    display: flex;
    gap: 8px;
    font-size: 12.5px;
    color: var(--muted);
    white-space: nowrap;
  }
  .k {
    font-weight: 650;
    color: var(--chord);
  }
  .add {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: 34px;
    height: 34px;
    padding: 0 8px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 12.5px;
    font-weight: 650;
  }
  .add.has {
    background: var(--good-soft);
    color: var(--good);
  }
  .none {
    padding: 14px 8px;
    font-size: 14px;
  }
  .foot {
    margin: 12px 0 0;
    font-size: 12.5px;
  }
  .err {
    color: var(--danger);
    font-size: 13px;
  }
  .spacer {
    flex: 1;
  }
  @media (max-width: 640px) {
    .meta span:not(.k) {
      display: none;
    }
  }
</style>
