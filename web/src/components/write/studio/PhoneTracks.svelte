<script lang="ts">
  // The recorded tracks on a phone: hear them, mute and solo, pick one to
  // record on. Editing regions is for a bigger screen.
  import Icon from '../../Icon.svelte';
  import { kindOf, spansOf, trackColor, trackName } from '../../../lib/write/studio/place';
  import { input } from '../../../lib/write/studio/input.svelte';
  import type { Studio } from '../../../lib/write/studio/studio.svelte';

  let { studio, total, readOnly }: { studio: Studio; total: number; readOnly: boolean } = $props();
</script>

{#if studio.tracks.length}
  <h3>Recorded tracks</h3>
  <ul>
    {#each studio.tracks as t, i (t.id)}
      {@const name = trackName(t, i)}
      <li class:off={t.mute} class:armed={studio.armed === t.id} style="--k:{trackColor(t)}">
        <div class="row">
          <span class="ic"><Icon name={kindOf(t.kind).icon} size={15} /></span>
          <b>{name}</b>
          {#if t.unused && !t.regions.length}<button class="put" disabled={readOnly} onclick={() => studio.setTrack(t.id, (x) => delete x.unused)}>Not needed</button>{/if}
          {#if !readOnly}
            <button class="arm" class:on={studio.armed === t.id} aria-pressed={studio.armed === t.id} aria-label="Record on {name}" disabled={!!studio.rec} onclick={() => (studio.armed === t.id ? studio.arm(null) : (studio.arm(t.id), void input.start()))}><i></i></button>
          {/if}
          <button class="ms" class:on={t.mute} aria-pressed={!!t.mute} aria-label="Mute {name}" onclick={() => studio.setTrack(t.id, (x) => (x.mute = !x.mute || undefined))}>M</button>
          <button class="ms" class:on={t.solo} aria-pressed={!!t.solo} aria-label="Solo {name}" onclick={() => studio.setTrack(t.id, (x) => (x.solo = !x.solo || undefined))}>S</button>
        </div>
        <div class="map" aria-hidden="true">
          {#each spansOf(t, studio.place) as s (s.r.id)}<i style="left:{(s.a / total) * 100}%;width:{Math.max(1, ((s.b - s.a) / total) * 100)}%"></i>{/each}
        </div>
      </li>
    {/each}
  </ul>
{/if}

<style>
  h3 {
    margin: 4px 2px 0;
    font-size: 13px;
    color: var(--muted);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  li {
    background: var(--surface);
    border-radius: 14px;
    padding: 9px 10px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .armed {
    background: color-mix(in srgb, var(--danger) 9%, var(--surface));
  }
  .row {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  b {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .off b,
  .off .map {
    opacity: 0.45;
  }
  .ic {
    color: var(--k);
  }
  button {
    border: 0;
    width: 38px;
    height: 34px;
    border-radius: 10px;
    background: var(--surface-2);
    color: var(--muted);
    font: inherit;
    font-weight: 700;
    display: grid;
    place-items: center;
  }
  .put {
    width: auto;
    padding: 0 10px;
    font-size: 12px;
  }
  .ms.on {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .arm i {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--danger);
  }
  .arm.on {
    background: var(--danger);
  }
  .arm.on i {
    background: #fff;
  }
  .map {
    position: relative;
    height: 10px;
    border-radius: 5px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .map i {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 4px;
    background: var(--k);
    opacity: 0.8;
  }
</style>
