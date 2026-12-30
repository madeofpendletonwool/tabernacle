<script lang="ts">
  // The tuner: a big note name, a needle over ±50 cents that turns green in
  // tune, the tuning's strings (the one being tuned lights up; tap one to
  // tune just that string and hear its note), the tuning and A4 reference.
  // Used by the Tuner page and the tuner sheet over a song.
  import { onDestroy, onMount, untrack } from 'svelte';
  import { saveTuner, startTuner, stopTuner, tuner, tunerSettings, type TunerError } from '../../lib/tuner/tuner.svelte';
  import {
    A4_MAX,
    A4_MIN,
    clampA4,
    DEFAULT_TUNING,
    IN_TUNE_CENTS,
    INSTRUMENT_LABELS,
    stringLabel,
    tunerTarget,
    tuningById,
    tuningNotes,
    TUNINGS,
    type SongTuning,
    type Tuning,
    type TunerInstrument,
  } from '../../lib/tuner/tunings';
  import { noteName, noteOctave } from '../../lib/tuner/pitch';
  import { playReference, unlockAudio } from '../../lib/audio/engine';
  import { prefs } from '../../lib/settings.svelte';
  import Icon from '../Icon.svelte';

  let { fromSong = null, compact = false }: { fromSong?: SongTuning | null; compact?: boolean } = $props();

  // A song's tuning comes first; a tuning picked here is remembered for next time.
  const songChoice = untrack(() => fromSong);
  let tuning = $state.raw<Tuning>(untrack(() => songChoice?.tuning ?? tuningById(tunerSettings.tuningId) ?? DEFAULT_TUNING));
  let usingSong = $derived(!!songChoice && tuning === songChoice.tuning);
  /** A string picked to tune (its chip tapped); null: whichever string is played. */
  let picked = $state<number | null>(null);

  function pickTuning(id: string) {
    const t = id === 'song' && songChoice ? songChoice.tuning : tuningById(id);
    if (!t) return;
    tuning = t;
    picked = null;
    if (id !== 'song') {
      tunerSettings.tuningId = id;
      saveTuner();
    }
  }

  function setA4(v: number) {
    tunerSettings.a4 = clampA4(v);
    saveTuner();
  }

  const groups = (['guitar', 'ukulele', 'bass', 'chromatic'] as TunerInstrument[]).map((inst) => ({
    inst,
    label: INSTRUMENT_LABELS[inst],
    list: TUNINGS.filter((t) => t.instrument === inst),
  }));

  // ---- what's shown ----
  // The last pitch stays up (faded) for a moment after the string stops, so
  // there's time to read it.
  let shown = $state<number | null>(null);
  let fading = $state(false);
  let fadeTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const f = tuner.freq;
    untrack(() => {
      if (f !== null) {
        clearTimeout(fadeTimer);
        shown = f;
        fading = false;
      } else if (shown !== null && !fading) {
        fading = true;
        fadeTimer = setTimeout(() => {
          shown = null;
          fading = false;
        }, 1800);
      }
    });
  });

  let target = $derived(shown === null ? null : tunerTarget(shown, tuning, tunerSettings.a4, picked));
  let cents = $derived(target ? target.cents : 0);
  let inTune = $derived(!!target && !fading && Math.abs(cents) <= IN_TUNE_CENTS && (target.string >= 0 || !tuning.strings.length));
  let near = $derived(!!target && !fading && !inTune && Math.abs(cents) <= 15);
  let angle = $derived((Math.max(-50, Math.min(50, cents)) / 50) * 62);
  let label = $derived.by(() => {
    if (!target) return picked !== null ? stringLabel(tuning.strings[picked], tuning.spell) : '';
    return target.string >= 0 ? stringLabel(target.midi, tuning.spell) : noteName(target.midi);
  });
  let octave = $derived(target ? noteOctave(target.midi) : picked !== null ? noteOctave(tuning.strings[picked]) : null);

  function semis(c: number) {
    const s = Math.round(Math.abs(c) / 100);
    return s >= 1 ? ` · ${s} semitone${s > 1 ? 's' : ''}` : '';
  }
  let status = $derived.by(() => {
    if (tuner.status === 'starting') return 'Starting the microphone…';
    if (!target) return tuning.strings.length ? (picked !== null ? 'Play that string' : 'Play a string') : 'Play a note';
    if (inTune) return 'In tune';
    return (cents < 0 ? 'Tune up' : 'Tune down') + semis(cents);
  });

  // ---- strings ----
  const timbre = (t: Tuning) => (t.instrument === 'ukulele' ? 'ukulele' : t.instrument === 'bass' ? 'bass' : 'guitar');
  function tapString(i: number) {
    picked = i;
    if (tunerSettings.refTone && unlockAudio()) playReference(tuning.strings[i], timbre(tuning), tunerSettings.a4, prefs.volume);
  }
  // Which string has the same note twice (E…E): number them so they're told apart.
  let dupes = $derived(new Set(tuning.strings.map((m) => m % 12).filter((p, i, a) => a.indexOf(p) !== i)));

  // ---- the microphone ----
  const ERRORS: Record<TunerError, string> = {
    insecure:
      'The tuner needs a secure connection to use the microphone. Open Tabernacle over https:// (or as localhost on this computer).',
    unsupported: "This browser can't use the microphone here.",
    denied:
      "Microphone access is blocked for this site. Allow it in the browser's site settings (on iPhone: the ᴀA menu › Website Settings › Microphone), then try again.",
    nomic: 'No microphone found. Plug one in or check your input settings, then try again.',
    busy: 'The microphone is in use by another app. Close it, then try again.',
    other: "Couldn't start the microphone.",
  };
  // Opened with a tap, so the mic can start straight away (else: the Start button).
  onMount(() => {
    startTuner();
  });
  onDestroy(() => {
    clearTimeout(fadeTimer);
    stopTuner();
  });

  let showMeter = $derived(tuner.status === 'listening' || tuner.status === 'starting');
