<script lang="ts">
  import { api } from '../lib/api';
  import { auth, type User } from '../lib/auth.svelte';
  import Modal from '../components/Modal.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import { createdViaLabel, type AdminUser } from '../lib/admin';
  import { ago } from '../lib/backups';
  import GroupAvatar from '../components/bands/GroupAvatar.svelte';

  /** Inside the admin dashboard (its own heading and page padding). */
  let { embedded = false }: { embedded?: boolean } = $props();

  let online = $derived(canReachServer());

  let users = $state<AdminUser[] | null>(null);
  let error = $state('');
  let notice = $state('');

  async function load() {
    try {
      users = await api.adminUsers();
    } catch (e) {
      error = (e as Error).message;
    }
  }
  $effect(() => {
    if (online && !users) load();
  });

  function flash(msg: string) {
    notice = msg;
    setTimeout(() => notice === msg && (notice = ''), 3000);
  }

  // New user
  let adding = $state(false);
  let form = $state({ username: '', display_name: '', password: '', is_admin: false });
  let formError = $state('');

  async function create(e: SubmitEvent) {
    e.preventDefault();
    formError = '';
    try {
      const u = await api.createUser({ ...form, username: form.username.trim() });
      adding = false;
      form = { username: '', display_name: '', password: '', is_admin: false };
      flash(`Created ${u.username}. Share the password with them; they can change it from their account menu.`);
      load();
    } catch (err) {
      formError = (err as Error).message;
    }
  }

  // Reset password
  let resetting = $state<User | null>(null);
  let newPassword = $state('');
  let resetError = $state('');

  async function reset(e: SubmitEvent) {
    e.preventDefault();
    if (!resetting) return;
    resetError = '';
    try {
      await api.updateUser(resetting.id, { password: newPassword });
      flash(`Password reset for ${resetting.username}. They've been signed out everywhere.`);
      resetting = null;
      newPassword = '';
      load();
    } catch (err) {
      resetError = (err as Error).message;
    }
  }

  async function toggleAdmin(u: User) {
    try {
      await api.updateUser(u.id, { is_admin: !u.is_admin });
      load();
    } catch (err) {
      flash((err as Error).message);
    }
  }

  async function remove(u: User) {
    if (!confirm(`Delete ${u.username}? Their songs and setlists are deleted too. This can't be undone.`)) return;
    try {
      await api.deleteUser(u.id);
      flash(`Deleted ${u.username}.`);
      load();
    } catch (err) {
      flash((err as Error).message);
    }
  }
</script>

