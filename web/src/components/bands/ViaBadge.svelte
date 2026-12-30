<script lang="ts">
  // "via The Hounds": a subtle note that something is here through a band.
  import type { GroupRef } from '../../lib/api';
  import { groupHue, viaLabel } from '../../lib/groups';

  let { groups }: { groups: GroupRef[] | undefined } = $props();
  let first = $derived(groups?.[0]);
</script>

{#if first}
  <span class="via" style:--h={groupHue(first)} title={groups!.map((g) => g.name).join(', ')}>
    <span class="dot">{first.emoji || ''}</span>{viaLabel(groups)}
  </span>
{/if}

<style>
  .via {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dot {
    flex: none;
    display: inline-grid;
    place-items: center;
    min-width: 8px;
    height: 8px;
    border-radius: 3px;
    background: hsl(var(--h) 60% 55% / 0.7);
    font-size: 11px;
    line-height: 1;
  }
  .dot:not(:empty) {
    background: none;
    height: auto;
  }
</style>
