<script lang="ts">
  // Account invite links: make one (InviteSheet), see who joined with each,
  // revoke or delete. Admins see everyone's; members (when the server lets
  // them invite) see their own.
  import { api } from '../../lib/api';
  import { auth } from '../../lib/auth.svelte';
  import { ago } from '../../lib/backups';
  import { STATUS_LABEL, formatExpiry, inviteStatus, inviteTitle, usesLabel, type Invite } from '../../lib/admin';
  import GroupAvatar from '../bands/GroupAvatar.svelte';
  import Icon from '../Icon.svelte';
  import InviteSheet from './InviteSheet.svelte';

  let invites = $state<Invite[] | null>(null);
  let error = $state('');
  let creating = $state(false);
  let showPast = $state(false);
  let now = $state(new Date());

  async function load() {
    try {
      invites = await api.listInvites();
      now = new Date();
      error = '';
    } catch (e) {
      error = (e as Error).message;
    }
  }
  load();

  let withStatus = $derived((invites ?? []).map((i) => ({ ...i, status: inviteStatus(i, now) })));
  let active = $derived(withStatus.filter((i) => i.status === 'active'));
  let past = $derived(withStatus.filter((i) => i.status !== 'active'));

  async function revoke(inv: Invite) {
    if (!confirm(`Turn off "${inviteTitle(inv)}"? The link stops working; accounts made with it stay.`)) return;
    try {
      await api.revokeInvite(inv.id);
      await load();
    } catch (e) {
      error = (e as Error).message;
    }
  }
  async function remove(inv: Invite) {
    if (!confirm(`Delete "${inviteTitle(inv)}" and its history? Accounts made with it stay.`)) return;
    try {
      await api.deleteInvite(inv.id);
      await load();
    } catch (e) {
      error = (e as Error).message;
    }
  }
  const who = (p: { display_name: string; username: string }) => p.display_name || p.username;
</script>

<div class="head">
  <p class="muted">
    Links that let friends make an account{auth.signup ? '' : ' while sign-up is closed'}, and optionally join a band. Each link is shown once, when you make it.
  </p>
  <button class="btn primary new" onclick={() => (creating = true)}><Icon name="plus" size={16} /> New invite</button>
</div>

