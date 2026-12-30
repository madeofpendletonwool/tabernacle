<script lang="ts">
  // Sound templates, from inside a draft: put one on (after reading what
  // changes), keep this draft's setup as one, or bring one up to date.
  import './album.css';
  import Icon from '../../Icon.svelte';
  import Sheet from '../../setlist/Sheet.svelte';
  import { albumApi } from '../../../lib/write/album/api';
  import { albums } from '../../../lib/write/album/albums.svelte';
  import { isEmptySetup, previewTemplate, setupOf } from '../../../lib/write/album/template';
  import type { SoundTemplate } from '../../../lib/write/album/types';
  import type { DraftStructure } from '../../../lib/write/types';
  import { same } from '../../../lib/write/merge';

  let {
    structure,
    readOnly,
    online,
    suggested = null,
    onapply,
    onclose,
  }: { structure: DraftStructure; readOnly: boolean; online: boolean; suggested?: number | null; onapply: (t: SoundTemplate) => void; onclose: () => void } = $props();

  let chosen = $state<number | null>(null);
  let name = $state('');
  let error = $state('');
  let busy = $state(false);
  albums.loadTemplates().catch((e) => (error = (e as Error).message));

  let list = $derived([...(albums.templates ?? [])].sort((a, b) => Number(b.id === suggested) - Number(a.id === suggested)));
  let t = $derived(list.find((x) => x.id === chosen));
  let plan = $derived(t ? previewTemplate(structure, t.setup) : null);
  let mine = $derived(setupOf(structure));
  const of = (x: SoundTemplate) => [x.setup.tracks.map((k) => k.name || k.kind).join(', '), x.setup.jam ? 'jam' : ''].filter(Boolean).join(' · ') || 'master only';

  async function run(f: () => Promise<SoundTemplate[]>) {
    busy = true;
    error = '';
    try {
      albums.putTemplates(await f());
      return true;
    } catch (e) {
      error = (e as Error).message;
      return false;
    } finally {
      busy = false;
    }
  }
</script>

<Sheet title={t ? t.name : 'Sound'} subtitle={t ? '' : 'Tracks, effects, master and backing jam, to start other songs with'} {onclose}>
  <div class="s">
    {#if t && plan}
      {#if plan.nothing && !plan.noRoom.length}
        <p>This song already has this sound.</p>
      {:else}
        <ul class="plan">
          {#each plan.changed as c, i (i)}<li><b>{c.name}</b> {c.what.join(', ')}</li>{/each}
          {#if plan.added.length}<li><b>New {plan.added.length === 1 ? 'track' : 'tracks'}</b> {plan.added.join(', ')}</li>{/if}
          {#if plan.mix}<li><b>Master</b> volume and limiter</li>{/if}
          {#if plan.jam}<li><b>Backing jam</b> parts, levels, count-in, click and fills</li>{/if}
          {#if plan.kept.length}<li class="muted"><b>Left alone</b> {plan.kept.join(', ')}</li>{/if}
          {#if plan.noRoom.length}<li class="muted"><b>No room for</b> {plan.noRoom.join(', ')} (a song has 8 tracks at most)</li>{/if}
        </ul>
        <p class="muted small">Recordings aren’t touched. Undo puts it all back.</p>
      {/if}
      {#if online}
        <div class="acts">
          <button class="btn" disabled={busy || isEmptySetup(mine) || same(mine, t.setup)} onclick={() => confirm(`Replace what’s in “${t!.name}” with this song’s sound?`) && run(() => albumApi.patchTemplate(t!.id, { setup: mine }))}>Update from this song</button>
          <button
            class="btn ghost"
            onclick={() => {
              const n = prompt('Name', t!.name)?.trim();
              if (n) run(() => albumApi.patchTemplate(t!.id, { name: n }));
            }}>Rename</button
          >
          <button class="btn ghost danger" onclick={async () => confirm(`Delete the template “${t!.name}”? Songs keep their sound.`) && (await run(() => albumApi.dropTemplate(t!.id))) && (chosen = null)}>Delete</button>
        </div>
      {/if}
    {:else}
      {#each list as x (x.id)}
        <button class="tpl" onclick={() => (chosen = x.id)}>
          <span><b>{x.name}</b>{#if x.id === suggested}<em>Album’s</em>{/if}<small>{of(x)}</small></span><Icon name="chevron-right" size={16} />
        </button>
      {:else}
        <p class="muted">No templates yet. Set up a song the way you like it, then keep its sound here.</p>
      {/each}
      {#if isEmptySetup(mine)}
        <p class="muted small">This song has nothing to keep yet: add tracks in Arrange, or set up the jam.</p>
      {:else}
        <form
          onsubmit={async (e) => {
            e.preventDefault();
            if (await run(() => albumApi.newTemplate(name.trim(), mine))) name = '';
          }}
        >
          <input class="al-field" bind:value={name} maxlength="60" placeholder="Keep this song’s sound as…" aria-label="Name for a new template" disabled={!online} />
          <button class="btn" disabled={!online || busy || !name.trim()}>Save</button>
        </form>
      {/if}
      {#if !online}<p class="muted small">Saving a template needs a connection. Putting one on doesn’t.</p>{/if}
    {/if}
    {#if error}<p class="err">{error}</p>{/if}
  </div>
  {#snippet footer()}
    {#if t}
      <button class="btn ghost" onclick={() => (chosen = null)}>Back</button>
      <span class="spacer"></span>
      <button class="btn primary" disabled={readOnly || plan?.nothing} onclick={() => onapply($state.snapshot(t!) as SoundTemplate)}>Put it on this song</button>
    {:else}
      <span class="spacer"></span>
      <button class="btn" onclick={onclose}>Done</button>
    {/if}
  {/snippet}
</Sheet>

<style>
  .s {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  p {
    margin: 0;
    font-size: 14px;
  }
  .small {
    font-size: 12.5px;
  }
  .tpl {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 11px 13px;
    border: 0;
    border-radius: 12px;
    background: var(--surface-2);
    text-align: left;
    cursor: pointer;
  }
  .tpl:hover {
    background: var(--hover);
  }
  .tpl span {
    flex: 1;
    min-width: 0;
  }
  .tpl small {
    display: block;
    font-size: 12.5px;
    color: var(--muted);
  }
  .tpl em {
    margin-left: 8px;
    font-size: 12px;
    font-style: normal;
    color: var(--accent);
  }
  .plan {
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 14px;
    line-height: 1.75;
  }
  .plan b {
    margin-right: 6px;
  }
  .acts,
  form {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
  }
  form {
    flex-wrap: nowrap;
  }
  form .btn {
    height: auto;
  }
  .spacer {
    flex: 1;
  }
  .err {
    color: var(--danger);
  }
</style>
