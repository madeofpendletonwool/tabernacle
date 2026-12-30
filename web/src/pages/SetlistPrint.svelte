<script lang="ts">
  // Printable view of a whole setlist: contents, then each song on its own
  // page with that person's key and capo. Also the place to grab the PDF.
  import { untrack } from 'svelte';
  import { loadDiagrams } from '../lib/chorddb';
  import { loadExportOptions, pdfFilename, type ExportOptions } from '../lib/exportopts';
  import type { PdfSong } from '../lib/pdf';
  import { printWith } from '../lib/print';
  import { router } from '../lib/router.svelte';
  import { prefs } from '../lib/settings.svelte';
  import { prepareSong } from '../lib/songprep';
  import { withParam } from '../lib/stage';
  import ExportDialog from '../components/ExportDialog.svelte';
  import Icon from '../components/Icon.svelte';
  import SongSheet from '../components/SongSheet.svelte';
  import RunSheet from '../components/setlist/RunSheet.svelte';
  import type { SetlistExport, SetPlan } from '../lib/setlistexport';

  let props: {
    load: () => Promise<SetlistExport>;
    backHref: string;
  } = $props();
  const { load, backHref } = untrack(() => props);

  let name = $state('Setlist');
  let songs = $state<PdfSong[] | null>(null);
  let plan = $state<SetPlan | null>(null);
  // ?sheet=run: just the one-page stage run sheet.
  let runOnly = $state(router.query.get('sheet') === 'run');
  function setRunOnly(v: boolean) {
    runOnly = v;
    history.replaceState(history.state, '', withParam(location.pathname + location.search, 'sheet', v ? 'run' : null));
    router.sync();
  }
  let error = $state('');
  let dbReady = $state(false);
  let exporting = $state(false);

  // Each song's diagrams are for that person's instrument: load what's needed.
  const loadAll = async () => {
    const l = await load();
    await Promise.all([...new Set(l.songs.map((s) => s.instrument ?? 'guitar'))].map(loadDiagrams));
    return l;
  };
  loadAll().then(
    (l) => {
      name = l.name;
      songs = l.songs;
      plan = l.plan ?? null;
      dbReady = true;
      if (router.query.has('autoprint')) {
        history.replaceState(history.state, '', withParam(location.pathname + location.search, 'autoprint', null));
        router.sync();
        setTimeout(() => printWith(loadExportOptions()), 200);
      }
    },
    (e) => (error = e.message),
  );

  $effect(() => {
    document.title = `${name} — print — Tabernacle`;
  });

  async function makePdf(o: ExportOptions) {
    if (!songs) return;
    const { buildPdf } = await import('../lib/pdf');
    const doc = await buildPdf(songs, o, { accidentals: prefs.accidentals, lefty: prefs.lefty, wrap: prefs.wrap }, { setlistName: name });
    doc.save(pdfFilename(name));
  }

  const keyOf = (s: PdfSong) => prepareSong(s.song, s.transpose, s.capo, prefs.accidentals, undefined, s.instrument, { simplify: s.simplify });
</script>

<div class="page">
  <div class="bar no-print">
    <a href={backHref} class="muted back">← Back to setlist</a>
    <span class="spacer"></span>
    {#if plan}
      <div class="seg" role="radiogroup" aria-label="What to print">
        <button role="radio" aria-checked={!runOnly} class:on={!runOnly} onclick={() => setRunOnly(false)}>Songs</button>
        <button role="radio" aria-checked={runOnly} class:on={runOnly} onclick={() => setRunOnly(true)}>Run sheet</button>
      </div>
    {/if}
    {#if runOnly && plan}
      <button class="btn primary" onclick={() => print()}><Icon name="printer" size={15} /> Print</button>
    {:else}
      <button class="btn primary" onclick={() => (exporting = true)} disabled={!songs}>
        <Icon name="printer" size={15} /> Print or PDF
      </button>
    {/if}
  </div>

  {#if error}
    <p class="empty">Couldn't load the setlist: {error}</p>
  {:else if !songs}
    <p class="muted">Loading songs…</p>
  {:else if runOnly && plan}
    <div class="run-page"><RunSheet {name} songs={plan.songs} entries={plan.entries} targetSec={plan.targetSec} gig={plan.gig} /></div>
  {:else if plan}
    <section class="cover">
      <RunSheet {name} songs={plan.songs} entries={plan.entries} targetSec={plan.targetSec} gig={plan.gig} />
    </section>
    {#each songs as s}
      <section class="print-song">
        <SongSheet item={s} {dbReady} />
      </section>
    {/each}
  {:else}
    <section class="cover">
      <img class="badge" src="/logo-128.png" alt="" width="64" height="64" />
      <h1>{name}</h1>
      <p class="muted">{songs.length} {songs.length === 1 ? 'song' : 'songs'}</p>
      <ol>
        {#each songs as s, i}
          {@const p = keyOf(s)}
          <li>
            <span class="n">{i + 1}</span>
            <b>{s.song.title}</b>
            <span class="muted">{[s.song.artist, p.shapesKey ? `Key ${p.shapesKey}` : '', p.capo ? `Capo ${p.capo}` : ''].filter(Boolean).join(' · ')}</span>
          </li>
        {/each}
      </ol>
    </section>
    {#each songs as s}
      <section class="print-song">
        <SongSheet item={s} {dbReady} />
      </section>
    {/each}
  {/if}
</div>

{#if exporting}
  <ExportDialog
    title="Print or save setlist"
    hasNotes={!!songs?.some((s) => s.notes?.trim())}
    onclose={() => (exporting = false)}
    onpdf={makePdf}
    onprint={printWith}
  />
{/if}

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 18px;
  }
  .back {
    text-decoration: none;
    font-size: 13px;
  }
  .spacer {
    flex: 1;
  }
  .seg {
    display: flex;
    gap: 3px;
    padding: 3px;
    border-radius: 10px;
    background: var(--surface-2);
  }
  .seg button {
    all: unset;
    padding: 5px 12px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 550;
    color: var(--muted);
    cursor: pointer;
    white-space: nowrap;
  }
  .seg button.on {
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.18);
  }
  .run-page {
    max-width: 900px;
  }
  .cover {
    position: relative;
  }
  .badge {
    position: absolute;
    top: 0;
    right: 0;
    border-radius: 50%;
  }
  .cover h1 {
    padding-right: 80px;
  }
  .cover ol {
    list-style: none;
    padding: 0;
    margin: 18px 0 0;
  }
  .cover li {
    display: flex;
    gap: 10px;
    align-items: baseline;
    padding: 8px 0;
    border-bottom: 1px solid var(--line);
  }
  .n {
    width: 22px;
    text-align: right;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .print-song {
    margin-top: 40px;
    padding-top: 28px;
    border-top: 1px solid var(--line);
  }
  @media print {
    .print-song {
      margin-top: 0;
      padding-top: 0;
      border-top: 0;
    }
  }
</style>
