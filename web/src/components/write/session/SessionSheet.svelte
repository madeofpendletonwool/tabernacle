<script lang="ts">
  // The session's one sheet: how long and how loud, one suggestion, and
  // Start; what's next and more time while it's on; and wrapping it up.
  import { onMount, untrack } from 'svelte';
  import '../album/album.css';
  import Icon from '../../Icon.svelte';
  import Sheet from '../../setlist/Sheet.svelte';
  import { canReachServer } from '../../../lib/offline/data.svelte';
  import { router } from '../../../lib/router.svelte';
  import { albumApi } from '../../../lib/write/album/api';
  import { albums } from '../../../lib/write/album/albums.svelte';
  import { drafts } from '../../../lib/write/drafts.svelte';
  import { loadLeft } from '../../../lib/write/studio/tracking';
  import type { Album } from '../../../lib/write/album/types';
  import type { Notebook } from '../../../lib/write/types';
  import { choose, landing, type Choice, type Suggestion } from '../../../lib/write/session/choose';
  import { endsAt, leftText } from '../../../lib/write/session/clock';
  import { estimateNote, estimateText } from '../../../lib/write/session/pace';
  import { session } from '../../../lib/write/session/session.svelte';

  const close = () => (session.sheet = null);
  let view = $derived(session.sheet?.view ?? 'choose');
  let album = $derived(session.sheet?.album ?? null);
  let on = $derived(session.active);
  let online = $derived(canReachServer());

  // ---- what there is ----

  /** Taken once: a suggestion doesn't change under your finger. */
  let have = $state.raw<{ nb: Notebook; albums: Album[]; here: Set<number> } | null>(null);
  const opened = Date.now();
  let error = $state('');
  let busy = $state(false);

  onMount(() => {
    let nb: Notebook | null = null;
    async function take() {
      if (have || !nb) return;
      const ids = [...nb.drafts, ...nb.shared].map((d) => d.id);
      const kept = await Promise.all(ids.map((id) => drafts.local(id).catch(() => undefined)));
      have ??= { nb, albums: albums.list ?? [], here: new Set(ids.filter((_, i) => kept[i])) };
    }
    const seen = drafts.notebook((n) => (nb = n));
    seen.catch((e) => !nb && (error = (e as Error).message));
    void Promise.allSettled([seen, albums.load(), session.load()]).then(take);
    // A slow server: what's on this device will do.
    const t = setTimeout(take, 1500);
    return () => clearTimeout(t);
  });

  // ---- one suggestion ----

  let minutes = $derived(on ? Math.max(5, Math.ceil((endsAt(on) - opened) / 60_000)) : session.prefs.minutes);
  let quiet = $derived(on ? on.quiet : session.prefs.quiet);
  let picked = $state<string | null>(null);
  let more = $state(false);
  /** Stays as it is while it's looked at: worked out again for another answer, not for "Something else". */
  let choice = $state.raw<Choice | null>(null);
  $effect(() => {
    if (view !== 'choose' || !have || quiet === null) return;
    const { nb, here } = have;
    const situation = {
      minutes, quiet, album, online, here,
      albums: have.albums,
      ideas: nb.ideas,
      drafts: [...nb.drafts, ...nb.shared].map((d) => {
        // The song that's open is ahead of the list.
        const w = untrack(() => on?.songs[d.id]);
        return w ? { ...d, title: w.is.title, stage: w.is.stage, facts: w.is.facts ?? undefined } : d;
      }),
    };
    untrack(() => {
      choice = choose({ ...situation, now: new Date(), history: session.history, notes: session.notes, passed: session.passed, left: loadLeft });
      picked = null;
    });
  });
  let list = $derived.by(() => {
    // What they're on already isn't something else.
    const now = on && !session.finished ? session.step : null;
    return (choice?.list ?? []).filter((s) => !now || s.kind !== now.kind || (s.song?.id || null) !== now.song).slice(0, 8);
  });
  let at = $derived(Math.max(0, list.findIndex((s) => s.id === picked)));
  let s = $derived(list[at] as Suggestion | undefined);
  function another() {
    if (!s) return;
    session.pass(s.id);
    picked = list[(at + 1) % list.length].id;
  }
  const ago = (iso: string) => {
    const d = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);
    return d <= 0 ? 'earlier today' : d === 1 ? 'yesterday' : d < 7 ? `on ${new Date(iso).toLocaleDateString(undefined, { weekday: 'long' })}` : `on ${new Date(iso).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`;
  };

  async function start(s: Suggestion) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      let song = s.song?.id || null;
      const title = s.song?.title ?? '';
      if (s.kind === 'start') {
        const a = await albumApi.start(s.album!.id, s.track!);
        albums.put(a);
        song = a.tracks.find((t) => t.id === s.track)?.song?.id ?? null;
        if (!song) throw new Error('That song couldn’t be started.');
      }
      const href = landing(s, song ?? undefined);
      session.begin({ kind: s.kind, song, title, what: s.what, href }, album);
      close();
      router.go(href);
    } catch (e) {
      error = (e as Error).message;
    }
    busy = false;
  }

  let custom = $state(untrack(() => ![10, 25, 45].includes(session.prefs.minutes)));
  function setMinutes(v: number) {
    if (Number.isFinite(v)) session.setPrefs({ minutes: Math.max(1, Math.min(600, Math.round(v))) });
  }
  const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  let elsewhere = $derived(!!session.step && router.path !== session.step.href.split('?')[0]);

  // ---- wrapping up ----

  function wrap() {
    session.end();
    session.sheet = { view: 'wrap', album };
  }
  let last = $derived(session.last);
  let did = $derived(Object.entries(last?.songs ?? {}).map(([id, w]) => ({ id: Number(id), title: w.title, lines: w.lines })).filter((w) => w.lines.length));
  let worked = $derived([...new Map((last?.steps ?? []).filter((s) => s.song).map((s) => [s.song!, last!.songs[s.song!]?.title ?? s.title])).entries()].reverse());
  let about = $state<number | null>(null);
  let song = $derived(about ?? worked[0]?.[0] ?? null);
  let text = $state('');
  $effect(() => {
    void song;
    if (view === 'wrap') untrack(() => (text = session.notes.find((n) => n.song_id === song)?.text ?? ''));
  });
  let saving: ReturnType<typeof setTimeout>;
  function typed() {
    // Kept as it's typed; sent when it's settled.
    if (!song) return;
    session.note(song, text);
    clearTimeout(saving);
    saving = setTimeout(() => session.flush(), 1200);
  }
  function done() {
    clearTimeout(saving);
    void session.flush();
    session.forgetLast();
    close();
  }
  const leave = () => (view === 'wrap' ? done() : close());

  // Keys are for the sheet: Space mustn't start a take behind it.
  function onkey(e: KeyboardEvent) {
    e.stopImmediatePropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      leave();
    } else if (e.key === ' ' && e.target === document.body) e.preventDefault();
  }
  const focus = (n: HTMLElement) => n.focus({ preventScroll: true });
