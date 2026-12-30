<script lang="ts">
  // /bands/join/<token>: where a band's invite link lands (signed in).
  import { untrack } from 'svelte';
  import { api, type InvitePreview } from '../lib/api';
  import { router } from '../lib/router.svelte';
  import { cacheGroup } from '../lib/offline/data.svelte';
  import GroupAvatar from '../components/bands/GroupAvatar.svelte';

  let { token }: { token: string } = $props();
  let p = $state<InvitePreview | null>(null);
  let error = $state('');
  let busy = $state(false);

  untrack(() =>
    api.inviteInfo(token).then(
      (x) => (p = x),
      (e) => (error = (e as Error).message === 'not found' ? 'This invite link has been revoked or never existed.' : (e as Error).message),
    ),
  );

  async function join() {
    busy = true;
    try {
      const { id } = await api.joinGroup(token);
      await cacheGroup(null, id);
      router.go(`/bands/${id}`, true);
    } catch (e) {
      error = (e as Error).message;
    }
    busy = false;
  }
</script>

<div class="page">
  <div class="card">
    {#if error}
      <p class="muted">{error}</p>
      <a class="btn" href="/bands">Your bands</a>
    {:else if !p}
      <p class="muted">Loading…</p>
    {:else}
      <GroupAvatar group={p.group} size={72} />
      <p class="muted small">You've been invited to join</p>
      <h1>{p.group.name}</h1>
      {#if p.description}<p class="desc">{p.description}</p>{/if}
      <p class="muted small">{p.member_count} {p.member_count === 1 ? 'member' : 'members'}</p>
      {#if p.member}
        <p>You're already in this band.</p>
        <a class="btn primary" href="/bands/{p.group.id}">Open the band</a>
      {:else}
        <p class="muted small note">Members see the songs and setlists shared with the band. Your own library stays private unless you choose to share it.</p>
        <button class="btn primary big" onclick={join} disabled={busy}>Join {p.group.name}</button>
      {/if}
    {/if}
  </div>
</div>

<style>
  .card {
    max-width: 420px;
    margin: 40px auto;
    padding: 32px 24px;
    border-radius: 18px;
    background: var(--surface);
    border: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 4px;
  }
  h1 {
    margin: 0;
  }
  .small {
    font-size: 13px;
    margin: 8px 0 0;
  }
  .desc {
    margin: 6px 0 0;
  }
  .note {
    margin: 14px 0 16px;
  }
  .big {
    height: 40px;
    padding: 0 20px;
    font-size: 15px;
  }
</style>
