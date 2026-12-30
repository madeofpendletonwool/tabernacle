<script lang="ts">
  // Recording: the button, the track it goes on, the input's level, how it
  // starts (count-in, run-up), and whether the takes are safely uploaded.
  import Icon from '../../Icon.svelte';
  import Meter from './Meter.svelte';
  import Calibrate from './Calibrate.svelte';
  import { chrome } from '../../../lib/chrome.svelte';
  import { fmtClock } from '../../../lib/write/capture.svelte';
  import { jam } from '../../../lib/write/jam/engine.svelte';
  import { input, type Channels } from '../../../lib/write/studio/input.svelte';
  import { MAX_TRACKS, TRACK_KINDS, trackName } from '../../../lib/write/studio/place';
  import type { Studio } from '../../../lib/write/studio/studio.svelte';
  import type { TrackKind } from '../../../lib/write/types';

  let { studio, online }: { studio: Studio; online: boolean } = $props();
  let open = $state(false);
  let calibrating = $state(false);
  let p = $derived(studio.prefs);
  let rec = $derived(studio.rec);
  let sending = $derived(studio.waiting.reduce((n, t) => n + (t.sent ?? 0), 0));
  let total = $derived(studio.waiting.reduce((n, t) => n + (t.enc?.size ?? t.bytes), 0));
  let stuck = $derived(studio.waiting.find((t) => t.stuck));
  let mode = $derived(p.mode !== 'free' && !jam.loop ? 'free' : p.mode);

  function toggle() {
    if (rec) studio.stop();
    else void studio.record(jam.playing ? Math.max(0, jam.bar) : jam.cursor);
  }
  function choose(v: string) {
    if (v.startsWith('+')) studio.addTrack(v.slice(1) as TrackKind);
    else studio.arm(v);
    void input.start();
  }
  function openOptions() {
    open = !open;
    if (open) void input.refresh();
  }
</script>

