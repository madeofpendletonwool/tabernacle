<script lang="ts">
  // One of a section's riff lanes: its name and instrument (guitar or bass,
  // tuning, capo), the tab drawn by alphaTab (kept in step as you type), and
  // the tab editor. The jam plays guitar lanes as the Riff part and a bass
  // lane as the bass line.
  import Icon from '../Icon.svelte';
  import TabView from '../listen/TabView.svelte';
  import TabEditor from './TabEditor.svelte';
  import { riffToAlphaTex } from '../../lib/listen/alphatex';
  import { riffGp7, riffMidi, riffTex, saveFile } from '../../lib/listen/files';
  import type { Riff } from '../../lib/write/types';

  let {
    riff,
    name,
    bpm,
    readOnly,
    playTick = -1,
    open = false,
    onchange,
    onplay,
    onmove,
  }: {
    riff: Riff;
    /** The section's name (for files). */
    name: string;
    bpm: number;
    readOnly: boolean;
    /** Where the jam is in this riff (ticks), or -1. */
    playTick?: number;
    /** Start with the editor open (a new, empty lane). */
    open?: boolean;
    onchange: (r: Riff | undefined) => void;
    onplay?: () => void;
    /** Move the lane up or down among the section's riffs. */
    onmove?: (by: -1 | 1) => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  let editing = $state(open && !readOnly);
  let error = $state('');
  let tex = $derived(riffToAlphaTex(riff, { title: name, bpm, num: riff.cells }));
  const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];

  /** Tunings, low string first. */
  const TUNINGS: { id: string; label: string; inst: Riff['inst']; t: number[] }[] = [
    { id: 'std', label: 'Standard', inst: 'guitar', t: [40, 45, 50, 55, 59, 64] },
    { id: 'dropd', label: 'Drop D', inst: 'guitar', t: [38, 45, 50, 55, 59, 64] },
    { id: 'half', label: 'E♭ standard', inst: 'guitar', t: [39, 44, 49, 54, 58, 63] },
    { id: 'dadgad', label: 'DADGAD', inst: 'guitar', t: [38, 45, 50, 55, 57, 62] },
    { id: 'openg', label: 'Open G', inst: 'guitar', t: [38, 43, 50, 55, 59, 62] },
    { id: 'seven', label: '7-string (B)', inst: 'guitar', t: [35, 40, 45, 50, 55, 59, 64] },
    { id: 'bass', label: 'Bass standard', inst: 'bass', t: [28, 33, 38, 43] },
    { id: 'bassd', label: 'Bass drop D', inst: 'bass', t: [26, 33, 38, 43] },
    { id: 'bass5', label: '5-string bass', inst: 'bass', t: [23, 28, 33, 38, 43] },
  ];
  let tuningId = $derived(TUNINGS.find((t) => t.inst === riff.inst && t.t.join() === riff.tuning.join())?.id ?? '');
  let tuningLabel = $derived(riff.tuning.map((m) => NAMES[m % 12]).join(' '));

  /** A new tuning: frets stay where they are (the pitch follows), notes on strings it hasn't go. */
  function retune(id: string) {
    const t = TUNINGS.find((x) => x.id === id);
    if (!t) return;
    const n = t.t.length;
    const notes = riff.notes
      .filter((x) => x.string === undefined || x.string <= n)
      .map((x) => (x.string !== undefined && x.fret !== undefined ? { ...x, midi: t.t[n - x.string] + riff.capo + x.fret } : x));
    onchange({ ...riff, inst: t.inst, tuning: t.t, notes });
  }

  function setCapo(c: number) {
    const capo = Math.max(0, Math.min(12, Math.round(c) || 0));
    const notes = riff.notes.map((x) => (x.string !== undefined && x.fret !== undefined ? { ...x, midi: riff.tuning[riff.tuning.length - x.string] + capo + x.fret } : x));
    onchange({ ...riff, capo, notes });
  }

  function rename(v: string) {
    const name = v.replace(/[[\]()]/g, '').slice(0, 40).trim();
    const next = { ...riff };
    if (name) next.name = name;
    else delete next.name;
    onchange(next);
  }

  async function exportAs(kind: 'mid' | 'atex' | 'gp') {
    error = '';
    const n = riff.name || name || 'Riff';
    try {
      if (kind === 'mid') saveFile(riffMidi(riff, bpm, n), `${n}.mid`);
      else if (kind === 'atex') saveFile(riffTex(riff, bpm, n), `${n}.atex`);
      else saveFile(await riffGp7(riff, bpm, n), `${n}.gp`);
    } catch (e) {
      error = (e as Error).message;
    }
  }
