<script lang="ts">
  // The band session's home: join code and QR, who's here, and the controls.
  import Modal from '../Modal.svelte';
  import Icon from '../Icon.svelte';
  import Avatars from './Avatars.svelte';
  import QRCode from './QRCode.svelte';
  import {
    band,
    cue,
    end,
    handoff,
    inviteGroup,
    uninviteGroup,
    isGuest,
    isLeader,
    leave,
    setAllowGuests,
    setFollowing,
    setFollowKey,
  } from '../../lib/band/band.svelte';
  import { prettyCode, type BandMember } from '../../lib/band/logic';
  import { api, type Group } from '../../lib/api';
  import GroupAvatar from '../bands/GroupAvatar.svelte';

  let s = $derived(band.session);
  let leader = $derived(isLeader());
  let guest = $derived(isGuest());
  let joinURL = $derived(s ? `${location.origin}/join/${s.code}` : '');
  let error = $state('');
  let busy = $state(false);
  let copied = $state(false);

  async function act(f: () => Promise<unknown>) {
    busy = true;
    error = '';
    try {
      await f();
    } catch (e) {
      error = (e as Error).message;
    }
    busy = false;
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(joinURL);
      copied = true;
      setTimeout(() => (copied = false), 1600);
    } catch {}
  }

  function where(m: BandMember): string {
    if (m.leader) return m.connected ? 'Leading' : 'Leading · offline';
    if (!m.connected) return 'Offline';
    if (m.following) return 'Following';
    if (m.pos >= 0) return `Browsing · ${m.pos + 1}. ${band.titles[m.pos] ?? 'another song'}`;
    return 'Browsing';
  }

  const close = () => (band.panel = false);

  // Bands I'm in, for the leader to invite (members get a "Live now" banner).
  let groups = $state<Group[]>([]);
  let note = $state('');
  $effect(() => {
    if (leader && !guest)
      api.listGroups().then(
        (g) => (groups = g),
        () => {},
      );
  });
  let invited = $derived(new Set(s?.groups ?? []));
  const invite = (g: Group) =>
    act(async () => {
      const r = await inviteGroup(g.id);
      note = r.shared ? `Shared “${s?.setlist_name}” with ${g.name} so they can join.` : '';
    });
  const uninvite = (g: Group) => act(() => uninviteGroup(g.id));
</script>

