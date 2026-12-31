<script lang="ts">
  // One mixer for everything: the jam's parts, the recorded tracks and the
  // master. A strip each (fader, pan, mute, solo, meter); a track's effects
  // open underneath. On a phone the strips lie down.
  import Icon from '../../Icon.svelte';
  import FxPanel from './FxPanel.svelte';
  import Meter from './Meter.svelte';
  import { chrome } from '../../../lib/chrome.svelte';
  import type { Studio } from '../../../lib/write/studio/studio.svelte';
  import { faderGain, gainDb, MIX } from '../../../lib/write/studio/fx';
  import { kindOf, MAX_TRACKS, TRACK_KINDS, trackColor, trackName } from '../../../lib/write/studio/place';
  import { defaultJam, defaultPattern, partSettings, PART_LABELS, patternsFor } from '../../../lib/write/jam/plan';
  import { parseTimeSig } from '../../../lib/strum';
  import { PARTS, type JamPart, type MixSettings, type PartName } from '../../../lib/write/types';

  let { studio, readOnly, onrough, onmixdown }: { studio: Studio; readOnly: boolean; /** Make a rough mix. */ onrough?: () => void; /** Mix it down to a file. */ onmixdown?: () => void } = $props();
  let doc = $derived(studio.doc);
  let settings = $derived(doc.fields.structure.jam ?? defaultJam());
  let ts = $derived(parseTimeSig(doc.fields.time_signature));
  let mix = $derived<MixSettings>(doc.fields.structure.mix ?? MIX);
  let open = $state<string | null>(null);
  let shown = $derived(studio.tracks.find((t) => t.id === open));
  let hasRiff = $derived(doc.fields.structure.sections.some((s) => (s.riffs ?? []).some((r) => r.notes.length)));
  let parts = $derived(PARTS.filter((p) => p !== 'riff' || hasRiff));
  const ICONS: Record<PartName, string> = { guitar: 'guitar', bass: 'bass', drums: 'drums', perc: 'sparkle', keys: 'keys', riff: 'music' };
  let adding = $state(false);

  function setPart(p: PartName, change: (s: JamPart) => void, group = '') {
    doc.edit((f) => {
      const j = (f.structure.jam ??= defaultJam());
      j.parts ??= {};
      const cur = { ...partSettings(j, p) };
      change(cur);
      j.parts[p] = cur;
    }, group);
  }
  const setMix = (p: Partial<MixSettings>, group = '') => studio.edit((st) => (st.mix = { ...MIX, ...st.mix, ...p }), group);
  const dbLabel = (v: number) => (v <= 0 ? '−∞' : `${gainDb(faderGain(v)) >= 0.05 ? '+' : ''}${gainDb(faderGain(v)).toFixed(1).replace('-', '−')}`);
  const panLabel = (v: number) => (Math.abs(v) < 0.02 ? 'C' : `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}`);
</script>