{#if error}<p class="err" role="alert">{error}</p>{/if}

{#snippet row(inv: Invite & { status: Invite['status'] })}
  <li class="inv" class:dim={inv.status !== 'active'}>
    <div class="main">
      <div class="line1">
        <b class="title">{inviteTitle(inv)}</b>
        <span class="pill {inv.status}">{STATUS_LABEL[inv.status]}</span>
        {#if inv.make_admin}<span class="pill admin">Admin</span>{/if}
      </div>
      <div class="meta">
        <span>{usesLabel(inv.uses, inv.max_uses)}</span>
        {#if inv.status === 'active' || inv.status === 'expired'}<span>{formatExpiry(inv.expires_at, now)}</span>{/if}
        {#if inv.status === 'revoked' && inv.revoked_at}<span>Revoked {ago(inv.revoked_at, now)}</span>{/if}
        {#if auth.user?.is_admin && inv.created_by && inv.created_by.id !== auth.user.id}<span>by {who(inv.created_by)}</span>{/if}
        <span>made {ago(inv.created_at, now)}</span>
      </div>
      {#if inv.group}
        <div class="band"><GroupAvatar group={inv.group} size={20} /> Joins {inv.group.name}</div>
      {/if}
      {#if inv.used_by.length}
        <ul class="joined" aria-label="Who used it">
          {#each inv.used_by as u}
            <li title="{u.kind === 'join' ? 'Joined the band' : 'Made an account'} {ago(u.used_at, now)}">
              <span class="av">{(u.display_name || u.username || '?').charAt(0).toUpperCase()}</span>
              <span>{u.display_name || u.username}{u.user_id == null ? ' (deleted)' : ''}</span>
              {#if u.kind === 'join'}<span class="muted small">joined band</span>{/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
    <div class="acts">
      {#if inv.status === 'active'}
        <button class="btn ghost" onclick={() => revoke(inv)}>Revoke</button>
      {:else}
        <button class="btn ghost danger" onclick={() => remove(inv)}>Delete</button>
      {/if}
    </div>
  </li>
{/snippet}

{#if !invites && !error}
  <p class="muted">Loading…</p>
{:else if invites}
  {#if active.length}
    <ul class="list">
      {#each active as inv (inv.id)}{@render row(inv)}{/each}
    </ul>
  {:else}
    <div class="none">
      <p><b>No active invite links.</b></p>
      <p class="muted">Make one for a friend or bandmate. They'll get an account, and you can drop them straight into a band.</p>
      <button class="btn primary" onclick={() => (creating = true)}>New invite</button>
    </div>
  {/if}

  {#if past.length}
    <button class="pastbtn" onclick={() => (showPast = !showPast)} aria-expanded={showPast}>
      <Icon name={showPast ? 'chevron-down' : 'chevron-right'} size={14} /> Used, expired and revoked ({past.length})
    </button>
    {#if showPast}
      <ul class="list">
        {#each past as inv (inv.id)}{@render row(inv)}{/each}
      </ul>
    {/if}
  {/if}
{/if}

{#if creating}
  <InviteSheet onclose={() => ((creating = false), load())} oncreated={() => load()} />
{/if}

<style>
  .head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    margin-bottom: 16px;
  }
  .head p {
    margin: 0;
    font-size: 14px;
    max-width: 560px;
  }
  .new {
    flex: none;
  }
  .err {
    color: var(--danger);
    font-size: 14px;
  }
  .list {
    list-style: none;
    margin: 0 0 12px;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .inv {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 14px 16px;
    background: var(--surface);
    border-radius: 16px;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.06), 0 6px 24px rgb(0 0 0 / 0.05);
  }
  .inv.dim .title {
    color: var(--muted);
  }
  .main {
    flex: 1;
    min-width: 0;
  }
  .line1 {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .title {
    font-size: 15px;
    font-weight: 620;
    overflow-wrap: anywhere;
  }
  .pill {
    font-size: 11.5px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 99px;
    background: var(--surface-2);
    color: var(--muted);
  }
  .pill.active {
    background: var(--good-soft);
    color: var(--good);
  }
  .pill.admin {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 12px;
    margin-top: 3px;
    font-size: 13px;
    color: var(--muted);
  }
  .band {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-top: 8px;
    font-size: 13px;
    font-weight: 550;
  }
  .joined {
    list-style: none;
    padding: 0;
    margin: 10px 0 0;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .joined li {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 10px 3px 3px;
    border-radius: 99px;
    background: var(--surface-2);
    font-size: 12.5px;
  }
  .av {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 11px;
    font-weight: 700;
  }
  .small {
    font-size: 11.5px;
  }
  .acts {
    flex: none;
  }
  .none {
    padding: 28px 20px;
    text-align: center;
    background: var(--surface);
    border-radius: 16px;
  }
  .none p {
    margin: 0 0 6px;
  }
  .none .btn {
    margin-top: 10px;
  }
  .pastbtn {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin: 10px 0;
    font-size: 13.5px;
    font-weight: 550;
    color: var(--muted);
    cursor: pointer;
  }
  .pastbtn:hover {
    color: var(--text);
  }
  @media (max-width: 640px) {
    .head {
      flex-direction: column;
      gap: 12px;
    }
    .new {
      width: 100%;
      height: 44px;
      font-size: 15px;
      border-radius: 12px;
    }
    .inv {
      flex-direction: column;
      gap: 6px;
    }
    .acts {
      align-self: flex-end;
      margin: -4px -8px -6px 0;
    }
  }
</style>
