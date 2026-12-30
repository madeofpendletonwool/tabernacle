<script lang="ts">
  import Icon from './Icon.svelte';

  let {
    label,
    value,
    ondown,
    onup,
    onreset,
    highlight = false,
    title = '',
  }: {
    label: string;
    value: string;
    ondown: () => void;
    onup: () => void;
    onreset?: () => void;
    highlight?: boolean;
    title?: string;
  } = $props();
</script>

<div class="stepper" {title}>
  <span class="label">{label}</span>
  <button class="step" onclick={ondown} aria-label="{label} down"><Icon name="minus" size={14} /></button>
  {#if onreset}
    <button class="value" class:highlight onclick={onreset} title="Reset">{value}</button>
  {:else}
    <span class="value" class:highlight>{value}</span>
  {/if}
  <button class="step" onclick={onup} aria-label="{label} up"><Icon name="plus" size={14} /></button>
</div>

<style>
  .stepper {
    display: inline-flex;
    align-items: center;
    height: 32px;
    padding: 0 2px 0 10px;
    border-radius: 8px;
    background: var(--surface-2);
    flex: none;
  }
  .label {
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
    margin-right: 4px;
  }
  .step {
    all: unset;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 6px;
    color: var(--muted);
    cursor: pointer;
  }
  .step:hover {
    color: var(--text);
    background: var(--hover);
  }
  .value {
    all: unset;
    min-width: 22px;
    text-align: center;
    font: 600 13px var(--font-ui);
    font-variant-numeric: tabular-nums;
  }
  button.value {
    cursor: pointer;
  }
  .value.highlight {
    color: var(--accent);
  }
</style>
