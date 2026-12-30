<script lang="ts">
  // Read-only page for public share links (/s/<token>). Works signed out and
  // shows no library or account UI. Transpose/capo/speed are kept in this
  // browser only.
  import { untrack } from 'svelte';
  import { fetchPublic, type PublicItem, type PublicSong } from '../lib/api';
  import { router } from '../lib/router.svelte';
  import { prefs, savePrefs } from '../lib/settings.svelte';
  import Icon from '../components/Icon.svelte';
  import SongReader, { type ReaderSettings } from '../components/SongReader.svelte';
  import ScoreReader from '../components/score/ScoreReader.svelte';
  import SetlistPrint from './SetlistPrint.svelte';
  import ExportDialog from '../components/ExportDialog.svelte';
  import { pdfFilename, type ExportOptions } from '../lib/exportopts';
  import { loadPublicSetlistForExport } from '../lib/setlistexport';
  import BandBar from '../components/band/BandBar.svelte';
  import { band, resume as resumeBand, setHere } from '../lib/band/band.svelte';
  import { chrome } from '../lib/chrome.svelte';

  let { token }: { token: string } = $props();
  const tok = untrack(() => token);

  let item = $state<PublicItem | null>(null);
  let error = $state('');
  fetchPublic<PublicItem>(encodeURIComponent(tok)).then(
    (i) => (item = i),
    (e) => (error = e.message),
  );

  // Which song of a shared setlist is open (?i=N), if any.
  let pos = $derived(router.query.has('i') ? Number(router.query.get('i')) : null);
  let setlistSongs = $derived(item?.setlist?.songs ?? []);
  let current = $state<PublicSong | null>(null);
  let songError = $state('');
  $effect(() => {
    const p = pos;
    const songs = setlistSongs;
    current = null;
    songError = '';
    if (p === null || !songs[p]) return;
    fetchPublic<PublicSong>(`${encodeURIComponent(tok)}/songs/${songs[p].id}`).then(
      (s) => (current = s),
      (e) => (songError = e.message),
    );
  });

  let song = $derived(item?.kind === 'song' ? item.song! : current);

  // ---- Band mode, as a guest ----
  resumeBand({ token: tok });
  const autoJoin = router.query.get('band') === 'join';
  let titles = $derived(setlistSongs.map((s) => s.title));
  $effect(() => {
    const p = pos;
    const songs = setlistSongs;
    if (band.ctx?.kind !== 'guest' || band.ctx.token !== tok || p === null || !songs[p]) return;
    untrack(() => setHere({ pos: p, songId: songs[p].id }));
    return () => untrack(() => setHere(null));
  });
  let title = $derived(song?.title ?? item?.setlist?.name ?? 'Tabernacle');
  $effect(() => {
    document.title = `${title} — Tabernacle`;
  });

  const hrefAt = (i: number) => `/s/${tok}?i=${i}`;
  let prevHref = $derived(pos !== null && pos > 0 ? hrefAt(pos - 1) : null);
  let nextHref = $derived(pos !== null && pos + 1 < setlistSongs.length ? hrefAt(pos + 1) : null);

  // Settings live in this browser only.
  const storeKey = (id: number) => `sg.public.${tok}.${id}`;
  function loadSettings(id: number): ReaderSettings {
    try {
      return JSON.parse(localStorage.getItem(storeKey(id)) || '{}');
    } catch {
      return {};
    }
  }
  // A setlist's own key and capo for a song come before this browser's.
  function withEntry(s: ReaderSettings, id: number): ReaderSettings {
    const e = pos !== null ? item?.setlist?.entries?.[pos] : undefined;
    if (!e || e.song_id !== id) return s;
    return { ...s, transpose: e.transpose ?? s.transpose, capo: e.capo ?? s.capo };
  }
  function saveSettings(id: number, s: ReaderSettings) {
    localStorage.setItem(storeKey(id), JSON.stringify({ ...loadSettings(id), ...s }));
  }

  let printing = $derived(router.query.has('print'));
  let exporting = $state(false);
  async function makePdf(o: ExportOptions) {
    const [{ buildPdf }, data] = await Promise.all([import('../lib/pdf'), loadPublicSetlistForExport(tok)]);
    const doc = await buildPdf(data.songs, o, { accidentals: prefs.accidentals, lefty: prefs.lefty, wrap: prefs.wrap }, { setlistName: data.name });
    doc.save(pdfFilename(data.name));
  }

  function toggleTheme() {
    prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark';
    savePrefs();
  }
