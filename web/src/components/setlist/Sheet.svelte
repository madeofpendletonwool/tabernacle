<script lang="ts">
  // A bottom sheet on a phone, a dialog on a bigger screen (the setlist builder's panels).
  import type { Snippet } from 'svelte';
  import Icon from '../Icon.svelte';

  let {
    title,
    subtitle = '',
    onclose,
    children,
    footer,
    width = 460,
  }: { title: string; subtitle?: string; onclose: () => void; children: Snippet; footer?: Snippet; width?: number } = $props();

  function portal(node: HTMLElement) {
    document.body.append(node);
    return () => node.remove();
  }
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && onclose()} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="backdrop" {@attach portal} onclick={(e) => e.target === e.currentTarget && onclose()}>
  <div class="sheet" role="dialog" aria-modal="true" aria-label={title} style:max-width="{width}px">
    <div class="grab"></div>
    <div class="top">
      <div class="titles">
        <h2>{title}</h2>
        {#if subtitle}<p class="muted sub">{subtitle}</p>{/if}
      </div>
      <button class="btn ghost icon close" onclick={onclose} aria-label="Close"><Icon name="x" size={18} /></button>
    </div>
    <div class="body">{@render children()}</div>
    {#if footer}<div class="foot">{@render footer()}</div>{/if}
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 70;
    display: grid;
    place-items: center;
    padding: 16px;
    background: rgb(0 0 0 / 0.45);
    backdrop-filter: blur(2px);
    animation: fade 0.14s ease-out;
  }
  .sheet {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-height: calc(100dvh - 32px);
    background: var(--surface);
    border-radius: 20px;
    box-shadow: 0 24px 70px rgb(0 0 0 / 0.35);
    overflow: hidden;
  }
  .grab {
    display: none;
  }
  .top {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 18px 14px 4px 20px;
  }
  .titles {
    flex: 1;
    min-width: 0;
  }
  h2 {
    margin: 0;
    font-size: 18px;
    letter-spacing: -0.01em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sub {
    margin: 2px 0 0;
    font-size: 13px;
  }
  .close {
    width: 34px;
    height: 34px;
    flex: none;
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 10px 20px 18px;
  }
  .foot {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 12px 20px calc(14px + env(safe-area-inset-bottom));
    background: var(--surface);
    box-shadow: 0 -1px 0 var(--line);
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
  @keyframes rise {
    from {
      transform: translateY(40px);
      opacity: 0.4;
    }
  }
  @media (max-width: 640px) {
    .backdrop {
      place-items: end stretch;
      padding: 0;
    }
    .sheet {
      max-width: none !important;
      max-height: calc(100dvh - 24px - env(safe-area-inset-top));
      border-radius: 22px 22px 0 0;
      animation: rise 0.2s ease-out;
    }
    .grab {
      display: block;
      width: 38px;
      height: 5px;
      margin: 8px auto 0;
      border-radius: 99px;
      background: var(--line-strong);
    }
    .top {
      padding-top: 8px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .backdrop,
    .sheet {
      animation: none;
    }
  }
</style>
