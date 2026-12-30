<script lang="ts">
  // A track's effects, in the order the sound goes through them: amp, EQ,
  // compressor, then the delay and reverb sends. Each can be off and keep
  // its settings; presets set them all.
  import Knob from './Knob.svelte';
  import type { Studio } from '../../../lib/write/studio/studio.svelte';
  import { AMPS, COMP, DELAY, EQ, REVERB, TRACK_PRESETS } from '../../../lib/write/studio/fx';
  import type { Track, TrackFX } from '../../../lib/write/types';

  let { studio, track, readOnly }: { studio: Studio; track: Track; readOnly: boolean } = $props();
  let fx = $derived<TrackFX>(track.fx ?? {});

  function set<K extends keyof TrackFX>(k: K, base: NonNullable<TrackFX[K]>, change: Partial<NonNullable<TrackFX[K]>>, group = '') {
    studio.setTrack(track.id, (t) => (t.fx = { ...t.fx, [k]: { ...base, ...t.fx?.[k], ...change } }), group);
  }
  const db = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 10) / 10} dB`;
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const hz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`);
  const amp = $derived(fx.amp ?? AMPS[1].set);
  const eq = $derived(fx.eq ?? EQ);
  const comp = $derived(fx.comp ?? COMP);
  const delay = $derived(fx.delay ?? DELAY);
  const rev = $derived(fx.reverb ?? REVERB);
</script>

