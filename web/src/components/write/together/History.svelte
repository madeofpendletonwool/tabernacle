<script lang="ts">
  // The song's earlier versions: who changed what, a look at one against the
  // song now, names for the ones to keep, and putting one back.
  import Icon from '../../Icon.svelte';
  import { ago } from '../../../lib/backups';
  import { type Person, personName, write } from '../../../lib/api';
  import { auth } from '../../../lib/auth.svelte';
  import { sectionLabel } from '../../../lib/write/content';
  import { same } from '../../../lib/write/merge';
  import type { Together } from '../../../lib/write/together.svelte';
  import type { DraftRevision, RevisionDetail, Section } from '../../../lib/write/types';

  let { tg, online, onsettled }: { tg: Together; online: boolean; onsettled: () => void } = $props();
  let doc = $derived(tg.doc);
  let list = $state<DraftRevision[] | null>(null);
  let detail = $state.raw<RevisionDetail | null>(null);
  let name = $state('');
  let naming = $state(false);
  let renaming = $state<string | null>(null);
  let error = $state('');
  let busy = $state(false);

  async function run(f: () => Promise<void>) {
    error = '';
    busy = true;
    try {
      await f();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }
  const load = () =>
    run(async () => {
      await doc.flush();
      list = await write.revisions(doc.id);
    });
  // Fresh each time the song's saved while this is open.
  let rev = $derived(doc.meta.rev);
  $effect(() => {
    void rev;
    if (online) void load();
  });

  const people = (ps: Person[]) => {
    const names = [...ps].sort((a, b) => +(b.id === auth.user?.id) - +(a.id === auth.user?.id)).map((p) => (p.id === auth.user?.id ? 'You' : personName(p)));
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? 'Someone');
  };
  const say = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]);
  const REASON: Record<string, string> = { conflict: 'Two people changed the same thing: the other version', 'before-restore': 'Before an earlier version was put back', restore: 'An earlier version put back', created: 'The start', promoted: 'Made into a song' };
  function line(r: DraftRevision): string {
    if (r.changes.length) return `${people(r.authors)} ${say(r.changes)}`;
    return REASON[r.reason] ?? (r.reason === 'now' ? 'As it is now' : 'Saved');
  }

  const keep = () =>
    run(async () => {
      await doc.flush();
      list = await write.nameVersion(doc.id, name);
      name = '';
      naming = false;
    });
  const rename = (r: DraftRevision, to: string) =>
    run(async () => {
      list = await write.renameVersion(doc.id, r.id, to);
      if (detail?.id === r.id) detail = { ...detail, name: to };
      renaming = null;
    });
  const show = (r: DraftRevision) =>
    run(async () => {
      renaming = null;
      detail = await write.revision(doc.id, r.id);
    });
  const restore = () =>
    run(async () => {
      if (!detail) return;
      await doc.flush();
      doc.restored(await write.restore(doc.id, detail.id));
      detail = null;
      onsettled();
    });

  /** Next to the song now: what's different about a section. */
  function mark(s: Section): '' | 'different' | 'not in the song now' {
    const n = doc.fields.structure.sections.find((x) => x.id === s.id);
    return !n ? 'not in the song now' : same(n, s) ? '' : 'different';
  }
  const lineChanged = (s: Section, i: number) => {
    const n = doc.fields.structure.sections.find((x) => x.id === s.id);
    return !!n && !n.lyrics.some((l) => l.text === s.lyrics[i].text);
  };
  const chords = (s: Section) => s.chords.map((b) => b.filter(Boolean).join(' ') || '–').join(' | ');
</script>

