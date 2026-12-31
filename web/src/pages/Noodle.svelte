<script lang="ts">
  // Noodle: listens while you play, keeps the last stretch when you say so,
  // and afterwards shows what was played, the ideas that came back first.
  // Everything stays on this device until it's kept (lib/write/noodle/).
  import { onMount, untrack } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import SessionChip from '../components/write/session/SessionChip.svelte';
  import Meter from '../components/write/studio/Meter.svelte';
  import { fmtClock } from '../lib/write/capture.svelte';
  import { canReachServer } from '../lib/offline/data.svelte';
  import { secondsIn, MAX_SEC, type Keep, type NoodleSession } from '../lib/write/noodle/book';
  import { KEEP_DAYS, noodle, REACH } from '../lib/write/noodle/noodle.svelte';
  import type { FoundIdea } from '../lib/write/noodle/phrases';
  import { input, type Channels } from '../lib/write/studio/input.svelte';
  import { session as working } from '../lib/write/session/session.svelte';
  import { loadPedals, pedalOf } from '../lib/write/studio/pedals';

  let online = $derived(canReachServer());
  let on = $derived(noodle.phase === 'on');
  let session = $derived(noodle.session);
  let reviewing = $derived(noodle.phase === 'off' && !!session);
  let found = $derived(session?.found);
  let kept = $derived(noodle.mine);
  const pedals = loadPedals();

  onMount(() => {
    void noodle.load();
    void input.refresh();
    return () => {
      void noodle.stop();
      noodle.close();
    };
  });
  // The tab says so too: it may be behind another one.
  $effect(() => {
    if (!on) return;
    const was = document.title;
    document.title = '● Listening';
    return () => (document.title = was);
  });

  // A working session knows it's in use, and what was kept.
  $effect(() => {
    working.busy = on ? 'recording' : '';
    return () => (working.busy = '');
  });
  let had = -1;
  $effect(() => {
    if (!noodle.loaded) return;
    const n = noodle.keeps.length;
    if (had >= 0 && n > had) untrack(() => working.addKept(n - had));
    had = n;
  });

  let flash = $state(0);
  function keep() {
    flash = performance.now();
    void noodle.keepThat();
  }
  function onkey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    if ((e.target as HTMLElement | null)?.closest?.('input, select')) return;
    // A pedal, Space, Enter or K keeps; it never stops the listening.
    const p = pedalOf(e, pedals) || e.key.toLowerCase() === 'k';
    if (!p) return;
    if (on) {
      e.preventDefault();
      keep();
    } else if (noodle.phase === 'off' && !session && e.key !== 'Backspace' && !(e.target as HTMLElement | null)?.closest?.('a, button')) {
      e.preventDefault();
      void noodle.start();
    }
  }

  const reachText = (s: number) => (s < 60 ? `${s} seconds` : s === 60 ? 'minute' : `${s / 60} minutes`);
  const when = (ms: number) => new Date(ms).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const len = (sec: number) => (sec < 90 ? `${Math.round(sec)} s` : `${Math.round(sec / 60)} min`);

  // ---- the live picture: the last stretch, and how far back "Keep that" goes ----
  const COLS = 120;
  let bars = $derived.by(() => {
    const n = noodle.reach * 50;
    const w = noodle.wave.slice(-n);
    const per = n / COLS;
    const from = n - w.length;
    return Array.from({ length: COLS }, (_, i) => {
      let top = 0;
      for (let k = Math.max(0, Math.floor(i * per - from)); k < (i + 1) * per - from; k++) top = Math.max(top, w[k] ?? 0);
      return top;
    });
  });
  let quietFor = $state(0);
  $effect(() => {
    if (!on) return;
    const t = setInterval(() => (quietFor = input.heard ? 0 : quietFor + 1), 1000);
    return () => clearInterval(t);
  });

  // ---- afterwards ----
  const first = (i: FoundIdea) => i.phrases[0].a;
  const keptOf = (i: FoundIdea) => kept.find((k) => k.from === first(i));
  let ideas = $derived((found?.ideas ?? []).filter((i) => !session!.dropped.includes(first(i))));
  let again = $derived(ideas.filter((i) => i.times > 1));
  let once = $derived(ideas.filter((i) => i.times === 1));
  let that = $derived(kept.filter((k) => k.from === 'that'));
  let which = $state<Record<number, number>>({});
  let names = $state<Record<number, string>>({});
  const at = (i: FoundIdea) => which[first(i)] ?? i.best;
  let gone = $state<FoundIdea | null>(null);
  async function drop(i: FoundIdea) {
    noodle.silence();
    await noodle.drop(i);
    gone = i;
  }
  const left = (s: NoodleSession) => {
    const h = (s.end + KEEP_DAYS * 24 * 3600_000 - Date.now()) / 3600_000;
    return h < 1 ? 'within the hour' : h < 36 ? `in ${Math.round(h)} hours` : `in ${Math.round(h / 24)} days`;
  };
  const stateOf = (k: Keep) => (k.stuck ? k.error : k.state === 'sent' ? 'In your ideas' : k.error ? k.error : online ? 'On its way to your ideas' : 'Kept here, goes to your ideas when you’re online');
