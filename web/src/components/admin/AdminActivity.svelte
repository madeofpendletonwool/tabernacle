<script lang="ts">
  // The activity log: accounts, invites, admin changes, restores. Newest
  // first; the server keeps the last 1000.
  import { api } from '../../lib/api';
  import { backupDate } from '../../lib/backups';
  import { eventLabel, type AdminEvent } from '../../lib/admin';

  let events = $state<AdminEvent[] | null>(null);
  let error = $state('');
  api.adminEvents(300).then(
    (e) => (events = e),
    (e) => (error = (e as Error).message),
  );

  const tone = (kind: string) =>
    kind.startsWith('invite') ? 'invite' : kind === 'backup.restored' || kind === 'user.deleted' ? 'warn' : kind.startsWith('settings') ? 'set' : 'user';
</script>

{#if error}
  <p class="empty">{error}</p>
{:else if !events}
  <p class="muted">Loading…</p>
{:else if !events.length}
  <p class="empty">Nothing has happened yet. New accounts, invites, admin changes and restores show up here.</p>
{:else}
  <ol class="log">
    {#each events as ev (ev.id)}
      <li>
        <span class="mark {tone(ev.kind)}"></span>
        <div class="body">
          <div class="l1"><b>{eventLabel(ev.kind)}</b><span class="when">{backupDate(ev.at)}</span></div>
          <div class="l2">{ev.detail}{#if ev.actor && !ev.detail.startsWith(ev.actor)}<span class="muted"> · {ev.actor}</span>{/if}</div>
        </div>
      </li>
    {/each}
  </ol>
{/if}

<style>
  .log {
    list-style: none;
    margin: 0;
    padding: 6px 18px;
    background: var(--surface);
    border-radius: 16px;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.06), 0 6px 24px rgb(0 0 0 / 0.05);
  }
  li {
    display: flex;
    gap: 12px;
    padding: 11px 0;
  }
  li + li {
    border-top: 1px solid var(--line);
  }
  .mark {
    flex: none;
    width: 8px;
    height: 8px;
    margin-top: 7px;
    border-radius: 50%;
    background: var(--muted);
  }
  .mark.invite {
    background: var(--accent);
  }
  .mark.warn {
    background: var(--danger);
  }
  .mark.set {
    background: var(--section);
  }
  .mark.user {
    background: var(--good);
  }
  .body {
    flex: 1;
    min-width: 0;
  }
  .l1 {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    font-size: 14px;
  }
  .l1 b {
    font-weight: 600;
  }
  .when {
    flex: none;
    font-size: 12.5px;
    color: var(--muted);
  }
  .l2 {
    font-size: 13.5px;
    overflow-wrap: anywhere;
  }
</style>
