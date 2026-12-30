<script lang="ts">
  // /admin and /admin/<tab>: the admin dashboard. Overview (stats), Users,
  // Invites, Backups, Settings, Activity. The old /users and /backups pages
  // land on their tab (see App.svelte).
  import { auth } from '../lib/auth.svelte';
  import { router } from '../lib/router.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import { ADMIN_TABS, type AdminTab } from '../lib/admin';
  import AdminOverview from '../components/admin/AdminOverview.svelte';
  import AdminInvites from '../components/admin/AdminInvites.svelte';
  import AdminSettings from '../components/admin/AdminSettings.svelte';
  import AdminActivity from '../components/admin/AdminActivity.svelte';
  import Users from './Users.svelte';
  import Backups from './Backups.svelte';

  let { tab }: { tab: AdminTab } = $props();
  let online = $derived(canReachServer());

  // Keep the current tab in view on a phone, where the tabs scroll sideways.
  let tabsEl = $state<HTMLElement | null>(null);
  $effect(() => {
    void tab;
    const cur = tabsEl?.querySelector<HTMLElement>('[aria-current="page"]');
    if (tabsEl && cur && tabsEl.scrollWidth > tabsEl.clientWidth) {
      tabsEl.scrollTo({ left: Math.max(0, cur.offsetLeft - (tabsEl.clientWidth - cur.offsetWidth) / 2) });
    }
  });

  function go(e: MouseEvent, id: AdminTab) {
    e.preventDefault();
    router.go(id === 'overview' ? '/admin' : `/admin/${id}`, true);
  }
</script>

<div class="page admin">
  <div class="title">
    <h1>Admin</h1>
    {#if auth.backup_warning}<a class="warn" href="/admin/backups">Backups are failing</a>{/if}
  </div>
  <nav class="tabs" bind:this={tabsEl} aria-label="Admin sections">
    {#each ADMIN_TABS as t (t.id)}
      <a href={t.id === 'overview' ? '/admin' : `/admin/${t.id}`} aria-current={tab === t.id ? 'page' : undefined} onclick={(e) => go(e, t.id)}>{t.label}</a>
    {/each}
  </nav>

  {#if !online}
    <p class="empty">The admin pages need a connection. You're offline.</p>
  {:else}
    <div class="content">
      {#key tab}
        {#if tab === 'overview'}
          <AdminOverview />
        {:else if tab === 'users'}
          <Users embedded />
        {:else if tab === 'invites'}
          <AdminInvites />
        {:else if tab === 'backups'}
          <Backups embedded />
        {:else if tab === 'settings'}
          <AdminSettings />
        {:else if tab === 'activity'}
          <AdminActivity />
        {/if}
      {/key}
    </div>
  {/if}
</div>

<style>
  .title {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .warn {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    padding: 3px 10px;
    border-radius: 99px;
    text-decoration: none;
  }
  .tabs {
    display: flex;
    gap: 4px;
    margin: 14px 0 20px;
    padding: 4px;
    width: fit-content;
    max-width: 100%;
    border-radius: 14px;
    background: var(--surface-2);
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tabs::-webkit-scrollbar {
    display: none;
  }
  .tabs a {
    flex: none;
    padding: 7px 14px;
    border-radius: 10px;
    font-size: 14px;
    font-weight: 550;
    color: var(--muted);
    text-decoration: none;
    white-space: nowrap;
    transition: background 0.12s, color 0.12s;
    -webkit-tap-highlight-color: transparent;
  }
  .tabs a:hover {
    color: var(--text);
  }
  .tabs a[aria-current='page'] {
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.16);
  }
  .tabs a:focus-visible {
    outline: 2px solid var(--accent);
  }
  @media (max-width: 640px) {
    .tabs {
      width: auto;
      margin: 10px -4px 16px;
    }
    .tabs a {
      padding: 8px 13px;
    }
  }
</style>
