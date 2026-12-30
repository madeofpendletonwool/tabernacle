<script lang="ts">
  import Tuner from '../components/tools/Tuner.svelte';
  import Icon from '../components/Icon.svelte';
  import { closeTool, tools } from '../lib/tools.svelte';
  // The page has the tuner; a sheet from a song that was open goes away.
  if (tools.sheet === 'tuner') closeTool();
</script>

<div class="page tool-page">
  <div class="head">
    <h1>Tuner</h1>
    <a class="btn ghost" href="/metronome"><Icon name="metronome" size={15} /> Metronome</a>
  </div>
  <Tuner />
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
  @media (max-width: 640px) {
    .tool-page {
      padding: 16px 14px 60px;
    }
  }
</style>
