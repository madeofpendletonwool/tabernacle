<script lang="ts">
  // "Update available": a new version is installed and waits for the person
  // to reload. Hidden in stage mode, so it never gets in the way of a song.
  import { applyUpdate, pwa } from '../lib/pwa.svelte';
  import { router } from '../lib/router.svelte';

  let later = $state(false);
  let hidden = $derived(router.query.has('stage'));
</script>

{#if pwa.updateReady && !later && !hidden}
  <div class="update" role="status">
    <span>Update available</span>
    <button class="btn ghost" onclick={() => (later = true)}>Later</button>
    <button class="btn primary" onclick={applyUpdate}>Reload</button>
  </div>
{/if}

<style>
  .update {
    position: fixed;
    left: 16px;
    bottom: calc(12px + var(--dock-h, env(safe-area-inset-bottom)) + var(--player-h, 0px));
    max-width: calc(100vw - 32px);
    z-index: 50;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 6px 6px 14px;
    border-radius: 12px;
    background: var(--surface);
    box-shadow: 0 10px 34px rgb(0 0 0 / 0.32);
    font-size: 13.5px;
  }
  .update span {
    margin-right: 6px;
  }
  .btn {
    height: 30px;
  }
</style>
