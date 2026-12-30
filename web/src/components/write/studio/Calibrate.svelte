<script lang="ts">
  // Measuring the round trip: play clicks, hear them come back, say how sure it is.
  import { onMount } from 'svelte';
  import Icon from '../../Icon.svelte';
  import Modal from '../../Modal.svelte';
  import Meter from './Meter.svelte';
  import { input } from '../../../lib/write/studio/input.svelte';
  import { HIGH_LATENCY_MS, type LatencyResult } from '../../../lib/write/studio/calibrate';

  let { onclose }: { onclose: () => void } = $props();
  let result = $state<LatencyResult | null>(null);
  let tried = $state(false);
  onMount(() => void input.start());

  async function run() {
    tried = false;
    result = await input.calibrate();
    tried = true;
  }
  let lat = $derived(input.latency);
</script>

<Modal title="Line up your recordings" {onclose} width={480}>
  <div class="cal">
    <p>Sound takes a moment to get out of the speakers and back in through the microphone. The app plays eight short chirps, listens for them, and moves every take back by exactly that much.</p>
    <ul>
      <li><b>Laptop on its own:</b> turn the volume up to about half, and be quiet for six seconds.</li>
      <li><b>Headphones:</b> hold one side right against the microphone.</li>
      <li><b>Audio interface:</b> the same, or run a cable from an output to the input you record on.</li>
    </ul>
    <div class="pair"><Icon name="mic" size={14} /> {input.label || 'The system’s input'} <span class="muted">heard from</span> <Icon name="volume" size={14} /> {input.output || 'the system’s output'}</div>
    {#if input.open}<Meter level={() => input.level} label="Input level" />{/if}

    <div class="res" aria-live="polite">
      {#if input.calibrating}
        <b>Listening…</b><span class="muted">Eight chirps, about six seconds.</span>
      {:else if tried && result && result.confidence !== 'poor'}
        <b class="big">{result.ms.toFixed(1)} ms</b>
        <span class="muted">Heard {result.found} of {result.of}, within {result.spread.toFixed(2)} ms of each other: {result.confidence === 'good' ? 'a good reading' : 'usable, but try somewhere quieter or louder speakers for a better one'}. Saved for these two devices.</span>
      {:else if tried}
        <b>{result ? 'Couldn’t tell for sure' : 'Didn’t hear the chirps'}</b>
        <span class="muted">{input.error || 'Turn the volume up, bring the microphone closer to the speaker, and check the right input is picked. Nothing was changed.'}</span>
      {:else}
        <b class="big">{lat.ms.toFixed(1)} ms</b>
        <span class="muted">{lat.source === 'measured' ? `Measured ${new Date(input.book.pairs[input.key]?.at ?? 0).toLocaleDateString()} for these two devices.` : 'The browser’s guess: usually 5–40 ms off.'}</span>
      {/if}
    </div>
    {#if lat.ms > HIGH_LATENCY_MS}<p class="warn">That’s a lot: Bluetooth, most likely. The takes will still line up, but you’ll be playing to a song you hear late. Plug in headphones for recording.</p>{/if}

    <label class="nudge">
      <span>By hand</span>
      <input type="range" min="-60" max="60" step="0.5" value={lat.nudge} oninput={(e) => input.setNudge(Number(e.currentTarget.value))} ondblclick={() => input.setNudge(0)} />
      <span class="v">{lat.nudge > 0 ? '+' : ''}{lat.nudge} ms</span>
    </label>
    <p class="muted small">Takes sound late? Move it right. Early? Left. It applies to what you record from now on; a take already on the timeline can be nudged itself.</p>

    <div class="acts">
      {#if lat.source === 'measured'}<button class="btn ghost" onclick={() => ((tried = false), input.forgetPair())}>Forget it</button>{/if}
      <span class="grow"></span>
      <button class="btn" onclick={onclose}>Done</button>
      <button class="btn primary" disabled={input.calibrating} onclick={run}>{tried || lat.source === 'measured' ? 'Measure again' : 'Measure'}</button>
    </div>
  </div>
</Modal>

<style>
  .cal {
    display: flex;
    flex-direction: column;
    gap: 12px;
    font-size: 13.5px;
  }
  p,
  ul {
    margin: 0;
  }
  ul {
    padding-left: 18px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .pair {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    font-size: 13px;
  }
  .res {
    background: var(--surface-2);
    border-radius: 14px;
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-height: 76px;
    justify-content: center;
  }
  .big {
    font-size: 26px;
    font-variant-numeric: tabular-nums;
    color: var(--accent);
  }
  .warn {
    background: var(--accent-soft);
    border-radius: 10px;
    padding: 8px 12px;
  }
  .nudge {
    display: grid;
    grid-template-columns: 62px 1fr 64px;
    align-items: center;
    gap: 8px;
  }
  .nudge input {
    accent-color: var(--accent);
  }
  .v {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .small {
    font-size: 12px;
  }
  .acts {
    display: flex;
    gap: 8px;
  }
  .grow {
    flex: 1;
  }
</style>
