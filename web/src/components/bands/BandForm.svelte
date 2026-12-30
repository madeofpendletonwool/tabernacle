<script lang="ts">
  // Create or edit a band: name, a short description, an emoji and a colour.
  import { untrack } from 'svelte';
  import Modal from '../Modal.svelte';
  import GroupAvatar from './GroupAvatar.svelte';
  import { GROUP_COLORS } from '../../lib/groups';
  import type { GroupInput } from '../../lib/api';

  let {
    title,
    initial = {},
    submitLabel = 'Save',
    onsubmit,
    onclose,
  }: {
    title: string;
    initial?: GroupInput & { id?: number };
    submitLabel?: string;
    onsubmit: (p: Required<GroupInput>) => Promise<void>;
    onclose: () => void;
  } = $props();

  const start = untrack(() => $state.snapshot(initial));
  let name = $state(start.name ?? '');
  let description = $state(start.description ?? '');
  let emoji = $state(start.emoji ?? '');
  let color = $state(start.color || 'orange');
  let busy = $state(false);
  let error = $state('');
  const EMOJI = ['🎸', '🥁', '🎹', '🎤', '🎻', '🎺', '🐺', '🔥', '🌙', '⭐', '🙏', '🎶'];

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    busy = true;
    error = '';
    try {
      await onsubmit({ name: name.trim(), description: description.trim(), emoji: emoji.trim(), color });
    } catch (err) {
      error = (err as Error).message;
    }
    busy = false;
  }
</script>

<Modal {title} {onclose} width={440}>
  <form onsubmit={submit}>
    <div class="head">
      <GroupAvatar group={{ id: start.id ?? 0, name: name || '?', emoji, color }} size={52} />
      <!-- svelte-ignore a11y_autofocus -->
      <input class="input name" bind:value={name} placeholder="Band name, e.g. The Hounds" maxlength="60" autofocus aria-label="Band name" />
    </div>
    <textarea class="input desc" bind:value={description} placeholder="What's it for? (optional)" maxlength="280" rows="2" aria-label="Description"></textarea>

    <div class="label">Avatar</div>
    <div class="emojis">
      <button type="button" class="pick" class:on={!emoji} onclick={() => (emoji = '')} title="Initials">Aa</button>
      {#each EMOJI as e}
        <button type="button" class="pick" class:on={emoji === e} onclick={() => (emoji = e)}>{e}</button>
      {/each}
    </div>

    <div class="label">Colour</div>
    <div class="colors">
      {#each Object.entries(GROUP_COLORS) as [c, h]}
        <button type="button" class="swatch" class:on={color === c} style:--h={h} onclick={() => (color = c)} aria-label={c} title={c}></button>
      {/each}
    </div>

    {#if error}<p class="err">{error}</p>{/if}
    <div class="foot">
      <button type="button" class="btn ghost" onclick={onclose}>Cancel</button>
      <button class="btn primary" disabled={busy || !name.trim()}>{submitLabel}</button>
    </div>
  </form>
</Modal>

<style>
  .head {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .name {
    flex: 1;
    font-size: 15px;
    font-weight: 600;
  }
  .desc {
    width: 100%;
    height: auto;
    margin-top: 10px;
    padding: 8px 12px;
    resize: vertical;
    font-size: 14px;
  }
  .label {
    margin: 14px 0 6px;
    font: 600 11px var(--font-ui);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .emojis,
  .colors {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .pick {
    all: unset;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 9px;
    background: var(--surface-2);
    font-size: 17px;
    cursor: pointer;
  }
  .pick:first-child {
    font: 600 12px var(--font-ui);
    color: var(--muted);
  }
  .pick.on {
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .swatch {
    all: unset;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    background: hsl(var(--h) 60% 55%);
    cursor: pointer;
  }
  .swatch.on {
    box-shadow:
      0 0 0 2px var(--surface),
      0 0 0 4px hsl(var(--h) 60% 55%);
  }
  .err {
    color: var(--danger);
    font-size: 13px;
  }
  .foot {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 18px;
  }
</style>
