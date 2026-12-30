<script lang="ts">
  // Record a riff: one button, a level meter, a count-in and click if
  // wanted. The recording goes up as soon as it stops (onsave).
  import Icon from '../Icon.svelte';
  import { cancelRecording, canRecord, capture, fmtClock, startRecording, stopRecording, type Recording } from '../../lib/write/capture.svelte';

  let {
    id,
    bpm = 90,
    beatsPerBar = 4,
    label = 'Record',
    compact = false,
    disabled = false,
    onsave,
  }: {
    /** Which recorder this is (several on a page; one records at a time). */
    id: string;
    bpm?: number;
    beatsPerBar?: number;
    label?: string;
    compact?: boolean;
    disabled?: boolean;
    onsave: (r: Recording) => Promise<void>;
  } = $props();

  let countIn = $state(false);
  let click = $state(false);
  let saving = $state(false);
  let error = $state('');
  let mine = $derived(capture.key === id && capture.state !== 'idle');

  async function start() {
    error = '';
    const r = await startRecording({ key: id, countIn: countIn ? beatsPerBar : 0, click, bpm, beatsPerBar });
    if (!r) {
      if (capture.state === 'error' && capture.key === id) error = capture.error;
      return;
    }
    saving = true;
    try {
      await onsave(r);
    } catch (e) {
      error = (e as Error).message;
    } finally {
      saving = false;
    }
  }
</script>

<div class="rec" class:compact class:live={mine}>
  {#if mine && (capture.state === 'recording' || capture.state === 'counting' || capture.state === 'asking')}
    <button class="btn stop" onclick={stopRecording} title="Stop and keep it"><Icon name="stop" size={15} /> Stop</button>
    <span class="meter" aria-hidden="true"><i style="width:{capture.level * 100}%"></i><b style="left:{capture.peak * 100}%"></b></span>
    <span class="time">
      {#if capture.state === 'counting'}Count {capture.count}…{:else if capture.state === 'asking'}Allow the mic…{:else}<span class="dot"></span>{fmtClock(capture.elapsed)}{/if}
    </span>
    <button class="btn ghost icon" title="Throw it away" onclick={cancelRecording}><Icon name="x" size={15} /></button>
  {:else}
    <button class="btn recbtn" disabled={disabled || saving || !canRecord()} title={canRecord() ? 'Record from the microphone' : "This browser can't record"} onclick={start}>
      <Icon name="record" size={14} filled />
      {saving ? 'Saving…' : label}
    </button>
    {#if !compact}
      <label title="Count a bar in first"><input type="checkbox" bind:checked={countIn} /> Count-in</label>
      <label title="Click while recording (headphones!)"><input type="checkbox" bind:checked={click} /> Click</label>
    {/if}
  {/if}
  {#if error}<span class="err">{error}</span>{/if}
</div>

<style>
  .rec {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 13px;
    color: var(--muted);
  }
  .rec label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
  }
  .recbtn :global(svg) {
    color: var(--danger);
  }
  .stop {
    background: color-mix(in srgb, var(--danger) 18%, var(--surface-2));
    color: var(--danger);
  }
  .meter {
    position: relative;
    flex: 1;
    min-width: 80px;
    max-width: 220px;
    height: 8px;
    border-radius: 4px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .meter i {
    position: absolute;
    inset: 0 auto 0 0;
    background: linear-gradient(90deg, var(--good) 0 70%, #e0b84f 70% 88%, var(--danger) 88%);
    background-size: 220px 100%;
    transition: width 0.05s linear;
  }
  .meter b {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    background: var(--text);
    opacity: 0.6;
  }
  .time {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-variant-numeric: tabular-nums;
    color: var(--text);
    min-width: 70px;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--danger);
    animation: blink 1s infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0.3;
    }
  }
  .err {
    color: var(--danger);
    flex-basis: 100%;
  }
</style>
