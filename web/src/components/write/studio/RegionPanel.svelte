<script lang="ts">
  // The picked region: cut, fades, gain, nudge; and its takes, one above
  // the other, to choose between and to comp: drag along a take to hear it
  // for those beats, click to hear it for the piece under the pointer.
  import Icon from '../../Icon.svelte';
  import Knob from './Knob.svelte';
  import { compRange, cutAtSections, duplicateRegion, deleteRegions, groupSpans, nudgeRegion, rowKeys, type Snap, snapSec, splitRegion, takeRows, tempoNote, setFade, trackColor } from '../../../lib/write/studio/place';
  import type { Studio, TakeInfo } from '../../../lib/write/studio/studio.svelte';
  import { fmtClock } from '../../../lib/write/capture.svelte';
  import { personName } from '../../../lib/api';

  let {
    studio,
    id,
    cursor,
    grid,
    readOnly,
    onselect,
    onlisten,
  }: { studio: Studio; id: string; cursor: number; grid: Snap; readOnly: boolean; onselect: (id: string | null) => void; onlisten?: (t: TakeInfo) => void } = $props();

  let f = $derived(studio.regionOf(id));
  let spans = $derived(f ? groupSpans(f.t, studio.place, f.r) : []);
  let rows = $derived(takeRows(spans));
  let a = $derived(spans[0]?.a ?? 0);
  let b = $derived(Math.max(a + 0.01, ...spans.map((s) => s.b)));
  let me = $derived(spans.find((s) => s.r.id === id));
  let picked = $derived(f ? studio.takes.get(f.r.takes[f.r.pick]?.take) : undefined);
  let note = $derived(f ? tempoNote(f.r, studio.place, picked?.rec) : null);
  let w = $state(600);
  const xOf = (sec: number) => ((sec - a) / (b - a)) * w;
  let bars = $derived.by(() => {
    const { map } = studio.place;
    const out: { x: number; n: number }[] = [];
    for (let i = 0; i <= map.length; i++) {
      const s = map.secondsAt(i);
      if (s >= a - 1e-6 && s <= b + 1e-6) out.push({ x: xOf(s), n: i + 1 });
    }
    return out;
  });
  let drag = $state<{ key: string; from: number; to: number; moved: boolean } | null>(null);

  const change = (g: string, fn: (r: NonNullable<typeof f>['r']) => void) =>
    studio.edit((st) => {
      for (const t of st.tracks ?? []) for (const r of t.regions) if (r.id === id) fn(r);
    }, `reg:${id}:${g}`);

  function secAt(e: PointerEvent) {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return a + Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * (b - a);
  }
  const clampSnap = (s: number) => Math.max(a, Math.min(b, snapSec(studio.place, s, grid)));
  function down(e: PointerEvent, key: string) {
    if (readOnly || e.button) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const s = secAt(e);
    drag = { key, from: s, to: s, moved: false };
  }
  function move(e: PointerEvent) {
    if (!drag) return;
    const to = secAt(e);
    drag = { ...drag, to, moved: drag.moved || Math.abs(xOf(to) - xOf(drag.from)) > 5 };
  }
  function up(e: PointerEvent) {
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.moved) {
      const [x, y] = [clampSnap(Math.min(d.from, d.to)), clampSnap(Math.max(d.from, d.to))];
      if (y - x > 0.02) studio.edit((st, p) => compRange(st, p, id, x, y, d.key));
    } else {
      const s = secAt(e);
      const span = spans.find((k) => s >= k.a && s < k.b);
      if (span) studio.edit((st, p) => compRange(st, p, id, span.a, span.b, d.key));
    }
    if (!studio.regionOf(id)) onselect(null);
  }

  /** A row's waveform across the group, as one path. */
  function path(key: string): string {
    const wave = studio.wave(key.slice(0, key.lastIndexOf('#')));
    const len = studio.length(key.slice(0, key.lastIndexOf('#')));
    if (!wave || !len) return '';
    const rate = wave.length / len;
    let d = '';
    for (const s of spans) {
      const i = rowKeys(s.r).indexOf(key);
      if (i < 0) continue;
      const { at } = s.r.takes[i];
      for (let x = Math.ceil(xOf(s.a)); x < xOf(s.b); x += 2) {
        const t = at + (x / w) * (b - a) + a - s.a;
        let top = 0;
        for (let k = Math.floor(t * rate); k <= Math.floor((t + ((2 / w) * (b - a))) * rate); k++) top = Math.max(top, wave[k] ?? 0);
        const h = Math.max(0.5, Math.min(1, (top / 255) ** 2) ** 0.6 * 12);
        d += `M${x} ${14 - h}V${14 + h}`;
      }
    }
    return d;
  }
  const by = (t?: TakeInfo) => (t?.remote?.by && t.remote.by.id !== studio.doc.meta.owner.id ? personName(t.remote.by) : '');
