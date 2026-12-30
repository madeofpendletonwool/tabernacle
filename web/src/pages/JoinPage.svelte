<script lang="ts">
  // /join/<code>: where a band session's QR code and join link land.
  // Signed in with access: join as a member. Otherwise, if the leader allows
  // guests: join read-only through the setlist's public link. Else: sign in.
  import { untrack } from 'svelte';
  import { auth } from '../lib/auth.svelte';
  import { BandError, join, resolveCode } from '../lib/band/band.svelte';
  import { parseCode, prettyCode } from '../lib/band/logic';
  import { router } from '../lib/router.svelte';
  import AuthScreen from './AuthScreen.svelte';

  let { code }: { code: string } = $props();
  const c = untrack(() => parseCode(code));

  let error = $state('');
  let needsLogin = $state(false);

  async function go() {
    error = '';
    needsLogin = false;
    if (!c) {
      error = "That isn't a valid join code.";
      return;
    }
    try {
      const r = await resolveCode(c);
      if (r.as === 'member' && auth.user) {
        join(r.session_id, r.setlist_id, auth.user.id);
        router.go(`/setlists/${r.setlist_id}`, true);
      } else if (r.as === 'guest') {
        router.go(`/s/${r.token}?band=join`, true);
      }
    } catch (e) {
      const status = (e as BandError).status;
      if (status === 401) needsLogin = true;
      else error = (e as Error).message;
    }
  }

  // Runs again once someone signs in here.
  $effect(() => {
    void auth.user?.id;
    untrack(go);
  });
</script>

{#if needsLogin && !auth.user}
  <AuthScreen />
{:else}
  <div class="page">
    <div class="box">
      <h1>Join band session{c ? ` ${prettyCode(c)}` : ''}</h1>
      {#if error}
        <p class="err">{error}</p>
        <p><a class="btn" href="/">Go to your home screen</a></p>
      {:else}
        <p class="muted">Joining…</p>
      {/if}
    </div>
  </div>
{/if}

<style>
  .box {
    max-width: 460px;
    margin: 40px auto;
    text-align: center;
  }
  .err {
    color: var(--danger);
  }
</style>