</script>

<svelte:window onkeydown={onkey} />

{#snippet keepRow(k: Keep)}
  <li class="idea kept">
    <button class="play" aria-label={noodle.playing === k.id ? 'Stop' : 'Play'} onclick={() => noodle.play(k.id, k.a, k.b)}><Icon name={noodle.playing === k.id ? 'stop' : 'play'} size={18} /></button>
    <div class="what">
      <input class="name" aria-label="Name" maxlength="80" value={k.name} onchange={(e) => noodle.rename(k, e.currentTarget.value)} />
      <span class="muted">{len(k.b - k.a)}{k.key ? ` · ${k.key}` : ''} · <span class:bad={k.stuck}>{stateOf(k)}</span>{#if k.stuck || k.error} <button class="link" onclick={() => noodle.retry()}>Try again</button>{/if}</span>
    </div>
    <div class="acts">
      {#if k.state === 'sent' && k.idea}
        <a class="btn" href="/write?listen={k.idea}"><Icon name="ear" size={14} /> Listen</a>
        <a class="btn" href="/write?draft={k.idea}">Start a draft</a>
      {/if}
      <button class="btn ghost icon" aria-label="Discard" title="Discard: out of your ideas too" onclick={() => confirm(`Discard “${k.name}”?`) && noodle.discard(k)}><Icon name="trash" size={15} /></button>
    </div>
  </li>
{/snippet}

{#snippet row(i: FoundIdea)}
  {@const k = keptOf(i)}
  {@const n = at(i)}
  {@const p = i.phrases[n]}
  {#if k}
    {@render keepRow(k)}
  {:else}
    <li class="idea">
      <button class="play" aria-label={noodle.playing === `i${first(i)}` ? 'Stop' : 'Play'} onclick={() => noodle.play(`i${first(i)}`, Math.max(0, p.a - 0.2), p.b + 0.3)}><Icon name={noodle.playing === `i${first(i)}` ? 'stop' : 'play'} size={18} /></button>
      <div class="what">
        <div class="line">
          {#if i.times > 1}<b class="times">{i.times} times</b>{/if}
          <span>at {fmtClock(p.a)}, {len(p.b - p.a)}</span>
          <span class="muted">{!i.key && !i.bpm ? 'key and tempo not clear' : `${i.key || 'key not clear'} · ${i.bpm ? `about ${i.bpm} BPM` : 'tempo not clear'}`}</span>
        </div>
        {#if i.phrases.length > 1}
          <div class="takes" role="radiogroup" aria-label="Which time to hear and keep">
            {#each i.phrases as q, j (q.a)}<button role="radio" aria-checked={j === n} class:on={j === n} title="At {fmtClock(q.a)}{q.times > 1 ? `, ${q.times} times round` : ''}" onclick={() => ((which = { ...which, [first(i)]: j }), noodle.play(`i${first(i)}:${j}`, Math.max(0, q.a - 0.2), q.b + 0.3))}>{j + 1}</button>{/each}
          </div>
        {/if}
      </div>
      <input class="name small" aria-label="Name (optional)" placeholder="Name it" maxlength="80" value={names[first(i)] ?? ''} oninput={(e) => (names = { ...names, [first(i)]: e.currentTarget.value })} />
      <div class="acts">
        <button class="btn primary" onclick={() => noodle.keepIdea(i, n, (names[first(i)] ?? '').trim())}>Keep</button>
        <button class="btn ghost icon" aria-label="Discard" title="Discard" onclick={() => drop(i)}><Icon name="x" size={16} /></button>
      </div>
    </li>
  {/if}
{/snippet}

<div class="nd" class:on>
  <header>
    {#if on || noodle.phase === 'stopping'}
      <span class="mic" role="status"><i></i> Microphone on</span>
      <span class="clock">{fmtClock(noodle.seconds)}</span>
      <span class="muted from">{input.label}</span>
    {:else}
      <a class="btn ghost" href="/write" title="Back to Write"><Icon name="arrow-left" size={16} /> Write</a>
      {#if session}<button class="btn ghost" onclick={() => noodle.close()}>All sessions</button>{/if}
    {/if}
    <span class="grow"></span>
    <span class="time" class:on><SessionChip still={on} /></span>
    {#if on}<button class="btn stop" onclick={() => noodle.stop()}><Icon name="stop" size={14} /> Stop listening</button>{/if}
  </header>

  {#if noodle.error}<p class="note bad" role="alert"><Icon name="alert" size={15} /> {noodle.error} <button class="btn ghost icon" aria-label="Dismiss" onclick={() => (noodle.error = '')}><Icon name="x" size={14} /></button></p>{/if}
  {#if noodle.note}<p class="note">{noodle.note} <button class="btn ghost icon" aria-label="Dismiss" onclick={() => (noodle.note = '')}><Icon name="x" size={14} /></button></p>{/if}

  {#if on}
    <main class="live">
      <div class="wave" aria-hidden="true">{#each bars as b, i (i)}<i style="height:{4 + b * 96}%"></i>{/each}</div>
      <div class="scale muted"><span>{noodle.reach < 60 ? `${noodle.reach} s` : `${noodle.reach / 60} min`} ago</span><span>now</span></div>
      <Meter level={() => input.level} label="Input level" />
      {#if quietFor > 8}<p class="note">No sound is coming in from {input.label || 'the input'}. Check it’s plugged in, or stop and pick another.</p>{/if}
      {#key flash}<button class="keep" class:flash={!!flash} onclick={(e) => (e.currentTarget.blur(), keep())}><b>Keep that</b><span>the last {reachText(noodle.reach)}, from where you started playing</span><kbd>Space, Enter, K or a pedal</kbd></button>{/key}
      <div class="under">
        <label class="muted">Reaches back <select value={noodle.reach} onchange={(e) => (noodle.setReach(Number(e.currentTarget.value)), e.currentTarget.blur())}>{#each REACH as r (r)}<option value={r}>{r < 60 ? `${r} s` : `${r / 60} min`}</option>{/each}</select></label>
        <span class="muted" aria-live="polite">{that.length ? `${that.length} kept` : 'Nothing kept yet'}. The rest is sorted when you stop.</span>
      </div>
    </main>
  {:else if noodle.phase === 'stopping' || noodle.phase === 'starting'}
    <main class="mid"><p class="muted">{noodle.phase === 'starting' ? 'Turning the microphone on…' : 'Stopping…'}</p></main>
  {:else if reviewing && session}
    <main class="list">
      <h1>{when(session.at)}</h1>
      <p class="muted sub">
        {len(secondsIn(session))}{session.cutOff ? ', cut off when the page closed. It’s all here up to then' : ''}. Only on this device. What you don’t keep is deleted {left(session)}.
        <button class="link" onclick={() => confirm('Delete this session’s recording now? What you kept is safe.') && noodle.forget(session!.id)}>Delete it now</button>
      </p>
      {#if that.length}
        <h2>You kept</h2>
        <ul>{#each that as k (k.id)}{@render keepRow(k)}{/each}</ul>
      {/if}
      {#if noodle.looking}
        <p class="muted busy"><i class="spin"></i> Sorting what you played…{session.end - session.at > 1200_000 ? ' An hour takes about half a minute.' : ''}</p>
      {:else if found}
        {#if again.length}
          <h2>You came back to</h2>
          <ul>{#each again as i (first(i))}{@render row(i)}{/each}</ul>
        {/if}
        {#if once.length}
          <h2>{again.length ? 'And played once' : 'You played'}</h2>
          <ul>{#each once as i (first(i))}{@render row(i)}{/each}</ul>
        {/if}
        {#if !ideas.length}<p class="muted">{found.ideas.length ? 'Nothing left in the list.' : 'No phrases to list: it was quiet, or only a few loose notes.'}</p>{/if}
        {#if found.short}<p class="muted small">{found.short === 1 ? 'One bit was' : `${found.short} bits were`} too short to list.</p>{/if}
        {#if !again.length && once.length > 1}<p class="muted small">Nothing sounded like it was played twice.</p>{/if}
      {:else}
        <button class="btn" onclick={() => noodle.look(session!.id)}>Sort what I played</button>
      {/if}
      <div class="end">
        <button class="btn primary" onclick={() => (noodle.close(), noodle.start())}><Icon name="mic" size={15} /> Noodle some more</button>
        <a class="btn" href="/write">Done</a>
      </div>
    </main>
    {#if gone}
      <div class="undo" role="status">Discarded <button class="btn" onclick={() => (void noodle.drop(gone!, false), (gone = null))}>Undo</button><button class="btn ghost icon" aria-label="Dismiss" onclick={() => (gone = null)}><Icon name="x" size={14} /></button></div>
    {/if}
  {:else}
    <main class="mid">
      <h1>Noodle</h1>
      <p class="lead">Play whatever comes. It listens until you stop, keeps the last {reachText(noodle.reach)} when you press Keep that, and afterwards shows what you came back to.</p>
      <button class="keep start" disabled={!noodle.loaded} onclick={(e) => (e.currentTarget.blur(), noodle.start())}><b>Start listening</b><kbd>Space or a pedal</kbd></button>
      <p class="muted small">Nothing leaves this device until you keep it. What you don’t keep is deleted after {KEEP_DAYS} days. It stops when you leave this page, or after {MAX_SEC / 3600} hours.</p>
      {#if input.devices.length}
        <div class="pick">
          <select aria-label="Input" value={input.device} onchange={(e) => input.pick(e.currentTarget.value)}>
            <option value="">The system’s input</option>
            {#each input.devices.filter((d) => d.id !== 'default') as d (d.id)}<option value={d.id}>{d.label}</option>{/each}
          </select>
          <select aria-label="Channel" value={input.ch} onchange={(e) => input.setChannels(Number(e.currentTarget.value) as Channels)}><option value={0}>Channel 1</option><option value={1}>Channel 2</option><option value={2}>Both, stereo</option></select>
        </div>
      {/if}
      {#if noodle.sessions.length}
        <ul class="old">
          {#each noodle.sessions as s (s.id)}
            <li>
              <div class="what"><b>{when(s.at)}</b><span class="muted">{s.state === 'live' ? 'Being recorded in another tab' : `${len(secondsIn(s))}${s.cutOff ? ', cut off, all here' : ''} · deleted ${left(s)}`}</span></div>
              <button class="btn" disabled={s.state === 'live'} onclick={() => noodle.look(s.id)}>{s.cutOff && !s.found ? 'See what’s in it' : 'Open'}</button>
              <button class="btn ghost icon" aria-label="Delete" title="Delete now" disabled={s.state === 'live'} onclick={() => confirm('Delete this session’s recording? What you kept from it is safe.') && noodle.forget(s.id)}><Icon name="trash" size={15} /></button>
            </li>
          {/each}
        </ul>
      {/if}
      {#each noodle.keeps.filter((k) => k.state !== 'sent' && !noodle.sessions.some((s) => s.id === k.session)) as k (k.id)}<p class="note">{k.name}: {stateOf(k)} {#if k.error}<button class="btn" onclick={() => noodle.retry()}>Try again</button>{/if}</p>{/each}
    </main>
  {/if}
</div>

<style>
  .nd {
    position: fixed;
    inset: 0;
    z-index: 55;
    background: var(--bg);
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: max(12px, env(safe-area-inset-top)) clamp(14px, 3vw, 36px) max(16px, env(safe-area-inset-bottom));
    overflow-y: auto;
  }
  header {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 38px;
    flex: none;
  }
  .time {
    display: contents;
  }
  /* (No room next to Stop.) */
  @media (max-width: 640px) {
    .time.on {
      display: none;
    }
  }
  .grow {
    flex: 1;
  }
  .mic {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    font-weight: 700;
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 13%, transparent);
    border-radius: 99px;
    padding: 6px 14px 6px 12px;
    white-space: nowrap;
  }
  .mic i {
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: var(--danger);
    animation: pulse 1.4s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.3;
    }
  }
  .clock {
    font: 650 18px var(--font-ui);
    font-variant-numeric: tabular-nums;
  }
  .from {
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  main {
    width: 100%;
    margin: 0 auto;
  }
  .live,
  .mid {
    flex: 1;
    max-width: 860px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 14px;
  }
  .mid {
    max-width: 560px;
    text-align: center;
    align-items: center;
  }
  h1 {
    margin: 0;
    font-size: clamp(28px, 5vw, 40px);
    letter-spacing: -0.02em;
  }
  .lead {
    margin: 0;
    font-size: 17px;
  }
  .small {
    font-size: 13px;
    margin: 0;
  }
  .wave {
    height: clamp(90px, 22vh, 190px);
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .wave i {
    flex: 1;
    min-width: 1px;
    border-radius: 3px;
    background: var(--accent);
    opacity: 0.75;
  }
  .scale {
    display: flex;
    justify-content: space-between;
    font-size: 12.5px;
    margin-top: -8px;
  }
  .keep {
    border: 0;
    border-radius: 28px;
    background: var(--accent);
    color: var(--accent-ink);
    font: inherit;
    width: 100%;
    min-height: clamp(130px, 28vh, 230px);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    cursor: pointer;
    padding: 14px;
  }
  .keep b {
    font-size: clamp(32px, 6.5vh, 58px);
    line-height: 1.1;
    letter-spacing: -0.02em;
  }
  .keep.flash {
    animation: kept 0.9s ease-out;
  }
  @keyframes kept {
    0% {
      background: var(--good);
      transform: scale(0.985);
    }
  }
  .start {
    min-height: 120px;
  }
  .start b {
    font-size: 30px;
  }
  .start:disabled {
    opacity: 0.6;
  }
  kbd {
    font: 600 12px var(--font-ui);
    opacity: 0.7;
    background: none;
    border: 0;
    padding: 0;
  }
  .under {
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px 16px;
    font-size: 13.5px;
  }
  select {
    border: 0;
    background: var(--surface-2);
    color: var(--text);
    border-radius: 9px;
    height: 32px;
    padding: 0 8px;
    font-size: 13px;
    max-width: 230px;
  }
  .pick {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .note {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--accent-soft);
    border-radius: 12px;
    padding: 8px 12px;
    font-size: 14px;
    width: fit-content;
    max-width: 100%;
  }
  .note.bad {
    background: color-mix(in srgb, var(--danger) 16%, transparent);
  }
  .bad {
    color: var(--danger);
  }
  .note.bad {
    color: var(--text);
  }
  .list {
    max-width: 860px;
    padding-bottom: 60px;
  }
  .sub {
    margin: 4px 0 0;
    font-size: 14px;
  }
  h2 {
    margin: 24px 0 8px;
    font-size: 16px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .idea,
  .old li {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 12px;
    background: var(--surface);
    border-radius: 16px;
    padding: 10px 12px;
  }
  .kept {
    background: color-mix(in srgb, var(--good) 9%, var(--surface));
  }
  .play {
    flex: none;
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
    display: grid;
    place-items: center;
    cursor: pointer;
  }
  .what {
    flex: 1 1 200px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 14px;
    text-align: left;
  }
  .what .muted {
    font-size: 13px;
  }
  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 10px;
  }
  .times {
    font-size: 16px;
  }
  .takes {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .takes button {
    border: 0;
    min-width: 30px;
    height: 26px;
    border-radius: 8px;
    background: var(--surface-2);
    color: var(--muted);
    font: 600 12.5px var(--font-ui);
    cursor: pointer;
  }
  .takes .on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .name {
    border: 0;
    background: transparent;
    color: var(--text);
    font: 650 15px var(--font-ui);
    border-radius: 8px;
    padding: 3px 6px;
    margin-left: -6px;
    min-width: 0;
    width: 100%;
  }
  .name:hover,
  .name:focus {
    background: var(--surface-2);
    outline: none;
  }
  .name.small {
    flex: 0 1 150px;
    width: auto;
    margin: 0;
    font-weight: 500;
    font-size: 13.5px;
    height: 34px;
    background: var(--surface-2);
    padding: 0 10px;
  }
  .acts {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .old {
    width: 100%;
    margin-top: 10px;
  }
  .link {
    border: 0;
    background: none;
    padding: 0;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
  }
  .busy {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 26px 0;
  }
  .spin {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    border: 2.5px solid var(--accent-soft);
    border-top-color: var(--accent);
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(1turn);
    }
  }
  .end {
    display: flex;
    gap: 8px;
    margin-top: 26px;
  }
  .undo {
    position: fixed;
    bottom: 18px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 10px;
    background: var(--surface-2);
    border-radius: 14px;
    padding: 8px 8px 8px 16px;
    box-shadow: 0 8px 30px rgb(0 0 0 / 0.3);
  }
  @media (max-width: 720px) {
    .from {
      display: none;
    }
    .name.small {
      flex: 1 1 100px;
    }
  }
</style>
