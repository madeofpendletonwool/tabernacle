<script lang="ts">
  // Bulk import of score files on the Import page: drop (or pick) files, a
  // folder or .zip files. Zips are unpacked here, so a big collection goes
  // up in requests the server takes, with progress per file. Files already
  // in the library (the same bytes) are skipped by the server; the summary
  // says what was imported, skipped and why anything failed.
  import { api, type FileImport, type FileResult } from '../../lib/api';
  import { chunk, importLabel, isZip, sortDropped, unzipScores, type Skipped, type UploadItem } from '../../lib/score/upload';
  import { canReachServer } from '../../lib/offline/data.svelte';
  import Icon from '../Icon.svelte';

  type Row = { name: string; status: 'waiting' | 'sending' | FileResult['status'] | 'skipped'; error?: string; songId?: number; title?: string };

  let rows = $state<Row[]>([]);
  let imp = $state<FileImport | null>(null);
  let busy = $state(false);
  let phase = $state('');
  let error = $state('');
  let over = $state(false);
  let done = $state(false);
  let filter = $state<'all' | 'imported' | 'duplicate' | 'failed'>('all');
  let abort: AbortController | null = null;
  let input = $state<HTMLInputElement>();
  let folderInput = $state<HTMLInputElement>();
  let online = $derived(canReachServer());

  let counts = $derived.by(() => {
    const c = { imported: 0, duplicate: 0, failed: 0, waiting: 0 };
    for (const r of rows) {
      if (r.status === 'imported') c.imported++;
      else if (r.status === 'duplicate') c.duplicate++;
      else if (r.status === 'failed' || r.status === 'skipped') c.failed++;
      else c.waiting++;
    }
    return c;
  });
  let total = $derived(rows.length);
  let pct = $derived(total ? Math.round((100 * (total - counts.waiting)) / total) : 0);
  let shown = $derived(
    rows.filter((r) =>
      filter === 'all' ? true : filter === 'failed' ? r.status === 'failed' || r.status === 'skipped' : r.status === filter,
    ),
  );

  /** Everything dropped: files, folders (walked) and zips (unpacked). */
  async function collect(files: { name: string; file: File }[]): Promise<{ items: UploadItem[]; skipped: Skipped[] }> {
    const items: UploadItem[] = [];
    const skipped: Skipped[] = [];
    for (const { name, file } of files) {
      if (isZip(name)) {
        phase = `Unpacking ${name}…`;
        const z = await unzipScores(name, new Uint8Array(await file.arrayBuffer()));
        items.push(...z.items);
        skipped.push(...z.skipped);
      } else {
        items.push({ name, size: file.size, data: file });
      }
    }
    const s = sortDropped(items);
    return { items: s.send, skipped: [...skipped, ...s.skipped] };
  }

  async function walk(entry: FileSystemEntry, prefix: string, out: { name: string; file: File }[]) {
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push({ name: prefix + entry.name, file });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const e of batch) await walk(e, prefix + entry.name + '/', out);
      }
    }
  }

  async function onDrop(e: DragEvent) {
    e.preventDefault();
    over = false;
    if (busy) return;
    const out: { name: string; file: File }[] = [];
    const list = e.dataTransfer?.items;
    if (list && list.length && 'webkitGetAsEntry' in list[0]) {
      const entries = [...list].map((i) => i.webkitGetAsEntry()).filter((x): x is FileSystemEntry => !!x);
      for (const en of entries) await walk(en, '', out);
    } else {
      for (const f of e.dataTransfer?.files ?? []) out.push({ name: f.name, file: f });
    }
    await start(out);
  }

  async function onPick(e: Event) {
    const files = [...((e.currentTarget as HTMLInputElement).files ?? [])];
    (e.currentTarget as HTMLInputElement).value = '';
    await start(files.map((f) => ({ name: f.webkitRelativePath || f.name, file: f })));
  }

  async function start(files: { name: string; file: File }[]) {
    if (!files.length || busy) return;
    error = '';
    done = false;
    busy = true;
    filter = 'all';
    phase = 'Reading…';
    try {
      const { items, skipped } = await collect(files);
      rows = [
        ...items.map((i): Row => ({ name: i.name, status: 'waiting' })),
        ...skipped.map((s): Row => ({ name: s.name, status: 'skipped', error: s.error })),
      ];
      if (!items.length) {
        phase = '';
        done = true;
        return;
      }
      imp = await api.startFileImport(importLabel(files.map((f) => f.name)));
      abort = new AbortController();
      const index = new Map(items.map((it, i) => [it, i]));
      const batches = chunk(items);
      let sent = 0;
      for (const b of batches) {
        if (abort.signal.aborted) break;
        phase = `Sending ${sent + 1}–${sent + b.length} of ${items.length}…`;
        for (const it of b) rows[index.get(it)!].status = 'sending';
        try {
          const r = await api.uploadFiles(
            imp.id,
            b.map((it) => ({ name: it.name, data: it.data })),
            abort.signal,
          );
          imp = r.import;
          // Results come back in the order sent.
          r.results.forEach((res, k) => {
            const row = rows[index.get(b[k])!];
            if (!row) return;
            row.status = res.status;
            row.error = res.error;
            row.songId = res.song_id;
            row.title = res.title ? `${res.title}${res.artist ? ' · ' + res.artist : ''}` : undefined;
          });
        } catch (e) {
          if ((e as Error).name === 'AbortError') break;
          for (const it of b) {
            const row = rows[index.get(it)!];
            row.status = 'failed';
            row.error = (e as Error).message;
          }
        }
        sent += b.length;
      }
      for (const r of rows) if (r.status === 'waiting' || r.status === 'sending') ((r.status = 'failed'), (r.error = 'stopped'));
      imp = await api.finishFileImport(imp.id).catch(() => imp);
      done = true;
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
      phase = '';
      abort = null;
    }
  }

  function stop() {
    abort?.abort();
  }

  function reset() {
    rows = [];
    imp = null;
    done = false;
    error = '';
  }
