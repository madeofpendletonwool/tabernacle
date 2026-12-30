<script lang="ts">
  // Making an account invite link: a bottom sheet on a phone, a dialog on a
  // bigger screen. After "Create", the same sheet shows the link once (the
  // server keeps only its hash): QR code, copy, and the phone's share sheet.
  import { api, type Group } from '../../lib/api';
  import { auth } from '../../lib/auth.svelte';
  import { EXPIRY_OPTIONS, USES_OPTIONS, formatExpiry, inviteURL, usesSummary, type Invite } from '../../lib/admin';
  import QRCode from '../band/QRCode.svelte';
  import Icon from '../Icon.svelte';

  let { onclose, oncreated }: { onclose: () => void; oncreated: (inv: Invite) => void } = $props();

  let label = $state('');
  let hours = $state<number>(24 * 7);
  let uses = $state<number>(1);
  let groupId = $state<number | null>(null);
  let makeAdmin = $state(false);
  let befriend = $state(true);
  let busy = $state(false);
  let error = $state('');
  let created = $state<Invite | null>(null);
  let copied = $state(false);

  // Bands this person runs (an invite can only add people to those).
  let bands = $state<Group[]>([]);
  api.listGroups().then(
    (gs) => (bands = gs.filter((g) => g.role === 'owner' || g.role === 'admin')),
    () => {},
  );

  let url = $derived(created?.token ? inviteURL(created.token) : '');
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  async function create(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    error = '';
    try {
      created = await api.createInvite({ label: label.trim(), expires_in_hours: hours, max_uses: uses, group_id: groupId, make_admin: makeAdmin, befriend });
      oncreated(created);
    } catch (err) {
      error = (err as Error).message;
    }
    busy = false;
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
      setTimeout(() => (copied = false), 1800);
    } catch {
      // No clipboard (plain http): select the text so it can be copied by hand.
      (document.getElementById('invite-url') as HTMLInputElement | null)?.select();
    }
  }

  async function share() {
    const band = created?.group ? ` and join ${created.group.name}` : '';
    try {
      await navigator.share({ title: 'Join me on Tabernacle', text: `Here's your invite to Tabernacle${band}:`, url });
    } catch {}
  }

  function portal(node: HTMLElement) {
    document.body.append(node);
    return () => node.remove();
  }
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && onclose()} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="backdrop" {@attach portal} onclick={(e) => e.target === e.currentTarget && onclose()}>
  <div class="sheet" role="dialog" aria-modal="true" aria-label={created ? 'Your invite link' : 'New invite link'}>
    <div class="grab" aria-hidden="true"></div>
    {#if !created}
      <div class="top">
        <h2>New invite link</h2>
        <button class="btn ghost icon" onclick={onclose} aria-label="Close"><Icon name="x" size={18} /></button>
      </div>
      <p class="muted intro">Anyone with the link can make an account on this server{auth.signup ? '' : ', even with sign-up turned off'}.</p>
      <form onsubmit={create}>
        <label class="field">
          <span>Who's it for? <i>optional, only you see it</i></span>
          <input class="input" bind:value={label} placeholder="For Sam" maxlength="80" autocomplete="off" />
        </label>

        <div class="field">
          <span id="exp-l">Expires</span>
          <div class="seg" role="radiogroup" aria-labelledby="exp-l">
            {#each EXPIRY_OPTIONS as o}
              <button type="button" role="radio" aria-checked={hours === o.hours} class:on={hours === o.hours} onclick={() => (hours = o.hours)}>{o.label}</button>
            {/each}
          </div>
        </div>

        <div class="field">
          <span id="uses-l">Can be used</span>
          <div class="seg" role="radiogroup" aria-labelledby="uses-l">
            {#each USES_OPTIONS as o}
              <button type="button" role="radio" aria-checked={uses === o.uses} class:on={uses === o.uses} onclick={() => (uses = o.uses)}>{o.label}</button>
            {/each}
          </div>
        </div>

        {#if bands.length}
          <label class="field">
            <span>Also join a band <i>optional</i></span>
            <select class="input" bind:value={groupId}>
              <option value={null}>No band</option>
              {#each bands as g (g.id)}
                <option value={g.id}>{g.emoji ? g.emoji + ' ' : ''}{g.name}</option>
              {/each}
            </select>
          </label>
        {/if}

        <label class="check">
          <input type="checkbox" bind:checked={befriend} />
          <span>Become friends <i>whoever signs up with it is your friend straight away</i></span>
        </label>

        {#if auth.user?.is_admin}
          <label class="check">
            <input type="checkbox" bind:checked={makeAdmin} />
            <span>Make them an admin <i>they can manage users, invites and backups</i></span>
          </label>
        {/if}

        {#if error}<p class="err" role="alert">{error}</p>{/if}
        <button class="btn primary big" disabled={busy}>{busy ? 'Creating…' : 'Create link'}</button>
      </form>
    {:else}
      <div class="top">
        <h2>{created.label || 'Invite link'}</h2>
        <button class="btn ghost icon" onclick={onclose} aria-label="Close"><Icon name="x" size={18} /></button>
      </div>
      <p class="muted intro">
        {usesSummary(created.max_uses)} · {formatExpiry(created.expires_at).toLowerCase()}{created.group
          ? ` · joins ${created.group.name}`
          : ''}{created.make_admin ? ' · makes an admin' : ''}
      </p>
      <div class="qr"><QRCode text={url} size={208} /></div>
      <input id="invite-url" class="input url" readonly value={url} onfocus={(e) => e.currentTarget.select()} aria-label="Invite link" />
      <div class="acts">
        {#if canShare}
          <button class="btn primary big" onclick={share}><Icon name="share" size={16} /> Share…</button>
        {/if}
        <button class="btn big" class:primary={!canShare} onclick={copy}><Icon name={copied ? 'check' : 'copy'} size={16} /> {copied ? 'Copied' : 'Copy link'}</button>
      </div>
      <p class="once">This is the only time the link is shown: the server keeps just a fingerprint of it. Lost it? Make a new one and revoke this one.</p>
      <button class="btn ghost done" onclick={onclose}>Done</button>
    {/if}
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 70;
    display: grid;
    place-items: center;
    padding: 16px;
    background: rgb(0 0 0 / 0.45);
    backdrop-filter: blur(2px);
    animation: fade 0.14s ease-out;
  }
  .sheet {
    width: 100%;
    max-width: 420px;
    max-height: calc(100dvh - 32px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 18px 20px 20px;
    background: var(--surface);
    border-radius: 20px;
    box-shadow: 0 24px 70px rgb(0 0 0 / 0.35);
  }
  .grab {
    display: none;
  }
  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-right: -6px;
  }
  h2 {
    margin: 0;
    font-size: 18px;
    letter-spacing: -0.01em;
  }
  .intro {
    margin: 4px 0 16px;
    font-size: 13.5px;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .field > span,
  .check span {
    font-size: 12.5px;
    font-weight: 550;
    color: var(--muted);
  }
  i {
    font-style: normal;
    font-weight: 400;
    opacity: 0.8;
  }
  .check i {
    display: block;
  }
  .input {
    background: var(--bg);
  }
  .seg {
    display: flex;
    gap: 4px;
    padding: 4px;
    border-radius: 12px;
    background: var(--surface-2);
  }
  .seg button {
    all: unset;
    flex: 1;
    text-align: center;
    padding: 8px 4px;
    border-radius: 9px;
    font-size: 13.5px;
    font-weight: 550;
    color: var(--muted);
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.12s, color 0.12s;
  }
  .seg button.on {
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.18);
  }
  .seg button:focus-visible {
    outline: 2px solid var(--accent);
  }
  .check {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    cursor: pointer;
  }
  .check input {
    margin-top: 2px;
    accent-color: var(--accent);
    width: 18px;
    height: 18px;
  }
  .check span {
    color: var(--text);
    font-size: 14px;
  }
  .check i {
    color: var(--muted);
    font-size: 12.5px;
  }
  .big {
    height: 44px;
    font-size: 15px;
    border-radius: 12px;
  }
  .err {
    margin: 0;
    color: var(--danger);
    font-size: 13.5px;
  }
  .qr {
    display: flex;
    justify-content: center;
    margin: 4px 0 14px;
  }
  .url {
    width: 100%;
    font: 12.5px var(--font-mono);
    text-overflow: ellipsis;
  }
  .acts {
    display: flex;
    gap: 8px;
    margin-top: 10px;
  }
  .acts .btn {
    flex: 1;
  }
  .once {
    margin: 12px 0 0;
    font-size: 12.5px;
    color: var(--muted);
    line-height: 1.45;
  }
  .done {
    width: 100%;
    margin-top: 6px;
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
  @keyframes rise {
    from {
      transform: translateY(40px);
      opacity: 0.6;
    }
  }
  /* Phones: a sheet from the bottom, in thumb reach. */
  @media (max-width: 640px) {
    .backdrop {
      place-items: end stretch;
      padding: 0;
    }
    .sheet {
      max-width: none;
      max-height: calc(100dvh - 24px - env(safe-area-inset-top));
      border-radius: 22px 22px 0 0;
      padding: 8px 18px calc(18px + env(safe-area-inset-bottom));
      animation: rise 0.2s ease-out;
    }
    .grab {
      display: block;
      width: 38px;
      height: 5px;
      margin: 2px auto 10px;
      border-radius: 99px;
      background: var(--line-strong);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .backdrop,
    .sheet {
      animation: none;
    }
  }
</style>
