<script lang="ts">
  import { api } from '../lib/api';
  import { auth } from '../lib/auth.svelte';
  import Modal from '../components/Modal.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import { ago, backupDate, describeRetention, formatBytes, kindLabel, type BackupInfo, type BackupStatus } from '../lib/backups';

  /** Inside the admin dashboard (its own heading and page padding). */
  let { embedded = false }: { embedded?: boolean } = $props();

  let online = $derived(canReachServer());

  let status = $state<BackupStatus | null>(null);
  let error = $state('');
  let notice = $state('');
  let running = $state(false);
  let busyName = $state('');

  async function load() {
    try {
      status = await api.backupStatus();
      error = '';
      auth.backup_warning = status.consecutive_failures > 0 || status.copy_error ? 'failing' : '';
    } catch (e) {
      error = (e as Error).message;
    }
  }
  $effect(() => {
    if (online && !status) load();
  });

  function flash(msg: string) {
    notice = msg;
    setTimeout(() => notice === msg && (notice = ''), 4000);
  }

  async function backUpNow() {
    running = true;
    try {
      const b = await api.runBackup();
      flash(`Backed up and checked: ${formatBytes(b.size)}.`);
    } catch (e) {
      flash((e as Error).message);
    }
    running = false;
    load();
  }

  async function verify(b: BackupInfo) {
    busyName = b.name;
    try {
      const r = await api.verifyBackup(b.name);
      flash(r.status === 'verified' ? 'That backup checks out.' : `That backup is damaged: ${r.error}`);
    } catch (e) {
      flash((e as Error).message);
    }
    busyName = '';
    load();
  }

  async function remove(b: BackupInfo) {
    if (!confirm(`Delete the backup from ${backupDate(b.created_at)}? This can't be undone.`)) return;
    try {
      await api.deleteBackup(b.name);
    } catch (e) {
      flash((e as Error).message);
    }
    load();
  }

  // Restore
  let restoring = $state<BackupInfo | null>(null);
  let typed = $state('');
  let restoreBusy = $state(false);
  let restoreError = $state('');
  let restored = $state<{ when: string; safety: string; signedOut: boolean } | null>(null);

  async function restore(e: SubmitEvent) {
    e.preventDefault();
    if (!restoring || typed.trim().toLowerCase() !== 'restore') return;
    restoreBusy = true;
    restoreError = '';
    try {
      const r = await api.restoreBackup(restoring.name);
      restored = { when: restoring.created_at, safety: r.safety_copy, signedOut: r.signed_out };
      restoring = null;
    } catch (err) {
      restoreError = (err as Error).message;
    }
    restoreBusy = false;
  }

  let failing = $derived(status && status.consecutive_failures > 0 ? status.last_run : null);
  let latest = $derived(status?.backups[0] ?? null);
</script>

