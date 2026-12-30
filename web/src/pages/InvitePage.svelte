<script lang="ts">
  // /invite/<token>: an account invite link. Signed out: who invited you
  // (and to which band), then make an account or continue with SSO; open
  // sign-up doesn't need to be on. Signed in: join the invite's band, or
  // "you already have an account". Dead links get a clear page.
  import { untrack } from 'svelte';
  import { api, ApiError } from '../lib/api';
  import { auth } from '../lib/auth.svelte';
  import { router } from '../lib/router.svelte';
  import { cacheGroup } from '../lib/offline/data.svelte';
  import type { InviteLanding } from '../lib/admin';
  import GroupAvatar from '../components/bands/GroupAvatar.svelte';
  import AuthScreen from './AuthScreen.svelte';

  let { token }: { token: string } = $props();

  let landing = $state<InviteLanding | null>(null);
  let dead = $state<{ code: string; message: string } | null>(null);
  let signingIn = $state(false);

  let username = $state('');
  let displayName = $state('');
  let password = $state('');
  let confirm = $state('');
  let busy = $state(false);
  let error = $state(new URLSearchParams(location.search).get('auth_error') ?? '');

  untrack(() =>
    api.inviteLanding(token).then(
      (l) => (landing = l),
      (e) => {
        const err = e as ApiError;
        dead = { code: err.code || (err.status === 429 ? 'limited' : 'error'), message: err.message };
      },
    ),
  );

  const DEAD_TITLE: Record<string, string> = {
    not_found: "This invite link doesn't work",
    expired: 'This invite has expired',
    used_up: 'This invite has been used',
    revoked: 'This invite was turned off',
    limited: 'Too many tries',
  };

  let ssoHref = $derived(`/api/auth/oidc/login?invite=${encodeURIComponent(token)}&next=/`);

  async function signup(e: SubmitEvent) {
    e.preventDefault();
    error = '';
    if (password !== confirm) {
      error = "Passwords don't match.";
      return;
    }
    busy = true;
    try {
      const r = await api.inviteSignup(token, { username: username.trim(), password, display_name: displayName.trim() || undefined });
      auth.setup_needed = false;
      auth.verified = true;
      auth.user = r.user;
      router.go(r.band_id ? `/bands/${r.band_id}` : '/', true);
    } catch (err) {
      const e2 = err as ApiError;
      if (e2.status === 410 || e2.code === 'not_found') dead = { code: e2.code, message: e2.message };
      else error = e2.message;
    }
    busy = false;
  }

  async function join() {
    busy = true;
    error = '';
    try {
      const { band_id } = await api.inviteJoin(token);
      await cacheGroup(null, band_id).catch(() => {});
      router.go(`/bands/${band_id}`, true);
    } catch (err) {
      const e2 = err as ApiError;
      if (e2.status === 410) dead = { code: e2.code, message: e2.message };
      else error = e2.message;
    }
    busy = false;
  }
</script>

