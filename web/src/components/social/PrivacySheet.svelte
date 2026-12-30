<script lang="ts">
  // Account → Privacy: what friends see. Each switch saves at once. Turning
  // a kind of activity on shares it from now on (nothing from before);
  // turning it off hides what was shared, too.
  import { api, type SocialPrefs } from '../../lib/api';
  import { canReachServer } from '../../lib/offline/data.svelte';
  import Modal from '../Modal.svelte';

  let { onclose }: { onclose: () => void } = $props();

  let prefs = $state<SocialPrefs | null>(null);
  let error = $state('');
  let saving = $state('');
  let online = $derived(canReachServer());
  api.socialPrefs().then(
    (p) => (prefs = p),
    (e) => (error = (e as Error).message),
  );

  type Key = keyof SocialPrefs;
  async function set(k: Key, v: boolean) {
    if (!prefs) return;
    const before = prefs[k];
    prefs[k] = v;
    saving = k;
    error = '';
    try {
      prefs = await api.patchSocialPrefs({ [k]: v });
    } catch (e) {
      prefs[k] = before;
      error = (e as Error).message;
    }
    saving = '';
  }

  const KINDS: { k: Key; label: string; hint: string }[] = [
    { k: 'adds', label: 'Songs I add', hint: 'Imports, new songs and copies' },
    { k: 'favorites', label: 'My favorites', hint: 'When you star a song' },
    { k: 'practice', label: 'What I practice', hint: 'Songs you open, once a day each' },
    { k: 'setlists', label: 'Setlists and gigs', hint: 'Only ones a friend can open already' },
  ];
</script>

{#snippet toggle(k: Key, label: string, hint: string, disabled = false)}
  <label class="row" class:off={disabled}>
    <span class="txt"><b>{label}</b><span>{hint}</span></span>
    <input
      type="checkbox"
      role="switch"
      checked={!!prefs?.[k]}
      disabled={disabled || !online || saving === k}
      onchange={(e) => set(k, e.currentTarget.checked)}
    />
  </label>
{/snippet}

<Modal title="Privacy" {onclose} width={440}>
  {#if !prefs}
    <p class="muted">{error ? "Couldn't load your settings: " + error : 'Loading…'}</p>
  {:else}
    <p class="intro">Friends see your activity in their feed and on your profile. Bandmates see what you do in your bands either way.</p>

    <h3>Activity</h3>
    <div class="group">
      {@render toggle('activity', 'Share my activity with friends', 'Off: friends see nothing in their feed')}
      {#each KINDS as o (o.k)}
        {@render toggle(o.k, o.label, o.hint, !prefs.activity)}
      {/each}
    </div>

    <h3>Songs</h3>
    <div class="group">
      {@render toggle('share_library', 'Share my library with friends', 'Friends can open, play and copy your songs')}
      {@render toggle('private_titles', 'Show titles of my private songs', 'Friends see "added Creep by Radiohead", without opening it', prefs.share_library)}
    </div>
    <p class="note">Turning something on shares it from now on, not what came before. Turning it off hides it straight away.</p>
    {#if error}<p class="err" role="alert">{error}</p>{/if}
    {#if !online}<p class="err">Offline: changes need the server.</p>{/if}
  {/if}
  <div class="foot"><button class="btn primary" onclick={onclose}>Done</button></div>
</Modal>

<style>
  .intro {
    margin: -4px 0 14px;
    color: var(--muted);
    font-size: 14px;
    line-height: 1.45;
  }
  h3 {
    margin: 16px 0 6px;
    color: var(--muted);
    font: 650 11.5px var(--font-ui);
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .group {
    border-radius: 14px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    cursor: pointer;
  }
  .row + .row {
    box-shadow: inset 0 1px 0 color-mix(in srgb, var(--line) 80%, transparent);
  }
  .row.off {
    opacity: 0.5;
    cursor: default;
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .txt b {
    font-size: 14.5px;
    font-weight: 600;
  }
  .txt span {
    color: var(--muted);
    font-size: 12.5px;
  }
  input[role='switch'] {
    appearance: none;
    flex: none;
    position: relative;
    width: 42px;
    height: 25px;
    margin: 0;
    border-radius: 999px;
    background: var(--line-strong);
    cursor: pointer;
    transition: background 0.15s;
  }
  input[role='switch']::after {
    content: '';
    position: absolute;
    top: 3px;
    left: 3px;
    width: 19px;
    height: 19px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.3);
    transition: transform 0.15s;
  }
  input[role='switch']:checked {
    background: var(--accent);
  }
  input[role='switch']:checked::after {
    transform: translateX(17px);
  }
  input[role='switch']:disabled {
    cursor: default;
  }
  input[role='switch']:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .note {
    margin: 12px 0 0;
    color: var(--muted);
    font-size: 12.5px;
    line-height: 1.4;
  }
  .err {
    margin: 10px 0 0;
    color: var(--danger);
    font-size: 13px;
  }
  .muted {
    color: var(--muted);
  }
  .foot {
    display: flex;
    justify-content: flex-end;
    margin-top: 16px;
  }
</style>
