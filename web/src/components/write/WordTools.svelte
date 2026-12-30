<script lang="ts">
  // The words panel, next to the chord helper: rhymes for the word picked in
  // the words (or the line ending above the caret, or anything typed), its
  // syllables and stresses, related words, and the draft's word bank.
  import Icon from '../Icon.svelte';
  import RhymeResults from './RhymeResults.svelte';
  import { lyrics, lyricService } from '../../lib/lyrics/service.svelte';
  import { lyricTools, setCommonOnly } from '../../lib/lyrics/tools.svelte';
  import type { RhymeResult } from '../../lib/lyrics/rhyme';
  import type { RelatedResult } from '../../lib/lyrics/protocol';

  let {
    bank = [],
    album = null,
    onalbumword,
    readOnly = false,
    titleInChorus = null,
    onbank,
    oninsert,
  }: {
    bank?: string[];
    /** The album the song is on, and its words: a bank of its own, shared by its songs. */
    album?: { title: string; words: string[] } | null;
    /** Adds one to it (absent: it can't be changed now). */
    onalbumword?: (w: string) => void;
    readOnly?: boolean;
    /** From the analysis, when lyric tools are on. */
    titleInChorus?: boolean | null;
    onbank: (words: string[]) => void;
    oninsert: (word: string) => void;
  } = $props();

  let result = $state<RhymeResult | null>(null);
  let found = $state<string[] | null>(null);
  let related = $state<RelatedResult | null>(null);
  let relatedOpen = $state(false);
  let busy = $state(false);
  let adding = $state('');
  let addingAlbum = $state('');
  let typed = $state('');
  let seq = 0;

  // Typing in the box looks up after a moment; picks in the words straight away.
  $effect(() => {
    if (lyricTools.source !== 'search') typed = lyricTools.query;
  });

  $effect(() => {
    const q = lyricTools.query.trim();
    const common = lyricTools.common;
    const n = ++seq;
    if (!q) {
      result = null;
      found = null;
      return;
    }
    const t = setTimeout(
      async () => {
        busy = true;
        try {
          if (q.includes('*') || q.includes('?')) {
            const f = await lyrics({ type: 'find', pattern: q, common });
            if (n === seq) ((found = f), (result = null));
          } else {
            const r = await lyrics({ type: 'rhymes', text: q, common });
            if (n === seq) ((result = r), (found = null));
          }
        } catch {
          /* lyricService.error says why */
        } finally {
          if (n === seq) busy = false;
        }
      },
      lyricTools.source === 'search' ? 220 : 30,
    );
    return () => clearTimeout(t);
  });

  let single = $derived(result && result.words.length === 1 ? result.words[0].word : '');
  $effect(() => {
    const w = single;
    if (!relatedOpen || !w) return;
    if (related?.word === w) return;
    lyrics({ type: 'related', word: w }).then((r) => (related = r)).catch(() => {});
  });

  function search(v: string) {
    typed = v;
    lyricTools.query = v;
    lyricTools.source = 'search';
  }
  function pick(q: string, source: 'line' | 'search') {
    lyricTools.query = q;
    lyricTools.source = source;
  }
  function addToBank(w: string) {
    const v = w.trim().replace(/\s+/g, ' ');
    if (!v || readOnly) return;
    if (bank.some((x) => x.toLowerCase() === v.toLowerCase())) return;
    onbank([...bank, v].slice(-200));
  }
  const dots = (st: number[]) => st.map((s) => (s === 1 ? '●' : s === 2 ? '◐' : '○')).join(' ');
  let canInsert = $derived(!readOnly && !!lyricTools.target);
</script>

