<script lang="ts">
  // A band's avatar: its emoji or initials on a soft tile in the band's colour.
  import type { GroupRef } from '../../lib/api';
  import { groupAvatar, groupHue } from '../../lib/groups';

  let { group, size = 40 }: { group: Pick<GroupRef, 'id' | 'name' | 'emoji' | 'color'>; size?: number } = $props();
  let emoji = $derived(!!group.emoji);
</script>

<span class="gav" class:emoji style:--sz="{size}px" style:--h={groupHue(group)} aria-hidden="true">{groupAvatar(group)}</span>

<style>
  .gav {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: var(--sz);
    height: var(--sz);
    border-radius: calc(var(--sz) * 0.3);
    background: hsl(var(--h) 60% 55% / 0.16);
    color: hsl(var(--h) 55% 52%);
    font: 700 calc(var(--sz) * 0.36) / 1 var(--font-ui);
    letter-spacing: 0.02em;
    user-select: none;
  }
  :global([data-theme='light']) .gav {
    color: hsl(var(--h) 55% 38%);
  }
  .gav.emoji {
    font-size: calc(var(--sz) * 0.52);
  }
</style>
