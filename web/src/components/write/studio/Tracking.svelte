<script lang="ts">
  // Recording a song's parts one after another, with a guitar in your hands:
  // one screen readable from where you stand, two things to press (Space or
  // a pedal, and another go), and on to the next part by itself.
  // What's next and what a press means: lib/write/studio/tracking.ts.
  import { onMount, untrack } from 'svelte';
  import Icon from '../../Icon.svelte';
  import Meter from './Meter.svelte';
  import SessionChip from '../session/SessionChip.svelte';
  import Calibrate from './Calibrate.svelte';
  import { fmtClock } from '../../../lib/write/capture.svelte';
  import { arrangeLayout } from '../../../lib/write/arrange/layout';
  import { cellsPerBeat } from '../../../lib/write/jam/plan';
  import { jam, setJamLoop, stopJam } from '../../../lib/write/jam/engine.svelte';
  import { input, type Channels } from '../../../lib/write/studio/input.svelte';
  import { kindOf, trackColor } from '../../../lib/write/studio/place';
  import { keyName, loadPedals, type Pedal, pedalOf, PedalTimer, savePedals, teach, teachable } from '../../../lib/write/studio/pedals';
  import { type Act, loadLeft, marked, nextPart, nextStretch, partsOf, type Phase, press, saveLeft, skipKey, stretches, waitsForTwo } from '../../../lib/write/studio/tracking';
  import type { Studio } from '../../../lib/write/studio/studio.svelte';
  import { holdWakeLock, releaseWakeLock } from '../../../lib/wakelock';

  let { studio, online, onclose }: { studio: Studio; online: boolean; onclose: () => void } = $props();
  const { doc } = untrack(() => studio);

  // ---- where we are ----

  let left = $state(loadLeft(doc.id));
  $effect(() => saveLeft(doc.id, $state.snapshot(left)));
  let all = $derived(stretches(studio.structure, studio.place));
  let at = $derived(all.find((s) => s.item === left.item) ?? all[0]);
  let parts = $derived(partsOf(studio.structure, studio.place, at, left.skipped));
  /** The part being recorded; null: nothing left to do. */
  let now = $state<string | null>(null);
  let part = $derived(parts.find((p) => p.id === now) ?? null);
  let track = $derived(studio.tracks.find((t) => t.id === now) ?? null);
  let after = $derived(nextPart(parts, now));
  let onward = $derived(nextStretch(studio.structure, studio.place, all, at, left.skipped));
  let round = $derived(left.round ?? at.item !== '');
  $effect(() => {
    left.track = now;
  });

  function resume() {
    const list = untrack(() => parts);
    now = (list.find((p) => p.id === left.track && p.state === 'needs') ?? nextPart(list, null))?.id ?? null;
  }
  function go(id: string) {
    if (rec) return;
    quiet();
    studio.made = null;
    now = id;
    left.skipped = left.skipped.filter((k) => k !== skipKey(id, at.item));
  }
  function stretch(item: string) {
    if (rec) return;
    quiet();
    studio.made = null;
    left.item = item;
    now = nextPart(partsOf(studio.structure, studio.place, all.find((s) => s.item === item) ?? all[0], left.skipped), null)?.id ?? null;
  }

  // ---- what's happening ----

  let rec = $derived(studio.rec);
  let playing = $derived(jam.playing && !rec);
  let clipped = $state(false);
  let silent = $state(false);
  let phase = $derived.by((): Phase => {
    if (rec) return rec.phase === 'on' ? 'recording' : rec.phase === 'saving' ? 'saving' : 'counting';
    if (studio.interrupted.length) return 'rescue';
    if (studio.made && studio.made.track === now) return 'review';
    return now ? 'ready' : 'done';
  });
  let elapsed = $derived(rec ? Math.max(0, rec.frames / input.rate - rec.at) : 0);
  let len = $derived(studio.place.map.seconds(at.from, at.to));
  let target = $derived(rec ? marked(rec.pass, elapsed, len) : 0);
  let sure = $derived(rec?.keep !== undefined && rec.keep === target);
  $effect(() => {
    if (!rec) return;
    if (input.clipped > started) clipped = true;
    if (input.level > 0.004) silent = false;
  });
  let started = 0;

  function quiet() {
    if (jam.playing && !studio.rec) stopJam();
  }
  function setLoop() {
    setJamLoop([at.from, at.to]);
    jam.cursor = at.from;
  }

  async function record() {
    if (!now || studio.rec) return;
    quiet();
    const id = now;
    setLoop();
    clipped = false;
    silent = true;
    started = performance.now();
    studio.arm(id);
    await studio.record(at.from, { mode: round ? 'loop' : 'punch', dropEarly: true });
    if (!studio.made) return;
    // The take's in the song: that's saved, whatever happens next.
    void doc.flush();
    if (left.back && !leaving) void hear();
  }
  async function hear() {
    if (playing) return quiet();
    if (studio.rec) return;
    setLoop();
    await studio.hear(at.from);
  }
  function onto() {
    quiet();
    studio.made = null;
    now = after?.id ?? null;
  }
  function skip() {
    if (!now) return;
    const k = skipKey(now, at.item);
    const next = after;
    quiet();
    studio.made = null;
    if (part?.state === 'needs') left.skipped = [...left.skipped, k];
    now = next?.id ?? null;
  }
  /** This song doesn't need the part. With takes of it elsewhere in the song, it's only not needed here. */
  let here = $derived(!!track && track.regions.length > 0);
  function unneeded() {
    if (!now || rec || !track) return;
    if (here) return skip();
    const next = after;
    quiet();
    studio.setTrack(now, (t) => (t.unused = true));
    void doc.flush();
    now = next?.id ?? null;
  }
  function needed(id: string) {
    studio.setTrack(id, (t) => delete t.unused);
    go(id);
  }

  function act(a: Act | null) {
    switch (a) {
      case 'record':
      case 'redo':
        return void record();
      case 'stop':
      case 'cancel':
        return studio.stop();
      case 'mark':
        return studio.markPass(target);
      case 'keep':
        return onto();
      case 'skip':
        return skip();
      case 'hear':
        return void hear();
      case 'on':
        return onward ? stretch(onward.item) : undefined;
      case 'rescue':
        return void studio.recover(studio.interrupted[0]).then(() => doc.flush());
    }
  }

  // ---- keys and pedals ----

  let pedals = $state(loadPedals());
  $effect(() => savePedals($state.snapshot(pedals)));
  let open = $state(false);
  let teaching = $state<Pedal | null>(null);
  let jobs = $derived<Pedal[]>(pedals.count === 1 ? ['go'] : ['go', 'again']);
  let calibrating = $state(false);
  const timer = new PedalTimer((p) => act(press(phase, p, !!onward)));
  let hint = $derived({
    go: pedals.go ? keyName(pedals.go, 'go') : 'Space',
    again: pedals.count === 1 ? (waitsForTwo(phase) ? 'press twice' : '') : pedals.again ? keyName(pedals.again, 'again') : '←',
  });

  function onkey(e: KeyboardEvent) {
    if (calibrating || e.metaKey || e.ctrlKey || e.altKey) return;
    if (teaching) {
      if (e.key === 'Escape') teaching = null;
      else if (teachable(e) && !e.repeat) {
        pedals = teach(pedals, teaching, e);
        teaching = null;
      } else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const el = e.target as HTMLElement | null;
    if (el?.closest?.('select, input')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (open) open = false;
      else if (rec) studio.stop();
      else void leave();
      return;
    }
    if (e.key === 'Tab') return;
    const p = pedalOf(e, pedals);
    if (p) {
      e.preventDefault();
      if (!e.repeat) timer.press(p, pedals.count === 1 && waitsForTwo(phase));
      return;
    }
    if (e.repeat) return;
    const k = e.key.toLowerCase();
    if (k === 'r') act(rec ? 'stop' : phase === 'rescue' || !now ? null : 'record');
    else if (k === 'a' && phase === 'review') act('redo');
    else if (k === 'k') act(phase === 'recording' ? 'mark' : phase === 'review' ? 'keep' : null);
    else if (k === 'p') act(rec ? null : 'hear');
    else if (k === 'n' && !rec) phase === 'review' ? onto() : skip();
    else if (k === 'x') unneeded();
    else if (/^[1-9]$/.test(k) && phase === 'review' && studio.made && +k <= studio.made.passes) pick(+k - 1);
    else return;
    e.preventDefault();
  }
  function pick(n: number) {
    const l = studio.made;
    if (l) studio.pickPass(l.take, l.track, n);
  }

  let leaving = $state(false);
  async function leave() {
    if (leaving) return;
    leaving = true;
    quiet();
    if (studio.rec) {
      studio.stop();
      for (let i = 0; studio.rec && i < 200; i++) await new Promise((r) => setTimeout(r, 50));
    }
    studio.made = null;
    await Promise.race([doc.flush(), new Promise((r) => setTimeout(r, 1500))]);
    onclose();
  }

  onMount(() => {
    const loop = jam.loop;
    resume();
    holdWakeLock('tracking');
    // (Opened by a link: the browser wants a press first.)
    if (navigator.userActivation?.hasBeenActive !== false) void input.start();
    return () => {
      timer.cancel();
      releaseWakeLock('tracking');
      studio.arm(null);
      setJamLoop(loop);
    };
  });

  // ---- what to play ----

  let layout = $derived(arrangeLayout(studio.structure, studio.tl, studio.place.map, studio.structure.jam, doc.fields.feel));
  /** The bar we're at: the first while counting in or waiting. */
  let bar = $derived(jam.playing && jam.bar >= 0 ? Math.max(at.from, Math.min(at.to - 1, jam.bar)) : at.from);
  let going = $derived(jam.playing && jam.bar >= at.from && jam.bar < at.to);
  let cur = $derived(studio.tl[bar]);
  let beats = $derived(cur ? Math.max(1, cur.cells / cellsPerBeat(cur.ts)) : 4);
  let beat = $derived(cur && jam.playing ? Math.floor(Math.max(0, jam.cell) / cellsPerBeat(cur.ts)) : -1);
  let line = $derived(at.from + Math.floor((bar - at.from) / 4) * 4);
  let rows = $derived([line, line + 4].map((a) => studio.tl.slice(a, Math.min(at.to, a + 4))));
  /** The section after, when the end's in sight. */
  let coming = $derived.by(() => {
    const next = studio.tl.slice(bar, at.to).find((b) => b.inst !== cur?.inst);
    return next ? (all.find((s) => s.item === next.instId)?.label ?? '') : '';
  });
  let where = $derived(all.find((s) => s.item && s.item === cur?.instId)?.label ?? '');
  const chordsOf = (b: (typeof studio.tl)[number]) => b.chords.flatMap((c, k) => (b.starts[k] && c ? [c] : []));
  let words = $derived.by(() => {
    const t = going ? studio.place.map.secondsAt(bar, Math.max(0, jam.cell) * 12) : studio.place.map.secondsAt(at.from);
    const end = studio.place.map.secondsAt(at.to);
    return layout.lyrics.filter((l) => l.t1 > t + 0.01 && l.t < end - 0.01).slice(0, 2).map((l) => ({ ...l, now: l.t <= t + 0.01 }));
  });

  // ---- only when it's needed ----

  const ASKED = 'tbn-tracking-measure';
  let asked = $state<string[]>((() => {
    try {
      return JSON.parse(localStorage.getItem(ASKED) ?? '[]') as string[];
    } catch {
      return [];
    }
  })());
  let measure = $derived(input.open && input.latency.source !== 'measured' && !asked.includes(input.key) && !rec);
  function notNow() {
    asked = [...asked, input.key].slice(-20);
    localStorage.setItem(ASKED, JSON.stringify(asked));
  }
  let error = $derived(studio.error || input.error);

  const WORDS: Record<Act, string> = {
    record: 'Record', stop: 'Stop', cancel: 'Stop', mark: '', keep: 'Keep it', redo: 'Another go', skip: 'Skip for now', hear: 'Play it', on: '', rescue: 'Put it on its track',
  };
  function label(a: Act | null): string {
    if (a === 'mark') return sure ? `Keeping take ${target + 1}` : `Keep take ${target + 1}`;
    if (a === 'keep') return after ? `Keep, on to ${after.name}` : 'Keep it';
    if (a === 'on') return onward ? `On to ${onward.label}` : '';
    if (a === 'hear') return playing ? 'Stop' : at.item ? 'Play it' : 'Play the song';
    return a ? WORDS[a] : '';
  }
  let goes = $derived(press(phase, 'go', !!onward));
  let agains = $derived(press(phase, 'again', !!onward));
  let status = $derived.by(() => {
    switch (phase) {
      case 'counting':
        return jam.bar < 0 ? '' : 'Getting ready…';
      case 'recording':
        return `Recording${round || rec!.pass ? ` take ${rec!.pass + 1}` : ''} · ${fmtClock(elapsed)}`;
      case 'saving':
        return 'Saving…';
      case 'review': {
        const n = studio.made!.passes;
        return `${n === 1 ? 'Got it' : `Got ${n} takes`}${playing ? '. Playing it back' : ''}`;
      }
      case 'rescue':
        return 'A recording was cut short. It’s still here.';
      case 'done': {
        const s = parts.filter((p) => p.state === 'skipped').length;
        return s ? `${s === 1 ? 'One part' : `${s} parts`} skipped, the rest have takes` : `Every part has a take${at.item ? ' here' : ''}`;
      }
      default:
        return playing ? 'Playing' : part?.state === 'has' ? 'Has a take. Another one goes with it' : round ? 'Goes round until you stop' : 'Once through';
    }
  });
</script>

<svelte:window onkeydown={onkey} />

<div class="tr" class:rec={phase === 'recording'} role="dialog" aria-modal="true" aria-label="Record the parts">
  <header>
    <b class="song">{doc.fields.title || 'Untitled'}</b>
    <select aria-label="What to record over" value={at.item} disabled={!!rec} onchange={(e) => (stretch(e.currentTarget.value), e.currentTarget.blur())}>
      {#each all as s (s.item)}<option value={s.item}>{s.label}</option>{/each}
    </select>
    <button class="btn ghost" class:on={round} aria-pressed={round} disabled={!!rec} title="Go round until you stop, a take each time; or stop at the end" onclick={(e) => ((left.round = !round), e.currentTarget.blur())}><Icon name="repeat" size={16} /> <span class="wide">{round ? 'Round and round' : 'Once'}</span></button>
    <span class="grow"></span>
    <SessionChip still={!!rec} next={phase === 'done'} />
    {#if studio.waiting.length}<span class="muted sent" title="Recordings stay on this device until they’re on the server"><Icon name={online ? 'upload' : 'cloud-off'} size={14} /> <span class="wide">{online ? 'Going up' : 'On this device'}</span></span>{/if}
    <button class="btn ghost" class:on={open} aria-expanded={open} disabled={!!rec} onclick={() => ((open = !open), open && void input.refresh())}><Icon name="sliders" size={16} /> <span class="wide">Pedals and input</span></button>
    <button class="btn ghost icon" aria-label="Leave" title="Leave (Esc). It’s all saved" onclick={leave}><Icon name="x" size={18} /></button>
  </header>

  <main>
    <div class="who" style="--k:{track ? trackColor(track) : 'var(--muted)'}">
      {#if track && phase !== 'rescue'}
        <span class="ic"><Icon name={kindOf(track.kind).icon} size={34} /></span>
        <h1>{part?.name}</h1>
      {:else if phase === 'done'}
        <span class="ic ok"><Icon name="check" size={34} /></span>
        <h1>{at.item ? `${at.label} is done` : 'That’s the lot'}</h1>
      {/if}
    </div>
    <p class="status" class:hot={phase === 'recording'} aria-live="polite">{#if phase === 'recording'}<i class="dot"></i>{/if}{status}</p>

    {#if phase === 'counting' && jam.bar < 0}
      <div class="count" aria-live="assertive">{beat + 1 || '…'}</div>
    {:else if phase === 'review' && studio.made && studio.made.passes > 1}
      <div class="passes" role="radiogroup" aria-label="Which take to hear">
        {#each { length: studio.made.passes } as _, i (i)}
          <button role="radio" aria-checked={studio.made.pick === i} class:on={studio.made.pick === i} onclick={() => pick(i)}>Take {i + 1}</button>
        {/each}
      </div>
    {:else if phase !== 'rescue'}
      <div class="place">
        <b>{where}</b>
        {#if cur}<span>bar {cur.inSec + 1 + cur.rep * cur.barsInSec} of {cur.barsInSec * Math.max(1, Math.round((studio.place.items.get(cur.instId)!.to - studio.place.items.get(cur.instId)!.from) / cur.barsInSec))}</span>{/if}
        <span class="beats" aria-hidden="true">{#each { length: beats } as _, i (i)}<i class:on={i === beat && jam.playing}></i>{/each}</span>
        {#if coming}<span class="muted">then {coming}</span>{/if}
      </div>
    {/if}

    {#if phase !== 'rescue'}
      <div class="chords">
        {#each rows as row, r (r)}
          <div class="row" class:later={r > 0}>
            {#each row as b (b.i)}
              {@const cs = chordsOf(b)}
              <div class="bar" class:now={going && b.i === bar} class:edge={b.first && b.i > at.from}>
                {#each cs as c, i (i)}<span>{c}</span>{:else}<span class="hold">{b.chords[0] ?? '–'}</span>{/each}
              </div>
            {/each}
          </div>
        {/each}
      </div>
      {#if words.length}
        <div class="words">{#each words as w (w.t)}<p class:now={w.now}>{w.text}</p>{/each}</div>
      {/if}
    {/if}
  </main>

  <div class="notes">
    {#if clipped}<p class="note bad"><Icon name="alert" size={15} /> Too loud: it clipped. Turn the input down a little.</p>{/if}
    {#if phase === 'review' && silent}<p class="note bad"><Icon name="alert" size={15} /> No sound came in from {input.label || 'the input'}. Check it’s plugged in, or pick another under Pedals and input.</p>{/if}
    {#if input.open && input.slow}<p class="note"><Icon name="alert" size={15} /> Bluetooth or a slow input: you’ll hear the song too late to play along. Use a cable.</p>{/if}
    {#if measure}<p class="note">This input hasn’t been measured, so takes may sit a little early or late. <button class="btn" onclick={() => (quiet(), (calibrating = true))}>Measure, six seconds</button><button class="btn ghost" onclick={notNow}>Not now</button></p>{/if}
    {#if error}<p class="note bad">{error} <button class="btn ghost icon" aria-label="Dismiss" onclick={() => ((studio.error = ''), (input.error = ''))}><Icon name="x" size={14} /></button></p>{/if}
  </div>

  <div class="level">
    {#if input.open}<Meter level={() => input.level} label="Input level" />{:else}<button class="btn ghost" onclick={() => input.start()}><Icon name="mic" size={15} /> Turn the microphone on</button>{/if}
  </div>

  <div class="big">
    {#if agains && phase !== 'counting'}
      <button class="again" class:sure={agains === 'mark' && sure} onclick={(e) => (e.currentTarget.blur(), act(agains))}><b>{label(agains)}</b><kbd>{hint.again}</kbd></button>
    {/if}
    {#if goes}
      <button class="go" class:stop={goes === 'stop' || goes === 'cancel'} class:red={goes === 'record'} onclick={(e) => (e.currentTarget.blur(), act(goes))}><b>{label(goes)}</b><kbd>{hint.go}</kbd></button>
    {/if}
    {#if phase === 'rescue'}
      <button class="again" onclick={() => confirm('Delete that recording for good?') && studio.discard(studio.interrupted[0])}><b>Delete it</b></button>
    {/if}
  </div>

  <footer>
    <div class="parts" role="group" aria-label="Parts">
      {#each parts as p (p.id)}
        <button class="p {p.state}" class:on={p.id === now} disabled={!!rec} title={p.state === 'has' ? 'Has a take' : p.state === 'unused' ? 'Not needed. Click to put it back' : p.state === 'skipped' ? 'Skipped for now' : 'Needs a take'} onclick={(e) => (e.currentTarget.blur(), p.state === 'unused' ? needed(p.id) : go(p.id))}>
          <Icon name={p.state === 'has' ? 'check' : p.state === 'unused' ? 'x' : p.state === 'skipped' ? 'chevron-right' : 'mic'} size={13} />{p.name}{#if p.state === 'unused'}<small>not needed</small>{/if}
        </button>
      {/each}
    </div>
    <div class="more">
      {#if !rec && now}
        {#if phase !== 'done'}<button class="btn ghost" onclick={(e) => (e.currentTarget.blur(), void hear())}><Icon name={playing ? 'stop' : 'play'} size={14} /> {playing ? 'Stop' : 'Play back'} <kbd>P</kbd></button>{/if}
        {#if phase === 'ready' && part?.state === 'needs'}<button class="btn ghost" onclick={(e) => (e.currentTarget.blur(), unneeded())}><Icon name="x" size={14} /> {here ? 'Not in this section' : 'This song doesn’t need it'} <kbd>X</kbd></button>{/if}
      {/if}
    </div>
  </footer>

  {#if open}
    <div class="pop" role="dialog" aria-label="Pedals and input">
      <div class="seg" role="radiogroup" aria-label="How many pedals">
        <button role="radio" aria-checked={pedals.count === 2} class:on={pedals.count === 2} onclick={() => (pedals.count = 2)}>Two pedals, or keys</button>
        <button role="radio" aria-checked={pedals.count === 1} class:on={pedals.count === 1} onclick={() => (pedals.count = 1)}>One pedal</button>
      </div>
      {#each jobs as w (w)}
        <div class="teach">
          <div><b>{w === 'go' ? (pedals.count === 1 ? 'The pedal' : 'First pedal') : 'Second pedal'}</b><span class="muted">{teaching === w ? 'Press it now…' : keyName(pedals[w], w)}</span></div>
          <button class="btn" class:on={teaching === w} onclick={(e) => ((teaching = teaching === w ? null : w), e.currentTarget.blur())}>{teaching === w ? 'Cancel' : 'Change'}</button>
          {#if pedals[w]}<button class="btn ghost" onclick={() => (pedals[w] = null)}>Usual keys</button>{/if}
        </div>
      {/each}
      <table>
        <thead><tr><th></th><th>{pedals.count === 1 ? 'Press' : 'First'}</th><th>{pedals.count === 1 ? 'Press twice' : 'Second'}</th></tr></thead>
        <tbody>
          <tr><th>Ready</th><td>Record</td><td>Skip the part</td></tr>
          <tr><th>Recording</th><td>Stop</td><td>{pedals.count === 1 ? '' : 'Mark the take to keep'}</td></tr>
          <tr><th>After</th><td>Keep, next part</td><td>Another go</td></tr>
        </tbody>
      </table>
      <p class="muted">Another go never deletes a take. Keys: R record and stop, K keep, A another go, P play back, N next, X not needed, 1 to 9 pick a take, Esc leave.</p>
      <label class="check"><input type="checkbox" bind:checked={left.back} /> Play it back when I stop</label>
      <label class="check"><input type="checkbox" checked={studio.prefs.click} onchange={() => studio.setPrefs({ click: !studio.prefs.click })} /> Metronome while recording</label>
      <label class="line"><span>Count in</span>
        <select value={studio.prefs.countIn} onchange={(e) => studio.setPrefs({ countIn: Number(e.currentTarget.value) as 0 | 1 | 2 })}><option value={0}>None</option><option value={1}>1 bar</option><option value={2}>2 bars</option></select>
      </label>
      <label class="line"><span>Input</span>
        <select value={input.device} onchange={(e) => input.pick(e.currentTarget.value)}>
          <option value="">The system’s input</option>
          {#each input.devices.filter((d) => d.id !== 'default') as d (d.id)}<option value={d.id}>{d.label}</option>{/each}
        </select>
      </label>
      {#if input.channels > 1}
        <label class="line"><span>Channel</span>
          <select value={input.ch} onchange={(e) => input.setChannels(Number(e.currentTarget.value) as Channels)}><option value={0}>1 (left), mono</option><option value={1}>2 (right), mono</option><option value={2}>1 + 2, stereo</option></select>
        </label>
      {/if}
      <div class="acts"><button class="btn" onclick={() => ((open = false), quiet(), (calibrating = true))}>Measure the latency</button><span class="grow"></span><button class="btn primary" onclick={() => (open = false)}>Done</button></div>
    </div>
  {/if}
  {#if calibrating}<Calibrate onclose={() => (calibrating = false)} />{/if}
</div>

<style>
  .tr {
    position: fixed;
    inset: 0;
    z-index: 60;
    background: var(--bg);
    display: flex;
    flex-direction: column;
    gap: clamp(6px, 1.4vh, 14px);
    padding: max(10px, env(safe-area-inset-top)) clamp(12px, 2.5vw, 32px) max(12px, env(safe-area-inset-bottom));
    transition: background 0.2s;
    overflow-y: auto;
  }
  .tr.rec {
    background: color-mix(in srgb, var(--danger) 9%, var(--bg));
  }
  header,
  footer {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
  }
  .song {
    font-size: 15px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .grow {
    flex: 1;
  }
  select {
    border: 0;
    background: var(--surface-2);
    color: var(--text);
    border-radius: 9px;
    height: 34px;
    padding: 0 8px;
    font-size: 13.5px;
    min-width: 0;
    max-width: 190px;
  }
  .sent {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12.5px;
  }
  main {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: clamp(4px, 1.4vh, 16px);
    text-align: center;
  }
  .who {
    display: flex;
    align-items: center;
    gap: 14px;
    max-width: 100%;
  }
  .ic {
    color: var(--k);
    display: inline-flex;
  }
  .ic.ok {
    color: var(--good);
  }
  h1 {
    margin: 0;
    font-size: clamp(34px, min(8vw, 10vh), 84px);
    line-height: 1.05;
    letter-spacing: -0.02em;
    overflow-wrap: anywhere;
  }
  .status {
    margin: 0;
    min-height: 1.4em;
    font-size: clamp(17px, 2.6vh, 26px);
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .status.hot {
    color: var(--danger);
    font-weight: 700;
  }
  .dot {
    width: 0.7em;
    height: 0.7em;
    border-radius: 50%;
    background: var(--danger);
    animation: pulse 1.2s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }
  .count {
    font-size: clamp(90px, 24vh, 220px);
    line-height: 1;
    font-weight: 750;
    color: var(--accent);
    font-variant-numeric: tabular-nums;
  }
  .place {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 4px 14px;
    font-size: clamp(18px, 3.2vh, 32px);
    font-variant-numeric: tabular-nums;
  }
  .beats {
    display: inline-flex;
    gap: 8px;
  }
  .beats i {
    width: 0.55em;
    height: 0.55em;
    border-radius: 50%;
    background: var(--surface-2);
  }
  .beats i.on {
    background: var(--accent);
  }
  .passes {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
  }
  .passes button,
  .p {
    border: 0;
    border-radius: 12px;
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    cursor: pointer;
  }
  .passes button {
    font-size: 17px;
    font-weight: 650;
    padding: 10px 18px;
  }
  .passes .on {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .chords {
    width: min(100%, 1100px);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .row {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 8px;
  }
  .later {
    opacity: 0.5;
  }
  .bar {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 0 0.5em;
    min-width: 0;
    min-height: clamp(48px, 11vh, 110px);
    border-radius: 16px;
    background: var(--surface);
    color: var(--chord);
    font-size: clamp(20px, min(5vw, 6.4vh), 54px);
    font-weight: 700;
    line-height: 1.05;
  }
  .later .bar {
    min-height: clamp(36px, 7vh, 70px);
    font-size: clamp(16px, min(4vw, 4vh), 34px);
  }
  .bar.edge {
    background: var(--surface-2);
  }
  .bar.now {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .hold {
    opacity: 0.4;
  }
  .words p {
    margin: 0;
    font-size: clamp(16px, 3vh, 30px);
    line-height: 1.3;
    color: var(--muted);
  }
  .words p.now {
    color: var(--text);
    font-weight: 600;
  }
  .notes {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  .note {
    margin: 0;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 8px;
    background: var(--accent-soft);
    border-radius: 12px;
    padding: 7px 12px;
    font-size: 14px;
  }
  .note.bad {
    background: color-mix(in srgb, var(--danger) 16%, transparent);
  }
  .level {
    flex: none;
    width: min(100%, 700px);
    margin: 0 auto;
    text-align: center;
  }
  .level :global(.meter) {
    height: 16px;
    border-radius: 8px;
  }
  .big {
    flex: none;
    display: flex;
    gap: 10px;
    justify-content: center;
    width: min(100%, 1100px);
    margin: 0 auto;
  }
  .big button {
    flex: 1 1 0;
    min-width: 0;
    min-height: clamp(64px, 13vh, 116px);
    border: 0;
    border-radius: 22px;
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 5px;
    cursor: pointer;
    padding: 6px 12px;
  }
  .big b {
    font-size: clamp(17px, 3vh, 28px);
    line-height: 1.15;
  }
  .big .go {
    flex-grow: 1.7;
    background: var(--accent);
    color: var(--accent-ink);
  }
  .big .red,
  .big .stop {
    background: var(--danger);
    color: #fff;
  }
  .big .sure {
    background: var(--good-soft);
    color: var(--good);
  }
  kbd {
    font: 600 11.5px/1 var(--font-ui);
    opacity: 0.65;
    background: none;
    border: 0;
    padding: 0;
  }
  footer {
    flex-wrap: wrap;
    min-height: 36px;
  }
  .parts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    flex: 1;
  }
  .p {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 12px;
    font-size: 13.5px;
    font-weight: 600;
  }
  .p.has :global(svg) {
    color: var(--good);
  }
  .p.unused,
  .p.skipped {
    color: var(--muted);
    background: transparent;
  }
  .p small {
    font-weight: 500;
  }
  .p.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .p:disabled {
    cursor: default;
    opacity: 0.6;
  }
  .more {
    display: flex;
    flex-wrap: wrap;
  }
  .pop {
    position: absolute;
    z-index: 5;
    top: 58px;
    right: clamp(12px, 2.5vw, 32px);
    width: min(400px, calc(100vw - 24px));
    max-height: calc(100dvh - 74px);
    overflow-y: auto;
    background: var(--surface);
    border-radius: 18px;
    box-shadow: 0 14px 50px rgb(0 0 0 / 0.35);
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    font-size: 13.5px;
  }
  .pop p {
    margin: 0;
    font-size: 12.5px;
  }
  .seg {
    display: flex;
    background: var(--surface-2);
    border-radius: 11px;
    padding: 3px;
  }
  .seg button {
    flex: 1;
    border: 0;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-weight: 600;
    padding: 7px;
    border-radius: 9px;
    cursor: pointer;
  }
  .seg .on {
    background: var(--surface);
    color: var(--text);
  }
  .teach {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .teach div {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  table {
    border-collapse: collapse;
    background: var(--surface-2);
    border-radius: 12px;
    font-size: 12.5px;
  }
  th,
  td {
    text-align: left;
    padding: 6px 10px;
    font-weight: 500;
  }
  th {
    color: var(--muted);
  }
  .check,
  .line,
  .acts {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .check input {
    accent-color: var(--accent);
  }
  .line span {
    width: 74px;
    color: var(--muted);
  }
  .line select {
    flex: 1;
    max-width: none;
  }
  @media (max-width: 720px) {
    .wide,
    footer kbd,
    .big kbd {
      display: none;
    }
    .more {
      width: 100%;
      justify-content: space-between;
    }
    .parts {
      flex-wrap: nowrap;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .p {
      flex: none;
    }
  }
</style>
