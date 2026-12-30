<script lang="ts">
  // The backing jam's transport and mixer: play/stop, loop the section,
  // count-in, click, and a strip per part (pattern, volume, mute, solo).
  // Mixer changes are part of the draft (saved with it) and apply live.
  import type { Snippet } from 'svelte';
  import Icon from '../Icon.svelte';
  import { jam } from '../../lib/write/jam/engine.svelte';
  import { defaultJam, defaultPattern, partSettings, PART_LABELS, patternsFor } from '../../lib/write/jam/plan';
  import { parseTimeSig } from '../../lib/strum';
  import type { DraftDoc } from '../../lib/write/editor.svelte';
  import { PARTS, type JamPart, type JamSettings, type PartName } from '../../lib/write/types';

  let {
    doc,
    playing,
    loop,
    loopLabel,
    exporting = false,
    onplay,
    onstop,
    onloop,
    onexport,
    mixer,
    record,
    open = $bindable(false),
  }: {
    doc: DraftDoc;
    playing: boolean;
    loop: boolean;
    loopLabel: string;
    exporting?: boolean;
    onplay: () => void;
    onstop: () => void;
    onloop: () => void;
    onexport?: () => void;
    /** The studio's mixer (parts, recorded tracks, master) in place of the parts' own. */
    mixer?: Snippet;
    /** The recording bar. */
    record?: Snippet;
    /** The mixer's showing. */
    open?: boolean;
  } = $props();

  let settings = $derived<JamSettings>(doc.fields.structure.jam ?? defaultJam());
  let ts = $derived(parseTimeSig(doc.fields.time_signature));

  const ICONS: Record<PartName, string> = { guitar: 'guitar', bass: 'bass', drums: 'drums', perc: 'sparkle', keys: 'keys', riff: 'music' };
  // The riff part only shows when there's a riff to play.
  let hasRiff = $derived(doc.fields.structure.sections.some((s) => (s.riffs ?? []).some((r) => r.notes.length > 0)));
  let parts = $derived(PARTS.filter((p) => p !== 'riff' || hasRiff));

  function setJam(change: (j: JamSettings) => void, group = '') {
    doc.edit((f) => {
      const j = (f.structure.jam ??= defaultJam());
      change(j);
    }, group);
  }
  function setPart(p: PartName, change: (s: JamPart) => void, group = '') {
    setJam((j) => {
      j.parts ??= {};
      const cur = { ...partSettings(j, p) };
      change(cur);
      j.parts[p] = cur;
    }, group);
  }

  let beatLabel = $derived(jam.bar < 0 ? (jam.playing ? `Count ${Math.abs(jam.bar)}` : '') : jam.playing ? `Bar ${jam.bar + 1} · ${jam.cell + 1}` : '');
</script>

