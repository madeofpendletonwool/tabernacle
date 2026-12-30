<script lang="ts">
  import { api } from '../lib/api';
  import { auth, ssoHref } from '../lib/auth.svelte';
  import { peekPendingImport, stashPendingImport } from '../lib/bookmarklet';

  let mode = $state<'setup' | 'login' | 'signup'>(auth.setup_needed ? 'setup' : 'login');
  let username = $state('');
  let displayName = $state('');
  let password = $state('');
  let confirm = $state('');
  let busy = $state(false);
  let error = $state(new URLSearchParams(location.search).get('auth_error') ?? '');

  // Arrived from the bookmarklet while signed out: keep the tab for after sign-in.
  const pending = location.pathname === '/import' ? (stashPendingImport(location.hash) ?? peekPendingImport()) : null;

  $effect(() => {
    if (auth.setup_needed) mode = 'setup';
  });

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    error = '';
    if (mode !== 'login' && password !== confirm) {
      error = "Passwords don't match.";
      return;
    }
    busy = true;
    try {
      const creds = { username: username.trim(), password, display_name: displayName.trim() || undefined };
      const user =
        mode === 'setup' ? await api.setup(creds) : mode === 'signup' ? await api.signup(creds) : await api.login(creds);
      // Drop ?auth_error from the URL, keep the page they were on.
      const url = new URL(location.href);
      url.searchParams.delete('auth_error');
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
      auth.setup_needed = false;
      auth.verified = true;
      auth.user = user;
    } catch (err) {
      error = (err as Error).message;
    }
    busy = false;
  }

  const titles = { setup: 'Welcome to Tabernacle', login: 'Sign in', signup: 'Create an account' };
</script>

<div class="wrap">
  <div class="card">
    <div class="logo"><img src="/logo-192.png" alt="Tabernacle" width="112" height="112" /></div>
    <h1>{titles[mode]}</h1>
    {#if mode === 'setup'}
      <p class="sub">Create the admin account. Songs and setlists already in this library will belong to it.</p>
    {:else if pending}
      <p class="sub">Sign in to finish importing <b>{pending.title || 'your tab'}</b>.</p>
    {:else if mode === 'signup'}
      <p class="sub">Your own library of songs and setlists.</p>
    {/if}

    {#if error}<div class="error" role="alert">{error}</div>{/if}

    {#if mode === 'login' && auth.oidc.enabled}
      <a class="btn primary wide sso" href={ssoHref()} rel="external">Continue with {auth.oidc.name}</a>
      <div class="or"><span>or</span></div>
    {/if}

    <form onsubmit={submit}>
      <label>
        <span>Username</span>
        <!-- svelte-ignore a11y_autofocus -->
        <input class="input" bind:value={username} autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus />
      </label>
      {#if mode !== 'login'}
        <label>
          <span>Display name <i>optional</i></span>
          <input class="input" bind:value={displayName} autocomplete="name" />
        </label>
      {/if}
      <label>
        <span>Password</span>
        <input class="input" type="password" bind:value={password} autocomplete={mode === 'login' ? 'current-password' : 'new-password'} required minlength={mode === 'login' ? undefined : 8} />
      </label>
      {#if mode !== 'login'}
        <label>
          <span>Confirm password</span>
          <input class="input" type="password" bind:value={confirm} autocomplete="new-password" required />
        </label>
      {/if}
      <button class="btn wide" class:primary={!(mode === 'login' && auth.oidc.enabled)} disabled={busy}>
        {busy ? 'One moment…' : mode === 'setup' ? 'Create admin account' : mode === 'signup' ? 'Create account' : 'Sign in'}
      </button>
    </form>

    {#if auth.signup && mode === 'login'}
      <p class="switch">New here? <button onclick={() => ((mode = 'signup'), (error = ''))}>Create an account</button></p>
    {:else if mode === 'signup'}
      <p class="switch">Have an account? <button onclick={() => ((mode = 'login'), (error = ''))}>Sign in</button></p>
    {/if}
  </div>
  <p class="credit">Tempo data from <a href="https://getsongbpm.com" target="_blank" rel="noopener">GetSongBPM</a></p>
</div>

<style>
  .wrap {
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 24px 16px;
  }
  .credit {
    margin: 18px 0 0;
    font-size: 12px;
    color: var(--muted);
    opacity: 0.8;
  }
  .credit a {
    color: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .card {
    width: 100%;
    max-width: 380px;
    padding: 32px 28px 26px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 16px;
    box-shadow: 0 20px 60px rgb(0 0 0 / 0.18);
  }
  .logo {
    display: flex;
    justify-content: center;
    margin-bottom: 14px;
  }
  .logo img {
    border-radius: 50%;
    filter: drop-shadow(0 8px 20px rgb(0 0 0 / 0.25));
  }
  h1 {
    text-align: center;
    font-size: 21px;
    margin: 0 0 6px;
  }
  .sub {
    text-align: center;
    color: var(--muted);
    font-size: 14px;
    margin: 0 0 18px;
  }
  .error {
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    color: var(--danger);
    border-radius: 8px;
    padding: 9px 12px;
    font-size: 13.5px;
    margin: 12px 0 14px;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-top: 16px;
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
    height: 40px;
    margin-top: 4px;
  }
  .sso {
    margin-top: 18px;
  }
  .or {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 18px 0 0;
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
</style>
