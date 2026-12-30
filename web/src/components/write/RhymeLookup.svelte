<script lang="ts">
  // The notebook's rhyme lookup: type a word (or a line's last words), see
  // its rhymes; click one to look that up. Handy with a guitar on your lap.
  import Icon from '../Icon.svelte';
  import RhymeResults from './RhymeResults.svelte';
  import { lyrics, lyricService, warmLyrics } from '../../lib/lyrics/service.svelte';
  import { lyricTools, setCommonOnly } from '../../lib/lyrics/tools.svelte';
  import type { RhymeResult } from '../../lib/lyrics/rhyme';

  let q = $state('');
  let result = $state<RhymeResult | null>(null);
  let found = $state<string[] | null>(null);
  let seq = 0;

  $effect(() => {
    const text = q.trim();
    const common = lyricTools.common;
    const n = ++seq;
    if (!text) {
      result = null;
      found = null;
      return;
    }
    const t = setTimeout(async () => {
      try {
        if (/[*?]/.test(text)) {
          const f = await lyrics({ type: 'find', pattern: text, common });
          if (n === seq) ((found = f), (result = null));
        } else {
          const r = await lyrics({ type: 'rhymes', text, common, limit: 40 });
          if (n === seq) ((result = r), (found = null));
        }
      } catch {
        /* shown from lyricService */
      }
    }, 200);
    return () => clearTimeout(t);
  });
</script>

<section class="lookup" aria-label="Rhyme lookup">
  <div class="head">
    <h2>Rhyme lookup</h2>
    <label class="muted small"><input type="checkbox" checked={lyricTools.common} onchange={(e) => setCommonOnly((e.currentTarget as HTMLInputElement).checked)} /> Common words</label>
  </div>
  <div class="search">
    <Icon name="search" size={16} />
    <input bind:value={q} onfocus={warmLyrics} placeholder="A word, or the end of a line (fire away)" aria-label="Word to rhyme" spellcheck="false" autocomplete="off" />
    {#if q}<button class="btn ghost icon" aria-label="Clear" onclick={() => (q = '')}><Icon name="x" size={14} /></button>{/if}
  </div>
  {#if lyricService.status === 'loading'}
    <p class="muted small">Loading the word list (about 0.7 MB the first time)…</p>
  {:else if lyricService.status === 'error'}
    <p class="muted small">{lyricService.error}</p>
  {/if}
  {#if found}
    <div class="found">{#each found as w (w)}<button class="chip" onclick={() => (q = w)}>{w}</button>{/each}</div>
  {:else if result}
    {#if result.words.length}
      <p class="info">
        {#each result.words as w, k (k)}<span><b>{w.parts.join('·')}</b> <span class="muted">{w.syllables}{w.min !== w.max ? `–${w.max}` : ''} syl{w.guessed ? ' · guessed' : ''}</span></span>{/each}
      </p>
    {/if}
    <RhymeResults {result} onpick={(w) => (q = w)} actionLabel="Click for its rhymes" />
  {/if}
</section>

<style>
  .lookup {
    margin: 14px 0;
    background: var(--surface);
    border-radius: 16px;
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  h2 {
    margin: 0;
    font-size: 17px;
  }
  .small {
    font-size: 12.5px;
    margin: 0;
  }
  label.small {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 40px;
    padding: 0 6px 0 12px;
    border-radius: 11px;
    background: var(--surface-2);
    color: var(--muted);
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    font: inherit;
    font-size: 15px;
    color: var(--text);
    outline: none;
  }
  @media (pointer: coarse) {
    .search input {
      font-size: 16px;
    }
  }
  .info {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    margin: 0;
    font-size: 13.5px;
  }
  .found {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .chip {
    border: 0;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    font-size: 13px;
    padding: 3px 9px;
    cursor: pointer;
  }
</style>
