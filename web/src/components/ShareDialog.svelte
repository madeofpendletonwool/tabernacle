<script lang="ts">
  import { untrack } from 'svelte';
  import { api, personName, type Group, type Person, type ShareKind, type SharePermission, type SharingInfo } from '../lib/api';
  import GroupAvatar from './bands/GroupAvatar.svelte';
  import { auth } from '../lib/auth.svelte';
  import Icon from './Icon.svelte';
  import Modal from './Modal.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';

  let {
    kind,
    id,
    name,
    onclose,
    onchange,
    draft = false,
  }: {
    kind: ShareKind;
    id: number;
    name: string;
    /** A song written here: people can be let in to comment and play on it without changing it. */
    draft?: boolean;
    onclose: () => void;
    /** Called with the new number of people + bands + link, for badges. */
    onchange?: (count: number) => void;
  } = $props();

  let info = $state<SharingInfo | null>(null);
  let error = $state('');
  let busy = $state(false);

  const load = () =>
    api.sharing(kind, id).then(
      (i) => (info = i),
      (e) => (error = e.message),
    );
  let online = $derived(canReachServer());
  // My bands, to share with in one go.
  let groups = $state<Group[]>([]);
  untrack(() => {
    if (!online) return;
    load();
    api.listGroups().then(
      (g) => (groups = g),
      () => {},
    );
  });

  $effect(() => {
    if (info) onchange?.(info.shares.length + info.groups.length + (info.link ? 1 : 0));
  });

  // ---- People picker ----
  let q = $state('');
  let results = $state<Person[]>([]);
  let permission = $state<SharePermission>(untrack(() => (draft ? 'suggest' : 'view')));
  let timer: ReturnType<typeof setTimeout>;
  $effect(() => {
    const term = q.trim();
    clearTimeout(timer);
    if (!term) {
      results = [];
      return;
    }
    timer = setTimeout(async () => {
      try {
        results = await api.people(term);
      } catch {
        results = [];
      }
    }, 150);
  });
  let candidates = $derived(results.filter((p) => !info?.shares.some((s) => s.user.id === p.id)));
  let unsharedGroups = $derived(groups.filter((g) => !info?.groups.some((x) => x.group.id === g.id)));
  let groupMatches = $derived.by(() => {
    const term = q.trim().toLocaleLowerCase();
    return term ? unsharedGroups.filter((g) => g.name.toLocaleLowerCase().includes(term)) : [];
  });
  const memberCount = (id: number) => groups.find((g) => g.id === id)?.member_count;

  async function run(fn: () => Promise<unknown>) {
    busy = true;
    error = '';
    try {
      await fn();
    } catch (e) {
      error = (e as Error).message;
    }
    busy = false;
  }

  const add = (p: Person) =>
    run(async () => {
      info = await api.share(kind, id, p.id, permission);
      q = '';
    });
  const change = (userId: number, perm: SharePermission) =>
    run(async () => {
      info = await api.share(kind, id, userId, perm);
    });
  const addGroup = (g: Group) =>
    run(async () => {
      info = await api.shareGroup(kind, id, g.id, permission);
      q = '';
    });
  const changeGroup = (gid: number, perm: SharePermission) =>
    run(async () => {
      info = await api.shareGroup(kind, id, gid, perm);
    });
  const removeGroup = (gid: number) =>
    run(async () => {
      await api.unshareGroup(kind, id, gid);
      if (info) info.groups = info.groups.filter((x) => x.group.id !== gid);
    });
  const remove = (userId: number) =>
    run(async () => {
      await api.unshare(kind, id, userId);
      if (info) info.shares = info.shares.filter((s) => s.user.id !== userId);
    });

  // ---- Public link ----
  let copied = $state(false);
  let linkURL = $derived(info?.link ? `${location.origin}/s/${info.link.token}` : '');
  const createLink = () =>
    run(async () => {
      const link = await api.createLink(kind, id);
      if (info) info.link = link;
    });
  const deleteLink = () =>
    run(async () => {
      if (!confirm('Turn off the link? Anyone who has it will no longer be able to open it.')) return;
      await api.deleteLink(kind, id);
      if (info) info.link = null;
    });
  async function copy() {
    await navigator.clipboard.writeText(linkURL);
    copied = true;
    setTimeout(() => (copied = false), 1800);
  }

  const initial = (p: Person) => personName(p).slice(0, 1).toUpperCase();
  const me = auth.user!;
</script>

