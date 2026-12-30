<script lang="ts">
  // Overlapping initials for a band's members.
  import { personName, type Person } from '../../lib/api';
  import { hue, initials } from '../../lib/band/logic';

  let { people, max = 5, size = 26 }: { people: Person[]; max?: number; size?: number } = $props();
  let shown = $derived(people.slice(0, max));
  let extra = $derived(people.length - shown.length);
</script>

<span class="stack" style:--sz="{size}px" aria-label="{people.length} {people.length === 1 ? 'member' : 'members'}">
  {#each shown as p (p.id)}
    <span class="av" style:--h={hue('u' + p.id)} title={personName(p)}>{initials(personName(p))}</span>
  {/each}
  {#if extra > 0}<span class="av more">+{extra}</span>{/if}
</span>

<style>
  .stack {
    display: inline-flex;
    align-items: center;
    flex: none;
  }
  .av {
    display: grid;
    place-items: center;
    width: var(--sz);
    height: var(--sz);
    margin-left: calc(var(--sz) * -0.18);
    border-radius: 50%;
    background: hsl(var(--h) 45% 42%);
    color: #fff;
    font: 650 calc(var(--sz) * 0.38) / 1 var(--font-ui);
    box-shadow: 0 0 0 2px var(--avatar-gap, var(--surface));
  }
  .av:first-child {
    margin-left: 0;
  }
  .av.more {
    background: var(--surface-2);
    color: var(--muted);
  }
</style>
