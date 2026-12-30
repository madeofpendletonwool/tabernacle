<script lang="ts">
  // The admin dashboard's first tab: how the server is doing at a glance.
  import { api } from '../../lib/api';
  import { ago, backupDate, formatBytes } from '../../lib/backups';
  import { eventLabel, formatUptime, percent, type AdminEvent, type Stats } from '../../lib/admin';
  import WeekBars from './WeekBars.svelte';

  let stats = $state<Stats | null>(null);
  let events = $state<AdminEvent[]>([]);
  let error = $state('');
  let loading = $state(false);

  async function load() {
    loading = true;
    try {
      [stats, events] = await Promise.all([api.adminStats(), api.adminEvents(6)]);
      error = '';
    } catch (e) {
      error = (e as Error).message;
    }
    loading = false;
  }
  load();

  const INSTRUMENT: Record<string, string> = { guitar: 'Guitar', bass: 'Bass', ukulele: 'Ukulele', drums: 'Drums', other: 'Other' };
  let instMax = $derived(Math.max(1, ...(stats?.songs.by_instrument.map((c) => c.count) ?? [])));
  let backupState = $derived.by(() => {
    if (!stats) return { tone: '', text: '' };
    const b = stats.backups;
    if (b.error) return { tone: 'bad', text: b.error };
    if (b.warning) return { tone: 'bad', text: b.warning };
    if (!b.last_success) return { tone: 'warn', text: 'No backup yet' };
    return { tone: 'good', text: `Last good backup ${ago(b.last_success)}` };
  });
</script>