<div class="jam" class:open>
  {#if open}
    {#if mixer}{@render mixer()}{/if}
    <div class="mixer" role="group" aria-label={mixer ? 'Jam options' : 'Mixer'}>
      {#each mixer ? [] : parts as p (p)}
        {@const s = partSettings(settings, p)}
        {@const pattern = s.pattern || defaultPattern(p, ts, doc.fields.feel)}
        <div class="strip" class:off={s.mute || pattern === 'off'}>
          <span class="part"><Icon name={ICONS[p]} size={15} /> {PART_LABELS[p]}</span>
          <select
            aria-label="{PART_LABELS[p]} pattern"
            value={s.pattern ?? ''}
            disabled={doc.readOnly}
            onchange={(e) => setPart(p, (x) => (x.pattern = (e.currentTarget as HTMLSelectElement).value || undefined))}
          >
            <option value="">Auto ({patternsFor(p).find((x) => x.id === defaultPattern(p, ts, doc.fields.feel))?.label})</option>
            {#each patternsFor(p).filter((o) => o.id !== 'inst') as o (o.id)}
              <option value={o.id}>{o.label}</option>
            {/each}
          </select>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={s.vol}
            aria-label="{PART_LABELS[p]} volume"
            disabled={doc.readOnly}
            oninput={(e) => setPart(p, (x) => (x.vol = Number((e.currentTarget as HTMLInputElement).value)), `vol-${p}`)}
          />
          <button class="btn ms" class:on={s.mute} title="Mute" aria-pressed={!!s.mute} disabled={doc.readOnly} onclick={() => setPart(p, (x) => (x.mute = !x.mute || undefined))}>M</button>
          <button class="btn ms" class:on={s.solo} title="Solo" aria-pressed={!!s.solo} disabled={doc.readOnly} onclick={() => setPart(p, (x) => (x.solo = !x.solo || undefined))}>S</button>
        </div>
      {/each}
      <div class="opts">
        <label>
          Count-in
          <select value={settings.count_in} disabled={doc.readOnly} onchange={(e) => setJam((j) => (j.count_in = Number((e.currentTarget as HTMLSelectElement).value)))}>
            <option value={0}>None</option>
            <option value={1}>1 bar</option>
            <option value={2}>2 bars</option>
          </select>
        </label>
        <label><input type="checkbox" checked={settings.fills} disabled={doc.readOnly} onchange={() => setJam((j) => (j.fills = !j.fills))} /> Drum fills at section ends</label>
        {#if onexport}
          <button class="btn" disabled={exporting} onclick={onexport}><Icon name="download" size={15} /> {exporting ? 'Rendering…' : 'Export WAV'}</button>
        {/if}
      </div>
    </div>
  {/if}
  {@render record?.()}
  <div class="bar">
    <button class="btn primary play" title={playing ? 'Stop (Space)' : 'Play the jam (Space)'} onclick={playing ? onstop : onplay}>
      <Icon name={playing ? 'stop' : 'play'} />
      {playing ? 'Stop' : 'Jam'}
    </button>
    <button class="btn" class:on={loop} title="Loop {loopLabel} (L)" aria-pressed={loop} onclick={onloop}><Icon name="repeat" size={15} /> <span class="lbl">{loopLabel}</span></button>
    <button
      class="btn"
      class:on={settings.click}
      title="Click"
      aria-pressed={settings.click}
      disabled={doc.readOnly}
      onclick={() => setJam((j) => (j.click = !j.click))}><Icon name="metronome" size={15} /></button
    >
    <span class="where" aria-live="off">{beatLabel}</span>
    <button class="btn" class:on={open} aria-expanded={open} onclick={() => (open = !open)}><Icon name="sliders" size={15} /> Mixer</button>
  </div>
</div>

<style>
  .jam {
    background: var(--surface);
    border-radius: 14px;
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.18);
    padding: 8px;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .play {
    min-width: 84px;
  }
  .where {
    flex: 1;
    font-size: 12.5px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
  }
  .lbl {
    max-width: 110px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mixer {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 4px 4px 10px;
  }
  .strip {
    display: grid;
    grid-template-columns: 120px minmax(0, 1fr) minmax(60px, 140px) auto auto;
    align-items: center;
    gap: 8px;
    padding: 3px 6px;
    border-radius: 9px;
  }
  .strip:hover {
    background: var(--surface-2);
  }
  .strip.off .part {
    opacity: 0.5;
  }
  .part {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13.5px;
    font-weight: 500;
  }
  select {
    border: 0;
    background: var(--surface-2);
    border-radius: 8px;
    height: 30px;
    padding: 0 6px;
    font-size: 13px;
    min-width: 0;
  }
  input[type='range'] {
    accent-color: var(--accent);
    min-width: 0;
  }
  .ms {
    width: 30px;
    padding: 0;
    font-size: 12px;
    font-weight: 700;
  }
  .opts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 14px;
    padding: 6px 6px 0;
    font-size: 13px;
    color: var(--muted);
  }
  .opts label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .opts .btn {
    margin-left: auto;
  }
  @media (max-width: 640px) {
    .strip {
      grid-template-columns: 1fr auto auto;
      row-gap: 2px;
    }
    .strip select {
      grid-column: 1 / -1;
      grid-row: 2;
    }
    .strip input[type='range'] {
      grid-column: 1 / -1;
      grid-row: 3;
    }
    .part {
      grid-column: 1;
    }
    .lbl {
      display: none;
    }
  }
</style>
