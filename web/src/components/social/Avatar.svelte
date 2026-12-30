<script lang="ts">
  // A person: their initials on a soft colour of their own (the same one
  // the band avatars use), linking to their profile when asked.
  import { personName, type Person } from '../../lib/api';
  import { hue, initials } from '../../lib/band/logic';
  import { profilePath } from '../../lib/social';

  let { person, size = 40, link = false, ring = false }: { person: Person; size?: number; link?: boolean; ring?: boolean } = $props();
  let name = $derived(personName(person));
</script>

{#if link}
  <a class="av" class:ring href={profilePath(person)} style:--sz="{size}px" style:--h={hue('u' + person.id)} aria-label={name} title={name}>{initials(name)}</a>
{:else}
  <span class="av" class:ring style:--sz="{size}px" style:--h={hue('u' + person.id)} aria-hidden="true">{initials(name)}</span>
{/if}

<style>
  .av {
    flex: none;
    display: grid;
    place-items: center;
    width: var(--sz);
    height: var(--sz);
    border-radius: 50%;
    background: linear-gradient(150deg, hsl(var(--h) 52% 52%), hsl(var(--h) 46% 38%));
    color: #fff;
    font: 650 calc(var(--sz) * 0.38) / 1 var(--font-ui);
    letter-spacing: 0.01em;
    text-decoration: none;
    user-select: none;
  }
  .ring {
    box-shadow: 0 0 0 3px var(--bg), 0 0 0 5px var(--accent);
  }
  a.av:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
