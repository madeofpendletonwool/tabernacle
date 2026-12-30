<script lang="ts">
  // The header's More: the sections that aren't used every day, and the
  // tools. On one of its pages it carries that page's name, underlined like
  // the other sections, so you can see where you are.
  import { metro } from '../lib/metronome/metronome.svelte';
  import { router } from '../lib/router.svelte';
  import Icon from './Icon.svelte';

  type Item = { href: string; label: string; icon: string; current: boolean; badge?: string };
  let { items, badgeLabel = 'New' }: { items: Item[]; badgeLabel?: string } = $props();

  let open = $state(false);
  let root = $state<HTMLElement>();
  let trigger = $state<HTMLButtonElement>();
  let here = $derived(items.find((i) => i.current));
  let hasBadge = $derived(items.some((i) => i.badge));

  // Going anywhere closes it.
  $effect(() => {
    void router.path;
    open = false;
  });
  function onDocClick(e: MouseEvent) {
    if (open && root && !root.contains(e.target as Node)) open = false;
  }
  function onKey(e: KeyboardEvent) {
    if (!open) return;
    if (e.key === 'Escape') {
      open = false;
      trigger?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const links = [...(root?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
      const i = links.indexOf(document.activeElement as HTMLElement);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      e.preventDefault();
      links[i < 0 ? (step > 0 ? 0 : links.length - 1) : (i + step + links.length) % links.length]?.focus();
    }
  }
</script>

<!-- (On the window: Safari doesn't focus a button that's clicked.) -->
<svelte:window onkeydown={onKey} />
<svelte:document onclick={onDocClick} />

<div class="more" bind:this={root}>
  <button bind:this={trigger} class="trigger" class:current={!!here} onclick={() => (open = !open)} aria-haspopup="menu" aria-expanded={open}>
    {here?.label ?? 'More'}<span class="chev" class:open><Icon name="chevron-down" size={14} /></span>
    {#if hasBadge && !open}<span class="pip" role="img" aria-label={badgeLabel}></span>{/if}
  </button>
  {#if open}
    <div class="menu" role="menu" aria-label="More">
      {#each items as m (m.href)}
        <a role="menuitem" href={m.href} class:current={m.current} aria-current={m.current ? 'page' : undefined} onclick={() => (open = false)}>
          <span class="ic"><Icon name={m.icon} size={17} /></span>
          <span class="lbl">{m.label}</span>
          {#if m.href === '/metronome' && metro.running}<small>{metro.bpm} bpm</small>{/if}
          {#if m.badge}<span class="b" class:dot={m.badge === '•'}>{m.badge === '•' ? '' : m.badge}</span>{/if}
        </a>
      {/each}
    </div>
  {/if}
</div>

<style>
  .more {
    position: relative;
    display: flex;
  }
  .trigger {
    all: unset;
    position: relative;
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 14px;
    font-weight: 500;
    color: var(--muted);
    cursor: pointer;
    transition: color 0.15s;
  }
  .trigger:hover,
  .trigger.current,
  .trigger[aria-expanded='true'] {
    color: var(--text);
  }
  .trigger.current::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: -1px;
    height: 2px;
    border-radius: 2px;
    background: var(--accent);
  }
  .trigger:focus-visible::before {
    content: '';
    position: absolute;
    inset: 11px -8px;
    border-radius: 9px;
    box-shadow: 0 0 0 2px var(--accent);
  }
  a:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .chev {
    display: grid;
    transition: transform 0.15s;
  }
  .chev.open {
    transform: rotate(180deg);
  }
  .pip {
    position: absolute;
    top: 15px;
    right: -6px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent);
  }
  .menu {
    position: absolute;
    left: -14px;
    top: calc(100% + 6px);
    z-index: 40;
    width: 216px;
    padding: 6px;
    background: var(--surface);
    border-radius: 14px;
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.2),
      0 14px 40px rgb(0 0 0 / 0.3);
  }
  a {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 7px 10px 7px 7px;
    border-radius: 9px;
    font-size: 14px;
    font-weight: 500;
    text-decoration: none;
  }
  a:hover,
  a.current {
    background: var(--surface-2);
  }
  .ic {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 9px;
    background: var(--accent-soft);
    color: var(--accent);
    flex: none;
  }
  .lbl {
    flex: 1;
  }
  small {
    font-size: 12px;
    color: var(--accent);
  }
  .b {
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    box-sizing: border-box;
    border-radius: 999px;
    background: var(--accent);
    color: var(--accent-ink);
    font: 700 11px/18px var(--font-ui);
    text-align: center;
  }
  .b.dot {
    min-width: 7px;
    width: 7px;
    height: 7px;
    padding: 0;
  }
  @media (prefers-reduced-motion: reduce) {
    .chev {
      transition: none;
    }
  }
</style>