{#snippet head(label: string, k: keyof TrackFX, on: boolean, turn: () => void)}
  <button class="sw" class:on role="switch" aria-checked={on} aria-label="{label} on {k}" disabled={readOnly} onclick={turn}><i></i></button>
  <b>{label}</b>
{/snippet}

<div class="fx">
  <div class="presets">
    <span class="muted">Presets</span>
    {#each TRACK_PRESETS as p (p.id)}
      <button class="btn" disabled={readOnly} onclick={() => studio.setTrack(track.id, (t) => (t.fx = structuredClone(p.fx)))}>{p.label}</button>
    {/each}
  </div>
  <div class="units">
    <section class="amp" class:off={!fx.amp?.on}>
      <header>{@render head('Amp', 'amp', !!fx.amp?.on, () => set('amp', AMPS[1].set, { on: !fx.amp?.on }))}</header>
      <div class="models" role="radiogroup" aria-label="Amp model">
        {#each AMPS as a (a.id)}
          <button role="radio" aria-checked={amp.model === a.id} class:on={!!fx.amp?.on && amp.model === a.id} title={a.note} disabled={readOnly} onclick={() => studio.setTrack(track.id, (t) => (t.fx = { ...t.fx, amp: { ...a.set } }))}>{a.label}</button>
        {/each}
      </div>
      <Knob label="Drive" value={amp.drive} min={0} max={1} disabled={readOnly} show={pct} onset={(drive) => set('amp', amp, { drive }, 'amp-d')} />
      <Knob label="Bass" value={amp.bass} min={0} max={1} reset={0.5} disabled={readOnly} show={pct} onset={(bass) => set('amp', amp, { bass }, 'amp-b')} />
      <Knob label="Mid" value={amp.mid} min={0} max={1} reset={0.5} disabled={readOnly} show={pct} onset={(mid) => set('amp', amp, { mid }, 'amp-m')} />
      <Knob label="Treble" value={amp.treble} min={0} max={1} reset={0.5} disabled={readOnly} show={pct} onset={(treble) => set('amp', amp, { treble }, 'amp-t')} />
      <Knob label="Level" value={amp.level} min={0} max={1} disabled={readOnly} show={pct} onset={(level) => set('amp', amp, { level }, 'amp-l')} />
      <label class="check"><input type="checkbox" checked={amp.cab} disabled={readOnly} onchange={() => set('amp', amp, { cab: !amp.cab })} /> Speaker cabinet</label>
    </section>
    <section class:off={!fx.eq?.on}>
      <header>{@render head('EQ', 'eq', !!fx.eq?.on, () => set('eq', EQ, { on: !fx.eq?.on }))}</header>
      <Knob label="Low" value={eq.low} min={-18} max={18} step={0.5} reset={0} disabled={readOnly} show={db} onset={(low) => set('eq', eq, { low }, 'eq-l')} />
      <Knob label="Mid" value={eq.mid} min={-18} max={18} step={0.5} reset={0} disabled={readOnly} show={db} onset={(mid) => set('eq', eq, { mid }, 'eq-m')} />
      <Knob label="Mid at" value={Math.log2(eq.freq / 100)} min={0} max={6.32} step={0.02} disabled={readOnly} show={() => hz(eq.freq)} onset={(v) => set('eq', eq, { freq: Math.min(8000, Math.round(100 * 2 ** v)) }, 'eq-f')} />
      <Knob label="High" value={eq.high} min={-18} max={18} step={0.5} reset={0} disabled={readOnly} show={db} onset={(high) => set('eq', eq, { high }, 'eq-h')} />
      <Knob label="Low cut" value={eq.cut} min={0} max={500} step={5} reset={0} disabled={readOnly} show={(v) => (v ? hz(v) : 'Off')} onset={(cut) => set('eq', eq, { cut }, 'eq-c')} />
    </section>
    <section class:off={!fx.comp?.on}>
      <header>{@render head('Compressor', 'comp', !!fx.comp?.on, () => set('comp', COMP, { on: !fx.comp?.on }))}</header>
      <Knob label="Threshold" value={comp.thresh} min={-60} max={0} step={1} reset={COMP.thresh} disabled={readOnly} show={db} onset={(thresh) => set('comp', comp, { thresh }, 'c-t')} />
      <Knob label="Ratio" value={comp.ratio} min={1} max={20} step={0.5} reset={COMP.ratio} disabled={readOnly} show={(v) => `${v}:1`} onset={(ratio) => set('comp', comp, { ratio }, 'c-r')} />
      <Knob label="Make-up" value={comp.makeup} min={0} max={24} step={0.5} reset={0} disabled={readOnly} show={db} onset={(makeup) => set('comp', comp, { makeup }, 'c-m')} />
    </section>
    <section class:off={!fx.delay?.on}>
      <header>{@render head('Delay', 'delay', !!fx.delay?.on, () => set('delay', DELAY, { on: !fx.delay?.on }))}</header>
      <div class="models" role="radiogroup" aria-label="Delay time">
        {#each [['16', '1/16'], ['8', '1/8'], ['8d', '1/8 dotted'], ['4', '1/4']] as const as [n, l] (n)}
          <button role="radio" aria-checked={delay.note === n} class:on={!!fx.delay?.on && delay.note === n} disabled={readOnly} onclick={() => set('delay', delay, { note: n, on: true })}>{l}</button>
        {/each}
      </div>
      <Knob label="Repeats" value={delay.fb} min={0} max={0.9} disabled={readOnly} show={pct} onset={(fb) => set('delay', delay, { fb }, 'd-f')} />
      <Knob label="Amount" value={delay.mix} min={0} max={1} disabled={readOnly} show={pct} onset={(mix) => set('delay', delay, { mix }, 'd-m')} />
    </section>
    <section class:off={!fx.reverb?.on}>
      <header>{@render head('Reverb', 'reverb', !!fx.reverb?.on, () => set('reverb', REVERB, { on: !fx.reverb?.on }))}</header>
      <div class="models" role="radiogroup" aria-label="Reverb">
        {#each [['room', 'Room'], ['hall', 'Hall']] as const as [k, l] (k)}
          <button role="radio" aria-checked={rev.kind === k} class:on={!!fx.reverb?.on && rev.kind === k} disabled={readOnly} onclick={() => set('reverb', rev, { kind: k, on: true })}>{l}</button>
        {/each}
      </div>
      <Knob label="Amount" value={rev.mix} min={0} max={1} disabled={readOnly} show={pct} onset={(mix) => set('reverb', rev, { mix }, 'r-m')} />
    </section>
  </div>
</div>

<style>
  .fx {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .presets {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    font-size: 12px;
  }
  .presets .btn {
    height: 26px;
    font-size: 12px;
    padding: 0 10px;
  }
  .units {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
    gap: 10px;
  }
  section {
    background: color-mix(in srgb, var(--surface-2) 60%, transparent);
    border-radius: 12px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .off :global(.knob),
  .off .check {
    opacity: 0.45;
  }
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
  }
  .sw {
    border: 0;
    width: 30px;
    height: 18px;
    border-radius: 9px;
    background: var(--line-strong);
    position: relative;
    cursor: pointer;
    padding: 0;
  }
  .sw i {
    position: absolute;
    left: 2px;
    top: 2px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: #fff;
    transition: translate 0.12s;
  }
  .sw.on {
    background: var(--accent);
  }
  .sw.on i {
    translate: 12px 0;
  }
  .models {
    display: flex;
    gap: 2px;
    background: var(--surface-2);
    border-radius: 9px;
    padding: 2px;
  }
  .models button {
    flex: 1;
    border: 0;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    padding: 4px 4px;
    border-radius: 7px;
    cursor: pointer;
    white-space: nowrap;
  }
  .models button.on {
    background: var(--surface);
    color: var(--accent);
  }
  .check {
    font-size: 12px;
    display: flex;
    gap: 6px;
    align-items: center;
    color: var(--muted);
  }
  .check input {
    accent-color: var(--accent);
  }
</style>
