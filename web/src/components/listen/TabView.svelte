<script lang="ts">
  // A small tab, drawn by alphaTab from alphaTex (loaded on first use, its
  // own chunk). Display only: Listen and the riff lane play notes themselves.
  import { onDestroy } from 'svelte';
  import { applyTheme, loadAlphaTab, scoreSettings, type AlphaTab, type ScoreApi } from '../../lib/score/engine';

  let { tex, zoom = 0.85 }: { tex: string; zoom?: number } = $props();

  let el = $state<HTMLDivElement | null>(null);
  let api: ScoreApi | null = null;
  let lib: AlphaTab | null = null;
  let failed = $state('');
  let ready = $state(false);

  async function mount(node: HTMLDivElement) {
    try {
      lib = await loadAlphaTab();
      if (!el) return;
      const s = scoreSettings(lib, { stave: 'tab', zoom, flow: 'page' }, node, 0);
      s.player.playerMode = lib.PlayerMode.Disabled;
      s.player.enableCursor = false;
      s.player.enableUserInteraction = false;
      s.display.padding = [4, 4, 4, 4] as never;
      api = new lib.AlphaTabApi(node, s);
      api.renderFinished.on(() => (ready = true));
      api.tex(tex);
    } catch (e) {
      failed = (e as Error).message || 'The tab view did not load.';
    }
  }

  $effect(() => {
    if (el && !api && !lib) void mount(el);
  });

  // New notes: draw them again.
  $effect(() => {
    const t = tex;
    if (api) {
      try {
        api.tex(t);
      } catch (e) {
        failed = (e as Error).message;
      }
    }
  });

  // Theme switches: recolour.
  $effect(() => {
    const obs = new MutationObserver(() => {
      if (!api || !lib) return;
      applyTheme(lib, api.settings);
      api.updateSettings();
      api.render();
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  });

  onDestroy(() => {
    api?.destroy();
    api = null;
  });
</script>

<div class="tab" class:ready>
  <div bind:this={el} class="at"></div>
  {#if failed}<p class="muted small">{failed}</p>{:else if !ready}<p class="muted small wait">Drawing the tab…</p>{/if}
</div>

<style>
  .tab {
    position: relative;
    min-height: 80px;
    background: var(--surface-2);
    border-radius: 10px;
    overflow: hidden;
  }
  .at {
    width: 100%;
  }
  .wait {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    margin: 0;
  }
</style>
