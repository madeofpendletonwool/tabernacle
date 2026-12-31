<script lang="ts">
  // The time left, in the header it's put in: never over anything, and
  // while something's being recorded it doesn't change or take a click.
  import Icon from '../../Icon.svelte';
  import { leftText, NEAR_END } from '../../../lib/write/session/clock';
  import { session } from '../../../lib/write/session/session.svelte';

  /** `still`: a take's being recorded. `next`: whether to say what's next when the step's finished. */
  let { still = false, next = true }: { still?: boolean; next?: boolean } = $props();

  let shown = $state({ text: '', near: false, done: false });
  $effect(() => {
    if (still || !session.active) return;
    const done = next && session.finished && session.left > NEAR_END;
    shown = { text: leftText(session.left), near: session.left <= NEAR_END, done };
  });
</script>

{#if session.active && shown.text}
  <button
    class="chip"
    class:near={shown.near}
    class:done={shown.done}
    disabled={still}
    title={shown.near ? 'Nearly time: finish what you’re on, then wrap up' : 'Your session: what’s next, more time, or wrap up'}
    onclick={(e) => (e.currentTarget.blur(), (session.sheet = { view: 'choose', album: session.active!.album }))}
  >
    <Icon name="clock" size={14} />{shown.text.replace(' left', '')}{#if shown.text.endsWith(' left')}<span class="long"> left</span>{/if}{#if shown.done}<b>What’s next?</b>{:else if shown.near}<b>Wrap up</b>{/if}
  </button>
{/if}

<style>
  .chip {
    flex: none;
    align-self: center;
    display: inline-flex;
    align-items: center;
    gap: 0.3em;
    height: 28px;
    padding: 0 10px;
    border: 0;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--muted);
    font: 500 12.5px var(--font-ui);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    cursor: pointer;
  }
  .chip:hover {
    color: var(--text);
  }
  .near,
  .done,
  .near:hover,
  .done:hover {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .chip b {
    font-weight: 600;
    margin-left: 3px;
  }
  .chip:disabled {
    cursor: default;
    opacity: 0.6;
  }
  .chip:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  @media (max-width: 640px) {
    .chip b,
    .long {
      display: none;
    }
  }
</style>
