<script lang="ts">
  // Rhymes for a word or line ending, by kind (perfect, near, multi-syllable,
  // assonance, consonance) and by syllables, commonest first. Click one to
  // put it in the words (or look it up, where there's nowhere to put it).
  import type { GroupKind, RhymeResult } from '../../lib/lyrics/rhyme';

  let {
    result,
    onpick,
    actionLabel = 'Click to use',
  }: {
    result: RhymeResult;
    onpick: (word: string) => void;
    actionLabel?: string;
  } = $props();

  const LABELS: Record<GroupKind, { label: string; tip: string }> = {
    perfect: { label: 'Rhymes', tip: 'The same sounds from the stressed vowel on' },
    near: { label: 'Near rhymes', tip: 'Slant rhymes: the same vowels, consonants that sound alike' },
    multi: { label: 'Multi-syllable', tip: 'Matched from the stressed vowel before the last one, across words' },
    assonance: { label: 'Assonance', tip: 'The same vowel sounds, other consonants' },
    consonance: { label: 'Consonance', tip: 'The same consonants after other vowels' },
  };
  // The looser kinds start folded.
  let open = $state<Record<string, boolean>>({ perfect: true, near: true, multi: true });
  // Long groups show their first few, the rest on asking.
  const SHOWN = 24;
  let more = $state<Record<string, boolean>>({});
  function rows(g: RhymeResult['groups'][number]) {
    if (more[g.kind]) return g.bySyl;
    let left = SHOWN;
    const out: typeof g.bySyl = [];
    for (const r of g.bySyl) {
      if (left <= 0) break;
      out.push({ syl: r.syl, hits: r.hits.slice(0, left) });
      left -= r.hits.length;
    }
    return out;
  }
  const shownCount = (g: RhymeResult['groups'][number]) => g.bySyl.reduce((n, r) => n + r.hits.length, 0);
</script>

{#if !result.groups.length}
  <p class="none">No rhymes found{result.guessed ? ' (a word the dictionary doesn’t know: its sound is guessed)' : ''}.</p>
{:else}
  {#each result.groups as g (g.kind)}
    <section class="group">
      <button class="gh" aria-expanded={!!open[g.kind]} title={LABELS[g.kind].tip} onclick={() => (open[g.kind] = !open[g.kind])}>
        <span class="caret" class:on={open[g.kind]}>›</span>
        <span class="gl">{LABELS[g.kind].label}</span>
        <span class="n">{g.total > 60 ? `${g.total}` : g.total}</span>
      </button>
      {#if open[g.kind]}
        {#each rows(g) as row (row.syl)}
          <div class="row">
            <span class="syl" title="{row.syl} {row.syl === 1 ? 'syllable' : 'syllables'}">{row.syl}</span>
            <div class="chips">
              {#each row.hits as h (h.w)}
                <button class="chip" class:ident={h.identical} class:rare={h.tier > 3} title={h.identical ? 'Identical rhyme (same consonant before the vowel): weaker' : actionLabel} onclick={() => onpick(h.w)}>{h.w}</button>
              {/each}
            </div>
          </div>
        {/each}
        {#if !more[g.kind] && shownCount(g) > SHOWN}
          <button class="more" onclick={() => (more[g.kind] = true)}>+{shownCount(g) - SHOWN} more</button>
        {/if}
      {/if}
    </section>
  {/each}
{/if}

<style>
  .none {
    margin: 4px 0;
    color: var(--muted);
    font-size: 13px;
  }
  .group {
    margin-bottom: 6px;
  }
  .gh {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    border: 0;
    background: none;
    padding: 4px 2px;
    font: inherit;
    font-size: 12.5px;
    font-weight: 650;
    color: var(--text);
    cursor: pointer;
    text-align: left;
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
  .n {
    margin-left: auto;
    font-weight: 500;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .row {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    margin: 2px 0 4px;
  }
  .syl {
    flex: none;
    width: 16px;
    margin-top: 4px;
    font-size: 11px;
    color: var(--muted);
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .chips {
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
  .chip:hover {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .chip.rare {
    color: var(--muted);
  }
  .more {
    margin-left: 22px;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: 12.5px;
    cursor: pointer;
    padding: 2px 0;
  }
  .chip.ident {
    opacity: 0.6;
    font-style: italic;
  }
</style>
