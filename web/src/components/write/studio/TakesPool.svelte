<script lang="ts">
  // Recordings in the draft that aren't on the timeline: take them back on,
  // rename, hear, send to Listen, delete. Also the section recordings made in
  // the Write view, to put on a track.
  import Icon from '../../Icon.svelte';
  import { fmtClock } from '../../../lib/write/capture.svelte';
  import { personName } from '../../../lib/api';
  import type { Studio, TakeInfo } from '../../../lib/write/studio/studio.svelte';
  import type { Clip } from '../../../lib/write/types';

  let { studio, cursor, readOnly, online, onlisten }: { studio: Studio; cursor: number; readOnly: boolean; online: boolean; onlisten?: (t: TakeInfo) => void } = $props();
  let error = $state('');
  let busy = $state('');
  let playing = $state<{ uid: string; url: string } | null>(null);
  let live = $derived(studio.spare.filter((t) => !t.deleted));
  let gone = $derived(studio.spare.filter((t) => t.deleted));
  let clips = $derived(studio.doc.meta.clips);

  async function run(id: string, f: () => Promise<unknown> | void) {
    error = '';
    busy = id;
    try {
      await f();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = '';
    }
  }
  /** The armed track, the one it was made on, or the first; a new one when there are none. */
  function trackFor(made?: string): string | null {
    const has = (id?: string | null) => (id && studio.tracks.some((t) => t.id === id) ? id : null);
    return has(studio.armed) ?? has(made) ?? studio.tracks[0]?.id ?? studio.addTrack('other');
  }
  const put = (t: TakeInfo) => {
    const track = trackFor(t.rec.track);
    if (track) studio.putOn(t, track, cursor);
  };
  const putClip = (c: Clip) => {
    const track = trackFor();
    if (track) return studio.placeClip(c, track, cursor);
  };
  async function hear(t: TakeInfo) {
    if (playing) URL.revokeObjectURL(playing.url);
    if (playing?.uid === t.uid) return void (playing = null);
    const b = await studio.audio(t);
    playing = b ? { uid: t.uid, url: URL.createObjectURL(b) } : null;
  }
  $effect(() => () => void (playing && URL.revokeObjectURL(playing.url)));
</script>

{#snippet row(t: TakeInfo)}
  <li>
    <Icon name="mic" size={13} />
    <input class="name" value={t.name} readonly={readOnly || t.deleted} maxlength="80" aria-label="Take name" onchange={(e) => run(t.uid, () => studio.rename(t, e.currentTarget.value.trim() || t.name))} />
    <span class="muted small">{fmtClock(t.seconds)} · {new Date(studio.madeAt(t)).toLocaleDateString([], { month: 'short', day: 'numeric' })}{t.remote?.by ? ` · ${personName(t.remote.by)}` : ''}</span>
    <span class="grow"></span>
    {#if t.deleted}
      <button class="btn" disabled={readOnly || busy === t.uid} onclick={() => run(t.uid, () => studio.untrash(t))}>Bring back</button>
      <button class="btn ghost" disabled={readOnly || busy === t.uid || (!!t.remote && (!online || !t.remote.can_delete))} onclick={() => confirm(`Delete “${t.name}” for good? This can’t be undone.`) && run(t.uid, () => studio.deleteForever(t))}>Delete for good</button>
    {:else}
      <button class="btn ghost icon" aria-label="Play {t.name}" onclick={() => run(t.uid, () => hear(t))}><Icon name={playing?.uid === t.uid ? 'stop' : 'play'} size={13} /></button>
      {#if onlisten && !readOnly}<button class="btn ghost icon" title="Listen: turn it into chords or tab" aria-label="Listen to {t.name}" onclick={() => onlisten(t)}><Icon name="ear" size={13} /></button>{/if}
      {#if !readOnly}
        <button class="btn" onclick={() => put(t)}>Put on the timeline</button>
        <button class="btn ghost icon" title="Delete (it can be brought back for two weeks)" aria-label="Delete {t.name}" disabled={busy === t.uid || (!!t.remote && (!online || !t.remote.can_delete))} onclick={() => run(t.uid, () => studio.trash(t))}><Icon name="trash" size={13} /></button>
      {/if}
    {/if}
  </li>
  {#if playing?.uid === t.uid}<!-- svelte-ignore a11y_media_has_caption --><audio src={playing.url} autoplay controls onended={() => (playing = null)}></audio>{/if}
{/snippet}

{#if live.length || gone.length || clips.length}
  <details class="pool">
    <summary>Recordings not on the timeline <span class="muted">{live.length + clips.length}</span></summary>
    {#if error}<p class="err">{error}</p>{/if}
    {#if live.length}<ul>{#each live as t (t.uid)}{@render row(t)}{/each}</ul>{/if}
    {#if clips.length}
      <h4>From the Write view</h4>
      <ul>
        {#each clips as c (c.id)}
          <li>
            <Icon name="mic" size={13} /> <span class="cn">{c.name}</span> <span class="muted small">{fmtClock(c.duration_ms / 1000)}</span><span class="grow"></span>
            {#if !readOnly}<button class="btn" disabled={!online || busy === `c${c.id}`} onclick={() => run(`c${c.id}`, () => putClip(c))}>Put on the timeline</button>{/if}
          </li>
        {/each}
      </ul>
    {/if}
    {#if gone.length}
      <h4>Deleted (gone after two weeks)</h4>
      <ul class="gone">{#each gone as t (t.uid)}{@render row(t)}{/each}</ul>
    {/if}
  </details>
{/if}

<style>
  .pool {
    background: var(--surface);
    border-radius: 14px;
    padding: 10px 14px;
    font-size: 13px;
  }
  summary {
    cursor: pointer;
    font-weight: 600;
  }
  h4 {
    margin: 12px 0 4px;
    font-size: 12px;
    color: var(--muted);
  }
  ul {
    list-style: none;
    margin: 8px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  li {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
  }
  .gone .name {
    opacity: 0.55;
  }
  .name {
    border: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-weight: 550;
    min-width: 0;
    width: 170px;
    padding: 3px 5px;
    border-radius: 6px;
  }
  .name:not([readonly]):hover,
  .name:not([readonly]):focus {
    background: var(--surface-2);
    outline: none;
  }
  .small {
    font-size: 12px;
  }
  .grow {
    flex: 1;
  }
  .btn {
    height: 28px;
    font-size: 12px;
  }
  audio {
    height: 32px;
    width: 100%;
  }
  .err {
    color: var(--danger);
    margin: 6px 0 0;
  }
</style>