</script>

<div class="riff">
  <div class="head">
    <Icon name={riff.inst === 'bass' ? 'bass' : 'guitar'} size={15} />
    {#if readOnly}
      <b>{riff.name || 'Riff'}</b>
    {:else}
      <input class="name" value={riff.name ?? ''} placeholder="Riff" maxlength="40" aria-label="Lane name" onchange={(e) => rename((e.currentTarget as HTMLInputElement).value)} />
    {/if}
    <span class="muted small">{riff.bars} {riff.bars === 1 ? 'bar' : 'bars'} · {riff.notes.length} notes</span>
    <span class="grow"></span>
    {#if !readOnly}
      <select class="sel" aria-label="Instrument and tuning" value={tuningId} onchange={(e) => retune((e.currentTarget as HTMLSelectElement).value)}>
        {#if !tuningId}<option value="">{tuningLabel}</option>{/if}
        {#each TUNINGS as t (t.id)}<option value={t.id}>{t.label}</option>{/each}
      </select>
      {#if riff.inst !== 'bass'}
        <label class="capo muted small">Capo <input type="number" min="0" max="12" value={riff.capo} onchange={(e) => setCapo(+(e.currentTarget as HTMLInputElement).value)} /></label>
      {/if}
      <button class="btn ghost sm" class:on={editing} aria-pressed={editing} onclick={() => (editing = !editing)}><Icon name="pencil" size={13} /> Edit tab</button>
    {:else}
      <span class="muted small">{tuningId ? TUNINGS.find((t) => t.id === tuningId)?.label : tuningLabel}{riff.capo ? ` · capo ${riff.capo}` : ''}</span>
    {/if}
    <button class="btn ghost sm" title="Save as MIDI" onclick={() => exportAs('mid')}><Icon name="download" size={13} /> MIDI</button>
    <button class="btn ghost sm" title="Save as Guitar Pro 7" onclick={() => exportAs('gp')}>GP</button>
    <button class="btn ghost sm" title="Save as alphaTex" onclick={() => exportAs('atex')}>alphaTex</button>
    {#if !readOnly}
      {#if onmove}
        <button class="btn ghost icon sm" title="Move lane up" aria-label="Move lane up" onclick={() => onmove(-1)}><Icon name="chevron-up" size={14} /></button>
        <button class="btn ghost icon sm" title="Move lane down" aria-label="Move lane down" onclick={() => onmove(1)}><Icon name="chevron-down" size={14} /></button>
      {/if}
      <button class="btn ghost icon sm" title="Remove this lane" aria-label="Remove this lane" onclick={() => confirm('Remove this riff lane?') && onchange(undefined)}><Icon name="trash" size={14} /></button>
    {/if}
  </div>

  {#if editing && !readOnly}
    <TabEditor {riff} {playTick} onchange={(r) => onchange(r)} {onplay} />
  {/if}
  {#if riff.notes.length}
    <TabView {tex} zoom={0.8} />
  {/if}
  {#if !editing && !readOnly && !riff.notes.length}
    <button class="btn ghost sm start" onclick={() => (editing = true)}><Icon name="pencil" size={13} /> Write the tab</button>
  {/if}
  {#if error}<p class="err">{error}</p>{/if}
</div>

<style>
  .riff {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    font-size: 13px;
  }
  .name {
    font: inherit;
    font-weight: 650;
    border: 0;
    background: transparent;
    color: var(--text);
    width: 9em;
    padding: 2px 6px;
    border-radius: 8px;
  }
  .name:hover,
  .name:focus {
    background: var(--surface-2);
    outline: none;
  }
  .sel {
    font-size: 12px;
    border: 0;
    border-radius: 8px;
    background: var(--surface-2);
    color: var(--text);
    padding: 3px 6px;
  }
  .capo input {
    width: 3.2em;
    font-size: 12px;
    border: 0;
    border-radius: 8px;
    background: var(--surface-2);
    color: var(--text);
    padding: 3px 4px;
  }
  .grow {
    flex: 1;
  }
  .btn.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .start {
    align-self: flex-start;
  }
  .err {
    color: var(--danger);
    margin: 0;
    font-size: 13px;
  }
</style>
