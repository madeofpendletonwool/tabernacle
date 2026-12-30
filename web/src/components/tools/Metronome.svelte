<script lang="ts">
  // The metronome: big beat dots (tap one: accent → normal → silent), the
  // BPM (± buttons, drag or scroll the number, tap tempo), start/stop, and
  // the meter, subdivision, sound, count-in and speed trainer. Used by the
  // Metronome page and the metronome sheet over a song.
  import { onDestroy } from 'svelte';
  import {
    currentAccents,
    loadSongTempo,
    metro,
    metroSettings,
    resetAccents,
    saveMetro,
    setAccent,
    setBpm,
    setMeter,
    toggleMetronome,
  } from '../../lib/metronome/metronome.svelte';
  import { dragBpm, isCompound, meterFor, meterLayout, METERS, SUBDIVISIONS, tempoName, type MeterId } from '../../lib/metronome/rhythm';
  import { CLICK_VOICES } from '../../lib/audio/synth';
  import { fmtBpm, MAX_BPM, MIN_BPM, TapTempo, TAP_RESET_MS } from '../../lib/tempo';
  import type { SongTools } from '../../lib/tools.svelte';
  import Icon from '../Icon.svelte';

  let {
    owner,
    song = null,
    compact = false,
  }: {
    /** Started from here, who owns the metronome: the song (stops when you leave it) or the page. */
    owner: 'song' | 'page';
    song?: SongTools | null;
    compact?: boolean;
  } = $props();

  let s = metroSettings;
  let layout = $derived(meterLayout(s.meter, s.feel));
  let accents = $derived.by(() => {
    void s.accents;
    void s.meter;
    void s.feel;
    return currentAccents();
  });
  let playing = $derived(metro.running);
  let shownBpm = $derived(playing && s.trainer.on ? metro.bpm : s.bpm);

  // ---- BPM: ± (hold repeats), drag, wheel, tap ----
  let repeat: ReturnType<typeof setInterval> | undefined;
  let repeatDelay: ReturnType<typeof setTimeout> | undefined;
  function holdStart(e: PointerEvent, d: number) {
    if (e.button !== 0) return;
    setBpm(s.bpm + d);
    repeatDelay = setTimeout(() => (repeat = setInterval(() => setBpm(s.bpm + d), 70)), 380);
  }
  function holdEnd() {
    clearTimeout(repeatDelay);
    clearInterval(repeat);
  }

  let drag: { y: number; bpm: number; id: number } | null = null;
  let dragging = $state(false);
  function dragStart(e: PointerEvent) {
    if (e.button !== 0) return;
    drag = { y: e.clientY, bpm: s.bpm, id: e.pointerId };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function dragMove(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.y;
    if (Math.abs(dy) > 4) dragging = true;
    if (dragging) setBpm(dragBpm(drag.bpm, dy));
  }
  function dragEnd() {
    drag = null;
    dragging = false;
  }
  let wheelAcc = 0;
  function onWheel(e: WheelEvent) {
    e.preventDefault();
    wheelAcc += e.deltaY;
    const steps = Math.trunc(wheelAcc / 40);
    if (steps) {
      wheelAcc -= steps * 40;
      setBpm(s.bpm - steps);
    }
  }
  function bpmKey(e: KeyboardEvent) {
    const d = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    setBpm(s.bpm + d * (e.shiftKey ? 5 : 1));
  }

  const tapper = new TapTempo();
  let taps = $state(0);
  let tapFlash = $state(0);
  let tapIdle: ReturnType<typeof setTimeout> | undefined;
  function tap(e?: Event) {
    e?.preventDefault();
    const v = tapper.tap(performance.now());
    taps = tapper.count;
    tapFlash++;
    clearTimeout(tapIdle);
    tapIdle = setTimeout(() => (taps = 0), TAP_RESET_MS);
    if (v !== null) setBpm(Math.round(v));
  }

  function toggle() {
    toggleMetronome(owner, song?.key ?? '');
  }

  // ---- song ----
  let songBpm = $derived(song?.bpm ?? null);
  let songMeter = $derived<MeterId | null>(song ? meterFor(song.timeSig) : null);
  let differs = $derived(!!song && (songBpm === null || Math.round(songBpm) !== s.bpm));
  let saved = $state(false);
  function saveToSong() {
    if (!song?.saveBpm) return;
    song.saveBpm(s.bpm);
    saved = true;
    setTimeout(() => (saved = false), 1800);
  }
  function useSong() {
    if (song && songMeter) loadSongTempo(songBpm, songMeter);
  }

  // ---- settings ----
  function set<K extends keyof typeof s>(k: K, v: (typeof s)[K]) {
    s[k] = v;
    saveMetro();
  }
  function setTrainer(patch: Partial<typeof s.trainer>) {
    s.trainer = { ...s.trainer, ...patch };
    saveMetro();
  }
  let showMore = $state(false);

  // Keys on the Metronome page: Space start/stop, ↑/↓ tempo, T tap.
  function onKey(e: KeyboardEvent) {
    if (owner !== 'page' || e.metaKey || e.ctrlKey || e.altKey) return;
    if ((e.target as HTMLElement).closest('input, textarea, select')) return;
    if (e.key === ' ') {
      e.preventDefault();
      if (!(e.target as HTMLElement).closest('button')) toggle();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if ((e.target as HTMLElement).closest('.bpm-num')) return;
      e.preventDefault();
      setBpm(s.bpm + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 5 : 1));
    } else if (e.key === 't' || e.key === 'T') tap();
  }

  onDestroy(() => {
    holdEnd();
    clearTimeout(tapIdle);
  });

  const unitLabel = (u: string) => (u === '♩.' ? 'dotted quarter' : u === '♪' ? 'eighth' : 'quarter');
  let size = $derived(layout.beats > 6 ? 'sm' : layout.beats > 4 ? 'md' : 'lg');
