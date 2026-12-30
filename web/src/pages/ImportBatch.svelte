<script lang="ts">
  // The window the bookmarklet opens from a UG tab page during an artist
  // import. The talking happens in lib/importbatch*.ts; this shows it.
  import { onDestroy } from 'svelte';
  import { batchReadiness, batchState as s } from '../lib/importbatch.svelte';
  import ArtistAvatar from '../components/ArtistAvatar.svelte';

  let readiness = $derived(batchReadiness());
  let done = $derived(s.received);
  let pct = $derived(s.total ? Math.min(100, Math.round((done / s.total) * 100)) : 0);
  let ok = $derived(s.created + s.updated);
  // UG's own cover while we don't have ours yet; it's the same picture the
  // UG page in the other window is showing.
  let cover = $derived(typeof s.artist?.image === 'string' && /^https:\/\//.test(s.artist.image) ? s.artist.image : '');

  // Opened by hand rather than from the bookmark: say so after a moment.
  let lonely = $state(false);
  const t = setTimeout(() => (lonely = !s.connected), 4000);
  onDestroy(() => clearTimeout(t));

  $effect(() => {
    document.title = s.artist ? `${s.ended ? 'Imported' : 'Importing'} ${s.artist.name} — Tabernacle` : 'Import — Tabernacle';
  });
  const close = () => window.close();
</script>

<div class="wrap">
  <div class="brand"><img src="/logo-64.png" alt="" width="26" height="26" /> Tabernacle</div>

  {#if !s.artist}
    <div class="panel center">
      {#if readiness === 'offline'}
        <h1>You're offline</h1>
        <p class="muted">Importing needs a connection to Tabernacle. The Ultimate Guitar tab will wait and carry on once it's back.</p>
      {:else if s.connected}
        <div class="spinner" aria-hidden="true"></div>
        <h1>Connected</h1>
        <p class="muted">Waiting for the Ultimate Guitar tab to start…</p>
      {:else}
        <div class="spinner" aria-hidden="true"></div>
        <h1>Waiting for Ultimate Guitar</h1>
        {#if lonely}
          <p class="muted">
            This window is opened by the <b>Send to Tabernacle</b> bookmark from a tab page on Ultimate Guitar, during an artist
            import. See <a href="/import" target="_blank">Import</a> for how it works.
          </p>
        {/if}
      {/if}
    </div>
  {:else}
    <div class="panel">
      <div class="head">
        <ArtistAvatar name={s.artist.name} src={cover} size={64} />
        <div>
          <div class="label">{s.ended ? (s.cancelled ? 'Import cancelled' : 'Import finished') : 'Importing from Ultimate Guitar'}</div>
          <h1>{s.artist.name}</h1>
        </div>
      </div>

      <div class="count">
        <b>{done}</b><span class="muted"> of {s.total}</span>
        {#if !s.ended}<span class="muted pct">{pct}%</span>{/if}
      </div>
      <div class="bar" class:done={s.ended}><i style:width="{s.ended ? 100 : pct}%"></i></div>
      <div class="stats">
        <span>{s.created} new</span>
        {#if s.updated}<span>{s.updated} updated</span>{/if}
        {#if s.failed.length}<span class="bad">{s.failed.length} failed</span>{/if}
        {#if s.remaining.length}<span class="bad">{s.remaining.length} not fetched</span>{/if}
      </div>

      {#if s.error && !s.ended}
        <p class="warn">Trouble saving: {s.error}. The Ultimate Guitar tab will try again.</p>
      {/if}
      {#if readiness === 'offline' && !s.ended}
        <p class="warn">You're offline. The import will continue when the connection is back.</p>
      {/if}

      {#if s.ended}
        <div class="summary">
          <p>
            {#if s.cancelled}Stopped early.{:else}All done.{/if}
            {ok}
            {ok === 1 ? 'song is' : 'songs are'} in your library{#if s.updated}&nbsp;({s.updated} refreshed){/if}.
          </p>
          {#if s.failed.length || s.remaining.length}
            <p class="muted small">
              These didn't come in. Open one on Ultimate Guitar and use the bookmark there, or run the artist import again later.
              They're also listed on the artist page.
            </p>
            <ul class="fails">
              {#each [...s.failed, ...s.remaining] as f, i (i)}
                <li>
                  {#if f.url}<a href={f.url} target="_blank" rel="noreferrer">{f.song || 'Tab ' + f.ug_id}</a>{:else}<span
                      >{f.song || 'Tab ' + f.ug_id}</span
                    >{/if}
                  <span class="why">{f.error}</span>
                </li>
              {/each}
            </ul>
          {/if}
          <div class="actions">
            {#if s.artistId}<a class="btn primary" href="/artists/{s.artistId}" target="_blank">Open artist page</a>{/if}
            <button class="btn" onclick={close}>Close window</button>
          </div>
        </div>
      {:else}
        <p class="muted small keep">Keep the Ultimate Guitar tab open; it fetches one song every couple of seconds.</p>
      {/if}

      {#if s.recent.length}
        <h2>{s.ended ? 'Last imported' : 'Just imported'}</h2>
        <ul class="recent">
          {#each s.recent as r (r.id + r.type)}
            <li>
              <a href="/song/{r.id}" target="_blank">{r.title}</a>
              {#if r.type}<span class="type">{r.type}</span>{/if}
              {#if r.updated}<span class="muted small">updated</span>{/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</div>

<style>
  .wrap {
    max-width: 520px;
    margin: 0 auto;
    padding: 18px 18px 40px;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 650;
    color: var(--muted);
    margin-bottom: 14px;
  }
  .brand img {
    border-radius: 50%;
  }
  .panel {
    background: var(--surface);
    border-radius: 18px;
    padding: 22px 22px 20px;
    box-shadow: 0 10px 40px rgb(0 0 0 / 0.18);
  }
  .center {
    text-align: center;
    padding: 40px 26px;
  }
  .center h1 {
    font-size: 20px;
    margin-top: 14px;
  }
  .spinner {
    width: 34px;
    height: 34px;
    margin: 0 auto;
    border-radius: 50%;
    border: 3px solid var(--surface-2);
    border-top-color: var(--accent);
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .head {
    display: flex;
    align-items: center;
    gap: 16px;
    margin-bottom: 20px;
  }
  .label {
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--accent);
  }
  .head h1 {
    font-size: 24px;
    margin: 2px 0 0;
  }
  .count {
    font-size: 15px;
  }
  .count b {
    font-size: 28px;
    letter-spacing: -0.02em;
  }
  .pct {
    float: right;
    margin-top: 12px;
    font-size: 13px;
  }
  .bar {
    height: 8px;
    border-radius: 999px;
    background: var(--surface-2);
    overflow: hidden;
    margin: 8px 0 10px;
  }
  .bar i {
    display: block;
    height: 100%;
    border-radius: 999px;
    background: var(--accent);
    transition: width 0.4s ease;
  }
  .stats {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    font-size: 13.5px;
    color: var(--muted);
  }
  .bad {
    color: var(--danger);
  }
  .warn {
    margin: 14px 0 0;
    padding: 9px 12px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    color: var(--danger);
    font-size: 13.5px;
  }
  .keep {
    margin: 16px 0 0;
  }
  .small {
    font-size: 13px;
  }
  .summary {
    margin-top: 18px;
  }
  .summary p {
    margin: 0 0 8px;
  }
  .fails {
    list-style: none;
    margin: 0 0 6px;
    padding: 4px 12px;
    border-radius: 12px;
    background: color-mix(in srgb, var(--danger) 8%, var(--surface-2));
    max-height: 200px;
    overflow: auto;
  }
  .fails li {
    padding: 6px 0;
    font-size: 13.5px;
  }
  .fails a {
    color: var(--accent);
    font-weight: 500;
  }
  .why {
    display: block;
    font-size: 12px;
    color: var(--muted);
  }
  .actions {
    display: flex;
    gap: 8px;
    margin-top: 16px;
  }
  .actions .btn {
    height: 36px;
    padding: 0 16px;
  }
  h2 {
    margin: 24px 0 6px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .recent {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .recent li {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 0;
    font-size: 14px;
  }
  .recent a {
    text-decoration: none;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .recent a:hover {
    color: var(--accent);
  }
  .type {
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--surface-2);
    font-size: 11.5px;
    color: var(--muted);
    white-space: nowrap;
  }
</style>
