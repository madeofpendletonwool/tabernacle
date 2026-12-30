<script lang="ts">
  // A labelled slider with its value: one effect setting. Double-click puts it back.
  let {
    label,
    value,
    min,
    max,
    step = 0.01,
    reset,
    show = (v: number) => String(Math.round(v * 100) / 100),
    disabled = false,
    onset,
  }: { label: string; value: number; min: number; max: number; step?: number; reset?: number; show?: (v: number) => string; disabled?: boolean; onset: (v: number) => void } = $props();
</script>

<label class="knob">
  <span class="l">{label}</span>
  <input
    type="range"
    {min}
    {max}
    {step}
    {value}
    {disabled}
    aria-valuetext={show(value)}
    title={reset === undefined ? undefined : 'Double-click to put it back'}
    oninput={(e) => onset(Number(e.currentTarget.value))}
    ondblclick={() => reset !== undefined && onset(reset)}
  />
  <span class="v">{show(value)}</span>
</label>

<style>
  .knob {
    display: grid;
    grid-template-columns: 64px minmax(60px, 1fr) 56px;
    align-items: center;
    gap: 8px;
    font-size: 12px;
  }
  .l {
    color: var(--muted);
  }
  .v {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  input {
    accent-color: var(--accent);
    min-width: 0;
    width: 100%;
  }
</style>