</script>

<svelte:window onkeydowncapture={onkey} />

{#snippet suggestion(s: Suggestion)}
  <div class="one">
    <p class="muted where">{s.song?.title ?? (s.kind === 'idea' ? 'From your ideas' : 'Something new')}{#if s.album}{' · '}{s.album.title}{/if}</p>
    <h3>{s.what}</h3>
    <p class="why">{s.why}</p>
    {#if s.note}<p class="self"><span class="muted">You left a note {ago(s.note.at)}</span>{s.note.text}</p>{/if}
    <p class="muted est" title={estimateNote(s.est)}><Icon name="clock" size={14} /> {estimateText(s.est)}{s.est.min > minutes ? `, more than ${on ? 'is left' : 'you have'}. It keeps` : ''} <span>({s.est.from === 'you' ? `from your last ${s.est.n}` : 'a guess'})</span></p>
    {#key s.id}<button class="btn primary start" disabled={busy} {@attach focus} onclick={() => start(s)}>{busy ? 'Starting…' : 'Start'}</button>{/key}
    {#if list.length > 1}
      <div class="alt">
        <button class="btn ghost" onclick={another}><Icon name="repeat" size={14} /> Something else</button>
        <button class="btn ghost" aria-expanded={more} onclick={() => (more = !more)}>{more ? 'Hide the others' : `See ${list.length - 1} more`}</button>
      </div>
    {/if}
    {#if more}
      <ul>
        {#each list.filter((x) => x.id !== s.id) as x (x.id)}
          <li><button onclick={() => (picked = x.id)}><b>{x.what}</b><span class="muted">{x.song?.title ?? ''}</span><span class="muted min">{x.est.min} min</span></button></li>
        {/each}
      </ul>
    {/if}
  </div>
{/snippet}

{#snippet pick()}
  {#if error}<p class="err" role="alert">{error}</p>{/if}
  {#if quiet === null}
    <p class="muted hint">Quiet leaves out singing and playing out loud.</p>
  {:else if choice && s}
    {#if choice.nothing}<p class="hint">{choice.nothing}</p>{/if}
    {@render suggestion(s)}
  {:else if choice}
    <p class="hint">{choice.nothing}{online ? '' : ' Open a draft while you’re online and it’s here next time.'}</p>
  {:else if !error}
    <p class="muted hint">Looking at your songs…</p>
  {/if}
  {#if !online && choice}<p class="muted off"><Icon name="cloud-off" size={14} /> Offline: only what’s saved on this device. Recordings and words go up later.</p>{/if}
{/snippet}

{#if view === 'wrap' && last}
  <Sheet title={last.alone ? 'Last time' : 'That’s it for now'} subtitle={last.alone ? `${ago(new Date(last.started).toISOString()).replace(/^./, (c) => c.toUpperCase())}, ${clock(last.started)}` : ''} onclose={done} width={440}>
    {#if did.length || last.kept}
      <ul class="did">
        {#each did as w (w.id)}<li><Icon name="check" size={16} /><span><b>{w.title}</b> {w.lines.join(', ')}</span></li>{/each}
        {#if last.kept}<li><Icon name="check" size={16} /><span><b>Noodle</b> {last.kept === 1 ? 'one idea' : `${last.kept} ideas`} kept</span></li>{/if}
      </ul>
    {:else}
      <p class="hint">{worked.length ? `${worked.map((w) => w[1]).slice(0, 2).join(' and ')}: it’s all saved, just as you left it.` : 'Nothing to save.'}</p>
    {/if}
    {#if song}
      <label class="al-label">
        <span>Note to yourself about {worked.find((w) => w[0] === song)?.[1]}, for next time (optional)</span>
        <input class="al-field" maxlength="300" bind:value={text} oninput={typed} onkeydown={(e) => e.key === 'Enter' && done()} placeholder="Where to pick it up" enterkeyhint="done" />
      </label>
      {#if worked.length > 1}
        <div class="al-seg which" role="radiogroup" aria-label="Which song the note is about">
          {#each worked.slice(0, 3) as [id, title] (id)}<button role="radio" aria-checked={song === id} class:on={song === id} onclick={() => (about = id)}>{title}</button>{/each}
        </div>
      {/if}
      <p class="muted small">Only you see it. It comes up when this song’s suggested again.</p>
    {/if}
    {#snippet footer()}
      {#if !last!.alone}<button class="btn ghost" onclick={() => (session.resume(), close())}>Keep going</button>{/if}
      <span class="grow"></span>
      <button class="btn primary" onclick={done}>Done</button>
    {/snippet}
  </Sheet>
{:else if on}
  <Sheet title={leftText(session.left)} subtitle={session.left > 0 ? `Until ${clock(endsAt(on))}` : 'Stop here, or take a little longer.'} onclose={close} width={440}>
    {#if session.step}
      <div class="now">
        <div><span class="muted">{session.finished ? 'Done' : 'You’re on'}</span><b>{session.step.what}</b>{#if session.step.title}<span class="muted">{session.step.title}</span>{/if}</div>
        {#if elsewhere}<button class="btn" onclick={() => (close(), router.go(session.step!.href))}>Back to it</button>{/if}
      </div>
    {/if}
    {#if session.left > 3 * 60_000}
      <h4>{session.finished ? 'Next' : 'Or something that fits the time left'}</h4>
      {@render pick()}
    {/if}
    {#snippet footer()}
      <button class="btn" onclick={() => session.extend(10)}><Icon name="plus" size={14} /> 10 minutes</button>
      <span class="grow"></span>
      <button class="btn" class:primary={session.left <= 3 * 60_000} onclick={wrap}>Wrap up</button>
    {/snippet}
  </Sheet>
{:else if view === 'choose'}
  <Sheet title="I have {session.prefs.minutes} {session.prefs.minutes === 1 ? 'minute' : 'minutes'}" subtitle={album ? `For ${albums.get(album)?.title ?? 'this album'}` : ''} onclose={close} width={440}>
    <div class="ask">
      <div class="al-seg" role="radiogroup" aria-label="How long">
        {#each [10, 25, 45] as m (m)}<button role="radio" aria-checked={!custom && session.prefs.minutes === m} class:on={!custom && session.prefs.minutes === m} onclick={() => ((custom = false), setMinutes(m))}>{m}</button>{/each}
        {#if custom}
          <input class="mins" type="number" inputmode="numeric" min="1" max="600" aria-label="Minutes" value={session.prefs.minutes} onchange={(e) => setMinutes(e.currentTarget.valueAsNumber)} {@attach (n) => n.select()} />
        {:else}
          <button role="radio" aria-checked="false" onclick={() => (custom = true)}>Other</button>
        {/if}
      </div>
      <div class="al-seg" role="radiogroup" aria-label="Loud or quiet">
        <button role="radio" aria-checked={session.prefs.quiet === false} class:on={session.prefs.quiet === false} onclick={() => session.setPrefs({ quiet: false })}><Icon name="volume" size={14} /> Loud is fine</button>
        <button role="radio" aria-checked={session.prefs.quiet === true} class:on={session.prefs.quiet === true} onclick={() => session.setPrefs({ quiet: true })}><Icon name="moon" size={14} /> Quiet</button>
      </div>
    </div>
    {@render pick()}
    {#if last?.alone && worked.length}
      <p class="muted lastly">{did.length ? `Last time: ${did.map((w) => `${w.title}, ${w.lines.join(', ')}`).join('; ')}.` : `Last time you were on ${worked[0][1]}.`} <button class="link" onclick={() => (session.sheet = { view: 'wrap', album })}>Leave yourself a note</button></p>
    {/if}
  </Sheet>
{/if}

<style>
  .ask {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 4px 0 16px;
  }
  .mins {
    width: 62px;
    min-height: 32px;
    border: 0;
    border-radius: 8px;
    background: var(--surface);
    color: var(--text);
    text-align: center;
    font-size: 14px;
    outline: none;
  }
  .one {
    padding: 16px 18px 14px;
    border-radius: 16px;
    background: var(--surface-2);
  }
  .one p {
    margin: 0;
  }
  .where {
    font-size: 13.5px;
  }
  h3 {
    margin: 2px 0 6px;
    font-size: 21px;
    line-height: 1.25;
    letter-spacing: -0.015em;
    text-wrap: balance;
  }
  h4 {
    margin: 16px 0 8px;
    font-size: 13.5px;
    font-weight: 500;
    color: var(--muted);
  }
  .why {
    line-height: 1.5;
  }
  .self {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-top: 12px !important;
    padding: 9px 12px;
    border-radius: 10px;
    background: var(--surface);
    overflow-wrap: anywhere;
  }
  .self span {
    font-size: 12.5px;
  }
  .est {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    margin-top: 10px !important;
    font-size: 13.5px;
  }
  .start {
    width: 100%;
    height: 48px;
    margin-top: 14px;
    border-radius: 12px;
    font-size: 16px;
  }
  .alt {
    display: flex;
    justify-content: space-between;
    margin: 8px -8px -4px;
  }
  .one ul,
  .did {
    list-style: none;
    margin: 8px -8px 0;
    padding: 0;
  }
  .one li button {
    display: flex;
    align-items: baseline;
    gap: 8px;
    width: 100%;
    padding: 9px 8px;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--text);
    font-size: 13.5px;
    text-align: left;
    cursor: pointer;
  }
  .one li button:hover {
    background: var(--hover);
  }
  .one li b {
    font-weight: 500;
  }
  .one li .muted {
    font-size: 13px;
  }
  .min {
    margin-left: auto;
    white-space: nowrap;
  }
  .hint {
    margin: 4px 0 12px;
    line-height: 1.5;
  }
  .off,
  .lastly {
    margin: 12px 2px 0;
    font-size: 13px;
    line-height: 1.5;
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
  }
  .err {
    margin: 0 0 10px;
    color: var(--danger);
  }
  .now {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 6px;
  }
  .now div {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .now span {
    font-size: 13px;
  }
  .did {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 6px 0 18px;
  }
  .did li {
    display: flex;
    gap: 8px;
    line-height: 1.45;
    color: var(--good);
  }
  .did span {
    color: var(--text);
  }
  .which {
    margin-top: 8px;
    max-width: 100%;
    overflow-x: auto;
  }
  .small {
    margin: 8px 0 0;
    font-size: 12.5px;
  }
  .grow {
    flex: 1;
  }
</style>
