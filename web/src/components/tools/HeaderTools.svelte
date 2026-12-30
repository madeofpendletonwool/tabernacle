<script lang="ts">
  // The header's tools button: Tuner and Metronome. On narrow phones the
  // header has no room, and the same two are in the account menu.
  import { metro } from '../../lib/metronome/metronome.svelte';
  import Icon from '../Icon.svelte';

  let open = $state(false);
  let root = $state<HTMLElement>();
  function onDocClick(e: MouseEvent) {
    if (open && root && !root.contains(e.target as Node)) open = false;
  }
</script>

<svelte:document onclick={onDocClick} />
<svelte:window onkeydown={(e) => e.key === 'Escape' && (open = false)} />

<div class="tools" bind:this={root}>
  <button class="btn ghost icon" class:running={metro.running} onclick={() => (open = !open)} aria-haspopup="menu" aria-expanded={open} aria-label="Tools: tuner and metronome" title="Tuner and metronome">
    <Icon name="fork" size={17} />
  </button>
  {#if open}
    <div class="menu" role="menu">
      <a role="menuitem" href="/tuner" onclick={() => (open = false)}>
        <span class="ic"><Icon name="fork" size={16} /></span>
        <span><b>Tuner</b><small>Guitar, ukulele, bass</small></span>
      </a>
      <a role="menuitem" href="/metronome" onclick={() => (open = false)}>
        <span class="ic"><Icon name="metronome" size={16} /></span>
        <span><b>Metronome</b><small>{metro.running ? `Playing · ${metro.bpm} bpm` : 'Accents, subdivisions, trainer'}</small></span>
      </a>
    </div>
  {/if}
</div>

<style>
  .tools {
    position: relative;
    align-self: center;
  }
  .btn.running {
    color: var(--accent);
  }
  .menu {
    position: absolute;
    right: 0;
    top: calc(100% + 8px);
    z-index: 40;
    min-width: 240px;
    padding: 6px;
    background: var(--surface);
    border-radius: 12px;
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.2),
      0 14px 40px rgb(0 0 0 / 0.3);
  }
  a {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 10px;
    border-radius: 8px;
    text-decoration: none;
  }
  a:hover {
    background: var(--surface-2);
  }
  .ic {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    background: var(--accent-soft);
    color: var(--accent);
    flex: none;
  }
  a b {
    display: block;
    font-size: 14px;
    font-weight: 600;
  }
  small {
    display: block;
    font-size: 12px;
    color: var(--muted);
  }
</style>
