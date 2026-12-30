<script lang="ts">
  // Recordings: play them inline, rename, delete.
  import Icon from '../Icon.svelte';
  import { write } from '../../lib/api';
  import { fmtClock } from '../../lib/write/capture.svelte';
  import type { Clip } from '../../lib/write/types';

  let {
    clips,
    readOnly = false,
    onchange,
  }: {
    clips: Clip[];
    readOnly?: boolean;
    onchange: (clips: Clip[]) => void;
  } = $props();

  let renaming = $state<number | null>(null);
  let name = $state('');
  let error = $state('');

  async function rename(c: Clip) {
    renaming = null;
    const n = name.trim();
    if (!n || n === c.name) return;
    try {
      const up = await write.patchClip(c.id, { name: n });
      onchange(clips.map((x) => (x.id === c.id ? up : x)));
    } catch (e) {
      error = (e as Error).message;
    }
  }

  async function remove(c: Clip) {
    if (!confirm(`Delete “${c.name}”?`)) return;
    try {
      await write.deleteClip(c.id);
      onchange(clips.filter((x) => x.id !== c.id));
    } catch (e) {
      error = (e as Error).message;
    }
  }
</script>

{#if clips.length}
  <ul class="clips">
    {#each clips as c (c.id)}
      <li>
        <Icon name="mic" size={14} />
        {#if renaming === c.id}
          <!-- svelte-ignore a11y_autofocus -->
          <input
            class="name-in"
            bind:value={name}
            autofocus
            maxlength="80"
            aria-label="Recording name"
            onkeydown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') rename(c);
              if (e.key === 'Escape') renaming = null;
            }}
            onblur={() => rename(c)}
          />
        {:else}
          <button
            class="name"
            title={c.mine && !readOnly ? 'Rename' : c.name}
            disabled={!c.mine || readOnly}
            onclick={() => {
              renaming = c.id;
              name = c.name;
            }}>{c.name}</button
          >
        {/if}
        {#if c.duration_ms}<span class="len">{fmtClock(c.duration_ms / 1000)}</span>{/if}
        <audio controls preload="none" src={c.url}></audio>
        {#if c.mine && !readOnly}
          <button class="btn ghost icon" title="Delete" onclick={() => remove(c)}><Icon name="trash" size={15} /></button>
        {/if}
      </li>
    {/each}
  </ul>
  {#if error}<p class="err">{error}</p>{/if}
{/if}

<style>
  .clips {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  li {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 6px 4px 10px;
    border-radius: 10px;
    background: var(--surface-2);
    color: var(--muted);
    flex-wrap: wrap;
  }
  .name,
  .name-in {
    border: 0;
    background: transparent;
    font-size: 13.5px;
    color: var(--text);
    padding: 2px 4px;
    border-radius: 6px;
    cursor: text;
    text-align: left;
    min-width: 0;
    max-width: 220px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name:disabled {
    cursor: default;
  }
  .name-in {
    background: var(--surface);
    outline: 1.5px solid var(--accent);
  }
  .len {
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  audio {
    flex: 1;
    min-width: 180px;
    height: 32px;
  }
  .err {
    color: var(--danger);
    font-size: 13px;
  }
</style>
