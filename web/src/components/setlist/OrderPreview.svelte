<script lang="ts">
  // "Suggested order": the optimiser's running order next to the current one,
  // what it saves (retunes, capo changes, key jumps), pins, Apply.
  import type { EntryInput, Song } from '../../lib/api';
  import { keyRelation } from '../../lib/keys';
  import { splitSets, type Resolved } from '../../lib/setbuilder';
  import { breakdown, groupByTuning, orderCost, suggestOrder, type OrderItem } from '../../lib/setorder';
  import Icon from '../Icon.svelte';
  import Sheet from './Sheet.svelte';

  let {
    songs,
    resolved,
    entries,
    mode,
    onapply,
    onclose,
  }: {
    songs: Song[];
    resolved: Resolved[];
    entries: EntryInput[];
    mode: 'suggest' | 'tuning';
    onapply: (order: number[]) => void;
    onclose: () => void;
  } = $props();

  let items = $derived<OrderItem[]>(resolved.map((r, i) => ({ key: r.sounding, bpm: r.bpm, capo: r.capo, tuning: songs[i].tuning })));
  let pinFirst = $state(true);
  let pinLast = $state(false);
  let pinned = $state<number[]>([]);
  let seed = $state(1);

  // Each set (Set 1, Set 2, Encore…) is ordered on its own: songs don't move between sets.
  let parts = $derived(splitSets(entries));
  let result = $derived.by(() => {
    const order: number[] = [];
    for (const p of parts) {
      const local = items.slice(p.start, p.end);
      const o = { pinFirst, pinLast, pinned: pinned.filter((i) => i >= p.start && i < p.end).map((i) => i - p.start), seed };
      const ord = mode === 'tuning' ? groupByTuning(local, o) : suggestOrder(local, o).order;
      order.push(...ord.map((i) => i + p.start));
    }
    const input = items.map((_, i) => i);
    const inputCost = orderCost(items, input);
    const cost = orderCost(items, order);
    // Grouping by tuning is what was asked for; a suggestion must be better.
    const changed = order.some((v, i) => v !== i) && (mode === 'tuning' || cost < inputCost - 1e-9);
    return { order: changed ? order : input, before: breakdown(items, input), after: breakdown(items, changed ? order : input), changed, cost, inputCost };
  });

  function togglePin(i: number) {
    pinned = pinned.includes(i) ? pinned.filter((p) => p !== i) : [...pinned, i];
  }
  const isPinned = (i: number) => pinned.includes(i) || (pinFirst && parts.some((p) => p.start === i)) || (pinLast && parts.some((p) => p.end - 1 === i));

  function diffLine(a: number, b: number, unit: [string, string]) {
    if (a === b) return null;
    const n = Math.abs(a - b);
    return `${n} ${a > b ? 'fewer' : 'more'} ${n === 1 ? unit[0] : unit[1]}`;
  }
  let gains = $derived(
    [
      diffLine(result.before.tuningChanges, result.after.tuningChanges, ['retune', 'retunes']),
      diffLine(result.before.capoChanges, result.after.capoChanges, ['capo change', 'capo changes']),
      diffLine(result.before.distantKeys, result.after.distantKeys, ['distant key jump', 'distant key jumps']),
    ].filter((x) => x !== null),
  );
  const tone = (i: number, order: number[]) => {
    if (i === 0) return 'none';
    const r = keyRelation(resolved[order[i - 1]].sounding, resolved[order[i]].sounding);
    return r === 'same' || r === 'relative' ? 'good' : r === 'distant' ? 'far' : r === 'unknown' ? 'none' : 'ok';
  };
</script>

