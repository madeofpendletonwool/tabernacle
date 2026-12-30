<script lang="ts">
  // "Live now: <setlist> — Join": a band-mode session one of my bands was
  // invited to. Polls while the tab is visible and the server is reachable.
  import { auth } from '../../lib/auth.svelte';
  import { band, join, liveInvites } from '../../lib/band/band.svelte';
  import { visibleInvites, type LiveInvite } from '../../lib/band/logic';
  import { canReachServer } from '../../lib/offline/data.svelte';
  import { router } from '../../lib/router.svelte';
  import Icon from '../Icon.svelte';
  import GroupAvatar from './GroupAvatar.svelte';

  const POLL_MS = 30_000;
  const DISMISSED = 'sg.band.dismissed';

  let live = $state<LiveInvite[]>([]);
  let dismissed = $state(new Set<string>(read()));

  function read(): string[] {
    try {
      return JSON.parse(sessionStorage.getItem(DISMISSED) || '[]');
    } catch {
      return [];
    }
  }

  async function poll() {
    if (!auth.user || !canReachServer() || document.visibilityState !== 'visible') return;
    try {
      live = await liveInvites();
    } catch {
      // Offline or signed out: try again next time.
    }
  }

  $effect(() => {
    if (!auth.user) return;
    poll();
    const t = setInterval(poll, POLL_MS);
    const vis = () => document.visibilityState === 'visible' && poll();
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', vis);
    };
  });
  // Joining or leaving a session changes what's worth showing.
  $effect(() => {
    void band.ctx;
    poll();
  });

  let inSid = $derived(band.ctx?.kind === 'user' ? band.ctx.sid : null);
  let shown = $derived(visibleInvites(live, dismissed, inSid));

  function go(l: LiveInvite) {
    join(l.session_id, l.setlist_id, auth.user!.id);
    live = live.filter((x) => x.session_id !== l.session_id);
    router.go(`/setlists/${l.setlist_id}`);
  }
  function dismiss(l: LiveInvite) {
    dismissed = new Set([...dismissed, l.session_id]);
    try {
      sessionStorage.setItem(DISMISSED, JSON.stringify([...dismissed]));
    } catch {}
  }
</script>

{#each shown.slice(0, 2) as l (l.session_id)}
  <div class="live" role="status">
    <span class="pulse" aria-hidden="true"></span>
    <GroupAvatar group={l.group} size={28} />
    <span class="txt">
      <b>Live now: {l.setlist_name}</b>
      <span class="muted">{l.leader_name} invited {l.group.name}{l.connected > 1 ? ` · ${l.connected} playing` : ''}</span>
    </span>
    <button class="btn primary" onclick={() => go(l)}><Icon name="radio" size={14} /> Join</button>
    <button class="x" onclick={() => dismiss(l)} aria-label="Dismiss">×</button>
  </div>
{/each}

<style>
  .live {
    max-width: 940px;
    margin: 12px auto 0;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 8px 8px 12px;
    border-radius: 14px;
    background: var(--accent-soft);
    font-size: 14px;
  }
  @media (max-width: 980px) {
    .live {
      margin: 10px 12px 0;
    }
  }
  .pulse {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    animation: pulse 1.6s ease-out infinite;
  }
  @keyframes pulse {
    0% {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 60%, transparent);
    }
    100% {
      box-shadow: 0 0 0 8px transparent;
    }
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.3;
  }
  .txt b,
  .txt span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .txt span {
    font-size: 12.5px;
  }
  .x {
    all: unset;
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    border-radius: 6px;
    color: var(--muted);
    font-size: 18px;
    cursor: pointer;
  }
  .x:hover {
    background: var(--surface-2);
  }
</style>
