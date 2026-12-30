<script lang="ts">
  import { api } from '../lib/api';
  import { auth } from '../lib/auth.svelte';
  import Modal from './Modal.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';

  let { onclose }: { onclose: () => void } = $props();

  const hasPassword = auth.user?.has_password ?? true;
  let current = $state('');
  let next = $state('');
  let confirm = $state('');
  let error = $state('');
  let done = $state(false);
  let busy = $state(false);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    error = '';
    if (next !== confirm) {
      error = "New passwords don't match.";
      return;
    }
    busy = true;
    try {
      await api.changePassword(current, next);
      if (auth.user) auth.user.has_password = true;
      done = true;
    } catch (err) {
      error = (err as Error).message;
    }
    busy = false;
  }
</script>

<Modal title={hasPassword ? 'Change password' : 'Set a password'} {onclose}>
  {#if done}
    <p class="ok">Password updated. Other devices have been signed out.</p>
    <div class="row"><button class="btn primary" onclick={onclose}>Done</button></div>
  {:else}
    <form onsubmit={submit}>
      {#if !hasPassword}
        <p class="muted note">You sign in with single sign-on. A password lets you sign in without it too.</p>
      {:else}
        <label><span>Current password</span><input class="input" type="password" bind:value={current} autocomplete="current-password" required /></label>
      {/if}
      <label><span>New password</span><input class="input" type="password" bind:value={next} autocomplete="new-password" minlength="8" required /></label>
      <label><span>Confirm new password</span><input class="input" type="password" bind:value={confirm} autocomplete="new-password" required /></label>
      {#if error}<p class="err">{error}</p>{/if}
      <div class="row">
        <button type="button" class="btn ghost" onclick={onclose}>Cancel</button>
        <button class="btn primary" disabled={busy || !canReachServer()} title={canReachServer() ? '' : 'Needs a connection'}
          >{busy ? 'Saving…' : 'Save'}</button
        >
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
  .note {
    font-size: 13.5px;
    margin: 0;
  }
  .ok {
    margin: 0 0 14px;
  }
</style>