<Sheet title={mode === 'tuning' ? 'Group by tuning' : 'Suggested order'} subtitle={mode === 'tuning' ? 'Songs in the same tuning together, standard first' : 'Fewer retunes and capo moves, smoother keys, a set that builds'} {onclose} width={560}>
  <div class="opts">
    <label class="tog"><input type="checkbox" bind:checked={pinFirst} /> Keep the {parts.length > 1 ? 'openers' : 'opener'}</label>
    <label class="tog"><input type="checkbox" bind:checked={pinLast} /> Keep the {parts.length > 1 ? 'closers' : 'closer'}</label>
    {#if mode === 'suggest'}
      <button class="btn ghost sm" onclick={() => seed++} title="Look for another good order"><Icon name="refresh" size={13} /> Another idea</button>
    {/if}
  </div>

  {#if !result.changed}
    <p class="same"><Icon name="check" size={15} /> The current order is already the best this found{pinned.length || pinFirst || pinLast ? ' with these pins' : ''}.</p>
  {:else}
    <p class="gain">
      <Icon name="wand" size={15} />
      {gains.length ? gains.join(' · ') : 'A smoother flow'} · cost {Math.round(result.inputCost)} → {Math.round(result.cost)}
    </p>
  {/if}

  <ol class="list">
    {#each result.order as from, to (from)}
      {@const r = resolved[from]}
      {@const moved = from - to}
      {@const part = parts.length > 1 ? parts.find((p) => p.start === to) : undefined}
      {#if part}<li class="sh">{part.label}</li>{/if}
      <li class:pinned={isPinned(from)}>
        <span class="n">{to + 1}</span>
        <span class="tone {tone(to, result.order)}"></span>
        <span class="t"><b>{songs[from].title}</b><span class="muted">{[r.soundingName, r.capo ? `capo ${r.capo}` : '', r.bpm ? `${Math.round(r.bpm)} BPM` : '', r.standardTuning ? '' : r.tuning].filter(Boolean).join(' · ')}</span></span>
        {#if moved !== 0}<span class="mv" class:up={moved > 0}>{moved > 0 ? '↑' : '↓'}{Math.abs(moved)}</span>{/if}
        <button class="pin" class:on={isPinned(from)} onclick={() => togglePin(from)} disabled={(pinFirst && parts.some((p) => p.start === from)) || (pinLast && parts.some((p) => p.end - 1 === from))} aria-label="Keep {songs[from].title} at position {from + 1}" title="Keep this song where it is now"><Icon name="pin" size={14} /></button>
      </li>
    {/each}
  </ol>
  <p class="muted note">A pinned song stays at the position it has now.</p>

  {#snippet footer()}
    <button class="btn ghost" onclick={onclose}>Cancel</button>
    <span class="spacer"></span>
    <button class="btn primary" disabled={!result.changed} onclick={() => onapply(result.order)}><Icon name="check" size={14} /> Apply order</button>
  {/snippet}
</Sheet>

<style>
  .opts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    margin-bottom: 10px;
  }
  .tog {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 13.5px;
    cursor: pointer;
  }
  .tog input {
    width: 17px;
    height: 17px;
    accent-color: var(--accent);
  }
  .sm {
    height: 30px;
    margin-left: auto;
  }
  .gain,
  .same {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 10px;
    padding: 10px 12px;
    border-radius: 12px;
    font-size: 13.5px;
    font-weight: 600;
  }
  .gain {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .same {
    background: var(--good-soft);
    color: var(--good);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .list li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 50px;
    padding: 4px 4px 4px 2px;
    border-radius: 10px;
  }
  .list li.sh {
    min-height: 0;
    padding: 10px 4px 2px 36px;
    font-size: 11.5px;
    font-weight: 750;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--accent);
  }
  .list li.pinned {
    background: var(--surface-2);
  }
  .n {
    width: 22px;
    text-align: right;
    font: 600 13px var(--font-mono);
    color: var(--muted);
  }
  .tone {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex: none;
    background: transparent;
  }
  .tone.good {
    background: var(--good);
  }
  .tone.ok {
    background: var(--accent);
  }
  .tone.far {
    background: var(--danger);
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
    font-size: 12.5px;
  }
  .mv {
    font: 650 12px var(--font-mono);
    color: var(--muted);
  }
  .mv.up {
    color: var(--accent);
  }
  .pin {
    all: unset;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    color: var(--muted);
    opacity: 0.55;
    cursor: pointer;
  }
  .pin.on {
    opacity: 1;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .pin:disabled {
    cursor: default;
  }
  .note {
    margin: 10px 0 0;
    font-size: 12px;
  }
  .spacer {
    flex: 1;
  }
</style>
