<script lang="ts">
  // One stroke of a strumming pattern: ↓ / ↑ (heavier when accented), a
  // cross over the arrow for a muted chuck, a dotted arrow for palm mute, a
  // dot for "no strum" and a bar for a rest. Colour comes from the parent.
  import type { StrumBeat } from '../lib/strum';

  let { beat }: { beat: StrumBeat } = $props();
  let w = $derived(beat.accent ? 3.1 : 2);
</script>

<svg viewBox="0 0 20 30" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
  {#if beat.stroke === 'D' || beat.stroke === 'pm'}
    <path
      d="M10 4.5v20M4.8 19.3 10 24.5l5.2-5.2"
      stroke-width={w}
      opacity={beat.mute ? 0.45 : 1}
      stroke-dasharray={beat.stroke === 'pm' ? '2.6 2.6' : undefined}
    />
  {:else if beat.stroke === 'U'}
    <path d="M10 25.5v-20M4.8 10.7 10 5.5l5.2 5.2" stroke-width={w} opacity={beat.mute ? 0.45 : 1} />
  {:else if beat.stroke === 'rest'}
    <rect x="6" y="13.5" width="8" height="3" rx="1.2" fill="currentColor" stroke="none" opacity="0.6" />
  {:else}
    <circle cx="10" cy="15" r="1.7" fill="currentColor" stroke="none" opacity="0.4" />
  {/if}
  {#if beat.mute}
    <path d="M5.5 10.5l9 9M14.5 10.5l-9 9" stroke-width={beat.accent ? 3 : 2.3} />
  {/if}
</svg>
