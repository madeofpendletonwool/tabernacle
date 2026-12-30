<script lang="ts">
  // A short list of words or lines, added to one at a time.
  import './album.css';
  import Icon from '../../Icon.svelte';

  let {
    items,
    placeholder,
    label,
    disabled = false,
    maxlength = 200,
    onadd,
    onremove,
  }: { items: string[]; placeholder: string; label: string; disabled?: boolean; maxlength?: number; onadd: (v: string) => void; onremove: (v: string) => void } = $props();
  let v = $state('');
</script>

{#if items.length}
  <div class="al-chips">
    {#each items as x (x)}
      <span class="al-chip">{x}{#if !disabled}<button class="al-x" aria-label="Remove {x}" onclick={() => onremove(x)}><Icon name="x" size={12} /></button>{/if}</span>
    {/each}
  </div>
{/if}
{#if !disabled}
  <form
    onsubmit={(e) => {
      e.preventDefault();
      if (v.trim()) onadd(v.trim());
      v = '';
    }}
  >
    <input class="al-field" bind:value={v} {maxlength} {placeholder} aria-label={label} enterkeyhint="done" />
    <button class="btn" disabled={!v.trim()}>Add</button>
  </form>
{/if}

<style>
  form {
    display: flex;
    gap: 6px;
  }
  form .btn {
    height: auto;
  }
</style>
