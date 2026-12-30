<script lang="ts">
  import { api } from '../lib/api';
  import Modal from './Modal.svelte';
  import { canReachServer, syncAll } from '../lib/offline/data.svelte';
  import { importSummary, type LibraryImportResult } from '../lib/backups';

  let { onclose }: { onclose: () => void } = $props();

  let file = $state<File | null>(null);
  let busy = $state(false);
  let error = $state('');
  let result = $state<LibraryImportResult | null>(null);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!file) return;
    busy = true;
    error = '';
    try {
      result = await api.importLibrary(file);
      syncAll();
    } catch (err) {
      error = (err as Error).message;
    }
    busy = false;
  }
</script>

<Modal title="Restore from export" {onclose} width={420}>
  {#if result}
    <p class="ok">{importSummary(result)}</p>
    {#if result.skipped.length}
      <details>
        <summary>{result.skipped.length} skipped</summary>
        <ul>
          {#each result.skipped as s}<li>{s}</li>{/each}
        </ul>
      </details>
    {/if}
    <div class="row"><button class="btn primary" onclick={onclose}>Done</button></div>
  {:else}
    <form onsubmit={submit}>
      <p class="muted note">
        Choose a zip from <b>Download my library</b>. Its songs, setlists and albums are added to your library. Songs you already
        have aren't duplicated, and are only replaced if the file's copy is newer.
      </p>
      <label class="pick" class:has={file}>
        <input type="file" accept=".zip,application/zip" onchange={(e) => (file = (e.currentTarget as HTMLInputElement).files?.[0] ?? null)} />
        <span class="name">{file ? file.name : 'Choose a file…'}</span>
        {#if file}<span class="size">{Math.max(1, Math.round(file.size / 1024))} KB</span>{/if}
      </label>
      {#if error}<p class="err">{error}</p>{/if}
      <div class="row">
        <button type="button" class="btn ghost" onclick={onclose}>Cancel</button>
        <button class="btn primary" disabled={!file || busy || !canReachServer()}>{busy ? 'Importing…' : 'Import'}</button>
      </div>
    </form>
  {/if}
</Modal>

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .note {
    margin: 0;
    font-size: 13.5px;
  }
  .pick {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    border-radius: 10px;
    background: var(--surface-2);
    cursor: pointer;
    font-size: 14px;
    transition: background 0.15s;
  }
  .pick:hover {
    background: var(--hover);
  }
  .pick input {
    position: absolute;
    inset: 0;
    opacity: 0;
    cursor: pointer;
  }
  .pick:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted);
  }
  .has .name {
    color: var(--text);
  }
  .size {
    font-size: 12.5px;
    color: var(--muted);
  }
  .row {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }
  .ok {
    margin: 0 0 10px;
    font-size: 14.5px;
  }
  details {
    font-size: 13px;
    color: var(--muted);
    margin-bottom: 8px;
  }
  details ul {
    margin: 6px 0 0;
    padding-left: 18px;
    max-height: 180px;
    overflow: auto;
  }
  .err {
    color: var(--danger);
    font-size: 13.5px;
    margin: 0;
  }
</style>