<div class:page={!embedded}>
  <div class="head">
    <div>
      {#if !embedded}<h1>Backups</h1>{/if}
      <p class="muted">Snapshots of everyone's songs, setlists and settings on this server.</p>
    </div>
    <button class="btn primary" onclick={backUpNow} disabled={!online || running}>{running ? 'Backing up…' : 'Back up now'}</button>
  </div>

  {#if notice}<div class="notice">{notice}</div>{/if}

  {#if !online}
    <p class="empty">Backups need a connection. You're offline.</p>
  {:else if error}
    <p class="empty">{error}</p>
  {:else if status}
    {#if failing}
      <div class="alert" role="alert">
        <b>{status.consecutive_failures === 1 ? 'The last backup failed.' : `The last ${status.consecutive_failures} backups failed.`}</b>
        <span>{failing.error}</span>
        {#if status.last_success}<span class="dim">Last good backup {ago(status.last_success)}.</span>{/if}
      </div>
    {/if}
    {#if status.copy_error}
      <div class="alert" role="alert">
        <b>Copying to the second folder failed.</b>
        <span>{status.copy_error}</span>
      </div>
    {/if}

    <div class="cards">
      <div class="card">
        <span class="label">Last backup</span>
        {#if latest}
          <b>{backupDate(latest.created_at)}</b>
          <span class="dim">{ago(latest.created_at)} · {formatBytes(latest.size)}</span>
        {:else}
          <b>None yet</b>
          <span class="dim">Press Back up now to make the first one.</span>
        {/if}
      </div>
      <div class="card">
        <span class="label">Schedule</span>
        {#if status.enabled}
          <b>Nightly at {status.time}</b>
          <span class="dim">{status.time_zone}{status.next_run ? ` · next ${backupDate(status.next_run)}` : ''}</span>
        {:else}
          <b>Off</b>
          <span class="dim">TABERNACLE_BACKUP=false. Manual backups still work.</span>
        {/if}
      </div>
      <div class="card">
        <span class="label">Keeps</span>
        <b>{describeRetention(status)}</b>
        <span class="dim">plus everything from the last day</span>
      </div>
    </div>

    <dl class="where">
      <div>
        <dt>Folder</dt>
        <dd><code>{status.dir}</code>{#if status.free_bytes != null}<span class="dim"> · {formatBytes(status.free_bytes)} free</span>{/if}</dd>
      </div>
      <div>
        <dt>Second copy</dt>
        <dd>
          {#if status.copy_dir}<code>{status.copy_dir}</code>
          {:else}<span class="dim">None. Set TABERNACLE_BACKUP_COPY_DIR to keep a copy on another disk.</span>{/if}
        </dd>
      </div>
    </dl>
    <p class="fine">Settings come from the server's environment. Artist pictures aren't backed up; they're fetched again when needed.</p>

    {#if status.backups.length === 0}
      <p class="empty">No backups yet.</p>
    {:else}
      <ul class="list">
        {#each status.backups as b (b.name)}
          <li>
            <div class="info">
              <div class="top">
                <b>{backupDate(b.created_at)}</b>
                {#if b.status === 'verified'}
                  <span class="chip ok" title={b.verified_at ? `Checked ${ago(b.verified_at)}` : ''}>Verified</span>
                {:else if b.status === 'damaged'}
                  <span class="chip bad" title={b.error}>Damaged</span>
                {:else}
                  <span class="chip">Not checked</span>
                {/if}
              </div>
              <span class="dim small">
                {kindLabel[b.kind] ?? 'Backup'} · {formatBytes(b.size)}{b.copied ? ' · copied' : ''}
              </span>
            </div>
            <div class="actions">
              <a class="btn ghost" href="/api/backups/{encodeURIComponent(b.name)}" download={b.name} rel="external">Download</a>
              <button class="btn ghost" onclick={() => verify(b)} disabled={busyName === b.name}>{busyName === b.name ? 'Checking…' : 'Check'}</button>
              <button class="btn ghost" onclick={() => ((restoring = b), (typed = ''), (restoreError = ''))} disabled={b.status === 'damaged'}>Restore</button>
              <button class="btn ghost danger" onclick={() => remove(b)}>Delete</button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</div>

{#if restoring}
  <Modal title="Restore this backup?" onclose={() => !restoreBusy && (restoring = null)} width={440}>
    <form onsubmit={restore}>
      <p>
        The whole server goes back to <b>{backupDate(restoring.created_at)}</b>: every account, song, setlist and
        setting. Anything changed since then is undone, for everyone.
      </p>
      <p class="dim">
        A fresh backup of how things are now is made first, so you can undo this. Live band sessions end, and people
        who signed in after the backup have to sign in again.
      </p>
      <label><span>Type <b>restore</b> to confirm</span><input class="input" bind:value={typed} autocomplete="off" autocapitalize="none" spellcheck="false" /></label>
      {#if restoreError}<p class="err">{restoreError}</p>{/if}
      <div class="row">
        <button type="button" class="btn ghost" onclick={() => (restoring = null)} disabled={restoreBusy}>Cancel</button>
        <button class="btn primary" disabled={restoreBusy || typed.trim().toLowerCase() !== 'restore'}>{restoreBusy ? 'Restoring…' : 'Restore'}</button>
      </div>
    </form>
  </Modal>
{/if}

{#if restored}
  <Modal title="Restored" onclose={() => location.reload()} width={420}>
    <p>The server is back to its backup from {backupDate(restored.when)}.</p>
    <p class="dim">What was there before is saved as a backup ({restored.safety}).</p>
    {#if restored.signedOut}<p class="dim">Your account isn't an admin in that backup, so you've been signed out.</p>{/if}
    <div class="row"><button class="btn primary" onclick={() => location.reload()}>Reload</button></div>
  </Modal>
{/if}

<style>
  .head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 18px;
  }
  .head p {
    margin: 0;
  }
  .notice {
    background: var(--accent-soft);
    color: var(--accent);
    border-radius: 10px;
    padding: 10px 14px;
    font-size: 14px;
    margin-bottom: 14px;
  }
  .alert {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 12px 14px;
    margin-bottom: 14px;
    border-radius: 12px;
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    color: var(--danger);
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  .alert .dim {
    color: inherit;
    opacity: 0.8;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
    margin-bottom: 14px;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 14px 16px;
    border-radius: 14px;
    background: var(--surface);
    min-width: 0;
  }
  .card b {
    font-size: 16px;
    font-weight: 600;
  }
  .label {
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: var(--muted);
    margin-bottom: 2px;
  }
  .dim {
    color: var(--muted);
    font-size: 13px;
  }
  .small {
    font-size: 12.5px;
  }
  .where {
    margin: 0 0 6px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13.5px;
  }
  .where div {
    display: flex;
    gap: 10px;
    min-width: 0;
  }
  .where dt {
    flex: none;
    width: 96px;
    color: var(--muted);
  }
  .where dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  code {
    font: 12.5px var(--font-mono);
    padding: 1px 6px;
    border-radius: 6px;
    background: var(--surface-2);
  }
  .fine {
    font-size: 12.5px;
    color: var(--muted);
    margin: 8px 0 18px;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 4px;
    background: var(--surface);
    border-radius: 14px;
  }
  li {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 10px 10px 12px;
    border-radius: 10px;
  }
  li:hover {
    background: var(--surface-2);
  }
  .info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .chip {
    padding: 1px 8px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 600;
    background: var(--surface-2);
    color: var(--muted);
  }
  li:hover .chip:not(.ok):not(.bad) {
    background: var(--hover);
  }
  .chip.ok {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .chip.bad {
    background: color-mix(in srgb, var(--danger) 14%, transparent);
    color: var(--danger);
  }
  .actions {
    display: flex;
    gap: 2px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  form p {
    margin: 0;
    font-size: 14px;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin-top: 4px;
  }
  label span {
    font-size: 12.5px;
    color: var(--muted);
  }
  .row {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 6px;
  }
  .err {
    color: var(--danger);
    font-size: 13.5px;
  }
  @media (max-width: 720px) {
    .cards {
      grid-template-columns: 1fr;
    }
    .card {
      padding: 12px 14px;
    }
  }
  @media (max-width: 640px) {
    li {
      flex-wrap: wrap;
      gap: 4px;
      padding: 10px 6px 6px 12px;
    }
    .info {
      flex-basis: 100%;
    }
    .actions {
      width: 100%;
      justify-content: flex-start;
      margin-left: -12px;
    }
    .cards {
      gap: 8px;
    }
    .head h1 + p {
      font-size: 14px;
    }
    .where dt {
      width: 84px;
    }
  }
</style>
