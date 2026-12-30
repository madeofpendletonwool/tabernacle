<script lang="ts">
  // The app's sections as a bottom tab bar on phones (in thumb reach). Not
  // on the song reader, which is a full-screen view with its own action bar.
  // Five tabs at most; the last, More, opens a sheet with the rest.
  import { onDestroy } from 'svelte';
  import { setDock } from '../lib/chrome.svelte';
  import { router } from '../lib/router.svelte';
  import Icon from './Icon.svelte';

  type Item = { href: string; label: string; icon: string; current: boolean; badge?: string };
  let { items, more = [] }: { items: Item[]; more?: Item[] } = $props();

  let h = $state(0);
  $effect(() => setDock('tabbar', h));
  onDestroy(() => setDock('tabbar', 0));

  let open = $state(false);
  let moreCurrent = $derived(more.some((m) => m.current));
  // Something in the sheet wants attention: a dot on More.
  let moreBadge = $derived(more.some((m) => m.badge));
  // Going anywhere closes it.
  $effect(() => {
    void router.path;
    open = false;
  });
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && (open = false)} />

<div class="space" style:height="{h}px" aria-hidden="true"></div>
{#if open}
  <button class="scrim" aria-label="Close" onclick={() => (open = false)}></button>
  <div class="sheet" role="menu" aria-label="More" style:bottom="{h}px">
    {#each more as m (m.href)}
      <a role="menuitem" href={m.href} class:current={m.current}>
        <span class="mi"><Icon name={m.icon} size={20} /></span>
        <span>{m.label}</span>
        {#if m.badge}<span class="b" class:dot={m.badge === '•'}>{m.badge === '•' ? '' : m.badge}</span>{/if}
      </a>
    {/each}
  </div>
{/if}
<nav class="tabbar" bind:clientHeight={h} aria-label="Sections">
  {#each items as n (n.href)}
    <a href={n.href} class:current={n.current && !open} aria-current={n.current ? 'page' : undefined}>
      <span class="ic"><Icon name={n.icon} size={21} /></span>
      <span class="lbl">{n.label}</span>
    </a>
  {/each}
  {#if more.length}
    <button class:current={moreCurrent || open} aria-haspopup="menu" aria-expanded={open} onclick={() => (open = !open)}>
      <span class="ic"><Icon name="more" size={21} />{#if moreBadge && !open}<span class="pip" aria-label="New"></span>{/if}</span>
      <span class="lbl">More</span>
    </button>
  {/if}
</nav>

<style>
  .tabbar {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 30;
    display: flex;
    padding: 0 max(6px, env(safe-area-inset-right)) env(safe-area-inset-bottom) max(6px, env(safe-area-inset-left));
    background: color-mix(in srgb, var(--bg) 96%, transparent);
    backdrop-filter: saturate(1.4) blur(14px);
    -webkit-backdrop-filter: saturate(1.4) blur(14px);
    box-shadow: 0 -1px 0 var(--line);
  }
  a,
  button {
    all: unset;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    height: 56px;
    color: var(--muted);
    text-decoration: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    touch-action: manipulation;
  }
  .ic {
    position: relative;
    display: grid;
    place-items: center;
    width: 48px;
    height: 28px;
    border-radius: 999px;
    transition: background 0.15s, color 0.15s;
  }
  .lbl {
    font: 600 11px var(--font-ui);
    letter-spacing: 0.01em;
  }
  .current {
    color: var(--text);
  }
  .current .ic {
    background: var(--accent-soft);
    color: var(--accent);
  }
  a:focus-visible,
  button:focus-visible {
    outline: none;
  }
  a:focus-visible .ic,
  button:focus-visible .ic {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .scrim {
    all: unset;
    position: fixed;
    inset: 0;
    z-index: 29;
    background: rgb(0 0 0 / 0.28);
  }
  .sheet {
    position: fixed;
    z-index: 31;
    right: max(10px, env(safe-area-inset-right));
    left: max(10px, env(safe-area-inset-left));
    margin-bottom: 8px;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
    padding: 8px;
    border-radius: 20px;
    background: var(--surface);
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.2),
      0 18px 50px rgb(0 0 0 / 0.35);
    animation: up 0.16s ease-out;
  }
  @keyframes up {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
  .sheet a {
    flex-direction: row;
    justify-content: flex-start;
    gap: 12px;
    height: 54px;
    padding: 0 12px;
    border-radius: 14px;
    color: var(--text);
    font: 600 15px var(--font-ui);
  }
  .sheet a:active,
  .sheet a.current {
    background: var(--surface-2);
  }
  .pip {
    position: absolute;
    top: 2px;
    right: 11px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 0 2px var(--bg);
  }
  .b {
    margin-left: auto;
    min-width: 20px;
    height: 20px;
    padding: 0 6px;
    box-sizing: border-box;
    border-radius: 999px;
    background: var(--accent);
    color: var(--accent-ink);
    font: 700 11.5px/20px var(--font-ui);
    text-align: center;
  }
  .b.dot {
    min-width: 8px;
    width: 8px;
    height: 8px;
    padding: 0;
  }
  .mi {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 11px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  @media (prefers-reduced-motion: reduce) {
    .sheet {
      animation: none;
    }
  }
  @media print {
    .tabbar,
    .space,
    .sheet,
    .scrim {
      display: none;
    }
  }
</style>
