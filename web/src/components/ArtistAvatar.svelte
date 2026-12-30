<script lang="ts">
  // A round artist picture, or their initials when there isn't one (or it
  // can't load, e.g. offline before it was ever cached).
  import { initials } from '../lib/artists';

  let { name, src = '', size = 96 }: { name: string; src?: string; size?: number } = $props();
  let failed = $state(false);
  // A different picture gets another chance.
  $effect(() => {
    void src;
    failed = false;
  });
  // A stable soft tint per name, so the initials circles aren't all alike.
  let hue = $derived([...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 17));
</script>

<span class="av" style:width="{size}px" style:height="{size}px" style:--hue={hue} style:font-size="{Math.round(size * 0.36)}px">
  {#if src && !failed}
    <img {src} alt="" referrerpolicy="no-referrer" loading="lazy" decoding="async" onerror={() => (failed = true)} />
  {:else}
    <span aria-hidden="true">{initials(name) || '♪'}</span>
  {/if}
</span>

<style>
  .av {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 50%;
    overflow: hidden;
    background: linear-gradient(140deg, hsl(var(--hue) 32% 30%), hsl(calc(var(--hue) + 40) 30% 20%));
    color: hsl(var(--hue) 60% 86%);
    font-weight: 650;
    letter-spacing: -0.02em;
    box-shadow: 0 6px 20px rgb(0 0 0 / 0.18);
  }
  :global(:root[data-theme='light']) .av {
    background: linear-gradient(140deg, hsl(var(--hue) 45% 86%), hsl(calc(var(--hue) + 40) 40% 78%));
    color: hsl(var(--hue) 40% 28%);
    box-shadow: 0 6px 18px rgb(0 0 0 / 0.08);
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
</style>