{#snippet levels()}
  <option value="view">Can view</option>
  {#if draft}<option value="suggest">Can suggest</option>{/if}
  <option value="edit">Can edit</option>
{/snippet}

<Modal title="Share “{name}”" {onclose} width={460}>
  {#if !online}
    <p class="muted">Sharing needs a connection. You're offline.</p>
  {:else if !info && !error}
    <p class="muted">Loading…</p>
  {:else}
    <section>
      <div class="picker">
        <div class="search">
          <Icon name="search" size={15} />
          <!-- svelte-ignore a11y_autofocus -->
          <input bind:value={q} placeholder={groups.length ? 'Add people or bands' : 'Add people by name'} autofocus disabled={busy} />
          <select bind:value={permission} aria-label="Permission for new people">
            {@render levels()}
          </select>
        </div>
        {#if q.trim()}
          <div class="results">
            {#each groupMatches as g (g.id)}
              <button class="person" onclick={() => addGroup(g)} disabled={busy}>
                <GroupAvatar group={g} size={30} />
                <span class="who"><b>{g.name}</b><span class="muted">Band · {g.member_count} {g.member_count === 1 ? 'member' : 'members'}</span></span>
                <span class="add">Add</span>
              </button>
            {/each}
            {#each candidates as p (p.id)}
              <button class="person" onclick={() => add(p)} disabled={busy}>
                <span class="avatar">{initial(p)}</span>
                <span class="who"><b>{personName(p)}</b>{#if p.display_name}<span class="muted">@{p.username}</span>{/if}</span>
                <span class="add">Add</span>
              </button>
            {:else}
              {#if !groupMatches.length}<div class="none muted">No one matches “{q.trim()}”.</div>{/if}
            {/each}
          </div>
        {/if}
      </div>

      {#if unsharedGroups.length && !q.trim()}
        <div class="quick">
          <span class="muted">Share with a band:</span>
          {#each unsharedGroups.slice(0, 4) as g (g.id)}
            <button class="chip" onclick={() => addGroup(g)} disabled={busy} title="Share with everyone in {g.name}">
              <GroupAvatar group={g} size={20} />{g.name}<span class="plus">+</span>
            </button>
          {/each}
        </div>
      {/if}

      <ul class="access">
        <li>
          <span class="avatar">{personName(me).slice(0, 1).toUpperCase()}</span>
          <span class="who"><b>{personName(me)}</b><span class="muted">you</span></span>
          <span class="role muted">Owner</span>
        </li>
        {#each info?.groups ?? [] as x (x.group.id)}
          <li>
            <GroupAvatar group={x.group} size={30} />
            <span class="who"
              ><b>{x.group.name}</b><span class="muted"
                >{`Band${memberCount(x.group.id) ? ` · ${memberCount(x.group.id)} members` : ''}${x.member ? '' : " · you're not in it"}`}</span
              ></span
            >
            <select
              class="role"
              value={x.permission}
              onchange={(e) => changeGroup(x.group.id, (e.currentTarget as HTMLSelectElement).value as SharePermission)}
              disabled={busy || !x.member}
              aria-label="Permission for {x.group.name}"
            >
              {@render levels()}
            </select>
            <button class="x" onclick={() => removeGroup(x.group.id)} disabled={busy} aria-label="Stop sharing with {x.group.name}" title="Stop sharing with the band">×</button>
          </li>
        {/each}
        {#each info?.shares ?? [] as s (s.user.id)}
          <li>
            <span class="avatar">{initial(s.user)}</span>
            <span class="who"><b>{personName(s.user)}</b>{#if s.user.display_name}<span class="muted">@{s.user.username}</span>{/if}</span>
            <select
              class="role"
              value={s.permission}
              onchange={(e) => change(s.user.id, (e.currentTarget as HTMLSelectElement).value as SharePermission)}
              disabled={busy}
              aria-label="Permission for {personName(s.user)}"
            >
              {@render levels()}
            </select>
            <button class="x" onclick={() => remove(s.user.id)} disabled={busy} aria-label="Remove {personName(s.user)}" title="Remove access">×</button>
          </li>
        {/each}
      </ul>
      <p class="hint muted">
        {#if kind === 'setlist'}
          People can open every song in this setlist while it's in it. Editors can reorder it and add their own songs.
        {:else if draft}
          <b>Can view</b>: look and listen. <b>Can suggest</b>: comment, and record parts for you to say yes or no to. <b>Can edit</b>: change the song itself.
        {:else}
          Everyone keeps their own transpose, capo and favorites. Editors can change the song itself.
        {/if}
        {#if info?.groups.length}Sharing with a band includes whoever joins it later.{/if}
      </p>
    </section>

    <section class="link">
      <div class="link-head">
        <span class="link-icon" class:on={!!info?.link}><Icon name="link" size={15} /></span>
        <div>
          <b>Public link</b>
          <div class="muted small">
            {info?.link ? 'Anyone with the link can view, no account needed.' : 'Off. Only the people above can open it.'}
          </div>
        </div>
        {#if !info?.link}
          <button class="btn" onclick={createLink} disabled={busy}>Create link</button>
        {/if}
      </div>
      {#if info?.link}
        <div class="url">
          <input readonly value={linkURL} onfocus={(e) => (e.currentTarget as HTMLInputElement).select()} aria-label="Public link" />
          <button class="btn primary" onclick={copy}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
        <button class="btn ghost danger off" onclick={deleteLink} disabled={busy}>Turn off link</button>
      {/if}
    </section>

    {#if error}<p class="err">{error}</p>{/if}

    <div class="done">
      <button class="btn" onclick={onclose}>Done</button>
    </div>
  {/if}
</Modal>

<style>
  section + section {
    margin-top: 18px;
    padding-top: 16px;
    border-top: 1px solid var(--line);
  }
  .picker {
    position: relative;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 40px;
    padding: 0 4px 0 12px;
    border-radius: 10px;
    background: var(--surface-2);
    color: var(--muted);
  }
  .search:focus-within {
    box-shadow: 0 0 0 2px var(--accent-soft);
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    outline: none;
    color: var(--text);
    font-size: 14px;
  }
  select {
    border: 0;
    background: transparent;
    color: var(--text);
    font-size: 13px;
    padding: 6px 4px;
    border-radius: 6px;
    cursor: pointer;
  }
  select:hover {
    background: var(--hover);
  }
  .results {
    position: absolute;
    left: 0;
    right: 0;
    top: 46px;
    z-index: 5;
    padding: 6px;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: 10px;
    box-shadow: 0 12px 32px rgb(0 0 0 / 0.3);
    max-height: 240px;
    overflow: auto;
  }
  .person {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 7px 8px;
    border-radius: 8px;
    cursor: pointer;
  }
  .person:hover {
    background: var(--surface-2);
  }
  .person .add {
    color: var(--accent);
    font-size: 13px;
    font-weight: 600;
  }
  .none {
    padding: 8px;
    font-size: 13px;
  }
  .quick {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 10px;
    font-size: 12.5px;
  }
  .chip {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px 0 4px;
    border-radius: 999px;
    background: var(--surface-2);
    font-size: 13px;
    cursor: pointer;
  }
  .chip:hover {
    background: var(--hover);
  }
  .chip .plus {
    color: var(--accent);
    font-weight: 700;
  }
  .access {
    list-style: none;
    margin: 14px 0 0;
    padding: 0;
  }
  .access li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 0;
  }
  .avatar {
    width: 30px;
    height: 30px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 700;
    font-size: 13px;
  }
  .who {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.25;
    font-size: 14px;
  }
  .who b {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .who .muted {
    font-size: 12px;
  }
  .role {
    font-size: 13px;
  }
  span.role {
    padding-right: 34px;
  }
  .x {
    all: unset;
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    border-radius: 6px;
    color: var(--muted);
    font-size: 18px;
    cursor: pointer;
  }
  .x:hover {
    background: var(--surface-2);
    color: var(--danger);
  }
  .hint {
    margin: 10px 0 0;
    font-size: 12.5px;
  }
  .link-head {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 14px;
  }
  .link-head > div {
    flex: 1;
  }
  .link-icon {
    width: 30px;
    height: 30px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--surface-2);
    color: var(--muted);
  }
  .link-icon.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .small {
    font-size: 12.5px;
  }
  .url {
    display: flex;
    gap: 6px;
    margin-top: 12px;
  }
  .url input {
    flex: 1;
    min-width: 0;
    height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    background: var(--surface-2);
    color: var(--text);
    font: 12.5px var(--font-mono);
    outline: none;
  }
  .off {
    margin-top: 6px;
    padding: 0 8px;
    height: 28px;
    font-size: 12.5px;
  }
  .off.danger {
    color: var(--danger);
  }
  .err {
    color: var(--danger);
    font-size: 13px;
  }
  .done {
    display: flex;
    justify-content: flex-end;
    margin-top: 18px;
  }
</style>
