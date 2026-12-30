<script lang="ts">
  // Making an album, or changing its name, dates and goal.
  import { untrack } from 'svelte';
  import './album.css';
  import Sheet from '../../setlist/Sheet.svelte';
  import { albumApi } from '../../../lib/write/album/api';
  import { albums } from '../../../lib/write/album/albums.svelte';
  import { fromLocalField, isRpm, PRESETS, rpmDates, rpmYear, toLocalField } from '../../../lib/write/album/goal';
  import type { Album, Preset } from '../../../lib/write/album/types';

  let { album = null, onclose, onsaved, ondeleted }: { album?: Album | null; onclose: () => void; onsaved: (a: Album) => void; ondeleted?: () => void } = $props();

  const a = untrack(() => album);
  const thisYear = rpmYear(new Date());
  let preset = $state<Preset>(a?.preset ?? 'rpm-album');
  let title = $state(a?.title ?? '');
  let artist = $state(a?.artist ?? albums.list?.[0]?.artist ?? '');
  let year = $state(a && isRpm(a.preset) && a.start_date ? Number(a.start_date.slice(0, 4)) : thisYear);
  const first = a ?? { ...rpmDates(thisYear), goal: PRESETS[0].goal };
  let start = $state(first.start_date ?? '');
  let deadline = $state(toLocalField(first.deadline));
  let min = $state<number | null>(first.goal.min);
  let max = $state<number | null>(first.goal.max);
  let minutes = $state<number | null>(first.goal.sec ? Math.round(first.goal.sec / 60) : null);
  let template = $state(a?.template_id ?? 0);
  let busy = $state(false);
  let error = $state('');
  albums.loadTemplates().catch(() => {});

  let years = $derived([...new Set([thisYear, thisYear + 1, year])].sort());

  function choose(p: Preset) {
    const was = preset;
    preset = p;
    const g = PRESETS.find((x) => x.id === p)!.goal;
    if (isRpm(p)) {
      ({ min, max } = g);
      minutes = g.sec ? g.sec / 60 : null;
      if (!isRpm(was)) setYear(year);
    } else if (!a && isRpm(was)) {
      min = max = minutes = null;
      start = deadline = '';
    }
  }
  function setYear(y: number) {
    year = y;
    const d = rpmDates(y);
    start = d.start_date;
    deadline = toLocalField(d.deadline);
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    error = '';
    const p = {
      title: title.trim() || (isRpm(preset) ? `RPM ${year}` : 'Untitled album'),
      artist,
      preset,
      start_date: start || null,
      deadline: fromLocalField(deadline),
      goal: { min: min || null, max: max || null, sec: minutes ? Math.round(minutes * 60) : null },
      template_id: template || null,
    };
    try {
      const saved = a ? await albumApi.patch(a.id, p) : await albumApi.create(p);
      albums.put(saved);
      onsaved(saved);
    } catch (err) {
      error = (err as Error).message;
    }
    busy = false;
  }
  async function putAway() {
    try {
      albums.put(await albumApi.patch(a!.id, { archived: !a!.archived }));
      onclose();
    } catch (e) {
      error = (e as Error).message;
    }
  }
  async function remove() {
    if (!confirm(`Delete “${a!.title}”? Its songs stay in your notebook; its running order, placeholders and brief go.`)) return;
    try {
      await albumApi.remove(a!.id);
      albums.drop(a!.id);
      ondeleted?.();
    } catch (e) {
      error = (e as Error).message;
    }
  }
</script>

<Sheet title={a ? 'Album details' : 'New album'} {onclose} width={520}>
  <form id="album-form" onsubmit={save}>
    <div class="presets" role="radiogroup" aria-label="Kind of album">
      {#each PRESETS as p (p.id)}
        <button type="button" role="radio" aria-checked={preset === p.id} class:on={preset === p.id} onclick={() => choose(p.id)}><b>{p.label}</b><span>{p.note}</span></button>
      {/each}
    </div>
    <div class="two">
      <label class="al-label">Title<input class="al-field" bind:value={title} maxlength="120" placeholder={isRpm(preset) ? `RPM ${year}` : 'Working title'} /></label>
      <label class="al-label">Artist<input class="al-field" bind:value={artist} maxlength="120" placeholder="Who it’s by" /></label>
    </div>
    {#if isRpm(preset)}
      <label class="al-label"
        >February of<select class="al-field" value={year} onchange={(e) => setYear(Number((e.currentTarget as HTMLSelectElement).value))}
          >{#each years as y (y)}<option value={y}>{y}</option>{/each}</select
        ></label
      >
    {/if}
    <div class="two">
      <label class="al-label">Start<input class="al-field" type="date" bind:value={start} /></label>
      <label class="al-label">Deadline<input class="al-field" type="datetime-local" bind:value={deadline} /></label>
    </div>
    {#if isRpm(preset)}
      <p class="muted small">RPM closes at 11:59 pm on March 1 in the last time zone to get there (UTC−12). The deadline above is that moment in your time.</p>
    {/if}
    <div class="three">
      <label class="al-label">Tracks<input class="al-field" type="number" min="1" max="60" bind:value={min} placeholder="Any" /></label>
      <label class="al-label">Up to<input class="al-field" type="number" min="1" max="60" bind:value={max} placeholder="Any" /></label>
      <label class="al-label">Or minutes<input class="al-field" type="number" min="1" max="1440" bind:value={minutes} placeholder="Any" /></label>
    </div>
    {#if albums.templates?.length}
      <label class="al-label"
        >Sound for new songs<select class="al-field" bind:value={template}
          ><option value={0}>None</option>{#each albums.templates as t (t.id)}<option value={t.id}>{t.name}</option>{/each}</select
        ></label
      >
    {/if}
    {#if error}<p class="err">{error}</p>{/if}
  </form>
  {#snippet footer()}
    {#if a}
      <button class="btn ghost danger" onclick={remove}>Delete</button>
      <button class="btn ghost" onclick={putAway}>{a.archived ? 'Bring back' : 'Put away'}</button>
    {/if}
    <span class="spacer"></span>
    <button class="btn primary" form="album-form" disabled={busy}>{a ? 'Save' : 'Make the album'}</button>
  {/snippet}
</Sheet>

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .presets {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .presets button {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 10px 13px;
    border: 0;
    border-radius: 12px;
    background: var(--surface-2);
    text-align: left;
    cursor: pointer;
  }
  .presets span {
    font-size: 12.5px;
    color: var(--muted);
  }
  .presets .on {
    background: var(--accent-soft);
  }
  .presets .on b {
    color: var(--accent);
  }
  .presets button:focus-visible {
    outline: 2px solid var(--accent);
  }
  .two,
  .three {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  .three {
    grid-template-columns: 1fr 1fr 1fr;
  }
  .small {
    margin: -6px 0 0;
    font-size: 12.5px;
  }
  .err {
    margin: 0;
    color: var(--danger);
    font-size: 13.5px;
  }
  .spacer {
    flex: 1;
  }
  @media (max-width: 480px) {
    .two {
      grid-template-columns: 1fr;
    }
  }
</style>
