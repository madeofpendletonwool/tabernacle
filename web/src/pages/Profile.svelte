<script lang="ts">
  // /u/<username>: a person. Who they are, the bands we're both in, the
  // songs of theirs I can open, what they've been up to (what they share),
  // their favourite artists, and the songs we both know.
  import { untrack } from 'svelte';
  import { api, personName, type FeedCard, type Profile } from '../lib/api';
  import { auth } from '../lib/auth.svelte';
  import * as data from '../lib/offline/data.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import { relTime } from '../lib/home';
  import { typeLabel } from '../lib/library';
  import { friendAction } from '../lib/social';
  import { refreshCounts } from '../lib/social.svelte';
  import Icon from '../components/Icon.svelte';
  import Avatar from '../components/social/Avatar.svelte';
  import FeedCardView from '../components/social/FeedCardView.svelte';
  import GroupAvatar from '../components/bands/GroupAvatar.svelte';
  import ArtistAvatar from '../components/ArtistAvatar.svelte';
  import PrivacySheet from '../components/social/PrivacySheet.svelte';

  let { username }: { username: string } = $props();
  const me = auth.user!.id;
  let p = $state<Profile | null>(null);
  let cached = $state(false);
  let error = $state('');
  let busy = $state(false);
  let privacy = $state(false);
  let now = $state(new Date());
  let online = $derived(canReachServer());

  function load() {
    data
      .profile(username, (x, c) => {
        p = x;
        cached = c;
        error = '';
        now = new Date();
      })
      .catch((e) => (error = (e as Error).message));
  }
  load();
  const seen = data.net.revision;
  $effect(() => {
    if (data.net.revision !== seen) untrack(load);
  });

  let action = $derived(p ? friendAction(p.status) : null);
  async function doAction() {
    if (!p || !action?.act) return;
    if (action.act === 'unfriend' && !confirm(`Unfriend ${personName(p)}?`)) return;
    busy = true;
    try {
      if (action.act === 'request' || action.act === 'accept') await api.befriend(p.id);
      else await api.unfriend(p.id);
      load();
      void refreshCounts();
    } catch (e) {
      alert((e as Error).message);
    }
    busy = false;
  }
  async function decline() {
    if (!p) return;
    busy = true;
    try {
      await api.unfriend(p.id);
      load();
      void refreshCounts();
    } catch {}
    busy = false;
  }
  function changed(c: FeedCard) {
    if (p) p = { ...p, activity: p.activity.map((x) => (x.id === c.id ? c : x)) };
  }
  let self = $derived(p?.status === 'self');
  const notFound = (e: string) => /not found/i.test(e);
</script>