</script>

<svelte:window onkeydown={onKey} />

<div class="metro" class:compact class:playing>
  <div class="beats-wrap">
    {#if playing && metro.beat === 0 && !metro.countIn}
      {#key metro.downbeat}<span class="flash" aria-hidden="true"></span>{/key}
    {/if}
    <div class="beats {size}" role="group" aria-label="Beats: tap one to accent, play normally or silence it">
      {#each accents as a, i (i)}
        {@const now = playing && metro.beat === i}
        <button
          class="dot {a}"
          class:now
          class:count={now && metro.countIn}
          onclick={() => setAccent(i)}
          aria-label="Beat {i + 1}: {a === 'mute' ? 'silent' : a}"
          title="Tap: accent → normal → silent"
        >
          {#if now}{#key metro.pulse}<span class="ping"></span>{/key}{/if}
          <span class="num">{i + 1}</span>
        </button>
      {/each}
    </div>
    <div class="beat-note">
      {#if playing && metro.countIn}
        <b>Count-in</b>
      {:else if playing && s.trainer.on}
        Bar {metro.bar + 1}{#if metro.bpm >= s.trainer.max}{' · '}at target{/if}
      {:else}
        {tempoName(shownBpm)}
      {/if}
    </div>
  </div>

  <div class="bpm-row">
    <button class="pm" onpointerdown={(e) => holdStart(e, -1)} onpointerup={holdEnd} onpointerleave={holdEnd} onpointercancel={holdEnd} disabled={s.bpm <= MIN_BPM} aria-label="Slower"
      ><Icon name="minus" size={26} /></button
    >
    <div
      class="bpm-num"
      class:dragging
      role="spinbutton"
      tabindex="0"
      aria-label="Tempo"
      aria-valuenow={shownBpm}
      aria-valuemin={MIN_BPM}
      aria-valuemax={MAX_BPM}
      aria-valuetext="{shownBpm} beats per minute"
      title="Drag up or down, or scroll, to change"
      onpointerdown={dragStart}
      onpointermove={dragMove}
      onpointerup={dragEnd}
      onpointercancel={dragEnd}
      onwheel={onWheel}
      onkeydown={bpmKey}
    >
      <span class="val">{fmtBpm(shownBpm)}</span>
      <span class="unit"><span class="u">{layout.unit}</span> bpm</span>
    </div>
    <button class="pm" onpointerdown={(e) => holdStart(e, 1)} onpointerup={holdEnd} onpointerleave={holdEnd} onpointercancel={holdEnd} disabled={s.bpm >= MAX_BPM} aria-label="Faster"
      ><Icon name="plus" size={26} /></button
    >
  </div>

  <div class="go-row">
    <button class="tap" onpointerdown={tap} aria-label="Tap tempo">
      {#key tapFlash}<span class="tap-ring" class:go={tapFlash > 0}></span>{/key}
      Tap
      <span class="tap-dots" aria-hidden="true">{#each [0, 1, 2, 3] as i}<i class:on={taps > i}></i>{/each}</span>
    </button>
    <button class="start" class:on={playing} onclick={toggle} aria-label={playing ? 'Stop the metronome' : 'Start the metronome'}>
      <Icon name={playing ? 'stop' : 'play'} size={22} filled={playing} />
      {playing ? 'Stop' : 'Start'}
    </button>
    <button
      class="mute"
      class:off={!s.sound}
      onclick={() => set('sound', !s.sound)}
      aria-pressed={!s.sound}
      aria-label={s.sound ? 'Sound on (tap for visual only)' : 'Sound off: visual only'}
      title={s.sound ? 'Sound on' : 'Visual only'}><Icon name={s.sound ? 'volume' : 'volume-off'} size={20} /></button
    >
  </div>

  {#if song}
    <div class="song">
      <div class="song-info">
        <span class="muted">This song</span>
        {#if songBpm !== null}<b>♩ {fmtBpm(songBpm)}</b>{:else}<span class="muted">tempo unknown</span>{/if}
        {#if song.timeSig}<span class="muted">· {song.timeSig}</span>{/if}
      </div>
      {#if differs && songBpm !== null}
        <button class="btn ghost sm" onclick={useSong}>Use song tempo</button>
      {/if}
      {#if differs && song.canEdit && song.saveBpm}
        <button class="btn sm" class:on={saved} onclick={saveToSong} disabled={saved}>
          {saved ? 'Saved' : `Save ${s.bpm} BPM to song`}
        </button>
      {:else if saved}
        <span class="saved"><Icon name="check" size={14} /> Saved</span>
      {/if}
    </div>
  {/if}

  <div class="settings">
    <div class="row">
      <span class="lbl">Time</span>
      <div class="seg scroll" role="radiogroup" aria-label="Time signature">
        {#each METERS as m (m)}
          <button role="radio" aria-checked={s.meter === m} class:on={s.meter === m} onclick={() => setMeter(m)}>{m}</button>
        {/each}
      </div>
    </div>
    {#if isCompound(s.meter)}
      <div class="row">
        <span class="lbl">Count</span>
        <div class="seg" role="radiogroup" aria-label="Count compound time in">
          <button role="radio" aria-checked={s.feel === 'dotted'} class:on={s.feel === 'dotted'} onclick={() => setMeter(s.meter, 'dotted')}
            >In {meterLayout(s.meter, 'dotted').beats} (♩.)</button
          >
          <button role="radio" aria-checked={s.feel === 'eighth'} class:on={s.feel === 'eighth'} onclick={() => setMeter(s.meter, 'eighth')}
            >Every ♪</button
          >
        </div>
      </div>
    {/if}
    <div class="row">
      <span class="lbl">Clicks</span>
      <div class="seg" role="radiogroup" aria-label="Subdivision">
        {#each SUBDIVISIONS as d (d.v)}
          <button role="radio" aria-checked={s.subdivision === d.v} class:on={s.subdivision === d.v} title={d.title} aria-label={d.title} onclick={() => set('subdivision', d.v)}
            >{d.label}</button
          >
        {/each}
      </div>
    </div>

    <button class="more" onclick={() => (showMore = !showMore)} aria-expanded={showMore}>
      Sound, count-in and speed trainer <span class="chev" class:open={showMore}><Icon name="chevron-down" size={14} /></span>
    </button>

    {#if showMore}
      <div class="row">
        <span class="lbl">Sound</span>
        <div class="seg" role="radiogroup" aria-label="Click sound">
          {#each CLICK_VOICES as v (v.v)}
            <button role="radio" aria-checked={s.voice === v.v} class:on={s.voice === v.v} onclick={() => set('voice', v.v)}>{v.label}</button>
          {/each}
        </div>
      </div>
      <div class="row">
        <span class="lbl">Volume</span>
        <input
          class="vol"
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={s.volume}
          aria-label="Metronome volume"
          oninput={(e) => set('volume', Number(e.currentTarget.value))}
        />
      </div>
      <div class="row">
        <span class="lbl">Count-in</span>
        <div class="seg" role="radiogroup" aria-label="Count-in">
          {#each [0, 1, 2] as const as n (n)}
            <button role="radio" aria-checked={s.countIn === n} class:on={s.countIn === n} onclick={() => set('countIn', n)}
              >{n === 0 ? 'Off' : `${n} bar${n > 1 ? 's' : ''}`}</button
            >
          {/each}
        </div>
      </div>
      <div class="row">
        <span class="lbl">Speed trainer</span>
        <button class="switch" class:on={s.trainer.on} role="switch" aria-checked={s.trainer.on} aria-label="Speed trainer" onclick={() => setTrainer({ on: !s.trainer.on })}
          ><i></i></button
        >
      </div>
      {#if s.trainer.on}
        <div class="trainer">
          <span>+</span>
          <span class="mini">
            <button onclick={() => setTrainer({ step: Math.max(1, s.trainer.step - 1) })} aria-label="Smaller steps">−</button>
            <b>{s.trainer.step}</b>
            <button onclick={() => setTrainer({ step: Math.min(30, s.trainer.step + 1) })} aria-label="Bigger steps">+</button>
          </span>
          <span>BPM every</span>
          <span class="mini">
            <button onclick={() => setTrainer({ every: Math.max(1, s.trainer.every - 1) })} aria-label="Fewer bars">−</button>
            <b>{s.trainer.every}</b>
            <button onclick={() => setTrainer({ every: Math.min(32, s.trainer.every + 1) })} aria-label="More bars">+</button>
          </span>
          <span>bar{s.trainer.every > 1 ? 's' : ''}, up to</span>
          <span class="mini">
            <button onclick={() => setTrainer({ max: Math.max(MIN_BPM, s.trainer.max - 5) })} aria-label="Lower target">−</button>
            <b>{s.trainer.max}</b>
            <button onclick={() => setTrainer({ max: Math.min(MAX_BPM, s.trainer.max + 5) })} aria-label="Higher target">+</button>
          </span>
        </div>
      {/if}
      <div class="row end">
        <span class="hint">Beat {layout.unit} = {unitLabel(layout.unit)} note. Tap a beat dot to accent or silence it.</span>
        <button class="btn ghost sm" onclick={resetAccents}>Reset accents</button>
      </div>
    {/if}
  </div>
</div>

<style>
  .metro {
    display: flex;
    flex-direction: column;
    gap: 16px;
    font-family: var(--font-ui);
    --dot: 54px;
  }
  .compact {
    gap: 12px;
    --dot: 44px;
  }
  .beats-wrap {
    position: relative;
    padding: 16px 10px 10px;
    border-radius: 20px;
    background: var(--surface-2);
    overflow: hidden;
  }
  /* Beat one: the whole panel flashes, so it's seen from across a stage. */
  .flash {
    position: absolute;
    inset: 0;
    background: var(--accent);
    opacity: 0;
    animation: flash 0.32s ease-out;
    pointer-events: none;
  }
  @keyframes flash {
    from {
      opacity: 0.3;
    }
    to {
      opacity: 0;
    }
  }
  .beats {
    position: relative;
    display: flex;
    justify-content: center;
    flex-wrap: wrap;
    gap: 12px;
  }
  .beats.md {
    --dot: 44px;
    gap: 10px;
  }
  .beats.sm {
    --dot: 34px;
    gap: 7px;
  }
  .compact .beats.md {
    --dot: 38px;
  }
  .compact .beats.sm {
    --dot: 30px;
  }
  .dot {
    all: unset;
    position: relative;
    display: grid;
    place-items: center;
    width: var(--dot);
    height: var(--dot);
    border-radius: 50%;
    background: color-mix(in srgb, var(--text) 14%, transparent);
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
    transition:
      transform 0.08s,
      background 0.08s;
  }
  .dot.accent {
    background: color-mix(in srgb, var(--accent) 38%, transparent);
  }
  .dot.mute {
    background: transparent;
    box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--text) 14%, transparent);
  }
  .dot .num {
    font: 650 calc(var(--dot) * 0.3) var(--font-ui);
    color: var(--muted);
  }
  .dot.accent .num {
    color: var(--accent);
  }
  .dot.now {
    background: var(--text);
    transform: scale(1.12);
  }
  .dot.now .num {
    color: var(--bg);
  }
  .dot.accent.now {
    background: var(--accent);
  }
  .dot.accent.now .num {
    color: var(--accent-ink);
  }
  .dot.mute.now {
    background: color-mix(in srgb, var(--text) 22%, transparent);
  }
  .dot.mute.now .num {
    color: var(--text);
  }
  .dot.count {
    background: var(--muted);
  }
  .ping {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 60%, transparent);
    animation: ping 0.35s ease-out forwards;
  }
  @keyframes ping {
    to {
      box-shadow: 0 0 0 12px color-mix(in srgb, var(--accent) 0%, transparent);
    }
  }
  .beat-note {
    position: relative;
    margin-top: 10px;
    text-align: center;
    font-size: 12.5px;
    color: var(--muted);
    min-height: 1.2em;
  }
  .beat-note b {
    color: var(--text);
  }

  .bpm-row {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 14px;
  }
  .pm {
    all: unset;
    display: grid;
    place-items: center;
    width: 60px;
    height: 60px;
    border-radius: 50%;
    background: var(--surface-2);
    cursor: pointer;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    -webkit-tap-highlight-color: transparent;
    flex: none;
  }
  .pm:hover:not(:disabled) {
    background: var(--hover);
  }
  .pm:active:not(:disabled) {
    transform: scale(0.95);
  }
  .pm:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .compact .pm {
    width: 52px;
    height: 52px;
  }
  .bpm-num {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 150px;
    padding: 2px 8px;
    border-radius: 14px;
    cursor: ns-resize;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    outline: none;
  }
  .bpm-num:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .bpm-num.dragging {
    background: var(--accent-soft);
  }
  .val {
    font: 750 76px/1 var(--font-ui);
    letter-spacing: -0.04em;
    font-variant-numeric: tabular-nums;
  }
  .compact .val {
    font-size: 62px;
  }
  .unit {
    font-size: 13px;
    color: var(--muted);
  }
  .unit .u {
    color: var(--accent);
    font-size: 15px;
  }

  .go-row {
    display: grid;
    grid-template-columns: 1fr 1.4fr auto;
    gap: 10px;
  }
  .tap,
  .start,
  .mute {
    all: unset;
    box-sizing: border-box;
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    height: 58px;
    border-radius: 16px;
    font: 700 17px var(--font-ui);
    cursor: pointer;
    overflow: hidden;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    -webkit-tap-highlight-color: transparent;
  }
  .compact .tap,
  .compact .start,
  .compact .mute {
    height: 52px;
  }
  .tap {
    background: var(--accent-soft);
    color: var(--accent);
    flex-direction: column;
    gap: 4px;
    font-size: 15px;
  }
  .tap-ring {
    position: absolute;
    inset: 0;
    background: var(--accent);
    opacity: 0;
    pointer-events: none;
  }
  .tap-ring.go {
    animation: flash 0.25s ease-out;
  }
  .tap-dots {
    display: flex;
    gap: 5px;
  }
  .tap-dots i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.25;
  }
  .tap-dots i.on {
    opacity: 1;
  }
  .start {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .start:hover {
    filter: brightness(1.06);
  }
  .start.on {
    background: var(--text);
    color: var(--bg);
  }
  .mute {
    width: 58px;
    background: var(--surface-2);
    color: var(--text);
  }
  .compact .mute {
    width: 52px;
  }
  .mute.off {
    color: var(--muted);
  }

  .song {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 8px 8px 14px;
    border-radius: 12px;
    background: var(--surface-2);
    font-size: 13.5px;
  }
  .song-info {
    flex: 1;
    display: flex;
    gap: 6px;
    align-items: baseline;
    min-width: 0;
  }
  .btn.sm {
    height: 30px;
    font-size: 12.5px;
  }
  .song .btn:not(.ghost) {
    background: var(--accent);
    color: var(--accent-ink);
    font-weight: 600;
  }
  .saved {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--good);
    font-weight: 600;
    font-size: 12.5px;
  }

  .settings {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-width: 0;
  }
  .row.end {
    align-items: flex-start;
  }
  .lbl {
    font-size: 13px;
    color: var(--muted);
    flex: none;
  }
  .hint {
    font-size: 12px;
    color: var(--muted);
  }
  .seg {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    gap: 2px;
    border-radius: 10px;
    background: var(--surface-2);
    min-width: 0;
  }
  .seg.scroll {
    overflow-x: auto;
    scrollbar-width: none;
  }
  .seg.scroll::-webkit-scrollbar {
    display: none;
  }
  .seg button {
    all: unset;
    display: grid;
    place-items: center;
    min-width: 36px;
    height: 34px;
    padding: 0 9px;
    box-sizing: border-box;
    border-radius: 7px;
    font: 600 13px var(--font-ui);
    color: var(--muted);
    cursor: pointer;
    white-space: nowrap;
    flex: none;
    touch-action: manipulation;
  }
  .seg button:hover {
    color: var(--text);
  }
  .seg button.on {
    background: var(--bg);
    color: var(--text);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  }
  .more {
    all: unset;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 6px;
    font-size: 13px;
    color: var(--muted);
    cursor: pointer;
    border-radius: 8px;
  }
  .more:hover {
    color: var(--text);
  }
  .chev {
    display: inline-flex;
    transition: transform 0.15s;
  }
  .chev.open {
    transform: rotate(180deg);
  }
  .vol {
    flex: 1;
    max-width: 240px;
    accent-color: var(--accent);
  }
  .switch {
    all: unset;
    position: relative;
    width: 40px;
    height: 24px;
    border-radius: 999px;
    background: var(--line-strong);
    cursor: pointer;
    transition: background 0.15s;
  }
  .switch i {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: #fff;
    transition: transform 0.15s;
  }
  .switch.on {
    background: var(--accent);
  }
  .switch.on i {
    transform: translateX(16px);
  }
  .trainer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--surface-2);
    font-size: 13px;
    color: var(--muted);
  }
  .mini {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: 8px;
    background: var(--bg);
  }
  .mini b {
    min-width: 28px;
    text-align: center;
    color: var(--text);
    font-variant-numeric: tabular-nums;
  }
  .mini button {
    all: unset;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 6px;
    cursor: pointer;
    color: var(--text);
    touch-action: manipulation;
  }
  .mini button:hover {
    background: var(--hover);
  }
  @media (max-width: 400px) {
    .val {
      font-size: 64px;
    }
    .bpm-num {
      min-width: 120px;
    }
    .pm {
      width: 54px;
      height: 54px;
    }
    .row {
      flex-wrap: wrap;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .flash,
    .ping,
    .tap-ring.go {
      animation: none;
    }
    /* Still visible, without movement: a steady tint while beat one sounds. */
    .flash {
      opacity: 0.18;
    }
    .dot {
      transition: none;
    }
    .dot.now {
      transform: none;
    }
  }
</style>