{#if error && !stats}
  <p class="empty">Couldn't load the stats: {error}</p>
{:else if !stats}
  <p class="muted loading">Loading…</p>
{:else}
  {@const s = stats}
  {@const integ = s.integrations}
  <section class="kpis" aria-label="At a glance">
    <a class="kpi" href="/admin/users">
      <span class="k">People</span>
      <b>{s.users.total}</b>
      <span class="sub">{s.users.active_7d} active this week · {s.users.active_30d} this month</span>
    </a>
    <a class="kpi" href="/library">
      <span class="k">Songs</span>
      <b>{s.songs.total}</b>
      <span class="sub">{s.songs.added_7d ? `+${s.songs.added_7d} this week` : 'none added this week'}</span>
    </a>
    <div class="kpi">
      <span class="k">Bands</span>
      <b>{s.bands.total}</b>
      <span class="sub">{s.band_sessions.live ? `${s.band_sessions.live} live now · ${s.band_sessions.connected} connected` : `${s.band_sessions.started} band sessions run`}</span>
    </div>
    <a class="kpi" href="/admin/invites">
      <span class="k">Invites</span>
      <b>{s.invites.active}</b>
      <span class="sub">active · {s.invites.joined} {s.invites.joined === 1 ? 'person' : 'people'} joined with one</span>
    </a>
  </section>

  <section class="charts">
    <div class="card"><WeekBars weeks={s.weeks} value={(w) => w.songs_added} label="Songs added per week" unit="songs" /></div>
    <div class="card"><WeekBars weeks={s.weeks} value={(w) => w.active_users} label="Active people per week" unit="people" /></div>
  </section>

  <section class="grid">
    <div class="card">
      <h3>Library</h3>
      <ul class="bars" aria-label="Songs by instrument">
        {#each s.songs.by_instrument as c (c.key)}
          <li>
            <span class="bl">{INSTRUMENT[c.key] ?? c.key}</span>
            <span class="track"><i style:width="{(c.count / instMax) * 100}%"></i></span>
            <span class="bn">{c.count}</span>
          </li>
        {:else}
          <li class="muted">No songs yet.</li>
        {/each}
      </ul>
      <dl>
        <div><dt>Artists</dt><dd>{s.artists.total}</dd></div>
        <div><dt>Setlists</dt><dd>{s.setlists.total}{#if s.setlists.upcoming_gigs}<span class="muted"> · {s.setlists.upcoming_gigs} upcoming gigs</span>{/if}</dd></div>
        <div><dt>Band members</dt><dd>{s.bands.members}</dd></div>
      </dl>
    </div>

    <div class="card">
      <h3>Imports</h3>
      <dl>
        <div><dt>From Ultimate Guitar this week</dt><dd>{s.imports.from_ug_7d}</dd></div>
        <div><dt>Tabs that didn't come in</dt><dd class:warn={s.imports.failures > 0}>{s.imports.failures}</dd></div>
      </dl>
      {#if s.imports.recent_failed_batches.length}
        <ul class="list">
          {#each s.imports.recent_failed_batches as b}
            <li><span>{b.owner || 'someone'} · {b.failures} missed</span><span class="muted">{ago(b.at)}</span></li>
          {/each}
        </ul>
      {/if}
    </div>

    <div class="card">
      <h3>Backups</h3>
      <p class="status {backupState.tone}"><i></i>{backupState.text}</p>
      <dl>
        <div><dt>Schedule</dt><dd>{s.backups.enabled ? 'Nightly' : 'Off (manual only)'}</dd></div>
        {#if s.backups.next_run}<div><dt>Next</dt><dd>{backupDate(s.backups.next_run)}</dd></div>{/if}
        <div><dt>Kept</dt><dd>{s.backups.count} · {formatBytes(s.storage.backups_bytes)}</dd></div>
      </dl>
      <a class="more" href="/admin/backups">Manage backups</a>
    </div>

    <div class="card">
      <h3>Storage</h3>
      <dl>
        <div><dt>Database</dt><dd>{formatBytes(s.storage.db_bytes + s.storage.wal_bytes)}</dd></div>
        <div><dt>Artist pictures</dt><dd>{formatBytes(s.storage.images_bytes)}</dd></div>
        <div><dt>Backups</dt><dd>{formatBytes(s.storage.backups_bytes)}</dd></div>
        {#if s.storage.audio_bytes !== undefined}
          <div>
            <dt>Recordings</dt>
            <dd>
              {formatBytes(s.storage.audio_bytes)} · {s.storage.audio_clips ?? 0}
              {s.storage.audio_clips === 1 ? 'clip' : 'clips'}{#if s.storage.audio_quota_bytes} · up to {formatBytes(s.storage.audio_quota_bytes)} a person{/if}
            </dd>
          </div>
          <div><dt>Notebook drafts</dt><dd>{s.storage.drafts ?? 0}</dd></div>
        {/if}
        <div><dt>Free disk</dt><dd>{s.storage.free_bytes == null ? '—' : formatBytes(s.storage.free_bytes)}</dd></div>
      </dl>
    </div>

    <div class="card">
      <h3>Integrations</h3>
      <ul class="integ">
        <li>
          <span class="dot" class:good={integ.navidrome.ok} class:bad={integ.navidrome.configured && !integ.navidrome.ok}></span>
          <span class="in">
            <b>Navidrome</b>
            <span class="muted">
              {#if !integ.navidrome.configured}Not set up
              {:else if integ.navidrome.ok}{integ.navidrome.version} · {percent(integ.navidrome.matched, s.songs.total)} of songs have a recording
              {:else}Can't reach it: {integ.navidrome.error}{/if}
            </span>
          </span>
        </li>
        {#if integ.youtube}
          {@const yt = integ.youtube}
          <li>
            <span class="dot" class:good={yt.key_set} class:bad={yt.key_set && yt.budget > 0 && yt.searches_today >= yt.budget}></span>
            <span class="in">
              <b>YouTube</b>
              <span class="muted">
                {#if yt.key_set}Key set · {yt.searches_today} of {yt.budget} searches today ({yt.units_today.toLocaleString()} of 10,000 units){:else}Pasted links only (no API key){/if}
                · {yt.videos} song{yt.videos === 1 ? '' : 's'} with a video
              </span>
            </span>
          </li>
        {/if}
        <li>
          <span class="dot" class:good={integ.tempo.enabled}></span>
          <span class="in">
            <b>Tempo lookups</b>
            <span class="muted">
              {integ.tempo.enabled ? (integ.tempo.getsongbpm_key ? 'Deezer + GetSongBPM' : 'Deezer only (no GetSongBPM key)') : 'Off'} ·
              BPM for {percent(integ.tempo.with_bpm, s.songs.total)}, length for {percent(integ.tempo.with_length, s.songs.total)}
            </span>
          </span>
        </li>
        <li>
          <span class="dot" class:good={integ.search.ok} class:bad={!integ.search.ok}></span>
          <span class="in">
            <b>Search index</b>
            <span class="muted">{integ.search.ok ? `All ${integ.search.indexed} songs indexed` : `${integ.search.indexed} of ${s.songs.total} songs indexed`}</span>
          </span>
        </li>
        <li>
          <span class="dot" class:good={integ.enrich}></span>
          <span class="in"><b>Artist details</b><span class="muted">{integ.enrich ? `${s.artists.enriched} of ${s.artists.total} looked up` : 'Off'}</span></span>
        </li>
        <li>
          <span class="dot" class:good={integ.oidc.configured}></span>
          <span class="in"><b>Single sign-on</b><span class="muted">{integ.oidc.configured ? integ.oidc.name : 'Not set up'}</span></span>
        </li>
      </ul>
    </div>

    <div class="card">
      <h3>Recent activity</h3>
      <ul class="list">
        {#each events as ev (ev.id)}
          <li class="ev"><span><b>{eventLabel(ev.kind)}</b> <span class="muted">{ev.detail}</span></span><span class="muted when">{ago(ev.at)}</span></li>
        {:else}
          <li class="muted">Nothing yet.</li>
        {/each}
      </ul>
      <a class="more" href="/admin/activity">All activity</a>
    </div>
  </section>

  <footer class="build">
    <span>Tabernacle {s.build.version}{s.build.commit ? ` (${s.build.commit})` : ''}</span>
    <span>up {formatUptime(s.build.uptime_sec)}</span>
    <span>schema v{s.build.schema}</span>
    <span>SQLite {s.build.sqlite}</span>
    <span>{s.build.go_version}</span>
    <button class="btn ghost" onclick={load} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
  </footer>
{/if}

<style>
  .loading {
    padding: 24px 0;
  }
  .kpis {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px;
  }
  .kpi,
  .card {
    background: var(--surface);
    border-radius: 16px;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.06), 0 6px 24px rgb(0 0 0 / 0.05);
  }
  .kpi {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 14px 16px;
    text-decoration: none;
    min-width: 0;
    transition: transform 0.12s;
  }
  a.kpi:hover {
    transform: translateY(-1px);
  }
  .k {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--muted);
  }
  .kpi b {
    font-size: 30px;
    font-weight: 700;
    letter-spacing: -0.03em;
    line-height: 1.15;
  }
  .kpi .sub {
    font-size: 12.5px;
    color: var(--muted);
    line-height: 1.35;
  }
  .charts {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin-top: 12px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 12px;
    margin-top: 12px;
  }
  .card {
    padding: 16px 18px;
    min-width: 0;
  }
  h3 {
    margin: 0 0 10px;
    font-size: 14px;
    font-weight: 650;
  }
  dl {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  dl div {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 13.5px;
  }
  dt {
    color: var(--muted);
  }
  dd {
    margin: 0;
    font-weight: 550;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  dd.warn {
    color: var(--accent);
  }
  .bars {
    list-style: none;
    margin: 0 0 12px;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .bars li {
    display: grid;
    grid-template-columns: 64px 1fr 36px;
    align-items: center;
    gap: 10px;
    font-size: 13px;
  }
  .track {
    height: 8px;
    border-radius: 99px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .track i {
    display: block;
    height: 100%;
    border-radius: 99px;
    background: var(--accent);
  }
  .bn {
    text-align: right;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
  .list {
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: 13px;
  }
  .list li {
    display: flex;
    justify-content: space-between;
    gap: 10px;
  }
  .ev > span:first-child {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .ev b {
    font-weight: 600;
  }
  .when {
    flex: none;
    white-space: nowrap;
  }
  .more {
    display: inline-block;
    margin-top: 12px;
    font-size: 13px;
    font-weight: 550;
    color: var(--accent);
    text-decoration: none;
  }
  .status {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 10px;
    font-size: 13.5px;
    font-weight: 550;
  }
  .status i,
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--line-strong);
  }
  .status.good i,
  .dot.good {
    background: var(--good);
    box-shadow: 0 0 0 3px var(--good-soft);
  }
  .status.bad {
    color: var(--danger);
  }
  .status.bad i,
  .dot.bad {
    background: var(--danger);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--danger) 18%, transparent);
  }
  .status.warn i {
    background: var(--accent);
  }
  .integ {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 11px;
  }
  .integ li {
    display: flex;
    align-items: baseline;
    gap: 10px;
  }
  .integ .dot {
    transform: translateY(-1px);
  }
  .in {
    display: flex;
    flex-direction: column;
    min-width: 0;
    font-size: 13px;
    line-height: 1.4;
  }
  .in b {
    font-weight: 600;
  }
  .build {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 14px;
    margin-top: 18px;
    font-size: 12px;
    color: var(--muted);
  }
  .build .btn {
    margin-left: auto;
  }
  @media (max-width: 760px) {
    .kpis {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .charts {
      grid-template-columns: 1fr;
      gap: 10px;
    }
    .grid {
      grid-template-columns: 1fr;
      gap: 10px;
    }
    .kpi b {
      font-size: 26px;
    }
    .build .btn {
      margin-left: 0;
    }
  }
</style>
