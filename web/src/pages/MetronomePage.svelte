<script lang="ts">
  import Metronome from '../components/tools/Metronome.svelte';
  import Icon from '../components/Icon.svelte';
  import { loadPageTempo, metro } from '../lib/metronome/metronome.svelte';
  import { closeTool, tools } from '../lib/tools.svelte';
  // Started here, the metronome keeps going while you browse (the pill stops it).
  if (!metro.running) loadPageTempo();
  if (tools.sheet === 'metronome') closeTool();
</script>

<div class="page tool-page">
  <div class="head">
    <h1>Metronome</h1>
    <a class="btn ghost" href="/tuner"><Icon name="fork" size={15} /> Tuner</a>
  </div>
  <Metronome owner="page" />
  <p class="keys muted"><kbd>Space</kbd> start/stop · <kbd>↑</kbd><kbd>↓</kbd> tempo · <kbd>T</kbd> tap</p>
</div>

<style>
  .tool-page {
    max-width: 560px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 16px;
  }
  .keys {
    margin-top: 28px;
    font-size: 12px;
    text-align: center;
  }
  @media (max-width: 640px) {
    .tool-page {
      padding: 16px 14px 60px;
    }
    .keys {
      display: none;
    }
  }
</style>