{#snippet fader(label: string, v: number, max: number, level: () => number, onset: (v: number) => void, off: boolean)}
  <div class="fader">
    <Meter vertical={!chrome.phone} {level} label="{label} level" />
    <input class="vol" type="range" min="0" {max} step="0.01" value={v} aria-label="{label} volume" aria-valuetext="{dbLabel(v)} dB" disabled={off} oninput={(e) => onset(Number(e.currentTarget.value))} ondblclick={() => onset(1)} />
  </div>
  <span class="db">{dbLabel(v)}</span>
{/snippet}

<div class="mixer" class:phone={chrome.phone} role="group" aria-label="Mixer">
  {#if onrough && !readOnly && studio.tracks.some((t) => t.regions.length)}
    <div class="rough">
      <button class="btn" onclick={onrough}><Icon name="wand" size={14} /> Rough mix</button>
      <span class="muted">{doc.fields.structure.rough ? 'Made. Change anything you like, or make it again after recording more.' : 'Sets starting levels, places and light effects from what you recorded.'}</span>
      {#if onmixdown}<button class="btn down" onclick={onmixdown}><Icon name="disc" size={14} /> Mix it down</button>{/if}
    </div>
  {/if}
  <div class="strips">
    {#each studio.tracks as t, i (t.id)}
      {@const name = trackName(t, i)}
      {@const on = t.fx ? Object.values(t.fx).filter((x) => x?.on).length : 0}
      <div class="strip" class:off={t.mute} class:sel={open === t.id} style="--k:{trackColor(t)}">
        <span class="part" title={name}><Icon name={kindOf(t.kind).icon} size={13} /> <span>{name}</span></span>
        <button class="fxb" class:on={on > 0} aria-expanded={open === t.id} onclick={() => (open = open === t.id ? null : t.id)}>{on ? `Effects · ${on}` : 'Effects'}</button>
        <label class="pan" title="Pan (double-click: centre)">
          <input type="range" min="-1" max="1" step="0.02" value={t.pan} aria-label="{name} pan" aria-valuetext={panLabel(t.pan)} disabled={readOnly} oninput={(e) => studio.setTrack(t.id, (x) => (x.pan = Number(e.currentTarget.value)), 'pan')} ondblclick={() => studio.setTrack(t.id, (x) => (x.pan = 0))} />
          <span>{panLabel(t.pan)}</span>
        </label>
        {@render fader(name, t.vol, 1.5, () => studio.meter({ track: t.id }), (v) => studio.setTrack(t.id, (x) => (x.vol = v), 'vol'), readOnly)}
        <div class="ms">
          <button class:on={t.mute} aria-pressed={!!t.mute} aria-label="Mute {name}" onclick={() => studio.setTrack(t.id, (x) => (x.mute = !x.mute || undefined))}>M</button>
          <button class:on={t.solo} aria-pressed={!!t.solo} aria-label="Solo {name}" onclick={() => studio.setTrack(t.id, (x) => (x.solo = !x.solo || undefined))}>S</button>
        </div>
      </div>
    {/each}
    {#if !readOnly && studio.tracks.length < MAX_TRACKS}
      <div class="add">
        <button class="btn" aria-expanded={adding} onclick={() => (adding = !adding)}><Icon name="plus" size={14} /> Track</button>
        {#if adding}
          <div class="kinds">
            {#each TRACK_KINDS as k (k.id)}
              <button
                onclick={() => {
                  adding = false;
                  open = studio.addTrack(k.id) ?? open;
                }}><span class="dot" style="background:{k.color}"></span>{k.label}</button
              >
            {/each}
          </div>
        {/if}
      </div>
    {/if}
    <div class="sep"></div>
    {#each parts as p (p)}
      {@const s = partSettings(settings, p)}
      {@const auto = defaultPattern(p, ts, doc.fields.feel)}
      <div class="strip jam" class:off={s.mute || (s.pattern || auto) === 'off'}>
        <span class="part" title="Jam: {PART_LABELS[p]}"><Icon name={ICONS[p]} size={13} /> <span>{PART_LABELS[p]}</span></span>
        <select aria-label="{PART_LABELS[p]} pattern" value={s.pattern ?? ''} disabled={readOnly} onchange={(e) => setPart(p, (x) => (x.pattern = e.currentTarget.value || undefined))}>
          <option value="">Auto ({patternsFor(p).find((x) => x.id === auto)?.label})</option>
          {#each patternsFor(p).filter((o) => o.id !== 'inst') as o (o.id)}<option value={o.id}>{o.label}</option>{/each}
        </select>
        {@render fader(PART_LABELS[p], s.vol ?? 1, 1, () => studio.meter({ part: p }), (v) => setPart(p, (x) => (x.vol = v), `vol-${p}`), readOnly)}
        <div class="ms">
          <button class:on={s.mute} aria-pressed={!!s.mute} aria-label="Mute {PART_LABELS[p]}" disabled={readOnly} onclick={() => setPart(p, (x) => (x.mute = !x.mute || undefined))}>M</button>
          <button class:on={s.solo} aria-pressed={!!s.solo} aria-label="Solo {PART_LABELS[p]}" disabled={readOnly} onclick={() => setPart(p, (x) => (x.solo = !x.solo || undefined))}>S</button>
        </div>
      </div>
    {/each}
    <div class="sep"></div>
    <div class="strip master">
      <span class="part"><Icon name="volume" size={13} /> <span>Master</span></span>
      <button class="fxb" class:on={mix.limiter} aria-pressed={mix.limiter} disabled={readOnly} title="Keeps the loudest moments under the ceiling (−1 dB), live and in the mixdown" onclick={() => setMix({ limiter: !mix.limiter })}>Limiter</button>
      {@render fader('Master', mix.vol, 1.5, () => studio.meter('master'), (v) => setMix({ vol: v }, 'mix-vol'), readOnly)}
    </div>
  </div>
  {#if shown}
    <div class="panel" style="--k:{trackColor(shown)}">
      <div class="ph">
        <b>{trackName(shown, studio.tracks.indexOf(shown))}</b>
        <span class="muted">Effects play over the recording; the recording itself never changes.</span>
        <span class="grow"></span>
        {#if !readOnly}
          <select aria-label="Instrument" value={shown.kind} onchange={(e) => studio.setTrack(shown.id, (t) => (t.kind = e.currentTarget.value as typeof t.kind))}>
            {#each TRACK_KINDS as k (k.id)}<option value={k.id}>{k.label}</option>{/each}
          </select>
          <button
            class="btn ghost icon"
            title="Delete the track (its recordings stay in the draft)"
            aria-label="Delete track"
            onclick={() => {
              studio.removeTrack(shown.id);
              open = null;
            }}><Icon name="trash" size={14} /></button
          >
        {/if}
        <button class="btn ghost icon" aria-label="Close effects" onclick={() => (open = null)}><Icon name="x" size={14} /></button>
      </div>
      <FxPanel {studio} track={shown} {readOnly} />
    </div>
  {/if}
</div>

<style>
  .mixer {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 4px 4px 10px;
    max-height: 62vh;
    overflow: auto;
  }
  .rough {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    font-size: 12.5px;
  }
  .rough .muted {
    flex: 1 1 200px;
  }
  .strips {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    padding-bottom: 4px;
    flex: none;
  }
  .strip {
    flex: 0 0 84px;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 7px;
    padding: 8px;
    border-radius: 12px;
    background: color-mix(in srgb, var(--k, var(--muted)) 9%, var(--surface));
  }
  .strip.jam {
    background: color-mix(in srgb, var(--surface-2) 60%, transparent);
  }
  .strip.master {
    background: var(--accent-soft);
  }
  .strip.sel {
    box-shadow: inset 0 0 0 2px var(--k);
  }
  .strip.off .part,
  .strip.off .fader {
    opacity: 0.45;
  }
  .part {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    font-weight: 600;
    min-width: 0;
  }
  .part :global(svg) {
    flex: none;
    color: var(--k, var(--muted));
  }
  .part span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fxb,
  .strip select {
    border: 0;
    border-radius: 7px;
    height: 24px;
    background: var(--surface-2);
    color: var(--muted);
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    min-width: 0;
    width: 100%;
    padding: 0 4px;
  }
  .fxb.on {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .master .fxb.on {
    background: var(--surface);
  }
  .pan {
    display: grid;
    grid-template-columns: 1fr 26px;
    align-items: center;
    gap: 3px;
    font-size: 10px;
    color: var(--muted);
  }
  input[type='range'] {
    accent-color: var(--k, var(--accent));
    min-width: 0;
    width: 100%;
  }
  /* Chrome gives a pale accent a near-black groove in light mode: a shade darker keeps it light. */
  :global(:root[data-theme='light']) .strip[style*='--k'] input[type='range'] {
    accent-color: color-mix(in oklab, var(--k) 80%, black);
  }
  .fader {
    display: flex;
    justify-content: center;
    align-items: stretch;
    gap: 10px;
    height: 104px;
    margin-top: auto;
  }
  .fader .vol {
    writing-mode: vertical-lr;
    direction: rtl;
    width: 22px;
    height: 100%;
  }
  .db {
    text-align: center;
    font-size: 10.5px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .ms {
    display: flex;
    gap: 4px;
  }
  .ms button {
    flex: 1;
    border: 0;
    height: 24px;
    border-radius: 7px;
    background: var(--surface-2);
    color: var(--muted);
    font: inherit;
    font-size: 11.5px;
    font-weight: 700;
    cursor: pointer;
  }
  .ms button.on {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .sep {
    flex: 0 0 4px;
  }
  .add {
    align-self: center;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .kinds {
    display: flex;
    flex-direction: column;
  }
  .kinds button {
    border: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 12.5px;
    text-align: left;
    padding: 4px 8px;
    border-radius: 7px;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 7px;
    white-space: nowrap;
  }
  .kinds button:hover {
    background: var(--hover);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .panel {
    border-radius: 14px;
    padding: 10px 12px 12px;
    background: color-mix(in srgb, var(--k) 7%, var(--surface));
  }
  .ph {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    margin-bottom: 8px;
  }
  .ph .muted {
    font-size: 12px;
  }
  .ph select {
    border: 0;
    background: var(--surface-2);
    border-radius: 8px;
    height: 28px;
    padding: 0 6px;
    font-size: 12.5px;
  }
  .grow {
    flex: 1;
  }
  .phone .strips {
    flex-direction: column;
    overflow: visible;
  }
  .phone .strip {
    flex: none;
    display: grid;
    grid-template-columns: 1fr auto 76px;
    align-items: center;
    column-gap: 8px;
    row-gap: 6px;
  }
  .phone .strip .fxb,
  .phone .strip select {
    width: 110px;
  }
  .phone .ms {
    grid-column: 3;
    grid-row: 1;
  }
  .phone .pan {
    display: none;
  }
  .phone .fader {
    grid-column: 1 / 3;
    height: auto;
    flex-direction: column;
    gap: 5px;
    margin: 0;
  }
  .phone .fader .vol {
    writing-mode: horizontal-tb;
    direction: ltr;
    width: 100%;
    height: 24px;
  }
  .phone .ph .muted {
    display: none;
  }
</style>
