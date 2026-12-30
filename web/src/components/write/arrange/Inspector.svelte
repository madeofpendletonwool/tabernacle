<script lang="ts">
  // What's different about one time through a section: which section it
  // plays, its name, repeats, key, tempo (a change, or a gradual one over its
  // last bars), time signature, energy, how it ends (hold, stop, coda), and
  // what each part plays (or doesn't) this time.
  import Icon from '../../Icon.svelte';
  import { TIME_SIGNATURES } from '../../../lib/tempo';
  import { ENERGY_LABELS, FILL_TYPES, KIND_ENERGY, PART_LABELS, patternsFor } from '../../../lib/write/jam/plan';
  import { sectionLabel } from '../../../lib/write/content';
  import type { ItemBlock } from '../../../lib/write/arrange/layout';
  import { clockLabel } from '../../../lib/write/arrange/tempo';
  import { KIND_COLORS, PARTS, type ArrangeItem, type PartName, type Section, type SectionJam } from '../../../lib/write/types';

  let {
    block,
    sections,
    readOnly,
    focusPart,
    compact = false,
    onedit,
    onwrite,
    onduplicate,
    onsplit,
    onremove,
  }: {
    block: ItemBlock;
    sections: Section[];
    readOnly: boolean;
    focusPart: string | null;
    compact?: boolean;
    onedit: (change: (it: ArrangeItem) => void, group?: string) => void;
    onwrite: () => void;
    onduplicate: () => void;
    onsplit: () => void;
    onremove: () => void;
  } = $props();

  let it = $derived(block.item);
  let bars = $derived(block.to - block.from);
  const JAM_KEY: Record<PartName, keyof SectionJam> = { guitar: 'strum', bass: 'bass', drums: 'drums', perc: 'perc', keys: 'keys', riff: 'riff' };

  function setJam<K extends keyof SectionJam>(k: K, v: SectionJam[K] | undefined) {
    onedit((x) => {
      const j: SectionJam = { ...(x.jam ?? {}) };
      if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete j[k];
      else j[k] = v;
      x.jam = Object.keys(j).length ? j : undefined;
    });
  }
  function toggleMute(p: PartName) {
    const m = new Set(it.jam?.mute ?? []);
    if (m.has(p)) m.delete(p);
    else m.add(p);
    setJam('mute', [...m]);
  }
  function num(v: string, lo: number, hi: number): number | undefined {
    const n = Number(v);
    if (!v.trim() || !Number.isFinite(n) || n === 0) return undefined;
    return Math.max(lo, Math.min(hi, Math.round(n)));
  }
  function set<K extends keyof ArrangeItem>(k: K, v: ArrangeItem[K] | undefined, group = '') {
    onedit((x) => {
      if (v === undefined || v === false || v === '') delete x[k];
      else x[k] = v;
    }, group);
  }
</script>