{#if detail}
  {@const d = detail}
  <div class="one">
    <button class="lnk" onclick={() => (detail = null)}><Icon name="arrow-left" size={13} /> All versions</button>
    <h3>{d.name || `${ago(d.saved_at)}`}</h3>
    <p class="muted small">{new Date(d.saved_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} · {line(d)}</p>
    {#if d.back.length}
      <div class="diff">
        <b>Next to the song now</b>
        <p>From the song now to this version:</p>
        <ul>{#each d.back as b, i (i)}<li>{b}</li>{/each}</ul>
      </div>
    {:else}
      <p class="diff">It’s the same as the song now.</p>
    {/if}
    {#if d.missing_takes}<p class="warn">{d.missing_takes === 1 ? 'A recording it played has' : `${d.missing_takes} recordings it played have`} been deleted for good since, and won’t come back.</p>{/if}
    {#if !doc.readOnly}
      <div class="acts">
        {#if d.back.length}<button class="btn primary" disabled={busy || !online} onclick={restore}>Put this version back</button>{/if}
        {#if renaming !== null}
          <!-- svelte-ignore a11y_autofocus -->
          <input autofocus maxlength="60" bind:value={renaming} placeholder="Before the bridge rewrite" aria-label="Version name" onkeydown={(e) => e.key === 'Enter' && renaming?.trim() && rename(d, renaming)} />
          <button class="btn" disabled={busy || !renaming.trim()} onclick={() => rename(d, renaming!)}>Save</button>
        {:else}
          <button class="btn ghost" disabled={!online} onclick={() => (renaming = d.name)}>{d.name ? 'Rename' : 'Name it'}</button>
          {#if d.name}<button class="btn ghost" disabled={busy || !online} title="It’s then thinned out in time like the others" onclick={() => rename(d, '')}>Take the name off</button>{/if}
        {/if}
      </div>
      {#if d.back.length}<p class="muted small">How the song is now is kept too, so you can go back.</p>{/if}
    {/if}
    {#if error}<p class="warn">{error}</p>{/if}
    <div class="sheet">
      <b>{d.fields.title || 'Untitled idea'}</b>
      <span class="muted small">{[d.fields.key, d.fields.bpm ? `${d.fields.bpm} BPM` : '', d.fields.time_signature, d.fields.structure.tracks?.length ? `${d.fields.structure.tracks.length} recorded` : ''].filter(Boolean).join(' · ')}</span>
      {#each d.fields.structure.sections as s (s.id)}
        {@const m = mark(s)}
        <section class:changed={!!m}>
          <h5>{sectionLabel(s)}{#if m}<span>{m}</span>{/if}</h5>
          {#if s.of}
            <p class="muted small">Plays {sectionLabel(d.fields.structure.sections.find((x) => x.id === s.of) ?? s)} again</p>
          {:else}
            {#if s.chords.length}<p class="chords">{chords(s)}</p>{/if}
            {#each s.lyrics as l, i (i)}<p class:was={lineChanged(s, i)}>{l.text || ' '}</p>{/each}
          {/if}
        </section>
      {/each}
    </div>
  </div>
{:else}
  <div class="all">
    {#if !doc.readOnly}
      {#if naming}
        <div class="acts top">
          <!-- svelte-ignore a11y_autofocus -->
          <input autofocus maxlength="60" bind:value={name} placeholder="Before the bridge rewrite" aria-label="Version name" onkeydown={(e) => e.key === 'Enter' && name.trim() && keep()} />
          <button class="btn primary" disabled={busy || !name.trim() || !online} onclick={keep}>Keep</button>
          <button class="btn ghost" onclick={() => (naming = false)}>Cancel</button>
        </div>
      {:else}
        <button class="btn big" disabled={!online} onclick={() => (naming = true)}><Icon name="flag" size={14} /> Name how it is now</button>
      {/if}
    {/if}
    {#if error}<p class="warn">{error}</p>{/if}
    <ul class="revs">
      {#each list ?? [] as r (r.id)}
        <li>
          <button class="rev" class:named={!!r.name} class:now={!r.id} disabled={!r.id || !online} onclick={() => show(r)}>
            {#if r.name}<b><Icon name="flag" size={12} /> {r.name}</b>{:else if !r.id}<b>Now</b>{/if}
            <span>{line(r)}</span>
            <span class="muted small">{ago(r.saved_at)}</span>
          </button>
        </li>
      {:else}
        <li class="muted small pad">{list ? 'No earlier versions yet.' : 'Loading…'}</li>
      {/each}
    </ul>
    <p class="muted small pad">Versions with a name are kept for good, recordings too. The rest are thinned out as they get older.</p>
  </div>
{/if}

<style>
  .all,
  .one {
    padding: 2px 12px 16px;
    font-size: 14px;
  }
  .big {
    width: 100%;
    height: 40px;
    justify-content: center;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 10px 0 4px;
  }
  .acts.top {
    margin: 0;
  }
  input {
    flex: 1 1 150px;
    min-width: 0;
    border: 0;
    border-radius: 10px;
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    font-size: 14px;
    padding: 0 11px;
    min-height: 34px;
  }
  :global(.phone) input {
    font-size: 16px;
  }
  ul.revs {
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .rev {
    width: 100%;
    border: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    text-align: left;
    padding: 8px 11px;
    border-radius: 12px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 1px;
    line-height: 1.4;
  }
  .rev:not(:disabled):hover,
  .rev.now,
  .rev.named {
    background: var(--surface-2);
  }
  .rev:disabled {
    cursor: default;
  }
  .rev b {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .named b {
    color: var(--accent);
  }
  .muted {
    color: var(--muted);
  }
  .small {
    font-size: 12.5px;
  }
  .pad {
    padding: 8px 11px;
    margin: 0;
  }
  .lnk {
    border: 0;
    background: none;
    padding: 6px 0;
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    color: var(--muted);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  h3 {
    margin: 4px 0 2px;
    font-size: 17px;
  }
  .one p {
    margin: 2px 0;
  }
  .diff {
    margin: 10px 0 !important;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--surface-2);
    font-size: 13.5px;
  }
  .diff ul {
    margin: 2px 0 0;
    padding-left: 18px;
  }
  .warn {
    color: var(--danger);
    font-size: 13px;
  }
  .sheet {
    margin-top: 12px;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  section {
    padding: 7px 11px;
    border-radius: 11px;
  }
  section.changed {
    background: var(--accent-soft);
  }
  h5 {
    margin: 0 0 2px;
    font-size: 12.5px;
    display: flex;
    justify-content: space-between;
  }
  h5 span {
    color: var(--accent);
    font-weight: 600;
  }
  .chords {
    color: var(--chord);
    font-weight: 600;
    font-size: 13px;
  }
  .was {
    font-weight: 650;
  }
</style>
