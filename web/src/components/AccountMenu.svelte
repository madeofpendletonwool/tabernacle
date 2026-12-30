<script lang="ts">
  import { canReachServer, signOut } from '../lib/offline/data.svelte';
  import { auth, ssoHref } from '../lib/auth.svelte';
  import PasswordDialog from './PasswordDialog.svelte';
  import { router } from '../lib/router.svelte';
  import { prefs, savePrefs } from '../lib/settings.svelte';
  import type { Instrument } from '../lib/chorddb';
  import InstrumentSwitch from './InstrumentSwitch.svelte';
  import LibraryImportDialog from './LibraryImportDialog.svelte';
  import PrivacySheet from './social/PrivacySheet.svelte';
  import { profilePath } from '../lib/social';
  import { api } from '../lib/api';
  import { saveBlob } from '../lib/backups';
  import { playChord } from '../lib/audio/play';

  function setDefaultInstrument(v: Instrument) {
    prefs.instrument = v;
    savePrefs();
  }

  function setSound<K extends 'sound' | 'volume' | 'strum'>(key: K, v: (typeof prefs)[K]) {
    prefs[key] = v;
    savePrefs();
  }
  // Let people hear the level and style they picked.
  const preview = () => playChord('G', prefs.instrument);

  let open = $state(false);
  let pwOpen = $state(false);
  let importOpen = $state(false);
  let privacyOpen = $state(false);
  let exporting = $state(false);
  let exportError = $state('');

  async function downloadLibrary() {
    exporting = true;
    exportError = '';
    try {
      const { blob, name } = await api.exportLibrary();
      saveBlob(blob, name);
      open = false;
    } catch (e) {
      exportError = (e as Error).message;
    }
    exporting = false;
  }
  let root = $state<HTMLElement>();

  let user = $derived(auth.user!);
  let initial = $derived((user.display_name || user.username).trim().charAt(0).toUpperCase());

  function onDocClick(e: MouseEvent) {
    if (open && root && !root.contains(e.target as Node)) open = false;
  }

  async function logout() {
    open = false;
    // Also deletes this person's offline copy from the device.
    if (await signOut()) router.go('/', true);
  }
</script>

<svelte:document onclick={onDocClick} />
<svelte:window onkeydown={(e) => e.key === 'Escape' && (open = false)} />