</script>

<svelte:head>
  <meta name="robots" content="noindex, nofollow" />
</svelte:head>

<header class="top" class:hidden={chrome.headerHidden}>
  <div class="inner">
    <span class="brand">
      <img src="/logo-64.png" alt="" width="30" height="30" />
      <span>Tabernacle</span>
    </span>
    {#if item?.setlist}
      <a class="crumb" href="/s/{tok}">{item.setlist.name}</a>
    {/if}
    <span class="spacer"></span>
    <span class="ro"><Icon name="link" size={13} /> Shared link · read-only</span>
    <button class="btn ghost icon" onclick={toggleTheme} aria-label="Toggle light/dark theme" title="Toggle theme">
      <Icon name={prefs.theme === 'dark' ? 'sun' : 'moon'} />
    </button>
  </div>
</header>

{#if error}
  <div class="page"><div class="empty">{error}</div></div>
{:else if printing && item?.setlist}
  <SetlistPrint load={() => loadPublicSetlistForExport(tok)} backHref="/s/{tok}" />
{:else if !item}
  {#if router.query.has('stage')}<div class="stage-wait"></div>{/if}
  <div class="page"><p class="muted">Loading…</p></div>
{:else if song && song.format === 'file'}
  {#key song.id}
    <ScoreReader
      {song}
      token={item.kind === 'song' ? tok : ''}
      setlistToken={item.kind === 'song' ? '' : tok}
      above={pubAbove}
      footer={pubFooter}
    />
  {/key}
{:else if song}
  {#key song.id}
    <SongReader
      {song}
      initial={withEntry(loadSettings(song.id), song.id)}
      onchange={(s) => saveSettings(song!.id, s)}
      {prevHref}
      {nextHref}
      nextTitle={pos !== null ? (setlistSongs[pos + 1]?.title ?? null) : null}
      prevTitle={pos !== null && pos > 0 ? (setlistSongs[pos - 1]?.title ?? null) : null}
      position={pos !== null ? `${pos + 1} / ${setlistSongs.length}` : null}
    >
      {#snippet above()}
        {#if item?.setlist && pos !== null}
          <BandBar compact token={tok} {titles} />
          <div class="setnav">
            <a href="/s/{tok}" class="muted">{item.setlist.name} · {pos + 1}/{setlistSongs.length}</a>
            <span class="spacer"></span>
            {#if prevHref}<a class="btn ghost" href={prevHref}>← Prev</a>{/if}
            {#if nextHref}<a class="btn ghost" href={nextHref}>Next →</a>{/if}
          </div>
        {/if}
      {/snippet}
      {#snippet footer()}
        {#if nextHref}
          <div class="next"><a class="btn primary" href={nextHref}>Next song →</a></div>
        {/if}
      {/snippet}
    </SongReader>
  {/key}
{:else if songError}
  <div class="page"><div class="empty">{songError}</div></div>
{:else if pos !== null}
  {#if router.query.has('stage')}<div class="stage-wait"></div>{/if}
  <div class="page"><p class="muted">Loading…</p></div>
{:else if item.setlist}
  <div class="page">
    <div class="head">
      <h1>{item.setlist.name}</h1>
      <span class="spacer"></span>
      {#if setlistSongs.length}
        <a class="btn primary" href={hrefAt(0)}>▶ Play</a>
        <a class="btn ghost" href="{hrefAt(0)}&stage=1" title="Play full screen, one song after another"><Icon name="maximize" size={14} /> Stage</a>
        <button class="btn ghost" onclick={() => (exporting = true)}><Icon name="printer" size={14} /> Print / PDF</button>
      {/if}
    </div>
    <p class="muted sub">{setlistSongs.length} {setlistSongs.length === 1 ? 'song' : 'songs'}</p>
    <BandBar token={tok} {titles} autoJoinGuest={autoJoin} />
    {#if setlistSongs.length === 0}
      <p class="empty">This setlist is empty.</p>
    {:else}
      <ol class="songs">
        {#each setlistSongs as s, i (i + ':' + s.id)}
          <li>
            <span class="num">{i + 1}</span>
            <a href={hrefAt(i)} class="t"><b>{s.title}</b> <span class="muted">{s.artist}</span></a>
            {#if s.key}<span class="badge">{s.key}</span>{/if}
          </li>
        {/each}
      </ol>
    {/if}
  </div>
{/if}

{#if exporting}
  <ExportDialog
    title="Print or save setlist"
    onclose={() => (exporting = false)}
    onpdf={makePdf}
    onprint={() => router.go(`/s/${tok}?print=1&autoprint=1`)}
  />
{/if}


{#snippet pubAbove()}
  {#if item?.setlist && pos !== null}
    <BandBar compact token={tok} {titles} />
    <div class="setnav">
      <a href="/s/{tok}" class="muted">{item.setlist.name} · {pos + 1}/{setlistSongs.length}</a>
      <span class="spacer"></span>
      {#if prevHref}<a class="btn ghost" href={prevHref}>← Prev</a>{/if}
      {#if nextHref}<a class="btn ghost" href={nextHref}>Next →</a>{/if}
    </div>
  {/if}
{/snippet}

{#snippet pubFooter()}
  {#if nextHref}
    <div class="next"><a class="btn primary" href={nextHref}>Next song →</a></div>
  {/if}
{/snippet}

<style>
  .top {
    position: sticky;
    top: 0;
    z-index: 30;
    padding-top: env(safe-area-inset-top);
    background: color-mix(in srgb, var(--bg) 85%, transparent);
    backdrop-filter: saturate(1.4) blur(12px);
    -webkit-backdrop-filter: saturate(1.4) blur(12px);
    border-bottom: 1px solid var(--line);
    transition: transform 0.22s ease;
  }
  /* Reading on a phone: out of the way while scrolling down (see SongReader). */
  .top.hidden {
    transform: translateY(calc(-100% + env(safe-area-inset-top)));
  }
  .inner {
    display: flex;
    align-items: center;
    gap: 16px;
    height: 52px;
    max-width: 980px;
    margin: 0 auto;
    padding: 0 20px;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 15px;
    font-weight: 650;
    letter-spacing: -0.015em;
  }
  .brand img {
    border-radius: 50%;
    flex: none;
  }
  .crumb {
    font-size: 14px;
    color: var(--muted);
    text-decoration: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .crumb:hover {
    color: var(--text);
  }
  .spacer {
    flex: 1;
  }
  .ro {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    color: var(--muted);
    white-space: nowrap;
  }
  .setnav {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 12px;
    font-size: 13px;
  }
  .setnav a.muted {
    text-decoration: none;
  }
  .next {
    margin-top: 32px;
    text-align: center;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .head h1 {
    margin: 0;
  }
  .sub {
    margin: 4px 0 18px;
  }
  .songs {
    list-style: none;
    padding: 0;
    margin: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .songs li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    border-top: 1px solid var(--line);
  }
  .songs li:first-child {
    border-top: 0;
  }
  .num {
    width: 22px;
    color: var(--muted);
    font: 600 13px var(--font-mono);
  }
  .t {
    flex: 1;
    min-width: 0;
    display: flex;
    gap: 10px;
    align-items: baseline;
    text-decoration: none;
    overflow: hidden;
    white-space: nowrap;
  }
  .t:hover b {
    color: var(--accent);
  }
  @media (max-width: 560px) {
    .brand span,
    .ro {
      display: none;
    }
    .inner {
      padding: 0 12px;
    }
  }
</style>
