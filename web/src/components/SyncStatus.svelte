<script lang="ts">
  // A quiet line in the header saying whether you're looking at the live
  // library or the copy saved on this device. Click for details.
  import { auth } from '../lib/auth.svelte';
  import { canReachServer, dismissNotice, net, syncAll } from '../lib/offline/data.svelte';
  import Icon from './Icon.svelte';

  let open = $state(false);
  let root = $state<HTMLElement>();
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });

  function ago(t: number): string {
    const s = Math.max(0, Math.round((now - t) / 1000));
    if (s < 60) return 'just now';
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} h ago`;
    return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

  let status = $derived.by(() => {
    if (net.sessionExpired) return { tone: 'warn', icon: 'cloud-off', text: 'Signed out · showing saved copy', short: 'Signed out' };
    if (!net.online)
      return net.hasCopy
        ? { tone: 'off', icon: 'cloud-off', text: 'Offline · showing saved copy', short: 'Offline' }
        : { tone: 'off', icon: 'cloud-off', text: 'Offline', short: 'Offline' };
    if (net.progress && net.progress.total > 0)
      return { tone: 'busy', icon: 'refresh', text: `Saving for offline · ${net.progress.done}/${net.progress.total}`, short: `${net.progress.done}/${net.progress.total}` };
    if (net.pending) return { tone: 'busy', icon: 'refresh', text: `Syncing ${plural(net.pending, 'change')}`, short: 'Syncing' };
    if (net.syncing && !net.lastSync) return { tone: 'busy', icon: 'refresh', text: 'Saving for offline…', short: 'Saving' };
    if (net.lastSync) return { tone: 'ok', icon: 'cloud', text: `Synced ${ago(net.lastSync)}`, short: '' };
    return null;
  });

  function onDocClick(e: MouseEvent) {
    if (open && root && !root.contains(e.target as Node)) open = false;
  }

  function signIn() {
    open = false;
    auth.user = null;
  }
</script>

<svelte:document onclick={onDocClick} />

{#if status || net.notices.length}
  <div class="sync" bind:this={root}>
    <button
      class="pill {status?.tone ?? 'ok'}"
      class:note={net.notices.length > 0}
      onclick={() => (open = !open)}
      aria-expanded={open}
      title={status?.text ?? ''}
      aria-label={status?.text ?? 'Offline copy'}
    >
      <Icon name={status?.icon ?? 'cloud'} size={14} />
      {#if status?.short}<span>{status.short}</span>{/if}
      {#if net.notices.length}<span class="badge-dot" aria-label="{net.notices.length} notes"></span>{/if}
    </button>
    {#if open}
      <div class="pop" role="dialog" aria-label="Offline copy">
        <p class="lead">
          {#if net.sessionExpired}
            Your session has ended. You can keep reading what's saved on this device; sign in again to sync.
          {:else if !net.online}
            You're offline. Songs and setlists saved on this device still work, including stage mode and PDFs.
            Changes to your settings and songs are kept here and sent when you're back.
          {:else}
            Your library and setlists are saved on this device, so they work without a connection.
          {/if}
        </p>
        <dl>
          {#if net.lastSync}<dt>Last synced</dt><dd>{ago(net.lastSync)}</dd>{/if}
          {#if net.saved}<dt>Saved here</dt><dd>{plural(net.saved, 'song')}</dd>{/if}
          {#if net.pending}<dt>Waiting to sync</dt><dd>{plural(net.pending, 'change')}</dd>{/if}
        </dl>
        {#each net.notices as n (n.id)}
          <div class="notice">
            <div>
              <b>{n.title}</b>
              <p>{n.message}</p>
              <p class="links">
                {#if n.copyId}<a href="/song/{n.copyId}" onclick={() => (open = false)}>Your offline version</a>{/if}
                {#if n.songId && n.kind === 'conflict'}<a href="/song/{n.songId}" onclick={() => (open = false)}>Server version</a>{/if}
              </p>
            </div>
            <button class="btn ghost icon" onclick={() => dismissNotice(n.id)} aria-label="Dismiss"><Icon name="x" size={14} /></button>
          </div>
        {/each}
        <div class="actions">
          {#if net.sessionExpired}
            <button class="btn primary" onclick={signIn}>Sign in</button>
          {:else}
            <button class="btn" disabled={!canReachServer() || net.syncing} onclick={() => syncAll()}>
              <Icon name="refresh" size={14} />
              {net.syncing ? 'Syncing…' : 'Sync now'}
            </button>
          {/if}
        </div>
      </div>
    {/if}
  </div>
{/if}

<style>
  .sync {
    position: relative;
    align-self: center;
  }
  .pill {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 8px;
    border-radius: 999px;
    font-size: 12.5px;
    color: var(--muted);
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s, color 0.15s;
  }
  .pill:hover,
  .pill[aria-expanded='true'] {
    background: var(--surface-2);
    color: var(--text);
  }
  .pill.off,
  .pill.warn {
    background: var(--surface-2);
    color: var(--text);
  }
  .pill.warn :global(svg),
  .pill.note :global(svg) {
    color: var(--accent);
  }
  .pill.busy :global(svg) {
    animation: spin 1.2s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .badge-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
  }
  .pop {
    position: absolute;
    right: 0;
    top: calc(100% + 8px);
    z-index: 40;
    width: 300px;
    padding: 14px;
    background: var(--surface);
    border-radius: 12px;
    box-shadow: 0 14px 40px rgb(0 0 0 / 0.3);
    font-size: 13.5px;
  }
  .lead {
    margin: 0 0 10px;
    color: var(--muted);
    line-height: 1.45;
  }
  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 4px 12px;
    margin: 0 0 10px;
  }
  dt {
    color: var(--muted);
  }
  dd {
    margin: 0;
  }
  .notice {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    margin: 0 -4px 8px;
    padding: 10px 6px 10px 10px;
    border-radius: 10px;
    background: var(--accent-soft);
  }
  .notice > div {
    flex: 1;
  }
  .notice p {
    margin: 2px 0 0;
    color: var(--muted);
    font-size: 12.5px;
    line-height: 1.4;
  }
  .notice .links {
    display: flex;
    gap: 12px;
    margin-top: 6px;
  }
  .notice a {
    color: var(--accent);
    text-decoration: none;
    font-weight: 500;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
  }
</style>