<div class="rec" class:on={!!rec} class:phone={chrome.phone}>
  <button class="go" class:on={!!rec} aria-label={rec ? 'Stop recording' : 'Record'} title={rec ? 'Stop (R or Space)' : 'Record (R)'} disabled={rec?.phase === 'saving' || rec?.phase === 'ready'} onclick={toggle}><i></i></button>
  {#if rec}
    <b class="state" aria-live="polite">
      {rec.phase === 'ready' ? 'Getting ready…' : rec.phase === 'wait' ? (jam.bar < 0 ? `Count in: ${-jam.bar}` : 'Coming up…') : rec.phase === 'saving' ? 'Saving…' : `${fmtClock(Math.max(0, rec.frames / input.rate - rec.at))}${rec.pass ? ` · take ${rec.pass + 1}` : ''}`}
    </b>
  {:else if studio.part}
    <b class="mine">{studio.part.tries.length ? 'Another go' : 'Record'}</b>
  {:else}
    <select aria-label="Record on" value={studio.armed ?? ''} onchange={(e) => choose(e.currentTarget.value)}>
      {#if !studio.armed}<option value="" disabled>Record on…</option>{/if}
      {#each studio.tracks as t, i (t.id)}<option value={t.id}>{trackName(t, i)}</option>{/each}
      {#if studio.tracks.length < MAX_TRACKS}
        <optgroup label="New track">
          {#each TRACK_KINDS as k (k.id)}<option value="+{k.id}">{k.label}</option>{/each}
        </optgroup>
      {/if}
    </select>
  {/if}
  <div class="lvl">
    {#if input.open}
      <Meter level={() => input.level} label="Input level" />
    {:else}
      <button class="btn ghost sm" onclick={() => input.start()}><Icon name="mic" size={14} /> {chrome.phone ? 'Level' : 'Check the level'}</button>
    {/if}
  </div>
  {#if !chrome.phone && !rec}
    <div class="seg" role="radiogroup" aria-label="Record">
      {#each [['free', 'From the cursor', 'Records from the playhead until you stop'], ['punch', 'Punch in', 'Plays up to the loop region, records just that, and stops'], ['loop', 'Loop takes', 'Goes round the loop region: a new take each time']] as const as [id, label, note] (id)}
        <button role="radio" aria-checked={mode === id} class:on={mode === id} disabled={id !== 'free' && !jam.loop} title={id !== 'free' && !jam.loop ? 'Drag on the ruler to set the loop region first' : note} onclick={() => studio.setPrefs({ mode: id })}>{label}</button>
      {/each}
    </div>
  {/if}
  <span class="grow"></span>
  {#if stuck}
    <button class="sync bad" title="{stuck.error}. It's safe on this device." onclick={studio.retry}><Icon name="alert" size={13} /> {chrome.phone ? 'Not uploaded' : stuck.error} · try again</button>
  {:else if studio.waiting.length}
    <span class="sync" title="Recordings stay on this device until they're on the server">
      <Icon name={online ? 'upload' : 'cloud-off'} size={13} />
      {online ? `${studio.waiting.length === 1 ? 'Take' : `${studio.waiting.length} takes`} going up${total ? ` · ${Math.round((sending / total) * 100)}%` : ''}` : 'On this device until you’re online'}
    </span>
  {/if}
  <div class="wrap">
    <button class="btn ghost" class:on={open} aria-expanded={open} title="Input, count-in, latency" onclick={openOptions}><Icon name="sliders" size={14} />{chrome.phone ? '' : ' Input'}</button>
    {#if open}
      <div class="pop" role="dialog" aria-label="Recording settings">
        <label>
          <span>Input</span>
          <select value={input.device} disabled={!!rec} onchange={(e) => input.pick(e.currentTarget.value)}>
            <option value="">The system’s input</option>
            {#each input.devices.filter((d) => d.id !== 'default') as d (d.id)}<option value={d.id}>{d.label}</option>{/each}
          </select>
        </label>
        {#if input.channels > 1}
          <label>
            <span>Channel</span>
            <select value={input.ch} disabled={!!rec} onchange={(e) => input.setChannels(Number(e.currentTarget.value) as Channels)}>
              <option value={0}>1 (left), mono</option>
              <option value={1}>2 (right), mono</option>
              <option value={2}>1 + 2, stereo</option>
            </select>
          </label>
        {/if}
        <label>
          <span>Count in</span>
          <select value={p.countIn} onchange={(e) => studio.setPrefs({ countIn: Number(e.currentTarget.value) as 0 | 1 | 2 })}>
            <option value={0}>None</option><option value={1}>1 bar</option><option value={2}>2 bars</option>
          </select>
        </label>
        <label>
          <span>Run-up</span>
          <select value={p.preRoll} title="Plays the song up to where recording starts, in place of the count-in" onchange={(e) => studio.setPrefs({ preRoll: Number(e.currentTarget.value) as 0 | 1 | 2 })}>
            <option value={0}>None</option><option value={1}>1 bar</option><option value={2}>2 bars</option>
          </select>
        </label>
        <label class="check"><input type="checkbox" checked={p.click} onchange={() => studio.setPrefs({ click: !p.click })} /> Metronome while recording</label>
        <label class="check"><input type="checkbox" checked={input.monitor} disabled={!studio.armed} onchange={() => studio.setMonitor(!input.monitor)} /> Hear yourself through the app</label>
        {#if input.monitor}<p class="warn">Headphones only: through speakers this howls. You hear the track’s effects, a moment late; if your interface has direct monitoring, use that.</p>{/if}
        <div class="lat">
          <div>
            <b>{input.open ? `${Math.round(input.latency.ms)} ms` : 'Latency'}</b>
            <span class="muted">{!input.open ? 'known once the input is on' : input.latency.source === 'measured' ? 'round trip, measured' : 'round trip, the browser’s guess'}{input.latency.nudge ? ` (${input.latency.nudge > 0 ? '+' : ''}${input.latency.nudge} by hand)` : ''}</span>
          </div>
          <button class="btn" disabled={!!rec} onclick={() => ((calibrating = true), (open = false))}>Measure</button>
        </div>
        {#if input.open && input.latency.source !== 'measured'}<p class="muted note">Not measured for this input yet: takes may sit a little early or late. Measuring takes six seconds.</p>{/if}
      </div>
    {/if}
  </div>
</div>
{#if input.open && input.slow}
  <p class="warn bar"><Icon name="alert" size={13} /> Bluetooth headphones or a slow input: you’ll hear the song too late to play along. Use a cable for recording.</p>
{/if}
{#if studio.error || input.error}
  <p class="warn bar">{studio.error || input.error} <button class="btn ghost icon sm" aria-label="Dismiss" onclick={() => ((studio.error = ''), (input.error = ''))}><Icon name="x" size={13} /></button></p>
{/if}
{#each studio.interrupted as t (t.uid)}
  <p class="warn bar">
    <Icon name="clock" size={13} /> A recording was cut short ({fmtClock(t.frames / t.rate)}, {new Date(t.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}). It’s still here.
    <button class="btn" onclick={() => studio.recover(t)}>Put it on the timeline</button>
    <button class="btn ghost" onclick={() => confirm('Delete that recording for good?') && studio.discard(t)}>Delete</button>
  </p>
{/each}
{#if calibrating}<Calibrate onclose={() => (calibrating = false)} />{/if}

<style>
  .rec {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 2px 4px 8px;
  }
  .go {
    flex: none;
    width: 40px;
    height: 40px;
    border: 0;
    border-radius: 50%;
    background: color-mix(in srgb, var(--danger) 16%, var(--surface-2));
    display: grid;
    place-items: center;
    cursor: pointer;
  }
  .go i {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--danger);
    transition: border-radius 0.15s;
  }
  .go.on {
    background: var(--danger);
  }
  .go.on i {
    background: #fff;
    border-radius: 4px;
  }
  .go:disabled {
    opacity: 0.6;
  }
  .mine {
    font-size: 14px;
  }
  .state {
    font-size: 14px;
    font-variant-numeric: tabular-nums;
    min-width: 96px;
    color: var(--danger);
  }
  select {
    border: 0;
    background: var(--surface-2);
    border-radius: 9px;
    height: 32px;
    padding: 0 8px;
    font-size: 13px;
    max-width: 170px;
  }
  .lvl {
    flex: 0 1 150px;
    min-width: 70px;
  }
  .seg {
    display: inline-flex;
    background: var(--surface-2);
    border-radius: 10px;
    padding: 2px;
  }
  .seg button {
    border: 0;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    padding: 5px 10px;
    border-radius: 8px;
    cursor: pointer;
    white-space: nowrap;
  }
  .seg button.on {
    background: var(--surface);
    color: var(--text);
  }
  .seg button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .grow {
    flex: 1;
  }
  .sync {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    border: 0;
    background: transparent;
    padding: 0;
    text-align: left;
  }
  .sync.bad {
    color: var(--danger);
    cursor: pointer;
  }
  .wrap {
    position: relative;
  }
  .btn.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .pop {
    position: absolute;
    z-index: 30;
    right: 0;
    bottom: calc(100% + 8px);
    width: 310px;
    max-width: calc(100vw - 40px);
    background: var(--surface);
    border-radius: 16px;
    box-shadow: 0 12px 40px rgb(0 0 0 / 0.28);
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 9px;
    font-size: 13px;
  }
  .pop label:not(.check) {
    display: grid;
    grid-template-columns: 74px 1fr;
    align-items: center;
  }
  .pop select {
    max-width: none;
    width: 100%;
    min-width: 0;
  }
  .pop label > span {
    color: var(--muted);
  }
  .check {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .check input {
    accent-color: var(--accent);
  }
  .lat {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: var(--surface-2);
    border-radius: 11px;
    padding: 8px 8px 8px 12px;
  }
  .lat div {
    display: flex;
    flex-direction: column;
    font-size: 12px;
  }
  .lat b {
    font-size: 15px;
  }
  .lat .btn {
    background: var(--surface);
  }
  .note {
    margin: 0;
    font-size: 12px;
  }
  .warn {
    margin: 0;
    background: var(--accent-soft);
    border-radius: 10px;
    padding: 7px 10px;
    font-size: 12.5px;
  }
  .warn.bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    margin: 0 4px 8px;
  }
  .phone .lvl {
    flex: 1 1 70px;
  }
  .phone .grow {
    display: none;
  }
  .phone select {
    max-width: 128px;
  }
  .phone .pop select {
    max-width: none;
  }
  .phone .sync {
    font-size: 11px;
  }
</style>
