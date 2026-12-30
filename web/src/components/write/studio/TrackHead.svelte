<script lang="ts">
  // A track's label in the timeline: its name (double-click to rename), arm, mute, solo.
  import Icon from '../../Icon.svelte';
  import type { Studio } from '../../../lib/write/studio/studio.svelte';
  import { input } from '../../../lib/write/studio/input.svelte';
  import { kindOf, trackColor } from '../../../lib/write/studio/place';
  import type { Track } from '../../../lib/write/types';

  let { studio, track, name, height, readOnly }: { studio: Studio; track: Track; name: string; height: number; readOnly: boolean } = $props();
  let renaming = $state(false);
  let armed = $derived(studio.armed === track.id);

  function rename(v: string) {
    renaming = false;
    if (v.trim() !== track.name) studio.setTrack(track.id, (t) => (t.name = v.trim().slice(0, 40)));
  }
</script>

<div class="head" class:armed style="height:{height}px;--k:{trackColor(track)}">
  <div class="top">
    <span class="ic"><Icon name={kindOf(track.kind).icon} size={13} /></span>
    {#if renaming}
      <!-- svelte-ignore a11y_autofocus -->
      <input
        autofocus
        value={track.name}
        maxlength="40"
        aria-label="Track name"
        onkeydown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') rename(e.currentTarget.value);
          if (e.key === 'Escape') renaming = false;
        }}
        onblur={(e) => rename(e.currentTarget.value)}
      />
    {:else}
      <button class="name" title={readOnly ? name : `${name} (double-click to rename)`} ondblclick={() => !readOnly && (renaming = true)}>{name}</button>
    {/if}
  </div>
  {#if track.unused && !track.regions.length}
    <button class="put" disabled={readOnly} title={readOnly ? '' : 'The song doesn’t need this part. Click if it does after all'} onclick={() => studio.setTrack(track.id, (t) => delete t.unused)}>Not needed</button>
  {:else}
  <div class="btns">
    {#if !readOnly}
      <button
        class="arm"
        class:on={armed}
        aria-pressed={armed}
        disabled={!!studio.rec}
        title={armed ? 'Ready to record here. Click to stop listening' : 'Record on this track'}
        aria-label="Arm {name}"
        onclick={() => {
          if (armed) studio.arm(null);
          else {
            studio.arm(track.id);
            void input.start();
          }
        }}><i></i></button
      >
    {/if}
    <button class:on={track.mute} aria-pressed={!!track.mute} aria-label="Mute {name}" title="Mute" onclick={() => studio.setTrack(track.id, (t) => (t.mute = !t.mute || undefined))}>M</button>
    <button class:on={track.solo} aria-pressed={!!track.solo} aria-label="Solo {name}" title="Solo" onclick={() => studio.setTrack(track.id, (t) => (t.solo = !t.solo || undefined))}>S</button>
  </div>
  {/if}
</div>

<style>
  .head {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 5px;
    padding: 0 8px 0 10px;
    box-shadow: inset 3px 0 0 var(--k);
    overflow: hidden;
  }
  .head.armed {
    background: color-mix(in srgb, var(--danger) 8%, transparent);
  }
  .top {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }
  .ic {
    color: var(--k);
    display: inline-flex;
  }
  .name,
  input {
    border: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 12px;
    font-weight: 650;
    padding: 0;
    min-width: 0;
    flex: 1;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  input {
    background: var(--surface-2);
    border-radius: 5px;
    padding: 1px 4px;
    outline: none;
  }
  .put {
    align-self: flex-start;
    border: 0;
    border-radius: 6px;
    padding: 1px 7px;
    background: var(--surface-2);
    color: var(--muted);
    font: 600 11px/18px var(--font-ui);
    cursor: pointer;
  }
  .btns {
    display: flex;
    gap: 4px;
  }
  .btns button {
    border: 0;
    width: 26px;
    height: 20px;
    border-radius: 6px;
    background: var(--surface-2);
    color: var(--muted);
    font: inherit;
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
    display: grid;
    place-items: center;
  }
  .btns button.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .arm i {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--danger);
    opacity: 0.55;
  }
  .btns .arm.on {
    background: var(--danger);
  }
  .arm.on i {
    background: #fff;
    opacity: 1;
  }
</style>
