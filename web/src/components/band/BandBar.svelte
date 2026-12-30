<script lang="ts">
  // The band strip on a setlist (and its songs): "Live · Alex is leading ·
  // Join" when a session is running, and once joined, who's leading, who's
  // here, follow / re-sync, and the join code.
  import { onDestroy } from 'svelte';
  import Icon from '../Icon.svelte';
  import Avatars from './Avatars.svelte';
  import { band, isLeader, join, joinAsGuest, liveOn, liveOnPublic, resync, setFollowing } from '../../lib/band/band.svelte';
  import { prettyCode, type BandView } from '../../lib/band/logic';

  let {
    setlistId = 0,
    userId = 0,
    token = '',
    titles = [],
    compact = false,
    autoJoinGuest = false,
  }: {
    /** Signed-in: the setlist. */
    setlistId?: number;
    userId?: number;
    /** Guests: the public link token. */
    token?: string;
    titles?: string[];
    compact?: boolean;
    /** Arrived from a join link: ask for a name straight away. */
    autoJoinGuest?: boolean;
  } = $props();

  let inThis = $derived(
    !!band.ctx && (band.ctx.kind === 'user' ? band.ctx.setlistId === setlistId && !token : band.ctx.kind === 'guest' && band.ctx.token === token),
  );
  let s = $derived(inThis ? band.session : null);
  let leader = $derived(inThis && isLeader());

  $effect(() => {
    if (inThis && titles.length) band.titles = titles;
  });

  // Not in it: is there one to join? Checked now and every so often.
  let live = $state<BandView | null>(null);
  let poll: ReturnType<typeof setInterval> | undefined;
  async function check() {
    if (band.ctx || document.visibilityState !== 'visible') return;
    try {
      live = token ? await liveOnPublic(token) : setlistId ? await liveOn(setlistId) : null;
    } catch {
      // offline or no access: nothing to show
    }
  }
  $effect(() => {
    if (inThis) {
      live = null;
      return;
    }
    check();
    poll = setInterval(check, 12_000);
    return () => clearInterval(poll);
  });
  onDestroy(() => clearInterval(poll));

  let guestName = $state('');
  let asking = $state(false);
  $effect(() => {
    if (autoJoinGuest && live && !band.ctx) asking = true;
  });

  function joinIt() {
    if (!live) return;
    if (token) {
      if (!asking) {
        asking = true;
        return;
      }
      try {
        localStorage.setItem('sg.band.name', guestName.trim());
      } catch {}
      joinAsGuest(token, guestName);
    } else join(live.id, setlistId, userId);
  }
  try {
    guestName = localStorage.getItem('sg.band.name') ?? '';
  } catch {}

  let leaderMember = $derived(s?.members.find((m) => m.leader));
</script>

{#if s}
  <div class="bar" class:compact class:wait={band.status !== 'live'}>
    <span class="live" title={band.status === 'live' ? 'Connected' : 'Reconnecting…'}><span class="dot"></span>{band.status === 'live' ? 'Live' : 'Reconnecting…'}</span>
    <span class="what">
      {#if leader}
        You're leading
      {:else if band.following}
        Following <b>{s.leader_name}</b>{#if leaderMember && !leaderMember.connected}<span class="muted"> · offline</span>{/if}
      {:else}
        <span class="muted">Browsing on your own ·</span> {s.leader_name} is leading
      {/if}
    </span>
    <Avatars members={s.members} size={compact ? 22 : 26} />
    <span class="spacer"></span>
    {#if !leader}
      {#if band.following}
        <button class="btn ghost" onclick={() => setFollowing(false)} title="Stop following and browse on your own">Pause</button>
      {:else}
        <button class="btn primary" onclick={resync} title="Jump to where {s.leader_name} is">Re-sync</button>
      {/if}
    {/if}
    <button class="btn ghost code" onclick={() => (band.panel = true)} title="Join code, members and controls">
      {#if !compact}<span class="muted">Code</span>{/if}
      <b>{prettyCode(s.code)}</b>
    </button>
  </div>
{:else if live && !band.ctx}
  <div class="bar banner" class:compact>
    <span class="live"><span class="dot"></span>Live</span>
    <span class="what"
      ><b>{live.leader_name}</b> is leading{#if !compact}{' '}a band session · {live.members.filter((m) => m.connected).length} connected{/if}</span
    >
    <Avatars members={live.members} size={compact ? 22 : 26} />
    <span class="spacer"></span>
    {#if token && asking}
      <form
        class="guest"
        onsubmit={(e) => {
          e.preventDefault();
          joinIt();
        }}
      >
        <!-- svelte-ignore a11y_autofocus -->
        <input class="input" bind:value={guestName} placeholder="Your name" maxlength="32" autofocus aria-label="Your name" />
        <button class="btn primary">Join as guest</button>
      </form>
    {:else}
      <button class="btn primary" onclick={joinIt}><Icon name="radio" size={14} /> {token ? 'Join as guest' : 'Join'}</button>
    {/if}
  </div>
{/if}

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    padding: 8px 8px 8px 12px;
    margin: 0 0 16px;
    border-radius: 12px;
    background: var(--surface);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.12);
    font-size: 14px;
    --avatar-gap: var(--surface);
  }
  .bar.banner {
    background: var(--accent-soft);
    --avatar-gap: color-mix(in srgb, var(--accent) 10%, var(--bg));
  }
  .bar.compact {
    padding: 5px 6px 5px 10px;
    gap: 10px;
    font-size: 13px;
    margin-bottom: 12px;
  }
  .live {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font: 700 11px var(--font-ui);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--accent);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 60%, transparent);
    animation: pulse 1.8s ease-out infinite;
  }
  .wait .live {
    color: var(--muted);
  }
  .wait .dot {
    background: var(--muted);
    animation: none;
  }
  @keyframes pulse {
    70% {
      box-shadow: 0 0 0 7px transparent;
    }
    100% {
      box-shadow: 0 0 0 0 transparent;
    }
  }
  .what {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .spacer {
    flex: 1;
  }
  .code b {
    font-family: var(--font-mono);
    letter-spacing: 0.05em;
    color: var(--text);
  }
  .compact .btn {
    height: 28px;
  }
  .guest {
    display: flex;
    gap: 6px;
  }
  .guest .input {
    height: 32px;
    width: 150px;
    border: 0;
  }
  @media (max-width: 560px) {
    .what {
      flex-basis: calc(100% - 80px);
    }
  }
</style>
