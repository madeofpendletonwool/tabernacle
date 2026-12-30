<script lang="ts">
  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';
  import { loadExportOptions, saveExportOptions, type ExportOptions } from '../lib/exportopts';

  let {
    title = 'Print or save as PDF',
    hasNotes = false,
    onclose,
    onpdf,
    onprint,
  }: {
    title?: string;
    hasNotes?: boolean;
    onclose: () => void;
    onpdf: (o: ExportOptions) => Promise<void>;
    onprint: (o: ExportOptions) => void;
  } = $props();

  type Opt = string | number;
  let o = $state(loadExportOptions());
  let busy = $state(false);
  let error = $state('');

  $effect(() => saveExportOptions($state.snapshot(o)));

  async function pdf() {
    busy = true;
    error = '';
    try {
      await onpdf($state.snapshot(o));
      onclose();
    } catch (e) {
      error = (e as Error).message || 'Something went wrong making the PDF.';
    }
    busy = false;
  }

  function doPrint() {
    onclose();
    onprint($state.snapshot(o));
  }
</script>

{#snippet seg(label: string, value: Opt, options: [Opt, string][], set: (v: never) => void)}
  <div class="row">
    <span class="lbl">{label}</span>
    <div class="seg" role="radiogroup" aria-label={label}>
      {#each options as [v, text]}
        <button role="radio" aria-checked={value === v} class:on={value === v} onclick={() => set(v as never)}>{text}</button>
      {/each}
    </div>
  </div>
{/snippet}

<Modal {title} {onclose} width={420}>
  <div class="opts">
    {@render seg('Paper', o.paper, [['letter', 'Letter'], ['a4', 'A4']], (v) => (o.paper = v))}
    <div class="row">
      <span class="lbl">Text size</span>
      <div class="stepper">
        <button aria-label="Smaller" onclick={() => (o.fontSize = Math.max(8, o.fontSize - 1))}><Icon name="minus" size={14} /></button>
        <span>{o.fontSize} pt</span>
        <button aria-label="Larger" onclick={() => (o.fontSize = Math.min(16, o.fontSize + 1))}><Icon name="plus" size={14} /></button>
      </div>
    </div>
    {@render seg('Columns', o.columns, [[1, 'One'], [2, 'Two']], (v) => (o.columns = v))}
    {@render seg('Chord diagrams', o.diagrams, [['top', 'At top'], ['appendix', 'At end'], ['off', 'Off']], (v) => (o.diagrams = v))}
    {#if hasNotes}
      <label class="row check">
        <span class="lbl">Include my notes</span>
        <input type="checkbox" bind:checked={o.notes} />
      </label>
    {/if}
  </div>
  <p class="hint">Uses your current key, capo, sharps/flats and diagram settings.</p>
  {#if error}<p class="err">{error}</p>{/if}
  <div class="actions">
    <button class="btn ghost" onclick={doPrint}><Icon name="printer" size={15} /> Print</button>
    <button class="btn primary" onclick={pdf} disabled={busy}>
      <Icon name="download" size={15} />
      {busy ? 'Making PDF…' : 'Download PDF'}
    </button>
  </div>
</Modal>

<style>
  .opts {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .lbl {
    font-size: 13.5px;
    color: var(--muted);
  }
  .seg {
    display: inline-flex;
    padding: 3px;
    gap: 2px;
    border-radius: 9px;
    background: var(--surface-2);
  }
  .seg button {
    all: unset;
    padding: 5px 11px;
    border-radius: 7px;
    font-size: 13px;
    font-weight: 500;
    color: var(--muted);
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .seg button:hover {
    color: var(--text);
  }
  .seg button.on {
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  }
  .stepper {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 3px;
    border-radius: 9px;
    background: var(--surface-2);
    font: 600 13px var(--font-ui);
    font-variant-numeric: tabular-nums;
  }
  .stepper span {
    min-width: 44px;
    text-align: center;
  }
  .stepper button {
    all: unset;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 7px;
    color: var(--muted);
    cursor: pointer;
  }
  .stepper button:hover {
    color: var(--text);
    background: var(--hover);
  }
  .check {
    cursor: pointer;
  }
  .check input {
    width: 18px;
    height: 18px;
    accent-color: var(--accent);
  }
  .hint {
    margin: 16px 0 0;
    font-size: 12.5px;
    color: var(--muted);
  }
  .err {
    margin: 10px 0 0;
    font-size: 13px;
    color: var(--danger);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 18px;
  }
</style>