<div class:page={!embedded}>
  <div class="head">
    <div>
      {#if !embedded}<h1>Users</h1>{/if}
      <p class="muted">Everyone has their own library and setlists.{#if embedded}{' '}Friends without an account? <a href="/admin/invites">Send an invite link</a>.{/if}</p>
    </div>
    <button class="btn primary" onclick={() => (adding = true)} disabled={!online}>Add user</button>
  </div>

  {#if notice}<div class="notice">{notice}</div>{/if}

  {#if !online}
    <p class="empty">Managing users needs a connection. You're offline.</p>
  {:else if error}
    <p class="empty">{error}</p>
  {:else if users}
    <ul class="list">
      {#each users as u (u.id)}
        <li>
          <span class="avatar">{(u.display_name || u.username).charAt(0).toUpperCase()}</span>
          <div class="who">
            <div class="top">
              <b>{u.display_name || u.username}</b>
              {#if u.is_admin}<span class="badge admin">Admin</span>{/if}
              {#if u.oidc_linked}<span class="badge">{auth.oidc.name || 'SSO'}</span>{/if}
              {#if u.id === auth.user?.id}<span class="badge">You</span>{/if}
            </div>
            <span class="muted small">@{u.username} · joined {new Date(u.created_at).toLocaleDateString()} · {createdViaLabel(u, auth.oidc.name || 'SSO')}</span>
            <div class="stats small">
              <span>{u.songs} {u.songs === 1 ? 'song' : 'songs'}</span>
              <span>{u.setlists} {u.setlists === 1 ? 'setlist' : 'setlists'}</span>
              <span class:muted={!u.last_seen_at}>{u.last_seen_at ? `seen ${ago(u.last_seen_at)}` : 'not seen yet'}</span>
            </div>
            {#if u.bands.length}
              <div class="bands">
                {#each u.bands as g (g.id)}<span class="band"><GroupAvatar group={g} size={16} />{g.name}</span>{/each}
              </div>
            {/if}
          </div>
          {#if u.id !== auth.user?.id}
            <div class="actions">
              <button class="btn ghost" onclick={() => ((resetting = u), (newPassword = ''), (resetError = ''))}>Reset password</button>
              <button class="btn ghost" onclick={() => toggleAdmin(u)}>{u.is_admin ? 'Remove admin' : 'Make admin'}</button>
              <button class="btn ghost danger" onclick={() => remove(u)}>Delete</button>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>

{#if adding}
  <Modal title="Add user" onclose={() => (adding = false)}>
    <form onsubmit={create}>
      <label><span>Username</span><input class="input" bind:value={form.username} autocapitalize="none" spellcheck="false" required /></label>
      <label><span>Display name <i>optional</i></span><input class="input" bind:value={form.display_name} /></label>
      <label><span>Temporary password</span><input class="input" type="text" bind:value={form.password} minlength="8" required autocomplete="off" /></label>
      <label class="check"><input type="checkbox" bind:checked={form.is_admin} /> Admin (can manage users)</label>
      {#if formError}<p class="err">{formError}</p>{/if}
      <div class="row">
        <button type="button" class="btn ghost" onclick={() => (adding = false)}>Cancel</button>
        <button class="btn primary">Create</button>
      </div>
    </form>
  </Modal>
{/if}

{#if resetting}
  <Modal title="Reset password for {resetting.username}" onclose={() => (resetting = null)}>
    <form onsubmit={reset}>
      <label><span>New password</span><input class="input" type="text" bind:value={newPassword} minlength="8" required autocomplete="off" /></label>
      {#if resetError}<p class="err">{resetError}</p>{/if}
      <div class="row">
        <button type="button" class="btn ghost" onclick={() => (resetting = null)}>Cancel</button>
        <button class="btn primary">Reset</button>
      </div>
    </form>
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
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    background: var(--surface);
    border-radius: 16px;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.06), 0 6px 24px rgb(0 0 0 / 0.05);
  }
  li {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 14px 16px;
    border-top: 1px solid var(--line);
  }
  li:first-child {
    border-top: 0;
  }
  .avatar {
    flex: none;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 700;
  }
  .who {
    flex: 1;
    min-width: 0;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .badge.admin {
    background: var(--accent-soft);
    color: var(--accent);
    border-color: transparent;
  }
  .small {
    font-size: 12.5px;
  }
  .stats {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 12px;
    margin-top: 3px;
    font-variant-numeric: tabular-nums;
  }
  .bands {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 6px;
  }
  .band {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 9px 2px 3px;
    border-radius: 99px;
    background: var(--surface-2);
    font-size: 12px;
    font-weight: 550;
  }
  .head a {
    color: var(--accent);
    font-weight: 550;
    text-decoration: none;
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
    gap: 12px;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  label span {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--muted);
  }
  label i {
    font-style: normal;
    opacity: 0.7;
  }
  .check {
    flex-direction: row;
    align-items: center;
    gap: 8px;
    font-size: 14px;
  }
  .row {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }
  .err {
    color: var(--danger);
    font-size: 13.5px;
    margin: 0;
  }
  @media (max-width: 640px) {
    li {
      flex-wrap: wrap;
    }
    .actions {
      width: 100%;
      justify-content: flex-start;
    }
  }
</style>