<div class="page prof">
  {#if error && !p}
    <p class="empty">{notFound(error) ? 'No one by that name here.' : "Couldn't load this profile: " + error}</p>
  {:else if !p}
    <div class="sk hero" aria-hidden="true"></div>
  {:else}
    {#if cached && !online}
      <p class="offline"><Icon name="cloud-off" size={14} /> Offline · showing what was saved on this device.</p>
    {/if}
    <header class="hero">
      <Avatar person={p} size={84} ring={p.status === 'friends'} />
      <div class="hn">
        <h1>{personName(p)}</h1>
        <p class="muted">
          @{p.username}{p.status === 'friends' && p.since ? ` · friends since ${new Date(p.since).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}` : ''}
        </p>
        <div class="acts">
          {#if self}
            <button class="btn" onclick={() => (privacy = true)} disabled={!online}><Icon name="lock" size={14} /> Privacy</button>
            <span class="muted small">This is how friends see you.</span>
          {:else if action?.act}
            <button
              class="btn"
              class:primary={p.status === 'none' || p.status === 'incoming'}
              class:on={p.status === 'friends'}
              onclick={doAction}
              disabled={!online || busy}
            >
              <Icon name={p.status === 'friends' ? 'user-check' : 'user-plus'} size={14} />
              {action.label}
            </button>
            {#if p.status === 'incoming'}<button class="btn ghost" onclick={decline} disabled={!online || busy}>Decline</button>{/if}
            {#if p.status === 'friends'}<span class="muted small">Tap to unfriend</span>{/if}
          {/if}
        </div>
      </div>
    </header>

    {#if p.bands.length}
      <div class="bands">
        {#each p.bands as b (b.id)}
          <a class="band" href="/bands/{b.id}"><GroupAvatar group={b} size={24} />{b.name}</a>
        {/each}
      </div>
    {/if}

    <div class="cols">
      <div class="col">
        {#if p.both_know.length}
          <section>
            <h2>Songs you both know <span class="muted">· {p.both_count}</span></h2>
            <div class="chips">
              {#each p.both_know as s (s.my_id)}
                <a class="chip" href="/song/{s.my_id}"><b>{s.title}</b>{s.artist ? ` · ${s.artist}` : ''}</a>
              {/each}
            </div>
          </section>
        {/if}

        <section>
          <h2>Recent activity</h2>
          {#if p.activity.length}
            <div class="cards">
              {#each p.activity as c (c.id)}<FeedCardView card={c} {me} {now} {online} onchange={changed} />{/each}
            </div>
          {:else}
            <p class="muted small">
              {self ? 'Nothing yet. Friends see what you add, star and plan here (see Privacy).' : p.status === 'friends' ? 'Nothing shared lately.' : `Be friends with ${personName(p)} to see what they're playing.`}
            </p>
          {/if}
        </section>
      </div>

      <div class="col side">
        {#if p.top_artists.length}
          <section>
            <h2>Plays most</h2>
            <div class="artists">
              {#each p.top_artists as a (a.name)}
                <a class="artist" href={a.id ? `/artists/${a.id}` : `/library?q=${encodeURIComponent(a.name)}`}>
                  <ArtistAvatar name={a.name} src={a.image} size={40} />
                  <span><b>{a.name}</b><span class="muted">{a.count} {a.count === 1 ? 'song' : 'songs'}</span></span>
                </a>
              {/each}
            </div>
          </section>
        {/if}

        <section>
          <h2>{self ? 'Your library' : 'Songs you can open'} {#if p.library_count}<span class="muted">· {p.library_count}</span>{/if}</h2>
          {#if p.library.length}
            <div class="songs">
              {#each p.library as s (s.id)}
                <a class="song" href="/song/{s.id}">
                  <b>{s.title}</b>
                  <span class="muted">{s.artist || 'Unknown artist'}{s.type ? ' · ' + typeLabel(s.type) : ''} · {relTime(s.created_at, now)}</span>
                </a>
              {/each}
            </div>
          {:else}
            <p class="muted small">
              {self ? 'Nothing yet.' : p.status === 'friends' ? `${personName(p)} doesn't share their library with friends.` : 'Nothing shared with you.'}
            </p>
          {/if}
        </section>
      </div>
    </div>
  {/if}
</div>

{#if privacy}<PrivacySheet onclose={() => ((privacy = false), load())} />{/if}

<style>
  .hero {
    display: flex;
    align-items: center;
    gap: 22px;
    margin: 8px 0 18px;
  }
  .hn {
    min-width: 0;
  }
  .hn h1 {
    margin: 0;
    font-size: 28px;
    letter-spacing: -0.02em;
    overflow-wrap: anywhere;
  }
  .hn p {
    margin: 2px 0 0;
    font-size: 14px;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
  }
  .acts .btn {
    border-radius: 999px;
  }
  .muted {
    color: var(--muted);
  }
  .small {
    font-size: 13.5px;
  }
  .offline {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 13px;
  }
  .bands {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 22px;
  }
  .band {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 34px;
    padding: 0 12px 0 5px;
    border-radius: 999px;
    background: var(--surface-2);
    color: inherit;
    font-size: 13.5px;
    font-weight: 550;
    text-decoration: none;
  }
  .cols {
    display: grid;
    grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
    gap: 0 36px;
    align-items: start;
  }
  section {
    margin-bottom: 28px;
    min-width: 0;
  }
  h2 {
    margin: 0 0 12px;
    font-size: 17px;
    letter-spacing: -0.01em;
  }
  h2 .muted {
    font-weight: 500;
  }
  .cards {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    max-width: 100%;
    padding: 7px 12px;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--muted);
    font-size: 13px;
    text-decoration: none;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chip b {
    color: var(--text);
    font-weight: 600;
  }
  .artists {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .artist {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 8px;
    margin: 0 -8px;
    border-radius: 12px;
    color: inherit;
    text-decoration: none;
  }
  .artist:hover,
  .song:hover {
    background: var(--surface);
  }
  .artist > span {
    display: flex;
    flex-direction: column;
    font-size: 14px;
  }
  .artist .muted {
    font-size: 12.5px;
  }
  .songs {
    display: flex;
    flex-direction: column;
  }
  .song {
    display: flex;
    flex-direction: column;
    padding: 8px 10px;
    margin: 0 -10px;
    border-radius: 12px;
    color: inherit;
    text-decoration: none;
  }
  .song b {
    font-size: 14px;
    font-weight: 600;
  }
  .song .muted,
  .song b {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .song .muted {
    font-size: 12.5px;
  }
  .sk.hero {
    height: 100px;
    border-radius: 20px;
    background: var(--surface);
  }
  @media (max-width: 820px) {
    .cols {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (max-width: 640px) {
    .hero {
      gap: 16px;
    }
    .hero :global(.av) {
      --sz: 68px !important;
    }
    .hn h1 {
      font-size: 23px;
    }
  }
</style>