<div class="wt">
  <div class="search">
    <Icon name="search" size={15} />
    <input
      value={typed}
      placeholder="Rhymes for… (or fi* for words starting fi)"
      aria-label="Look up rhymes"
      spellcheck="false"
      autocomplete="off"
      oninput={(e) => search((e.currentTarget as HTMLInputElement).value)}
    />
    {#if busy}<span class="spin" aria-hidden="true"></span>{/if}
  </div>
  <div class="opts">
    <label title="Only words most people use"><input type="checkbox" checked={lyricTools.common} onchange={(e) => setCommonOnly((e.currentTarget as HTMLInputElement).checked)} /> Common words</label>
    {#if lyricTools.above && lyricTools.above !== lyricTools.query}
      <button class="ctx" title="Rhymes for the line above" onclick={() => pick(lyricTools.above, 'line')}>↑ {lyricTools.above}</button>
    {/if}
    {#if lyricTools.here && lyricTools.here !== lyricTools.query && lyricTools.here !== lyricTools.above}
      <button class="ctx" title="Rhymes for this line's ending" onclick={() => pick(lyricTools.here, 'line')}>→ {lyricTools.here}</button>
    {/if}
  </div>

  {#if lyricService.status === 'loading'}
    <p class="muted small">Loading the word list (about 0.7 MB the first time)…</p>
  {:else if lyricService.status === 'error'}
    <p class="muted small">{lyricService.error || 'The word list didn’t load.'}</p>
  {/if}

  {#if !lyricTools.query.trim()}
    <p class="muted small hint">Double-click a word in the lyrics (or select a few) for its rhymes. With the cursor on a line, you get rhymes for the line above.</p>
  {:else if found}
    <div class="found">
      {#each found as w (w)}<button class="chip" onclick={() => (canInsert ? oninsert(w) : pick(w, 'search'))}>{w}</button>{/each}
      {#if !found.length}<p class="muted small">No words match.</p>{/if}
    </div>
  {:else if result}
    <div class="info">
      {#each result.words as w, k (k)}
        <div class="w">
          <b>{w.parts.join('·') || w.word}</b>
          <span class="muted">{w.syllables}{w.min !== w.max ? ` (${w.min}–${w.max})` : ''} {w.syllables === 1 ? 'syllable' : 'syllables'}</span>
          <span class="stress" title="Stress: ● strong, ◐ secondary, ○ weak">{dots(w.stress)}</span>
          {#if w.guessed}<span class="guess" title={w.how === 'guess' ? 'Not in the dictionary: guessed from the spelling' : 'Worked out from a word the dictionary has'}>guessed</span>{/if}
          {#if w.arpabet[0]}<span class="arpa" title="Pronunciation (ARPAbet)">{w.arpabet[0]}</span>{/if}
        </div>
      {/each}
      {#if !readOnly}
        <button class="btn ghost bankit" title="Keep it in this draft's word bank" onclick={() => addToBank(result!.query)}><Icon name="star" size={13} /> Save to word bank</button>
      {/if}
    </div>
    <RhymeResults {result} onpick={(w) => (canInsert ? oninsert(w) : pick(w, 'search'))} actionLabel={canInsert ? 'Click to put it in the words' : 'Click for its rhymes'} />
    {#if single}
      <button class="gh" aria-expanded={relatedOpen} onclick={() => (relatedOpen = !relatedOpen)}><span class="caret" class:on={relatedOpen}>›</span> Related words</button>
      {#if relatedOpen}
        {#if related?.words.length}
          <div class="found">
            {#each related.words as w (w)}<button class="chip" onclick={() => (canInsert ? oninsert(w) : pick(w, 'search'))}>{w}</button>{/each}
          </div>
        {:else if related}
          <p class="muted small">Nothing related found.</p>
        {:else}
          <p class="muted small">Loading…</p>
        {/if}
      {/if}
    {/if}
  {/if}

  <section class="bank">
    <h4>{album ? 'This song’s words' : 'Word bank'}</h4>
    {#if bank.length}
      <div class="found">
        {#each bank as w (w)}
          <span class="bchip">
            <button class="bw" title={canInsert ? 'Put it in the words' : 'Rhymes for it'} onclick={() => (canInsert ? oninsert(w) : pick(w, 'search'))}>{w}</button>
            {#if !readOnly}<button class="bx" aria-label="Remove {w}" onclick={() => onbank(bank.filter((x) => x !== w))}><Icon name="x" size={11} /></button>{/if}
          </span>
        {/each}
      </div>
    {:else}
      <p class="muted small">Words and phrases you like, kept with this draft for later.</p>
    {/if}
    {#if !readOnly}
      <form
        class="add"
        onsubmit={(e) => {
          e.preventDefault();
          addToBank(adding);
          adding = '';
        }}
      >
        <input bind:value={adding} maxlength="80" placeholder="Add a word or phrase" aria-label="Add to the word bank" />
        <button class="btn ghost icon" type="submit" aria-label="Add" disabled={!adding.trim()}><Icon name="plus" size={15} /></button>
      </form>
    {/if}
  </section>

  {#if album && (album.words.length || onalbumword)}
    <section class="bank">
      <h4>Words from {album.title}</h4>
      {#if album.words.length}
        <div class="found">
          {#each album.words as w (w)}<button class="chip" title={canInsert ? 'Put it in the words' : 'Rhymes for it'} onclick={() => (canInsert ? oninsert(w) : pick(w, 'search'))}>{w}</button>{/each}
        </div>
      {/if}
      {#if onalbumword}
        <form
          class="add"
          onsubmit={(e) => {
            e.preventDefault();
            if (addingAlbum.trim()) onalbumword(addingAlbum.trim());
            addingAlbum = '';
          }}
        >
          <input bind:value={addingAlbum} maxlength="80" placeholder="Add for every song on it" aria-label="Add to the album’s words" />
          <button class="btn ghost icon" type="submit" aria-label="Add to the album" disabled={!addingAlbum.trim()}><Icon name="plus" size={15} /></button>
        </form>
      {/if}
    </section>
  {/if}

  {#if titleInChorus !== null}
    <p class="check" class:ok={titleInChorus}>
      <Icon name={titleInChorus ? 'check' : 'bulb'} size={14} />
      {titleInChorus ? 'The title is in the chorus.' : 'The title isn’t sung in the chorus yet.'}
    </p>
  {/if}
</div>

<style>
  .wt {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px;
    background: var(--surface);
    border-radius: 14px;
    font-size: 13.5px;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 10px;
    height: 36px;
    border-radius: 10px;
    background: var(--surface-2);
    color: var(--muted);
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    font: inherit;
    font-size: 14px;
    color: var(--text);
    outline: none;
  }
  @media (pointer: coarse) {
    .search input,
    .add input {
      font-size: 16px;
    }
  }
  .spin {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2px solid var(--accent-soft);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .opts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .opts label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .ctx {
    border: 0;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font: inherit;
    font-size: 12px;
    padding: 2px 9px;
    cursor: pointer;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .small {
    font-size: 12.5px;
    margin: 0;
  }
  .hint {
    line-height: 1.45;
  }
  .info {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 8px 10px;
    border-radius: 10px;
    background: var(--surface-2);
  }
  .w {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
  }
  .w b {
    font-size: 15px;
  }
  .stress {
    color: var(--accent);
    font-size: 11px;
    letter-spacing: 1px;
  }
  .arpa {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--muted);
  }
  .guess {
    font-size: 10.5px;
    padding: 0 6px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    color: var(--accent);
  }
  .bankit {
    align-self: flex-start;
    height: 26px;
    font-size: 12px;
    margin-left: -8px;
  }
  .found {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .chip,
  .bw {
    border: 0;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    font-size: 13px;
    padding: 3px 9px;
    cursor: pointer;
  }
  .chip:hover,
  .bw:hover {
    color: var(--accent);
  }
  .gh {
    display: flex;
    align-items: center;
    gap: 6px;
    border: 0;
    background: none;
    padding: 4px 2px;
    font: inherit;
    font-size: 12.5px;
    font-weight: 650;
    color: var(--text);
    cursor: pointer;
  }
  .caret {
    display: inline-block;
    width: 10px;
    color: var(--muted);
    transition: transform 0.12s;
  }
  .caret.on {
    transform: rotate(90deg);
  }
  .bank {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 8px;
    margin-top: 2px;
    box-shadow: 0 -1px 0 color-mix(in srgb, var(--muted) 15%, transparent);
  }
  .bank h4 {
    margin: 0;
    font-size: 12.5px;
  }
  .bchip {
    display: inline-flex;
    align-items: center;
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 12%, var(--surface-2));
  }
  .bchip .bw {
    background: transparent;
    padding-right: 4px;
  }
  .bx {
    border: 0;
    background: none;
    color: var(--muted);
    padding: 0 7px 0 2px;
    cursor: pointer;
    display: inline-flex;
  }
  .add {
    display: flex;
    gap: 4px;
  }
  .add input {
    flex: 1;
    min-width: 0;
    border: 0;
    border-radius: 9px;
    background: var(--surface-2);
    height: 32px;
    padding: 0 10px;
    font: inherit;
    font-size: 13px;
    outline: none;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: 12.5px;
    color: var(--muted);
  }
  .check.ok {
    color: var(--good);
  }
</style>
