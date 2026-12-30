<script lang="ts">
  // Server settings. A value saved here wins over the environment's; "Use
  // the default" removes it. Secrets stay in the environment and only show
  // whether they're set.
  import { api } from '../../lib/api';
  import { auth } from '../../lib/auth.svelte';
  import { sourceLabel, type ServerSettings, type SettingsResponse } from '../../lib/admin';

  let data = $state<SettingsResponse | null>(null);
  let error = $state('');
  let saving = $state('');

  async function load() {
    try {
      data = await api.adminSettings();
    } catch (e) {
      error = (e as Error).message;
    }
  }
  load();

  async function set(key: keyof ServerSettings, value: boolean | null) {
    saving = key;
    error = '';
    try {
      data = await api.patchSettings({ [key]: value });
      if (key === 'allow_signup') auth.signup = data.settings.allow_signup.value;
      if (key === 'members_can_invite' && !auth.user?.is_admin) auth.can_invite = data.settings.members_can_invite.value;
    } catch (e) {
      error = (e as Error).message;
    }
    saving = '';
  }

  const ROWS: { key: keyof ServerSettings; title: string; help: string }[] = [
    {
      key: 'allow_signup',
      title: 'Open sign-up',
      help: 'Anyone who can reach this server can make an account from the sign-in screen. Off: only admins add people, or people with an invite link.',
    },
    {
      key: 'members_can_invite',
      title: 'Members can invite people',
      help: 'Everyone, not just admins, can make invite links (they can’t make admins, and only add people to bands they run).',
    },
  ];
</script>

{#if error}<p class="err" role="alert">{error}</p>{/if}

{#if !data}
  {#if !error}<p class="muted">Loading…</p>{/if}
{:else}
  {@const env = data.env}
  <section class="card">
    <h3>Accounts</h3>
    {#each ROWS as r (r.key)}
      {@const s = data.settings[r.key]}
      <div class="row">
        <div class="txt">
          <b>{r.title}</b>
          <p class="help">{r.help}</p>
          <p class="src">
            <span class="srcpill {s.source}">{s.source === 'admin' ? 'Set here' : s.source === 'environment' ? 'Environment' : 'Default'}</span>
            {sourceLabel(s)}
            {#if s.source === 'admin'}
              <button class="link" onclick={() => set(r.key, null)} disabled={!!saving}>Use the {s.fallback_source === 'environment' ? 'environment’s value' : 'default'}</button>
            {/if}
          </p>
        </div>
        <button
          class="switch"
          role="switch"
          aria-checked={s.value}
          aria-label={r.title}
          disabled={saving === r.key}
          onclick={() => set(r.key, !s.value)}><i></i></button
        >
      </div>
    {/each}
  </section>

  <section class="card">
    <h3>Configured in the environment</h3>
    <p class="help top">These are set where the server is started (docker-compose <code>.env</code>), so secrets never sit in the database or its backups. Change them there and restart.</p>
    <dl>
      <div>
        <dt>Single sign-on</dt>
        <dd>
          {#if env.oidc.configured}
            <span class="ok">On</span> · {env.oidc.name} at {env.oidc.issuer_host}<br />
            <span class="muted">
              New SSO users {env.oidc.auto_create ? 'get an account automatically' : 'need an invite or an admin'}{env.oidc.admin_group
                ? ` · admins: group “${env.oidc.admin_group}”`
                : ''} · client secret {env.oidc.secret_set ? 'set' : 'not set'}
            </span>
          {:else}<span class="muted">Not set up (TABERNACLE_OIDC_*)</span>{/if}
        </dd>
      </div>
      <div>
        <dt>Navidrome</dt>
        <dd>
          {#if env.navidrome.configured}<span class="ok">On</span> · {env.navidrome.host} as {env.navidrome.user} · password set
          {:else}<span class="muted">Not set up (TABERNACLE_NAVIDROME_*)</span>{/if}
        </dd>
      </div>
      <div>
        <dt>Tempo lookups</dt>
        <dd>
          {#if env.tempo.enabled}<span class="ok">On</span> · Deezer{env.tempo.getsongbpm_key ? ' + GetSongBPM (key set)' : ' only (no TABERNACLE_GETSONGBPM_KEY)'}
          {:else}<span class="muted">Off</span>{/if}
        </dd>
      </div>
      <div><dt>Artist details</dt><dd>{#if env.enrich}<span class="ok">On</span> · MusicBrainz and Wikipedia{:else}<span class="muted">Off</span>{/if}</dd></div>
      <div>
        <dt>Backups</dt>
        <dd>
          {env.backups.enabled ? `Nightly at ${env.backups.time}` : 'Manual only'} · {env.backups.dir}{env.backups.copy_dir ? ` · copy to ${env.backups.copy_dir}` : ''}
        </dd>
      </div>
      <div><dt>Public URL</dt><dd>{env.public_url || '—'}{env.trust_proxy ? ' · behind a proxy' : ''}</dd></div>
    </dl>
  </section>
{/if}

<style>
  .err {
    color: var(--danger);
    font-size: 14px;
  }
  .card {
    background: var(--surface);
    border-radius: 16px;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.06), 0 6px 24px rgb(0 0 0 / 0.05);
    padding: 16px 18px;
    margin-bottom: 14px;
  }
  h3 {
    margin: 0 0 6px;
    font-size: 14px;
    font-weight: 650;
  }
  .row {
    display: flex;
    align-items: flex-start;
    gap: 16px;
    padding: 12px 0;
  }
  .row + .row {
    border-top: 1px solid var(--line);
  }
  .txt {
    flex: 1;
    min-width: 0;
  }
  .txt b {
    font-size: 15px;
    font-weight: 600;
  }
  .help {
    margin: 2px 0 0;
    font-size: 13px;
    color: var(--muted);
    line-height: 1.45;
  }
  .help.top {
    margin-bottom: 12px;
  }
  .src {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    margin: 8px 0 0;
    font-size: 12.5px;
    color: var(--muted);
  }
  .srcpill {
    font-size: 11px;
    font-weight: 650;
    padding: 1px 8px;
    border-radius: 99px;
    background: var(--surface-2);
  }
  .srcpill.admin {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .link {
    all: unset;
    cursor: pointer;
    color: var(--accent);
    font-weight: 550;
  }
  .switch {
    flex: none;
    position: relative;
    width: 44px;
    height: 26px;
    margin-top: 2px;
    border: 0;
    border-radius: 99px;
    background: var(--line-strong);
    cursor: pointer;
    transition: background 0.15s;
  }
  .switch i {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.25);
    transition: transform 0.15s;
  }
  .switch[aria-checked='true'] {
    background: var(--accent);
  }
  .switch[aria-checked='true'] i {
    transform: translateX(18px);
  }
  .switch:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .switch:disabled {
    opacity: 0.6;
  }
  dl {
    margin: 0;
    display: flex;
    flex-direction: column;
  }
  dl div {
    display: grid;
    grid-template-columns: 150px 1fr;
    gap: 12px;
    padding: 9px 0;
    border-top: 1px solid var(--line);
    font-size: 13.5px;
  }
  dt {
    color: var(--muted);
  }
  dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .ok {
    color: var(--good);
    font-weight: 600;
  }
  code {
    font: 12px var(--font-mono);
  }
  @media (max-width: 640px) {
    dl div {
      grid-template-columns: 1fr;
      gap: 2px;
    }
  }
</style>