</script>

<section class="card gp">
  <div class="head">
    <span class="hi"><Icon name="score" size={18} /></span>
    <div>
      <h2>Guitar Pro, MusicXML and alphaTex files</h2>
      <p class="muted">
        Drop files, folders or a .zip of them: <code>.gp</code> <code>.gpx</code> <code>.gp5</code> <code>.gp4</code> <code>.gp3</code>
        <code>.musicxml</code> <code>.mxl</code> <code>.alphatex</code>. Each becomes a song you can play along with, track by track.
        Folders like <i>Artist/Title.gp5</i> name songs whose files don't. Files you already have are skipped.
      </p>
    </div>
  </div>

  {#if !rows.length}
    <div
      class="drop"
      class:over
      role="button"
      tabindex="0"
      aria-label="Drop score files here, or choose them"
      ondragover={(e) => {
        e.preventDefault();
        over = true;
      }}
      ondragleave={() => (over = false)}
      ondrop={onDrop}
      onclick={() => input?.click()}
      onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && input?.click()}
    >
      <Icon name="upload" size={26} />
      <b>{busy ? phase : 'Drop files, a folder or a .zip here'}</b>
      <span class="muted">or</span>
      <span class="btns">
        <button class="btn primary" disabled={!online || busy} onclick={(e) => (e.stopPropagation(), input?.click())}>Choose files</button>
        <button class="btn" disabled={!online || busy} onclick={(e) => (e.stopPropagation(), folderInput?.click())}>Choose a folder</button>
      </span>
      <span class="muted small">Up to 10 MB a file. Thousands at a time are fine; for a whole collection on the server, see <i>import-files</i> in the README.</span>
    </div>
    <input bind:this={input} type="file" multiple hidden accept=".gp,.gpx,.gp3,.gp4,.gp5,.musicxml,.xml,.mxl,.alphatex,.atex,.tex,.zip" onchange={onPick} />
    <input bind:this={folderInput} type="file" multiple hidden webkitdirectory onchange={onPick} />
  {:else}
    <div class="run">
      <div class="bar"><span style="width: {pct}%"></span></div>
      <div class="stats">
        <button class="stat" class:on={filter === 'imported'} onclick={() => (filter = filter === 'imported' ? 'all' : 'imported')}
          ><b>{counts.imported}</b> imported</button
        >
        <button class="stat" class:on={filter === 'duplicate'} onclick={() => (filter = filter === 'duplicate' ? 'all' : 'duplicate')}
          ><b>{counts.duplicate}</b> already in your library</button
        >
        <button class="stat bad" class:on={filter === 'failed'} onclick={() => (filter = filter === 'failed' ? 'all' : 'failed')}
          ><b>{counts.failed}</b> failed</button
        >
        <span class="spacer"></span>
        {#if busy}
          <span class="muted small">{phase}</span>
          <button class="btn ghost" onclick={stop}>Stop</button>
        {:else}
          {#if counts.imported}<a class="btn primary" href="/library?filter=Guitar%20Pro">Open in library</a>{/if}
          <button class="btn" onclick={reset}>Import more</button>
        {/if}
      </div>
      {#if done && !busy}
        <p class="summary">
          {total} {total === 1 ? 'file' : 'files'}: {counts.imported} imported, {counts.duplicate} already there, {counts.failed} failed.
          {#if counts.imported > 3}Your friends see it as one update, not {counts.imported}.{/if}
        </p>
      {/if}
      <ul class="files">
        {#each shown.slice(0, 400) as r, i (i)}
          <li class={r.status}>
            <span class="st" aria-label={r.status}>
              {#if r.status === 'imported'}<Icon name="check" size={14} />
              {:else if r.status === 'duplicate'}<Icon name="copy" size={13} />
              {:else if r.status === 'failed' || r.status === 'skipped'}<Icon name="x" size={14} />
              {:else if r.status === 'sending'}<span class="spin"></span>
              {:else}<span class="wait"></span>{/if}
            </span>
            <span class="nm" title={r.name}>{r.name}</span>
            {#if r.error}
              <span class="why">{r.error}</span>
            {:else if r.songId && r.title}
              <a class="to" href="/song/{r.songId}">{r.title}</a>
            {/if}
          </li>
        {/each}
        {#if shown.length > 400}<li class="more muted">and {shown.length - 400} more</li>{/if}
      </ul>
    </div>
  {/if}
  {#if error}<p class="err">{error}</p>{/if}
</section>

<style>
  .card {
    background: var(--surface);
    border-radius: 14px;
    padding: 18px 20px;
    margin-bottom: 16px;
  }
  .head {
    display: flex;
    gap: 14px;
    align-items: flex-start;
  }
  .hi {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent);
    flex: none;
  }
  h2 {
    font-size: 16px;
    margin: 2px 0 4px;
  }
  .head p {
    margin: 0 0 14px;
    font-size: 14px;
  }
  code {
    font: 0.88em var(--font-mono);
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--surface-2);
  }
  .drop {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 30px 16px;
    border-radius: 14px;
    background: var(--surface-2);
    color: var(--muted);
    text-align: center;
    cursor: pointer;
    transition:
      background 0.15s,
      box-shadow 0.15s;
  }
  .drop b {
    color: var(--text);
  }
  .drop.over {
    background: var(--accent-soft);
    color: var(--accent);
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .btns {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .small {
    font-size: 12.5px;
  }
  .bar {
    height: 6px;
    border-radius: 999px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--accent);
    border-radius: inherit;
    transition: width 0.3s ease;
  }
  .stats {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin: 12px 0 6px;
  }
  .stat {
    all: unset;
    padding: 6px 12px;
    border-radius: 999px;
    background: var(--surface-2);
    font-size: 13.5px;
    cursor: pointer;
  }
  .stat b {
    font-variant-numeric: tabular-nums;
  }
  .stat.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .stat.bad b {
    color: var(--danger);
  }
  .spacer {
    flex: 1;
  }
  .summary {
    margin: 6px 0 8px;
    font-size: 14px;
  }
  .files {
    list-style: none;
    margin: 8px 0 0;
    padding: 0;
    max-height: 420px;
    overflow: auto;
    border-radius: 12px;
    background: var(--surface-2);
  }
  .files li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 12px;
    font-size: 13.5px;
  }
  .files li + li {
    box-shadow: 0 -1px 0 var(--line);
  }
  .st {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    flex: none;
    color: var(--muted);
  }
  li.imported .st {
    background: var(--good-soft);
    color: var(--good);
  }
  li.failed .st,
  li.skipped .st {
    background: color-mix(in srgb, var(--danger) 15%, transparent);
    color: var(--danger);
  }
  .nm {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .why {
    color: var(--danger);
    font-size: 12.5px;
    text-align: right;
    max-width: 45%;
  }
  .to {
    color: var(--accent);
    text-decoration: none;
    font-size: 12.5px;
    max-width: 45%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .wait {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--line-strong);
  }
  .spin {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2px solid var(--line-strong);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(1turn);
    }
  }
  .err {
    color: var(--danger);
  }
  @media (max-width: 640px) {
    .files li {
      flex-wrap: wrap;
    }
    .why,
    .to {
      max-width: 100%;
      text-align: left;
      flex-basis: 100%;
      padding-left: 30px;
    }
  }
</style>