{#if signingIn && !auth.user}
  <AuthScreen />
{:else}
  <div class="wrap" class:in={!!auth.user}>
    <div class="card">
      {#if dead}
        <div class="icon bad" aria-hidden="true">!</div>
        <h1>{DEAD_TITLE[dead.code] ?? "This invite can't be used"}</h1>
        <p class="sub">{dead.message}</p>
        {#if auth.user}
          <a class="btn primary wide" href="/">Go to your library</a>
        {:else}
          <a class="btn wide" href="/" rel="external">Sign in</a>
        {/if}
      {:else if !landing}
        <p class="muted center">Loading…</p>
      {:else}
        <div class="logo"><img src="/logo-192.png" alt="Tabernacle" width="84" height="84" /></div>
        {#if landing.signed_in || auth.user}
          {#if landing.band && !landing.member}
            <p class="kicker">{landing.invited_by} invited you to join</p>
            <div class="bandrow"><GroupAvatar group={landing.band} size={44} /><h1>{landing.band.name}</h1></div>
            <p class="sub">You're signed in as <b>{auth.user?.display_name || auth.user?.username}</b>. Members see the songs and setlists shared with the band; your own library stays yours.</p>
            {#if error}<div class="error" role="alert">{error}</div>{/if}
            <button class="btn primary wide" onclick={join} disabled={busy}>{busy ? 'Joining…' : `Join ${landing.band.name}`}</button>
          {:else if landing.band}
            <h1>You're already in {landing.band.name}</h1>
            <p class="sub">This invite was for a new account. You have one, and you're in the band.</p>
            <a class="btn primary wide" href="/bands/{landing.band.id}">Open {landing.band.name}</a>
          {:else}
            <h1>You already have an account</h1>
            <p class="sub">This link is for making a new account on this server. You're signed in as <b>{auth.user?.display_name || auth.user?.username}</b>; pass the link on to whoever it was meant for.</p>
            <a class="btn primary wide" href="/">Go to your library</a>
          {/if}
        {:else}
          <p class="kicker">{landing.invited_by || 'Someone'} invited you to Tabernacle</p>
          <h1>Create your account</h1>
          {#if landing.band}
            <div class="bandchip"><GroupAvatar group={landing.band} size={28} /><span>You'll join <b>{landing.band.name}</b></span></div>
          {/if}
          <p class="sub">Your own library of chords and tabs, with setlists and band mode.{landing.make_admin ? ' You will be an admin of this server.' : ''}</p>

          {#if error}<div class="error" role="alert">{error}</div>{/if}

          {#if landing.oidc.enabled}
            <a class="btn primary wide" href={ssoHref} rel="external">Continue with {landing.oidc.name}</a>
            <div class="or"><span>or make a password</span></div>
          {/if}

          <form onsubmit={signup}>
            <label>
              <span>Username</span>
              <input class="input" bind:value={username} autocomplete="username" autocapitalize="none" spellcheck="false" required minlength="2" maxlength="32" />
            </label>
            <label>
              <span>Display name <i>optional</i></span>
              <input class="input" bind:value={displayName} autocomplete="name" maxlength="64" />
            </label>
            <label>
              <span>Password</span>
              <input class="input" type="password" bind:value={password} autocomplete="new-password" required minlength="8" />
            </label>
            <label>
              <span>Confirm password</span>
              <input class="input" type="password" bind:value={confirm} autocomplete="new-password" required />
            </label>
            <button class="btn wide" class:primary={!landing.oidc.enabled} disabled={busy}>{busy ? 'One moment…' : 'Create account'}</button>
          </form>
          <p class="switch">Already have an account? <button onclick={() => (signingIn = true)}>Sign in</button></p>
        {/if}
      {/if}
    </div>
  </div>
{/if}

<style>
  .wrap {
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px 16px;
  }
  .wrap.in {
    min-height: 0;
    padding-top: 40px;
  }
  .card {
    width: 100%;
    max-width: 400px;
    padding: 30px 26px 24px;
    background: var(--surface);
    border-radius: 20px;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.06), 0 20px 60px rgb(0 0 0 / 0.16);
  }
  .logo {
    display: flex;
    justify-content: center;
    margin-bottom: 12px;
  }
  .logo img {
    border-radius: 50%;
    filter: drop-shadow(0 8px 20px rgb(0 0 0 / 0.25));
  }
  .kicker {
    text-align: center;
    margin: 0 0 2px;
    font-size: 13.5px;
    font-weight: 550;
    color: var(--accent);
  }
  h1 {
    text-align: center;
    font-size: 22px;
    margin: 0 0 6px;
  }
  .bandrow {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    margin: 6px 0 4px;
  }
  .bandrow h1 {
    margin: 0;
  }
  .bandchip {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 10px auto 4px;
    padding: 6px 14px 6px 6px;
    width: fit-content;
    border-radius: 99px;
    background: var(--surface-2);
    font-size: 14px;
  }
  .sub {
    text-align: center;
    color: var(--muted);
    font-size: 14px;
    margin: 8px 0 18px;
  }
  .sub b {
    color: var(--text);
  }
  .center {
    text-align: center;
  }
  .icon {
    display: grid;
    place-items: center;
    width: 52px;
    height: 52px;
    margin: 0 auto 14px;
    border-radius: 50%;
    font-size: 26px;
    font-weight: 800;
  }
  .icon.bad {
    background: color-mix(in srgb, var(--danger) 14%, transparent);
    color: var(--danger);
  }
  .error {
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    color: var(--danger);
    border-radius: 10px;
    padding: 9px 12px;
    font-size: 13.5px;
    margin: 0 0 14px;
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
  .input {
    background: var(--bg);
  }
  .wide {
    width: 100%;
    height: 44px;
    margin-top: 4px;
    border-radius: 12px;
    font-size: 15px;
  }
  .or {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 16px 0 12px;
    color: var(--muted);
    font-size: 12px;
  }
  .or::before,
  .or::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--line);
  }
  .switch {
    text-align: center;
    font-size: 13.5px;
    color: var(--muted);
    margin: 18px 0 0;
  }
  .switch button {
    all: unset;
    cursor: pointer;
    color: var(--accent);
    font-weight: 500;
  }
  @media (max-width: 640px) {
    .card {
      padding: 24px 18px 20px;
    }
  }
</style>
