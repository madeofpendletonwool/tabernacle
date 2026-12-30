<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    title,
    onclose,
    children,
    width = 380,
    z = 60,
  }: { title: string; onclose: () => void; children: Snippet; width?: number; z?: number } = $props();

  // Render at the end of <body>: inside the sticky header (its backdrop-filter
  // makes it the containing block for position: fixed) the backdrop would
  // only cover the header.
  function portal(node: HTMLElement) {
    document.body.append(node);
    return () => node.remove();
  }
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && onclose()} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="backdrop" {@attach portal} style:z-index={z} onclick={(e) => e.target === e.currentTarget && onclose()}>
  <div class="modal" role="dialog" aria-modal="true" aria-label={title} style:max-width="{width}px">
    <h2>{title}</h2>
    {@render children()}
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: grid;
    place-items: center;
    padding: 16px;
    background: rgb(0 0 0 / 0.45);
    backdrop-filter: blur(2px);
    animation: fade 0.12s ease-out;
  }
  .modal {
    width: 100%;
    /* Tall dialogs (the band panel on a phone) scroll inside. */
    max-height: calc(100dvh - 32px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 22px 22px 18px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 14px;
    box-shadow: 0 20px 60px rgb(0 0 0 / 0.35);
  }
  h2 {
    margin: 0 0 14px;
    font-size: 17px;
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
</style>
