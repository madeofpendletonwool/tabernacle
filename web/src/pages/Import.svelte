<script lang="ts">
  import { api } from '../lib/api';
  import {
    bookmarkletHref,
    clearPendingImport,
    decodeImportHash,
    peekPendingImport,
    type ImportPayload,
  } from '../lib/bookmarklet';
  import { router } from '../lib/router.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import ScoreUpload from '../components/score/ScoreUpload.svelte';

  // Importing needs the server; one that arrives offline goes through once it's back.
  let online = $derived(canReachServer());
  let waitingForNet = $state(false);
  $effect(() => {
    if (online && pending && waitingForNet) run(pending);
  });

  const href = bookmarkletHref(location.origin);

  // From the bookmarklet, or held over from before signing in.
  const initial = decodeImportHash(location.hash) ?? peekPendingImport();
  let pending = $state<ImportPayload | null>(initial);
  let error = $state('');
  let copied = $state(false);
  let clickedHint = $state(false);

  async function run(p: ImportPayload) {
    error = '';
    waitingForNet = !canReachServer();
    if (waitingForNet) {
      error = "You're offline. Importing needs a connection; it will go through when you're back.";
      return;
    }
    try {
      const { id } = await api.importSong(p);
      clearPendingImport();
      router.go(`/song/${id}`, true);
    } catch (e) {
      error = (e as Error).message;
    }
  }

  if (initial) run(initial);

  // The bookmarklet may reuse an already-open import tab.
  function onHash() {
    const p = decodeImportHash(location.hash);
    if (p) {
      pending = p;
      run(p);
    }
  }

  async function copy() {
    await navigator.clipboard.writeText(decodeURIComponent(href));
    copied = true;
    setTimeout(() => (copied = false), 2000);
  }
</script>

<svelte:window onhashchange={onHash} />

<div class="page">
  {#if pending}
    <h1>Importing…</h1>
    <p class="muted">{pending.title}{pending.artist ? ' · ' + pending.artist : ''}</p>
    {#if error}
      <p class="err">Import failed: {error}</p>
      <button class="btn primary" onclick={() => pending && run(pending)} disabled={!online}>Try again</button>
    {/if}
  {:else}
    <h1>Import from Ultimate Guitar</h1>
    {#if !online}<p class="offline-note">You're offline. Importing needs a connection.</p>{/if}
    <p class="muted lead">
      One bookmark brings songs in from Ultimate Guitar: a single tab, or a whole artist. Songs land in your library with
      chord diagrams, transposing and auto-scroll. Importing a tab again refreshes it and keeps your settings.
    </p>

    <section class="card">
      <h2>1. Add the bookmark</h2>
      <p>Drag this button to your bookmarks bar:</p>
      <p class="drag">
        <a
          class="btn primary bm"
          {href}
          onclick={(e) => {
            e.preventDefault();
            clickedHint = true;
          }}>🎸 Send to Tabernacle</a
        >
      </p>
      {#if clickedHint}
        <p class="note">Drag it to the bookmarks bar rather than clicking it here. It only works on Ultimate Guitar pages.</p>
      {/if}
      <details>
        <summary>On a phone or tablet, or if dragging doesn't work</summary>
        <ol>
          <li>Bookmark any page.</li>
          <li>Edit that bookmark, name it <i>Send to Tabernacle</i>, and paste this code in as its URL:</li>
        </ol>
        <button class="btn" onclick={copy}>{copied ? 'Copied ✓' : 'Copy bookmarklet code'}</button>
        <p class="muted small">
          On mobile, open it by typing its name into the address bar while on the tab page and picking the bookmark.
        </p>
      </details>
      <p class="muted small">
        Had the bookmark from before? Drag this one in again to replace it: the old one doesn't do whole artists.
      </p>
    </section>

    <div class="uses">
      <section class="card">
        <h2>2. One song</h2>
        <ol>
          <li>Open a song on <code>ultimate-guitar.com</code> (any “Chords” or “Tab” version).</li>
          <li>Click the bookmark. A new tab opens here with the song.</li>
        </ol>
      </section>

      <section class="card">
        <h2>3. A whole artist <span class="new">New</span></h2>
        <ol>
          <li>Open the artist's page on Ultimate Guitar and click the bookmark. Pick which versions you want (the best chords and tab of each song, by default) and press <b>Continue</b>.</li>
          <li>The first tab opens. <b>Click the bookmark again</b> there, then <b>Start import</b>.</li>
          <li>A Tabernacle window shows the songs arriving, one every couple of seconds. Keep the Ultimate Guitar tab open until it's done.</li>
        </ol>
        <p class="muted small">
          Why two clicks: Ultimate Guitar keeps artist pages and tabs on separate sites, and a bookmark can only read the site
          it's clicked on. Running it again for the same artist updates what you have and can skip songs you already imported.
        </p>
      </section>
    </div>

    <p class="muted small">
      If nothing opens, allow pop-ups for ultimate-guitar.com. Guitar Pro and “Official” tabs aren't text, so the bookmark
      can't bring them in: download the Guitar Pro file and drop it below instead.
    </p>

    <ScoreUpload />
    <p class="muted small">
      The bookmark is set to this server's address (<code>{location.origin}</code>). If you reach Tabernacle at a
      different address, add the bookmark again from there.
    </p>
  {/if}
</div>

<style>
  .offline-note {
    margin: -4px 0 14px;
    padding: 8px 12px;
    border-radius: 10px;
    background: var(--surface-2);
    font-size: 13.5px;
  }
  .lead {
    max-width: 640px;
    margin: 8px 0 24px;
  }
  .card {
    background: var(--surface);
    border-radius: 14px;
    padding: 18px 20px;
    margin-bottom: 16px;
  }
  .uses {
    display: grid;
    grid-template-columns: 1fr 1.4fr;
    gap: 16px;
  }
  .uses .card {
    margin-bottom: 0;
  }
  .uses + .small {
    margin-top: 16px;
  }
  .new {
    margin-left: 6px;
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 11px;
    font-weight: 600;
    vertical-align: 2px;
  }
  @media (max-width: 720px) {
    .uses {
      grid-template-columns: 1fr;
    }
  }
  h2 {
    font-size: 16px;
    margin: 0 0 8px;
  }
  .drag {
    margin: 14px 0;
  }
  .bm {
    height: 42px;
    padding: 0 18px;
    font-size: 15px;
    cursor: grab;
  }
  .note {
    color: var(--accent);
    font-size: 14px;
  }
  details {
    margin-top: 10px;
  }
  summary {
    cursor: pointer;
    color: var(--muted);
  }
  ol {
    padding-left: 20px;
  }
  li {
    margin: 4px 0;
  }
  .small {
    font-size: 13px;
  }
  .err {
    color: var(--danger);
  }
  code {
    font: 0.92em var(--font-mono);
  }
</style>
