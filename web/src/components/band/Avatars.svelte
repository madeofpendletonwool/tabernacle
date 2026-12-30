<script lang="ts">
  import { hue, initials, type BandMember } from '../../lib/band/logic';

  // Overlapping initials; dimmed when offline, an accent ring for the leader,
  // a small dot when someone isn't following.
  let { members, max = 5, size = 26 }: { members: BandMember[]; max?: number; size?: number } = $props();
  let shown = $derived(members.slice(0, max));
  let extra = $derived(members.length - shown.length);
</script>

<span class="avatars" style:--sz="{size}px" aria-label="{members.length} in the band">
  {#each shown as m (m.id)}
    <span
      class="av"
      class:off={!m.connected}
      class:leader={m.leader}
      class:free={!m.following && !m.leader}
      style:--h={hue(m.id)}
      title="{m.name}{m.leader ? ' · leading' : ''}{m.connected ? '' : ' · offline'}{!m.following && !m.leader ? ' · browsing' : ''}"
      >{initials(m.name)}</span
    >
  {/each}
  {#if extra > 0}<span class="av more">+{extra}</span>{/if}
</span>

<style>
  .avatars {
    display: inline-flex;
    align-items: center;
    flex: none;
  }
  .av {
    position: relative;
    display: grid;
    place-items: center;
    width: var(--sz);
    height: var(--sz);
    margin-left: calc(var(--sz) * -0.12);
    border-radius: 50%;
    background: hsl(var(--h) 45% 42%);
    color: #fff;
    font: 650 calc(var(--sz) * 0.4) / 1 var(--font-ui);
    letter-spacing: 0.01em;
    box-shadow: 0 0 0 2px var(--avatar-gap, var(--bg));
    transition: opacity 0.2s;
  }
  .av:first-child {
    margin-left: 0;
  }
  .av.leader {
    box-shadow:
      0 0 0 2px var(--avatar-gap, var(--bg)),
      0 0 0 4px var(--accent);
    z-index: 1;
  }
  .av.off {
    opacity: 0.38;
  }
  .av.free::after {
    content: '';
    position: absolute;
    right: -1px;
    bottom: -1px;
    width: calc(var(--sz) * 0.3);
    height: calc(var(--sz) * 0.3);
    border-radius: 50%;
    background: var(--muted);
    box-shadow: 0 0 0 2px var(--avatar-gap, var(--bg));
  }
  .av.more {
    background: var(--surface-2);
    color: var(--muted);
  }
</style>