</script>

<div class="tuner" class:compact>
  <div class="top">
    <label class="pick">
      <span class="sr">Tuning</span>
      <select value={usingSong ? 'song' : tuning.id} onchange={(e) => pickTuning(e.currentTarget.value)}>
        {#if songChoice}
          <option value="song">This song: {songChoice.tuning.name} ({tuningNotes(songChoice.tuning)})</option>
        {/if}
        {#each groups as g (g.inst)}
          <optgroup label={g.label}>
            {#each g.list as t (t.id)}
              <option value={t.id}>{t.name}{t.strings.length ? ` · ${tuningNotes(t)}` : ''}</option>
            {/each}
          </optgroup>
        {/each}
      </select>
      <span class="pick-face">
        <span class="pick-name">{tuning.name}</span>
        {#if tuning.strings.length}<span class="pick-notes">{tuningNotes(tuning)}</span>{/if}
        <Icon name="chevron-down" size={14} />
      </span>
    </label>
    <div class="a4" title="Reference pitch: A4 = {tunerSettings.a4} Hz">
      <button onclick={() => setA4(tunerSettings.a4 - 1)} disabled={tunerSettings.a4 <= A4_MIN} aria-label="Lower A4"><Icon name="minus" size={14} /></button>
      <button class="a4-val" onclick={() => setA4(440)} aria-label="A4 is {tunerSettings.a4} Hz. Reset to 440"
        ><span>A4</span>{tunerSettings.a4}</button
      >
      <button onclick={() => setA4(tunerSettings.a4 + 1)} disabled={tunerSettings.a4 >= A4_MAX} aria-label="Raise A4"><Icon name="plus" size={14} /></button>
    </div>
  </div>

  {#if showMeter}
    <div class="meter" class:in={inTune} class:near class:idle={!target} class:fading aria-live="polite">
      <svg viewBox="0 0 320 178" aria-hidden="true">
        <!-- in-tune zone -->
        {#each [IN_TUNE_CENTS] as z}
          {@const a = (z / 50) * 62 * (Math.PI / 180)}
          <path class="zone" d="M {160 - 140 * Math.sin(a)} {170 - 140 * Math.cos(a)} A 140 140 0 0 1 {160 + 140 * Math.sin(a)} {170 - 140 * Math.cos(a)}" />
        {/each}
        {#each Array.from({ length: 21 }, (_, i) => i * 5 - 50) as c (c)}
          {@const a = (c / 50) * 62 * (Math.PI / 180)}
          {@const major = c % 25 === 0}
          {@const len = c === 0 ? 20 : major ? 13 : 7}
          <line
            class="tick"
            class:major
            x1={160 + 148 * Math.sin(a)}
            y1={170 - 148 * Math.cos(a)}
            x2={160 + (148 - len) * Math.sin(a)}
            y2={170 - (148 - len) * Math.cos(a)}
          />
        {/each}
        <text class="tl" x={160 + 162 * Math.sin(-1.082)} y={176 - 162 * Math.cos(-1.082)} text-anchor="middle">♭</text>
        <text class="tl" x={160 + 162 * Math.sin(1.082)} y={176 - 162 * Math.cos(1.082)} text-anchor="middle">♯</text>
        <g class="needle" style:transform="rotate({angle}deg)">
          <line x1="160" y1="92" x2="160" y2="26" />
        </g>
      </svg>
      <div class="note">
        <span class="name">{label || '–'}</span>{#if octave !== null && label}<sub>{octave}</sub>{/if}
      </div>
      <div class="status">
        {#if inTune}<Icon name="check" size={compact ? 18 : 22} />{/if}
        <span>{status}</span>
        {#if target && !inTune}<span class="cents">{cents > 0 ? '+' : '−'}{Math.abs(Math.round(cents))}¢</span>{/if}
      </div>
      <div class="hz">
        <span class="lvl" style:--lvl={tuner.level} title="Microphone level"><Icon name="mic" size={12} /><i></i></span>
        {#if shown !== null}{shown.toFixed(1)} Hz{:else}&nbsp;{/if}
      </div>
    </div>
  {:else}
    <div class="start">
      <span class="mic"><Icon name="mic" size={26} /></span>
      {#if tuner.status === 'error' && tuner.error}
        <p class="err">{ERRORS[tuner.error]}</p>
        {#if tuner.error !== 'insecure' && tuner.error !== 'unsupported'}
          <button class="btn primary big" onclick={startTuner}>Try again</button>
        {/if}
      {:else if tuner.status === 'paused'}
        <p>Paused while the app was in the background.</p>
        <button class="btn primary big" onclick={startTuner}>Resume tuner</button>
      {:else}
        <p>The tuner listens through your microphone. Nothing is recorded or sent anywhere.</p>
        <button class="btn primary big" onclick={startTuner}>Start tuner</button>
      {/if}
    </div>
  {/if}

  {#if tuning.strings.length}
    <div class="strings" role="group" aria-label="Strings">
      <button class="chip auto" class:on={picked === null} onclick={() => (picked = null)} title="Tune whichever string you play">Auto</button>
      {#each tuning.strings as m, i (i)}
        {@const lit = !!target && !fading && target.string === i}
        <button
          class="chip"
          class:on={picked === i}
          class:lit
          class:good={lit && inTune}
          onclick={() => tapString(i)}
          aria-pressed={picked === i}
          aria-label="String {tuning.strings.length - i}: {stringLabel(m, tuning.spell)}{tunerSettings.refTone ? '. Plays the note' : ''}"
          >{stringLabel(m, tuning.spell)}{#if dupes.has(m % 12)}<sub>{noteOctave(m)}</sub>{/if}</button
        >
      {/each}
    </div>
  {/if}

  {#if songChoice && usingSong}
    <p class="note-line">{songChoice.note || 'Tuning from the song.'}</p>
  {/if}

  <div class="foot">
    <button class="switch-row" role="switch" aria-checked={tunerSettings.refTone} onclick={() => ((tunerSettings.refTone = !tunerSettings.refTone), saveTuner())}>
      <span class="switch" class:on={tunerSettings.refTone}><i></i></span>
      Tap a string to hear its note
    </button>
  </div>
</div>

<style>
  .tuner {
    display: flex;
    flex-direction: column;
    gap: 16px;
    font-family: var(--font-ui);
    --note-size: 112px;
  }
  .tuner.compact {
    gap: 12px;
    --note-size: 80px;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
  .top {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  /* A native select under a soft face: the phone's own picker, our look. */
  .pick {
    position: relative;
    flex: 1;
    min-width: 0;
    display: block;
  }
  .pick select {
    position: absolute;
    inset: 0;
    width: 100%;
    opacity: 0;
    cursor: pointer;
    font-size: 16px; /* no zoom on iOS */
  }
  .pick-face {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 40px;
    padding: 0 12px;
    border-radius: 10px;
    background: var(--surface-2);
    font-size: 14px;
    pointer-events: none;
    white-space: nowrap;
    overflow: hidden;
  }
  .pick:focus-within .pick-face {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .pick-name {
    font-weight: 650;
  }
  .pick-notes {
    color: var(--muted);
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1;
    min-width: 0;
  }
  .a4 {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    gap: 2px;
    border-radius: 10px;
    background: var(--surface-2);
    flex: none;
  }
  .a4 button {
    all: unset;
    display: grid;
    place-items: center;
    height: 34px;
    min-width: 30px;
    border-radius: 7px;
    color: var(--muted);
    cursor: pointer;
    touch-action: manipulation;
  }
  .a4 button:hover:not(:disabled) {
    color: var(--text);
  }
  .a4 button:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .a4 .a4-val {
    display: flex;
    gap: 4px;
    align-items: center;
    padding: 0 4px;
    color: var(--text);
    font: 650 14px var(--font-ui);
    font-variant-numeric: tabular-nums;
  }
  .a4-val span {
    font-size: 11px;
    color: var(--muted);
    font-weight: 600;
  }

  .meter {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 14px 12px 14px;
    border-radius: 20px;
    background: var(--surface-2);
    transition: background-color 0.25s;
    --needle: var(--accent);
  }
  .meter.near {
    --needle: color-mix(in srgb, var(--good) 55%, var(--accent));
  }
  .meter.in {
    background: var(--good-soft);
    --needle: var(--good);
  }
  .meter svg {
    width: 100%;
    max-width: 380px;
    display: block;
    overflow: visible;
  }
  .compact .meter svg {
    max-width: 300px;
  }
  .tick {
    stroke: var(--muted);
    stroke-width: 2;
    stroke-linecap: round;
    opacity: 0.45;
  }
  .tick.major {
    stroke-width: 2.5;
    opacity: 0.8;
  }
  .tl {
    fill: var(--muted);
    font: 600 16px var(--font-ui);
  }
  .zone {
    fill: none;
    stroke: var(--good);
    stroke-width: 12;
    stroke-linecap: round;
    opacity: 0.3;
    transition: opacity 0.2s;
  }
  .meter.in .zone {
    opacity: 1;
  }
  .needle {
    transform-origin: 160px 170px;
    transition: transform 0.14s linear;
  }
  .needle line {
    stroke: var(--needle);
    stroke-width: 6;
    stroke-linecap: round;
    transition: stroke 0.2s;
  }
  .meter.idle .needle {
    opacity: 0.25;
  }
  .meter.fading .needle,
  .meter.fading .note,
  .meter.fading .status {
    opacity: 0.4;
  }
  .note {
    margin-top: -58px;
    display: flex;
    align-items: baseline;
    line-height: 1;
    font-weight: 750;
    letter-spacing: -0.03em;
    color: var(--text);
    transition: color 0.2s;
  }
  .compact .note {
    margin-top: -44px;
  }
  .name {
    font-size: var(--note-size);
  }
  .note sub {
    font-size: calc(var(--note-size) * 0.32);
    font-weight: 650;
    color: var(--muted);
    margin-left: 2px;
    vertical-align: baseline;
  }
  .meter.in .note {
    color: var(--good);
  }
  .meter.idle .name {
    color: var(--muted);
    opacity: 0.6;
  }
  .status {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 6px;
    min-height: 28px;
    font-size: 18px;
    font-weight: 650;
    color: var(--muted);
  }
  .compact .status {
    font-size: 16px;
  }
  .meter.in .status {
    color: var(--good);
  }
  .cents {
    font-variant-numeric: tabular-nums;
    color: var(--accent);
  }
  .hz {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 2px;
    font-size: 12.5px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .lvl {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .lvl i {
    width: 28px;
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(to right, var(--muted) calc(var(--lvl) * 100%), color-mix(in srgb, var(--muted) 25%, transparent) 0);
  }

  .start {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    padding: 26px 18px;
    border-radius: 20px;
    background: var(--surface-2);
    text-align: center;
  }
  .start p {
    margin: 0;
    max-width: 340px;
    font-size: 14px;
    color: var(--muted);
  }
  .start .err {
    color: var(--text);
  }
  .mic {
    display: grid;
    place-items: center;
    width: 54px;
    height: 54px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .big {
    height: 44px;
    padding: 0 22px;
    font-size: 15px;
    border-radius: 12px;
  }

  .strings {
    display: flex;
    gap: 6px;
    justify-content: center;
    flex-wrap: wrap;
  }
  .chip {
    all: unset;
    box-sizing: border-box;
    display: inline-flex;
    align-items: baseline;
    justify-content: center;
    min-width: 46px;
    height: 46px;
    padding: 0 10px;
    border-radius: 12px;
    line-height: 46px;
    background: var(--surface-2);
    font: 700 17px/46px var(--font-ui);
    cursor: pointer;
    touch-action: manipulation;
    transition:
      background 0.15s,
      color 0.15s,
      box-shadow 0.15s;
    -webkit-tap-highlight-color: transparent;
  }
  .chip sub {
    font-size: 10px;
    font-weight: 600;
    color: var(--muted);
    margin-left: 1px;
  }
  .chip:hover {
    background: var(--hover);
  }
  .chip.auto {
    font-size: 13px;
    font-weight: 650;
    color: var(--muted);
  }
  .chip.on {
    box-shadow: inset 0 0 0 2px var(--accent);
    color: var(--accent);
  }
  .chip.lit {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .chip.lit sub {
    color: inherit;
    opacity: 0.7;
  }
  .chip.good {
    background: var(--good);
    color: var(--bg);
  }
  .note-line {
    margin: -4px 0 0;
    text-align: center;
    font-size: 12.5px;
    color: var(--muted);
  }
  .foot {
    display: flex;
    justify-content: center;
  }
  .switch-row {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 10px;
    font-size: 13px;
    color: var(--muted);
    cursor: pointer;
    padding: 4px 6px;
    border-radius: 8px;
  }
  .switch-row:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .switch {
    position: relative;
    width: 34px;
    height: 20px;
    border-radius: 999px;
    background: var(--line-strong);
    transition: background 0.15s;
    flex: none;
  }
  .switch i {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #fff;
    transition: transform 0.15s;
  }
  .switch.on {
    background: var(--accent);
  }
  .switch.on i {
    transform: translateX(14px);
  }
  @media (max-width: 380px) {
    .tuner {
      --note-size: 92px;
    }
    .tuner.compact {
      --note-size: 70px;
    }
    .chip {
      min-width: 40px;
      padding: 0 8px;
    }
    .pick-notes {
      display: none;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .needle,
    .meter,
    .zone,
    .chip,
    .switch i {
      transition: none;
    }
  }
</style>