</script>

{#if f && me}
  <div class="reg" style="--k:{trackColor(f.t)}">
    <div class="line">
      <b>{picked?.name ?? 'Recording'}</b>
      <span class="muted small">{fmtClock(f.r.dur)}{by(picked) ? ` · ${by(picked)}` : ''}</span>
      {#if note}<span class="tempo" title="Recordings aren't stretched: the start stays on its bar and the rest drifts. Record it again, or put the tempo back.">Played at ♩={note.was}, the song’s now at {note.now}</span>{/if}
      <span class="grow"></span>
      {#if !readOnly}
        <button class="btn ghost" disabled={!(cursor > me.a && cursor < me.b)} title="Cut at the dashed line (S); click in the region to place it" onclick={() => studio.edit((st, p) => splitRegion(st, p, id, cursor))}>Split</button>
        <button class="btn ghost" title="Cut wherever a section starts, so each piece moves with its own" onclick={() => studio.edit((st, p) => cutAtSections(st, p, [id]))}>Cut at sections</button>
        <button class="btn ghost" title="⌘D" onclick={() => {
          let made: string | null = null;
          studio.edit((st, p) => (made = duplicateRegion(st, p, id)));
          if (made) onselect(made);
        }}><Icon name="copy" size={14} /> Duplicate</button>
        {#if picked && onlisten}<button class="btn ghost" title="Turn what's played into chords or tab" onclick={() => onlisten(picked)}><Icon name="ear" size={14} /> Listen</button>{/if}
        <button class="btn ghost icon" class:on={f.r.mute} aria-pressed={!!f.r.mute} aria-label="Mute the region" title="Mute" onclick={() => change('mute', (r) => (r.mute = !r.mute || undefined))}><Icon name="volume-off" size={14} /></button>
        <button class="btn ghost icon" aria-label="Take it off the timeline" title="Take it off the timeline (⌫). The recording stays in the draft." onclick={() => (studio.edit((st) => deleteRegions(st, [id])), onselect(null))}><Icon name="trash" size={14} /></button>
      {/if}
    </div>
    <div class="cols">
      <div class="knobs">
        <Knob label="Gain" value={f.r.gain ?? 0} min={-24} max={24} step={0.5} reset={0} disabled={readOnly} show={(v) => `${v > 0 ? '+' : ''}${v} dB`} onset={(v) => change('gain', (r) => (r.gain = v || undefined))} />
        <Knob label="Fade in" value={f.r.fade_in ?? 0} min={0} max={Math.min(8, f.r.dur)} step={0.05} reset={0} disabled={readOnly} show={(v) => `${v.toFixed(2)} s`} onset={(v) => studio.edit((st) => setFade(st, id, 'in', v), `reg:${id}:fi`)} />
        <Knob label="Fade out" value={f.r.fade_out ?? 0} min={0} max={Math.min(8, f.r.dur)} step={0.05} reset={0} disabled={readOnly} show={(v) => `${v.toFixed(2)} s`} onset={(v) => studio.edit((st) => setFade(st, id, 'out', v), `reg:${id}:fo`)} />
        <div class="nudge">
          <span class="muted">Nudge</span>
          {#each [-10, -1, 1, 10] as ms (ms)}
            <button class="btn" disabled={readOnly} onclick={() => studio.edit((st, p) => nudgeRegion(st, p, id, ms / 1000), `reg:${id}:nudge`)}>{ms > 0 ? '+' : '−'}{Math.abs(ms)} ms</button>
          {/each}
        </div>
      </div>
      <div class="takes">
        <div class="ruler">{#each bars as t (t.n)}<span style="left:{t.x}px">{t.n}</span>{/each}</div>
        <div class="rows">
        {#each rows as r, i (r.key)}
          {@const info = studio.takes.get(r.take)}
          <div class="row">
            <span class="tn" title={info?.name}>{r.passes > 1 ? `Pass ${r.pass + 1}` : (info?.name ?? `Take ${i + 1}`)}</span>
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div class="strip" bind:clientWidth={w} onpointerdown={(e) => down(e, r.key)} onpointermove={move} onpointerup={up} onpointercancel={() => (drag = null)}>
              {#each spans as s (s.r.id)}
                {@const at = rowKeys(s.r).indexOf(r.key)}
                {#if at >= 0}<i class:on={s.r.pick === at} style="left:{xOf(s.a)}px;width:{xOf(s.b) - xOf(s.a) - 1}px"></i>{/if}
              {/each}
              {#if drag?.key === r.key && drag.moved}
                {@const x = xOf(clampSnap(Math.min(drag.from, drag.to)))}
                <em style="left:{x}px;width:{xOf(clampSnap(Math.max(drag.from, drag.to))) - x}px"></em>
              {/if}
              <svg width={w} height="28" aria-hidden="true"><path d={path(r.key)} /></svg>
            </div>
            {#if !readOnly}
              <button class="use" title="Hear this take all the way through" onclick={() => studio.edit((st, p) => compRange(st, p, id, a, b, r.key))}>Use all</button>
            {/if}
          </div>
        {/each}
        </div>
        <p class="muted small">{rows.length > 1 ? 'Drag along a take to use it for those bars; the joins crossfade by themselves.' : 'Record over it, or round a loop, and the takes stack up here to pick from.'}</p>
      </div>
    </div>
  </div>
{/if}

<style>
  .reg {
    background: var(--surface);
    border-radius: 16px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .line {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .grow {
    flex: 1;
  }
  .small {
    font-size: 12px;
    margin: 0;
  }
  .tempo {
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 12px;
    font-weight: 600;
    padding: 3px 9px;
    border-radius: 9px;
  }
  .btn.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .cols {
    display: grid;
    grid-template-columns: 250px minmax(0, 1fr);
    gap: 20px;
  }
  .knobs {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .nudge {
    display: flex;
    gap: 4px;
    align-items: center;
    font-size: 12px;
  }
  .nudge .muted {
    width: 40px;
  }
  .nudge .btn {
    height: 26px;
    padding: 0 7px;
    font-size: 11.5px;
    white-space: nowrap;
  }
  .takes {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .ruler {
    position: relative;
    height: 14px;
    margin: 0 62px 0 104px;
    font-size: 10px;
    color: var(--muted);
    overflow: hidden;
  }
  .ruler span {
    position: absolute;
  }
  .rows {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 220px;
    overflow: auto;
  }
  .row {
    display: grid;
    grid-template-columns: 96px minmax(0, 1fr) 54px;
    align-items: center;
    gap: 8px;
  }
  .tn {
    font-size: 12px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .strip {
    position: relative;
    height: 28px;
    border-radius: 8px;
    background: var(--surface-2);
    overflow: hidden;
    cursor: text;
    touch-action: none;
  }
  .strip i,
  .strip em {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 7px;
  }
  .strip i.on {
    background: color-mix(in srgb, var(--k) 55%, transparent);
  }
  .strip em {
    background: color-mix(in srgb, var(--accent) 40%, transparent);
  }
  .strip svg {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .strip path {
    stroke: var(--text);
    stroke-width: 1.2;
    opacity: 0.65;
  }
  .use {
    border: 0;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    padding: 0;
  }
  .use:hover {
    color: var(--accent);
  }
  @media (max-width: 760px) {
    .cols {
      grid-template-columns: 1fr;
    }
  }
</style>
