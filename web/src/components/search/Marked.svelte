<script lang="ts">
  // Text with the search's matches highlighted. Rendered as text nodes, so
  // whatever is in a song shows as written (never as HTML).
  import { snippetParts } from '../../lib/search';

  let { text }: { text: string | undefined | null } = $props();
  let parts = $derived(snippetParts(text));
</script>

{#each parts as p, i (i)}{#if p.hit}<mark>{p.text}</mark>{:else}{p.text}{/if}{/each}

<style>
  mark {
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 650;
    border-radius: 4px;
    padding: 0 1px;
    margin: 0 -1px;
  }
</style>
