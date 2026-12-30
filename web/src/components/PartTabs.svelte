<script lang="ts">
  // The instruments of a song, as tabs on its page: Guitar · Bass · Ukulele ·
  // Drums (only those there are), each with its version count and best
  // rating. Inside a tab, guitar's Chords / Tab toggle and a compact version
  // picker, best-rated first. Under them, the instruments still missing, with
  // a link to look for them on Ultimate Guitar (importing one there with the
  // bookmark groups it here by itself, through its UG song id).
  import type { Song } from '../lib/api';
  import {
    bestForPart,
    fromUG,
    KIND_LABEL,
    missingParts,
    partGroups,
    partLabel,
    partOf,
    ratingLabel,
    typeKind,
    ugSearchUrl,
    versionsOfKind,
    versionTag,
    type Part,
  } from '../lib/parts';
  import Icon from './Icon.svelte';

  let {
    song,
    versions,
    query = '',
    onpart,
  }: {
    song: Song;
    /** Every version, this one included. */
    versions: Song[];
    /** Kept on the links (a setlist's place). */
    query?: string;
    /** A tab was picked: the person's instrument from now on. */
    onpart?: (p: Part) => void;
  } = $props();

  let groups = $derived(partGroups(versions.some((v) => v.id === song.id) ? versions : [song, ...versions]));
  let part = $derived(partOf(song.type));
  let group = $derived(groups.find((g) => g.part === part)!);
  let kind = $derived(typeKind(song.type));
  /** Guitar with both chords and tab: the toggle. */
  let kinds = $derived(group && group.part === 'guitar' ? group.kinds.filter((k) => k === 'chords' || k === 'tab' || k === 'score') : []);
  /** The versions to pick from: this kind within the part. */
  let siblings = $derived(group ? (group.part === 'guitar' ? versionsOfKind(group, kind) : group.versions) : []);
  let missing = $derived(missingParts(groups));
  let showMissing = $derived(missing.length > 0 && fromUG(song));
  let showTabs = $derived(groups.length > 1 || (group?.versions.length ?? 0) > 1);

  const href = (s: Song) => `/song/${s.id}${query}`;
  const kindHref = (k: string) => {
    const v = group ? versionsOfKind(group, k as never) : [];
    return v.length ? href(v[0]) : null;
  };
</script>

{#if showTabs || showMissing}
  <div class="parts" aria-label="Instruments and versions">
    {#if showTabs}
      <nav class="tabs" aria-label="Instruments">
        {#each groups as g (g.part)}
          {@const on = g.part === part}
          <a
            class="tab"
            class:on
            href={href(on ? song : bestForPart(g))}
            aria-current={on ? 'page' : undefined}
            onclick={() => onpart?.(g.part)}
            title="{g.label}: {g.versions.length} version{g.versions.length === 1 ? '' : 's'}"
          >
            <Icon name={g.part} size={15} />
            <span class="name">{g.label}</span>
            {#if g.versions.length > 1}<span class="count">{g.versions.length}</span>{/if}
            {#if g.best != null}<span class="rate">★{g.best.toFixed(1)}</span>{/if}
          </a>
        {/each}
      </nav>
      {#if kinds.length > 1 || siblings.length > 1}
        <div class="sub">
          {#if kinds.length > 1}
            <div class="seg" role="group" aria-label="Chords, tab or score">
              {#each kinds as k (k)}
                {@const h = kindHref(k)}
                <a class:on={k === kind} href={k === kind ? href(song) : h} aria-current={k === kind ? 'true' : undefined}>{KIND_LABEL[k]}</a>
              {/each}
            </div>
          {/if}
          {#if siblings.length > 1}
            <div class="vers" role="group" aria-label="Versions, best rated first">
              {#each siblings as v, i (v.id)}
                {@const r = ratingLabel(v)}
                <a class="ver" class:on={v.id === song.id} href={href(v)} aria-current={v.id === song.id ? 'true' : undefined}
                  >{versionTag(v, i)}{#if r}<span class="r">{r}</span>{/if}</a
                >
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    {/if}
    {#if showMissing}
      <div class="missing">
        <span class="mk">Missing:</span>
        <span class="ml">{missing.map(partLabel).join(' · ')}</span>
        <a
          class="find"
          href={ugSearchUrl(song)}
          target="_blank"
          rel="noreferrer external"
          title="Open the version you want on Ultimate Guitar and press the Send to Tabernacle bookmark: it joins this song by itself."
          >Find on Ultimate Guitar <Icon name="external" size={12} /></a
        >
      </div>
    {/if}
  </div>
{/if}

<style>
  .parts {
    margin-top: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    /* The tab row scrolls inside the column; it never widens the page (phones). */
    contain: inline-size;
  }
  .tabs {
    display: flex;
    gap: 4px;
    padding: 3px;
    border-radius: 12px;
    background: var(--surface-2);
    width: max-content;
    max-width: 100%;
    box-sizing: border-box;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }
  .tabs::-webkit-scrollbar {
    display: none;
  }
  .tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: none;
    height: 32px;
    padding: 0 12px 0 10px;
    border-radius: 9px;
    font: 600 13px var(--font-ui);
    color: var(--muted);
    text-decoration: none;
    white-space: nowrap;
    transition: background 0.15s, color 0.15s, box-shadow 0.15s;
    -webkit-tap-highlight-color: transparent;
  }
  .tab:hover {
    color: var(--text);
  }
  .tab.on {
    background: var(--bg);
    color: var(--text);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.16);
  }
  .tab.on :global(svg) {
    color: var(--accent);
  }
  .count {
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    box-sizing: border-box;
    border-radius: 999px;
    display: grid;
    place-items: center;
    font-size: 11px;
    background: color-mix(in srgb, currentColor 12%, transparent);
  }
  .rate {
    font-size: 12px;
    font-weight: 500;
    color: var(--accent);
  }
  .sub {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 10px;
  }
  .seg {
    display: inline-flex;
    padding: 2px;
    gap: 2px;
    border-radius: 9px;
    background: var(--surface-2);
  }
  .seg a {
    height: 24px;
    padding: 0 10px;
    display: grid;
    place-items: center;
    border-radius: 7px;
    font: 600 12.5px var(--font-ui);
    color: var(--muted);
    text-decoration: none;
  }
  .seg a.on {
    background: var(--bg);
    color: var(--text);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.16);
  }
  .vers {
    display: flex;
    gap: 4px;
    overflow-x: auto;
    scrollbar-width: none;
    max-width: 100%;
  }
  .vers::-webkit-scrollbar {
    display: none;
  }
  .ver {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 26px;
    padding: 0 9px;
    border-radius: 999px;
    font: 600 12px var(--font-ui);
    color: var(--muted);
    text-decoration: none;
    transition: background 0.15s, color 0.15s;
  }
  .ver:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  .ver.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .ver .r {
    font-weight: 500;
    color: var(--accent);
  }
  .missing {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 6px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .mk {
    opacity: 0.8;
  }
  .ml {
    color: var(--text);
    opacity: 0.75;
  }
  .find {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: var(--accent);
    text-decoration: none;
    font-weight: 500;
  }
  .find:hover {
    text-decoration: underline;
  }
  /* Phones: the other instruments drop their rating so all of them fit. */
  @media (max-width: 420px) {
    .tab:not(.on) .rate {
      display: none;
    }
    .tab {
      padding: 0 10px 0 9px;
    }
  }
  @media print {
    .parts {
      display: none;
    }
  }
</style>
