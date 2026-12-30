<script lang="ts">
  // The album's brief: what it's about, how it should sound, what to listen
  // to, and its own words. Shown beside a song on it, too (BriefSheet).
  import './album.css';
  import Icon from '../../Icon.svelte';
  import SongPicker from '../../setlist/SongPicker.svelte';
  import { albums } from '../../../lib/write/album/albums.svelte';
  import type { Album, AlbumPatch } from '../../../lib/write/album/types';
  import Lines from './Lines.svelte';

  let { album: a, online, onpatch }: { album: Album; online: boolean; onpatch: (p: AlbumPatch) => void } = $props();

  let ref = $state('');
  let picking = $state(false);
  albums.loadTemplates().catch(() => {});

  /** The references with some left out or added; the rest go back as they were. */
  const refs = (drop: number, add: { text: string; song_id?: number }[] = []) => onpatch({ refs: [...a.refs.map((r, keep) => ({ text: r.text, keep })).filter((r) => r.keep !== drop), ...add] });
</script>

<div class="brief">
  <section>
    <h3>Theme</h3>
    <textarea class="al-field" rows="4" maxlength="4000" readonly={!online} value={a.theme} placeholder="What ties these songs together" onchange={(e) => onpatch({ theme: e.currentTarget.value })}></textarea>
  </section>
  <section>
    <h3>Sound rules</h3>
    <Lines items={a.rules} placeholder="No cymbals" label="Add a sound rule" disabled={!online} onadd={(v) => onpatch({ rules: [...a.rules, v] })} onremove={(v) => onpatch({ rules: a.rules.filter((x) => x !== v) })} />
    <label class="al-label"
      >Sound for new songs<select class="al-field" disabled={!online} value={a.template_id ?? 0} onchange={(e) => onpatch({ template_id: Number(e.currentTarget.value) || null })}
        ><option value={0}>None</option>{#each albums.templates ?? [] as t (t.id)}<option value={t.id}>{t.name}</option>{/each}</select
      ></label
    >
    {#if albums.templates && !albums.templates.length}<p class="muted">Save a draft’s sound as a template (Sound, in the draft) and songs started here begin with it.</p>{/if}
  </section>
  <section>
    <h3>Reference tracks</h3>
    {#if a.refs.length}
      <ul>
        {#each a.refs as r, i (i)}
          <li>
            <Icon name="music" size={14} />
            <span>
              {#if r.song}<a href="/song/{r.song.id}">{r.song.title}</a>{#if r.song.artist}<span class="muted"> · {r.song.artist}</span>{/if}{#if r.text}<br />{/if}{:else if r.gone}<span class="muted">A song not shared with you any more</span>{#if r.text}<br />{/if}{/if}{r.text}
            </span>
            {#if online}<button class="btn ghost icon" aria-label="Remove" onclick={() => refs(i)}><Icon name="x" size={14} /></button>{/if}
          </li>
        {/each}
      </ul>
    {/if}
    {#if online}
      <form
        onsubmit={(e) => {
          e.preventDefault();
          if (ref.trim()) refs(-1, [{ text: ref.trim() }]);
          ref = '';
        }}
      >
        <input class="al-field" bind:value={ref} maxlength="300" placeholder="Big Star, “Thirteen”: the guitars" aria-label="Add a reference" />
        <button class="btn" disabled={!ref.trim()}>Add</button>
      </form>
      <button class="btn lib" onclick={() => (picking = true)}><Icon name="library" size={14} /> From your library</button>
    {/if}
  </section>
  <section>
    <h3>Words and images</h3>
    <Lines items={a.words} placeholder="Kitchen light, 4 am" label="Add a word or image" maxlength={80} disabled={!online} onadd={(v) => onpatch({ add_words: [v] })} onremove={(v) => onpatch({ drop_words: [v] })} />
    <p class="muted">Every song on the album sees these next to its own word bank.</p>
  </section>
</div>

{#if picking}
  <SongPicker
    title="Add a reference"
    where="Added"
    foot=""
    none="Nothing found."
    inSet={new Map(a.refs.filter((r) => r.song).map((r) => [r.song!.id, 1]))}
    onadd={(s) => !a.refs.some((r) => r.song?.id === s.id) && refs(-1, [{ text: '', song_id: s.id }])}
    onclose={() => (picking = false)}
  />
{/if}

<style>
  .brief {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    align-items: start;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 15px 16px 16px;
    border-radius: 16px;
    background: var(--surface);
  }
  h3 {
    margin: 0;
    font-size: 14.5px;
  }
  p {
    margin: 0;
    font-size: 12.5px;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  li {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 32px;
    font-size: 14px;
  }
  li > :global(svg) {
    flex: none;
    color: var(--muted);
  }
  li > span {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  form {
    display: flex;
    gap: 6px;
  }
  form .btn {
    height: auto;
  }
  .lib {
    align-self: flex-start;
  }
  @media (max-width: 720px) {
    .brief {
      grid-template-columns: 1fr;
    }
  }
</style>
