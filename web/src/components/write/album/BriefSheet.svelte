<script lang="ts">
  // The album's brief to read while writing one of its songs, and where the
  // song sits.
  import './album.css';
  import Sheet from '../../setlist/Sheet.svelte';
  import { trackTitle } from '../../../lib/write/album/goal';
  import type { Album } from '../../../lib/write/album/types';

  let { list, song, onword, onclose }: { list: Album[]; song: number; onword?: (w: string) => void; onclose: () => void } = $props();
  let pick = $state(0);
  let a = $derived(list[pick] ?? list[0]);
  let i = $derived(a?.tracks.findIndex((t) => t.song?.id === song) ?? -1);
  let t = $derived(a?.tracks[i]);
  let bare = $derived(!!a && !a.theme && !a.rules.length && !a.refs.length && !a.words.length);
</script>

{#if a}
  <Sheet title={a.title} subtitle="Track {i + 1} of {a.tracks.length}" {onclose}>
    <div class="b">
      {#if list.length > 1}
        <div class="al-chips">{#each list as x, k (x.id)}<button class="al-chip" class:on={k === pick} onclick={() => (pick = k)}>{x.title}</button>{/each}</div>
      {/if}
      <p class="muted order">{[i > 0 ? `After ${trackTitle(a.tracks[i - 1])}` : 'Opens the album', i < a.tracks.length - 1 ? `before ${trackTitle(a.tracks[i + 1])}` : 'closes it'].join(', ')}</p>
      {#if t?.note || t?.mood}<div><h3>This song</h3><p>{[t.mood, t.note].filter(Boolean).join(': ')}</p></div>{/if}
      {#if a.theme}<div><h3>Theme</h3><p class="theme">{a.theme}</p></div>{/if}
      {#if a.rules.length}<div><h3>Sound rules</h3><ul>{#each a.rules as r (r)}<li>{r}</li>{/each}</ul></div>{/if}
      {#if a.refs.length}
        <div>
          <h3>Reference tracks</h3>
          <ul>{#each a.refs as r, k (k)}{#if !r.gone || r.text}<li>{#if r.song}<a href="/song/{r.song.id}">{r.song.title}</a>{r.song.artist ? ` · ${r.song.artist}` : ''}{r.text ? `: ${r.text}` : ''}{:else}{r.text}{/if}</li>{/if}{/each}</ul>
        </div>
      {/if}
      {#if a.words.length}
        <div>
          <h3>Words and images</h3>
          <div class="al-chips">{#each a.words as w (w)}{#if onword}<button class="al-chip" title="Put it in the words" onclick={() => onword(w)}>{w}</button>{:else}<span class="al-chip">{w}</span>{/if}{/each}</div>
        </div>
      {/if}
      {#if bare}<p class="muted">Nothing in this album’s brief yet.</p>{/if}
    </div>
    {#snippet footer()}<span class="spacer"></span><a class="btn" href="/write/albums/{a.id}">Open the album</a>{/snippet}
  </Sheet>
{/if}

<style>
  .b {
    display: flex;
    flex-direction: column;
    gap: 16px;
    font-size: 14.5px;
  }
  h3 {
    margin: 0 0 4px;
    font-size: 12.5px;
    color: var(--muted);
  }
  p {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .order {
    margin-top: -6px;
    font-size: 13.5px;
  }
  .theme {
    white-space: pre-line;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    line-height: 1.6;
  }
  .spacer {
    flex: 1;
  }
</style>
