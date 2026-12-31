<script lang="ts">
  // "I have 25 minutes", or the time left when a session's on. The sheet it opens is App's.
  import Icon from '../../Icon.svelte';
  import { leftText } from '../../../lib/write/session/clock';
  import { session } from '../../../lib/write/session/session.svelte';

  let { album = null, tool = false }: { album?: number | null; tool?: boolean } = $props();
  let text = $derived(session.active ? leftText(session.left) : `I have ${session.prefs.minutes} minutes`);
  const open = () => (session.sheet = { view: 'choose', album: session.active ? session.active.album : album });
</script>

{#if tool}
  <button class="tool" onclick={open} title="One thing to work on, picked for the time you have"><span class="ti"><Icon name="clock" size={18} /></span>{text}</button>
{:else}
  <button class="btn primary" onclick={open} title="One thing to work on, picked for the time you have"><Icon name="clock" size={15} /> {text}</button>
{/if}

<style>
  .btn {
    flex: none;
  }
  .tool {
    all: unset;
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 40px;
    padding: 0 14px 0 6px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }
  .tool:hover {
    filter: brightness(1.08);
  }
  .tool:focus-visible {
    outline: 2px solid var(--accent);
  }
  .ti {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--surface);
  }
</style>