{#if s}
  <Modal title="Band session · {s.setlist_name}" onclose={close} width={460} z={320}>
    <div class="join">
      <div class="code-side">
        <div class="label">Join code</div>
        <div class="code">{prettyCode(s.code)}</div>
        <p class="muted small">
          Others open this setlist and tap <b>Join</b>, scan the code, or enter it under Setlists.
          {#if s.allow_guests}Guests without an account can join read-only.{/if}
        </p>
        <button class="btn ghost copy" onclick={copy}><Icon name="link" size={14} /> {copied ? 'Copied' : 'Copy link'}</button>
      </div>
      <QRCode text={joinURL} size={150} />
    </div>

    <section>
      <div class="sec-head">
        <span>In the band</span>
        <Avatars members={s.members} size={22} />
      </div>
      <ul class="members">
        {#each s.members as m (m.id)}
          <li class:off={!m.connected}>
            <span class="who">
              <b>{m.name}</b>{#if m.id === band.you}<span class="muted"> · you</span>{/if}
              <span class="where" class:lead={m.leader}>{#if m.leader}<Icon name="crown" size={11} />{/if}{where(m)}</span>
            </span>
            {#if leader && !m.leader && !m.guest && m.connected}
              <button class="btn ghost sm" disabled={busy} onclick={() => act(() => handoff(m.id))}>Make leader</button>
            {/if}
          </li>
        {/each}
      </ul>
    </section>

    {#if !leader}
      <section class="opts">
        <div class="opt">
          <span>Follow {s.leader_name}</span>
          <div class="seg" role="radiogroup" aria-label="Follow the leader">
            <button role="radio" aria-checked={band.following} class:on={band.following} onclick={() => setFollowing(true)}>On</button>
            <button role="radio" aria-checked={!band.following} class:on={!band.following} onclick={() => setFollowing(false)}>Off</button>
          </div>
        </div>
        <div class="opt">
          <span>Play in the leader's key <span class="muted small">· your capo still applies</span></span>
          <div class="seg" role="radiogroup" aria-label="Follow the leader's key">
            <button role="radio" aria-checked={band.followKey} class:on={band.followKey} onclick={() => setFollowKey(true)}>On</button>
            <button role="radio" aria-checked={!band.followKey} class:on={!band.followKey} onclick={() => setFollowKey(false)}>Off</button>
          </div>
        </div>
      </section>
    {:else}
      <section class="opts">
        <div class="opt">
          <span>Cue the band</span>
          <span class="row">
            <button class="btn sm" disabled={busy} onclick={() => act(() => cue('countin'))}>Count in</button>
            <button class="btn sm" disabled={busy} onclick={() => act(() => cue('next'))}>Next song</button>
          </span>
        </div>
        <div class="opt">
          <span>Guests <span class="muted small">· through the setlist's public link, read-only</span></span>
          <div class="seg" role="radiogroup" aria-label="Allow guests">
            <button role="radio" aria-checked={!s.allow_guests} class:on={!s.allow_guests} disabled={busy} onclick={() => act(() => setAllowGuests(false))}>Off</button>
            <button role="radio" aria-checked={s.allow_guests} class:on={s.allow_guests} disabled={busy} onclick={() => act(() => setAllowGuests(true))}>On</button>
          </div>
        </div>
        <p class="muted small tip">Your page turns, pedal presses and song changes move everyone who's following.</p>
      </section>
      {#if groups.length}
        <section class="bands">
          <div class="sec-head"><span>Invite a band</span></div>
          <p class="muted small tip">Everyone in the band sees “Live now” and joins with one tap, no code needed.</p>
          <ul>
            {#each groups as g (g.id)}
              <li>
                <GroupAvatar group={g} size={26} />
                <span class="gname">{g.name}</span>
                {#if invited.has(g.id)}
                  <span class="ok">Invited</span>
                  <button class="btn ghost sm" disabled={busy} onclick={() => uninvite(g)}>Undo</button>
                {:else}
                  <button class="btn sm" disabled={busy} onclick={() => invite(g)}>Invite</button>
                {/if}
              </li>
            {/each}
          </ul>
          {#if note}<p class="muted small tip">{note}</p>{/if}
        </section>
      {/if}
    {/if}

    {#if error}<p class="err">{error}</p>{/if}

    <div class="foot">
      {#if leader}
        <button class="btn ghost danger" disabled={busy} onclick={() => act(end)}>End session</button>
      {:else}
        <button class="btn ghost" onclick={leave}>{guest ? 'Leave' : 'Leave session'}</button>
      {/if}
      <span class="spacer"></span>
      <button class="btn primary" onclick={close}>Done</button>
    </div>
  </Modal>
{/if}

<style>
  .join {
    display: flex;
    gap: 18px;
    align-items: center;
    padding: 14px;
    border-radius: 12px;
    background: var(--surface-2);
  }
  .code-side {
    flex: 1;
    min-width: 0;
  }
  .label {
    font: 600 11px var(--font-ui);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .code {
    font: 700 30px/1.15 var(--font-mono);
    letter-spacing: 0.06em;
    color: var(--accent);
    margin: 2px 0 6px;
  }
  .small {
    font-size: 12.5px;
  }
  .join p {
    margin: 0 0 8px;
    line-height: 1.45;
  }
  .copy {
    margin-left: -10px;
  }
  section {
    margin-top: 18px;
  }
  .sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font: 600 13px var(--font-ui);
    margin-bottom: 6px;
    --avatar-gap: var(--surface);
  }
  .members {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 220px;
    overflow: auto;
  }
  .members li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 10px;
    border-radius: 8px;
  }
  .members li:nth-child(odd) {
    background: color-mix(in srgb, var(--surface-2) 55%, transparent);
  }
  .members li.off {
    opacity: 0.6;
  }
  .who {
    flex: 1;
    min-width: 0;
    font-size: 14px;
  }
  .where {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .where.lead {
    color: var(--accent);
  }
  .btn.sm {
    height: 28px;
    font-size: 12.5px;
  }
  .opts {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .opt {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: 14px;
  }
  .row {
    display: flex;
    gap: 6px;
  }
  .tip {
    margin: 0;
  }
  .seg {
    display: inline-flex;
    padding: 3px;
    gap: 2px;
    border-radius: 10px;
    background: var(--surface-2);
    flex: none;
  }
  .seg button {
    all: unset;
    height: 26px;
    padding: 0 12px;
    border-radius: 7px;
    font: 600 12.5px/26px var(--font-ui);
    color: var(--muted);
    cursor: pointer;
  }
  .seg button:hover {
    color: var(--text);
  }
  .seg button.on {
    background: var(--bg);
    color: var(--text);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  }
  .seg button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .bands ul {
    list-style: none;
    margin: 8px 0 0;
    padding: 0;
  }
  .bands li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 5px 0;
    font-size: 14px;
  }
  .gname {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ok {
    color: var(--accent);
    font-size: 12.5px;
    font-weight: 600;
  }
  .err {
    color: var(--danger);
    font-size: 13px;
  }
  .foot {
    display: flex;
    align-items: center;
    margin-top: 18px;
  }
  .spacer {
    flex: 1;
  }
  @media (max-width: 460px) {
    .join {
      flex-direction: column-reverse;
      align-items: stretch;
    }
    .join :global(.qr) {
      align-self: center;
    }
  }
</style>