<div class="account" bind:this={root}>
  <button class="trigger" onclick={() => (open = !open)} aria-haspopup="menu" aria-expanded={open} aria-label="Account: {user.display_name || user.username}" title={user.display_name || user.username}>
    <span class="avatar">{initial}{#if user.is_admin && auth.backup_warning}<i class="dot" title="Backups are failing"></i>{/if}</span>
  </button>
  {#if open}
    <div class="menu" role="menu">
      <div class="who">
        <b>{user.display_name || user.username}</b>
        <span>@{user.username}{user.is_admin ? ' · Admin' : ''}</span>
      </div>
      <button role="menuitem" onclick={() => ((open = false), (pwOpen = true))} disabled={!canReachServer()}>
        {user.has_password ? 'Change password' : 'Set a password'}
      </button>
      <a role="menuitem" href={profilePath(user)} onclick={() => (open = false)}>My profile</a>
      <button role="menuitem" onclick={() => ((open = false), (privacyOpen = true))} disabled={!canReachServer()}>Privacy</button>
      {#if auth.oidc.enabled && !user.oidc_linked && canReachServer()}
        <a role="menuitem" href={ssoHref()} rel="external">Link {auth.oidc.name}</a>
      {/if}
      {#if user.is_admin}
        <a role="menuitem" href="/admin" onclick={() => (open = false)} class:warn={auth.backup_warning}>
          Admin{#if auth.backup_warning}<span class="tag">Backups failing</span>{/if}
        </a>
        <a role="menuitem" href="/admin/invites" onclick={() => (open = false)}>Invite people</a>
      {:else if auth.can_invite}
        <a role="menuitem" href="/invites" onclick={() => (open = false)}>Invite people</a>
      {/if}
      <div class="div"></div>
      <button role="menuitem" onclick={downloadLibrary} disabled={!canReachServer() || exporting}>
        {exporting ? 'Preparing download…' : 'Download my library'}
      </button>
      <button role="menuitem" onclick={() => ((open = false), (importOpen = true))} disabled={!canReachServer()}>Restore from export…</button>
      {#if exportError}<p class="err">{exportError}</p>{/if}
      <div class="div"></div>
      <button role="menuitem" onclick={() => ((prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark'), savePrefs())}>
        {prefs.theme === 'dark' ? 'Light theme' : 'Dark theme'}
      </button>
      <div class="pref">
        <span>Default diagrams</span>
        <InstrumentSwitch value={prefs.instrument} onchange={setDefaultInstrument} size="sm" label="Default chord diagrams" />
      </div>
      <div class="pref">
        <div class="row">
          <span>Always simplify chords</span>
          <button
            class="switch"
            role="switch"
            aria-checked={prefs.simplify !== 'off'}
            aria-label="Always simplify chords"
            title="Songs you haven't set otherwise show Easy chords (basic major, minor and 7). Pick per song under View."
            onclick={() => ((prefs.simplify = prefs.simplify === 'off' ? 'easy' : 'off'), savePrefs())}><i></i></button
          >
        </div>
      </div>
      <div class="pref">
        <div class="row">
          <span>Tap a chord to hear it</span>
          <button
            class="switch"
            role="switch"
            aria-checked={prefs.sound}
            aria-label="Tap a chord to hear it"
            onclick={() => (setSound('sound', !prefs.sound), prefs.sound && preview())}><i></i></button
          >
        </div>
        {#if prefs.sound}
          <input
            class="volume"
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={prefs.volume}
            aria-label="Chord sound volume"
            oninput={(e) => setSound('volume', Number(e.currentTarget.value))}
            onchange={preview}
          />
          <div class="seg" role="radiogroup" aria-label="How chords are played">
            <button role="radio" aria-checked={prefs.strum === 'strum'} class:on={prefs.strum === 'strum'} onclick={() => (setSound('strum', 'strum'), preview())}
              >Strum</button
            >
            <button
              role="radio"
              aria-checked={prefs.strum === 'arpeggio'}
              class:on={prefs.strum === 'arpeggio'}
              onclick={() => (setSound('strum', 'arpeggio'), preview())}>Arpeggio</button
            >
          </div>
        {/if}
      </div>
      <div class="div"></div>
      <!-- On narrow phones the header has no room for the tools. -->
      <a role="menuitem" class="phone-only" href="/tuner" onclick={() => (open = false)}>Tuner</a>
      <a role="menuitem" class="phone-only" href="/metronome" onclick={() => (open = false)}>Metronome</a>
      <button role="menuitem" onclick={logout}>Sign out</button>
    </div>
  {/if}
</div>

{#if pwOpen}<PasswordDialog onclose={() => (pwOpen = false)} />{/if}
{#if importOpen}<LibraryImportDialog onclose={() => (importOpen = false)} />{/if}
{#if privacyOpen}<PrivacySheet onclose={() => (privacyOpen = false)} />{/if}

<style>
  .account {
    position: relative;
    align-self: center;
  }
  .trigger {
    all: unset;
    display: flex;
    align-items: center;
    padding: 4px;
    border-radius: 999px;
    cursor: pointer;
    transition: background 0.15s;
  }
  .trigger:hover,
  .trigger[aria-expanded='true'] {
    background: var(--surface-2);
  }
  .avatar {
    position: relative;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
    font: 700 12.5px var(--font-ui);
  }
  .dot {
    position: absolute;
    top: -1px;
    right: -1px;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--danger);
    box-shadow: 0 0 0 2px var(--bg);
  }
  .menu > a.warn {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .tag {
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    background: color-mix(in srgb, var(--danger) 14%, transparent);
    color: var(--danger);
  }
  .err {
    margin: 2px 10px 6px;
    font-size: 12.5px;
    color: var(--danger);
  }
  .menu {
    position: absolute;
    right: 0;
    top: calc(100% + 8px);
    z-index: 40;
    min-width: 220px;
    padding: 6px;
    /* Scrolls in a short window. */
    max-height: calc(100dvh - 72px - env(safe-area-inset-top));
    overflow-y: auto;
    overscroll-behavior: contain;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 12px;
    box-shadow: 0 14px 40px rgb(0 0 0 / 0.3);
  }
  .who {
    display: flex;
    flex-direction: column;
    padding: 8px 10px 10px;
    border-bottom: 1px solid var(--line);
    margin-bottom: 6px;
    font-size: 14px;
  }
  .who span {
    font-size: 12.5px;
    color: var(--muted);
  }
  .menu > button,
  .menu > a {
    all: unset;
    box-sizing: border-box;
    display: block;
    width: 100%;
    padding: 7px 10px;
    border-radius: 7px;
    font-size: 13.5px;
    cursor: pointer;
  }
  .menu > button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .menu > button:not(:disabled):hover,
  .menu > a:hover {
    background: var(--surface-2);
  }
  .pref {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 6px 10px 8px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .switch {
    all: unset;
    position: relative;
    width: 34px;
    height: 20px;
    border-radius: 999px;
    background: var(--line-strong);
    cursor: pointer;
    transition: background 0.15s;
    flex: none;
  }
  .switch i {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.25);
    transition: transform 0.15s;
  }
  .switch[aria-checked='true'] {
    background: var(--accent);
  }
  .switch[aria-checked='true'] i {
    transform: translateX(14px);
  }
  .switch:focus-visible,
  .seg button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .volume {
    width: 100%;
    margin: 2px 0;
    accent-color: var(--accent);
  }
  .seg {
    display: inline-flex;
    align-self: flex-start;
    padding: 3px;
    gap: 2px;
    border-radius: 10px;
    background: var(--surface-2);
  }
  .seg button {
    all: unset;
    height: 24px;
    padding: 0 9px;
    border-radius: 7px;
    font: 600 12px var(--font-ui);
    color: var(--muted);
    cursor: pointer;
  }
  .seg button.on {
    background: var(--bg);
    color: var(--text);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  }
  .div {
    height: 1px;
    background: var(--line);
    margin: 6px 0;
  }
  .phone-only {
    display: none !important;
  }
  @media (max-width: 420px) {
    .phone-only {
      display: block !important;
    }
  }
</style>
