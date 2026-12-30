<script lang="ts">
  // Tracks and minutes against the goal: planned (light) and done (solid).
  import type { Album } from '../../../lib/write/album/types';
  import { progress } from '../../../lib/write/album/goal';

  let { album }: { album: Album } = $props();
  let p = $derived(progress(album));
  const min = (s: number) => Math.round(s / 60);
  const pc = (n: number, of: number) => `${Math.min(100, (100 * n) / of)}%`;
</script>

{#snippet meter(done: number, planned: number, goal: number | null, label: string)}
  {#if goal}
    <div class="m" role="img" aria-label={label}><i class="plan" style:width={pc(planned, goal)}></i><i class="done" style:width={pc(done, goal)}></i></div>
  {/if}
{/snippet}

<div class="p">
  <div class="one">
    <div class="n"><b>{p.tracks}</b>{album.goal.min ? ` of ${album.goal.min}` : ''} {p.tracks === 1 && !album.goal.min ? 'track' : 'tracks'}<span class="muted">{p.done} done</span></div>
    {@render meter(p.done, p.tracks, album.goal.min, `${p.tracks} tracks planned and ${p.done} done, of ${album.goal.min}`)}
  </div>
  <div class="one">
    <div class="n"><b>{p.estimated ? '~' : ''}{min(p.seconds)}</b>{album.goal.sec ? ` of ${min(album.goal.sec)}` : ''} min<span class="muted">{min(p.doneSeconds)} done</span></div>
    {@render meter(p.doneSeconds, p.seconds, album.goal.sec, `${min(p.seconds)} minutes planned and ${min(p.doneSeconds)} done, of ${min(album.goal.sec ?? 0)}`)}
  </div>
</div>

<style>
  .p {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 28px;
  }
  .one {
    flex: 1 1 150px;
  }
  .n {
    font-size: 13.5px;
    white-space: nowrap;
  }
  .n b {
    font-size: 19px;
    letter-spacing: -0.01em;
  }
  .n .muted {
    margin-left: 8px;
    font-size: 12.5px;
  }
  .m {
    position: relative;
    height: 6px;
    margin-top: 5px;
    border-radius: 99px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .m i {
    position: absolute;
    inset: 0 auto 0 0;
    border-radius: 99px;
  }
  .plan {
    background: color-mix(in srgb, var(--good) 34%, var(--surface-2));
  }
  .done {
    background: var(--good);
  }
</style>