<div class="insp" class:compact style="--k:{KIND_COLORS[block.sec.kind]}">
  <div class="row head">
    <span class="dot" style="background:var(--k)"></span>
    <select aria-label="Section played" value={it.section} disabled={readOnly} onchange={(e) => set('section', (e.currentTarget as HTMLSelectElement).value)}>
      {#each sections as s (s.id)}<option value={s.id}>{sectionLabel(s)}</option>{/each}
    </select>
    <input class="label" placeholder="Label (e.g. last)" maxlength="40" value={it.label ?? ''} readonly={readOnly} oninput={(e) => set('label', (e.currentTarget as HTMLInputElement).value.replace(/[[\]()]/g, '') || undefined, 'label')} />
    <span class="muted small">{bars} {bars === 1 ? 'bar' : 'bars'} · {clockLabel(block.t1 - block.t0)} · at {clockLabel(block.t0)}</span>
    <span class="grow"></span>
    <button class="btn ghost sm" onclick={onwrite} title="Edit its chords, words and tab"><Icon name="pencil" size={13} /> Write</button>
    {#if !readOnly}
      <button class="btn ghost icon sm" title="Duplicate (⌘D)" aria-label="Duplicate" onclick={onduplicate}><Icon name="copy" size={14} /></button>
      <button class="btn ghost sm" title="Split at the ruler's cursor (S)" onclick={onsplit}>Split</button>
      <button class="btn ghost icon sm" title="Delete (⌫)" aria-label="Delete" onclick={onremove}><Icon name="trash" size={14} /></button>
    {/if}
  </div>

  <div class="grid">
    <label>
      <span>Times</span>
      <span class="step">
        <button class="btn ghost icon sm" disabled={readOnly || block.repeat <= 1} aria-label="Fewer times" onclick={() => set('repeat', Math.max(1, block.repeat - 1))}>−</button>
        <b>×{block.repeat}</b>
        <button class="btn ghost icon sm" disabled={readOnly || block.repeat >= 16} aria-label="More times" onclick={() => set('repeat', Math.min(16, block.repeat + 1))}>+</button>
      </span>
    </label>
    <label>
      <span>Key</span>
      <span class="step">
        <button class="btn ghost icon sm" disabled={readOnly || (it.transpose ?? 0) <= -11} aria-label="A semitone down" onclick={() => set('transpose', (it.transpose ?? 0) - 1 || undefined)}>−</button>
        <b>{it.transpose ? `${it.transpose > 0 ? '+' : ''}${it.transpose}` : '±0'}</b>
        <button class="btn ghost icon sm" disabled={readOnly || (it.transpose ?? 0) >= 11} aria-label="A semitone up" onclick={() => set('transpose', (it.transpose ?? 0) + 1 || undefined)}>+</button>
      </span>
    </label>
    <label>
      <span>Tempo</span>
      <input type="number" min="30" max="300" placeholder="—" value={it.tempo ?? ''} readonly={readOnly} onchange={(e) => set('tempo', num((e.currentTarget as HTMLInputElement).value, 30, 300))} />
    </label>
    <label>
      <span>Time</span>
      <select value={it.ts ?? ''} disabled={readOnly} onchange={(e) => set('ts', (e.currentTarget as HTMLSelectElement).value || undefined)}>
        <option value="">—</option>
        {#each TIME_SIGNATURES as t (t)}<option value={t}>{t}</option>{/each}
      </select>
    </label>
    <label class="wide">
      <span>Gradually to</span>
      <input type="number" min="30" max="300" placeholder="—" value={it.ramp?.to ?? ''} readonly={readOnly} onchange={(e) => {
          const to = num((e.currentTarget as HTMLInputElement).value, 30, 300);
          set('ramp', to ? { to, bars: it.ramp?.bars ?? Math.min(2, Math.max(1, bars)) } : undefined);
        }} />
      <span class="muted small">BPM over the last</span>
      <input type="number" min="1" max="64" value={it.ramp?.bars ?? 2} disabled={readOnly || !it.ramp} onchange={(e) => it.ramp && set('ramp', { ...it.ramp, bars: num((e.currentTarget as HTMLInputElement).value, 1, 64) ?? 1 })} />
      <span class="muted small">bars</span>
    </label>
  </div>

  <div class="row">
    <span class="lbl">Energy</span>
    <div class="seg" role="radiogroup" aria-label="Energy">
      <button role="radio" aria-checked={!it.energy} class:on={!it.energy} disabled={readOnly} title="As written" onclick={() => set('energy', undefined)}>—</button>
      {#each [1, 2, 3, 4, 5] as e (e)}
        <button role="radio" aria-checked={it.energy === e} class:on={it.energy === e} disabled={readOnly} title={ENERGY_LABELS[e]} onclick={() => set('energy', e)}>{e}</button>
      {/each}
    </div>
    <span class="muted small">{it.energy ? ENERGY_LABELS[it.energy] : `as written · a ${sectionLabel(block.sec).toLowerCase()} is usually ${KIND_ENERGY[block.sec.kind]}`}</span>
    <span class="grow"></span>
    <span class="lbl">Ending</span>
    <div class="seg">
      <button class:on={it.hold} aria-pressed={!!it.hold} disabled={readOnly} title="Hold the last chord (a fermata)" onclick={() => onedit((x) => (x.hold ? delete x.hold : ((x.hold = true), delete x.stop)))}>𝄐 Hold</button>
      <button class:on={it.stop} aria-pressed={!!it.stop} disabled={readOnly} title="Hit the last downbeat and stop" onclick={() => onedit((x) => (x.stop ? delete x.stop : ((x.stop = true), delete x.hold)))}>Stop</button>
      <button class:on={it.coda} aria-pressed={!!it.coda} disabled={readOnly} title="The ending starts here" onclick={() => set('coda', !it.coda || undefined)}>Coda</button>
    </div>
  </div>

  <div class="parts">
    {#each PARTS as p (p)}
      {@const pb = block.parts[p]}
      {@const own = it.jam?.[JAM_KEY[p]] as string | undefined}
      {@const muted = !!it.jam?.mute?.includes(p)}
      <div class="part" class:focus={focusPart === p} class:muted>
        <span class="pname">{PART_LABELS[p]}</span>
        <select aria-label="{PART_LABELS[p]} this time" value={own ?? ''} disabled={readOnly} onchange={(e) => setJam(JAM_KEY[p], (e.currentTarget as HTMLSelectElement).value || undefined)}>
          <option value="">{pb.muted && !muted ? 'Off' : pb.label || '—'} · {block.sec.jam?.[JAM_KEY[p]] ? 'section' : it.energy ? 'energy' : 'song'}</option>
          {#each patternsFor(p) as o (o.id)}<option value={o.id}>{o.label}</option>{/each}
        </select>
        <button class="btn ghost icon sm mute" class:on={muted} aria-pressed={muted} disabled={readOnly} title={muted ? 'Unmute here' : 'Mute here'} aria-label="{muted ? 'Unmute' : 'Mute'} {PART_LABELS[p]}" onclick={() => toggleMute(p)}>
          <Icon name={muted ? 'volume-off' : 'volume'} size={14} />
        </button>
      </div>
    {/each}
  </div>

  <div class="row drums">
    <span class="lbl">Drums</span>
    <label>
      <span class="muted small">Density</span>
      <select value={String(it.jam?.density ?? '')} disabled={readOnly} onchange={(e) => setJam('density', Number((e.currentTarget as HTMLSelectElement).value) || undefined)}>
        <option value="">From energy ({block.drums.density})</option>
        {#each [1, 2, 3, 4, 5] as d (d)}<option value={String(d)}>{d}{d === 3 ? ' (as written)' : ''}</option>{/each}
      </select>
    </label>
    <label>
      <span class="muted small">Fill</span>
      <select value={it.jam?.filltype ?? ''} disabled={readOnly} onchange={(e) => setJam('filltype', ((e.currentTarget as HTMLSelectElement).value || undefined) as SectionJam['filltype'])}>
        <option value="">Auto</option>
        {#each FILL_TYPES as ft (ft.id)}<option value={ft.id}>{ft.label}</option>{/each}
      </select>
    </label>
    <label>
      <span class="muted small">Crash on the 1</span>
      <select value={it.jam?.crash === undefined ? '' : it.jam.crash ? 'on' : 'off'} disabled={readOnly} onchange={(e) => {
          const v = (e.currentTarget as HTMLSelectElement).value;
          setJam('crash', v === '' ? undefined : v === 'on');
        }}>
        <option value="">Auto ({block.drums.crash ? 'yes' : 'no'})</option>
        <option value="on">Yes</option>
        <option value="off">No</option>
      </select>
    </label>
  </div>
</div>

<style>
  .insp {
    --k: var(--accent);
    display: flex;
    flex-direction: column;
    gap: 12px;
    background: var(--surface);
    border-radius: 16px;
    padding: 14px 16px;
    font-size: 13px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .head select {
    font-weight: 700;
    font-size: 14px;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
  }
  .grow {
    flex: 1;
  }
  select,
  input {
    font: inherit;
    border: 0;
    border-radius: 8px;
    background: var(--surface-2);
    color: var(--text);
    padding: 5px 8px;
  }
  input[type='number'] {
    width: 4.6em;
  }
  .label {
    width: 10em;
  }
  .grid {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 18px;
  }
  .grid label {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .grid label > span:first-child,
  .lbl {
    color: var(--muted);
    font-weight: 600;
    font-size: 12px;
  }
  .step {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    background: var(--surface-2);
    border-radius: 8px;
  }
  .step b {
    min-width: 2.4em;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .seg {
    display: inline-flex;
    background: var(--surface-2);
    border-radius: 10px;
    padding: 2px;
    gap: 2px;
  }
  .seg button {
    border: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-weight: 600;
    padding: 4px 10px;
    border-radius: 8px;
    cursor: pointer;
  }
  .seg button.on {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .seg button:disabled {
    cursor: default;
  }
  .parts {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
    gap: 6px 14px;
  }
  .part {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 4px;
    border-radius: 10px;
  }
  .part.focus {
    background: var(--accent-soft);
  }
  .part select {
    flex: 1;
    min-width: 0;
  }
  .part.muted select {
    opacity: 0.55;
  }
  .pname {
    width: 76px;
    color: var(--muted);
    font-weight: 600;
    font-size: 12px;
  }
  .mute.on {
    color: var(--danger);
  }
  .drums label {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .compact .parts {
    grid-template-columns: minmax(0, 1fr);
  }
  .compact {
    padding: 10px 6px;
  }
  .insp,
  .part {
    min-width: 0;
  }
  select {
    max-width: 100%;
    min-width: 0;
    text-overflow: ellipsis;
  }
</style>
