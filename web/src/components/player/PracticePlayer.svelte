<script lang="ts">
  // The practice player: a bar docked at the bottom of the song page. Mini:
  // cover, title, play. Expanded: the waveform with the A–B loop, speed,
  // loop controls and count-in, the line being sung, and the section map.
  // Playing a YouTube video, the cover is the video itself (small, 16:9;
  // a placeholder until the first press of play, so nothing loads from
  // YouTube before that), and the tools that need the audio file (the
  // waveform, synced lyrics) step aside.
  import { media } from '../../lib/api';
  import { canReachServer } from '../../lib/offline/data.svelte';
  import type { PracticePlayer } from '../../lib/player/player.svelte';
  import { fmtTime, loopReady, MAX_RATE, MIN_RATE, RATE_CHIPS } from '../../lib/player/practice';
  import { ytWatchUrl } from '../../lib/player/youtube';
  import Icon from '../Icon.svelte';
  import Waveform from './Waveform.svelte';

  let {
    player,
    sections,
    marks,
    suggested = false,
    lyric = null,
    following = false,
    onpicker,
    onvideopicker,
    onheight,
  }: {
    player: PracticePlayer;
    /** The sheet's section headers, in order (for mapping). */
    sections: { line: number; label: string }[];
    /** Section starts in use (saved, or suggested from synced lyrics). */
    marks: { line: number; label: string; t: number }[];
    /** The marks come from synced lyrics, not saved yet. */
    suggested?: boolean;
    /** The line being sung right now (synced lyrics). */
    lyric?: string | null;
    /** The sheet is following the recording. */
    following?: boolean;
    onpicker: () => void;
    /** "Change video": the YouTube picker. */
    onvideopicker: () => void;
    /** The bar's height, so the page can keep clear of it. */
    onheight: (px: number) => void;
  } = $props();

  let p = $derived(player);
  let t = $derived(p.track!);
  let len = $derived(p.length);
  let bar = $state<HTMLElement>();
  let h = $state(0);
  $effect(() => onheight(h));

  let ratePct = $derived(Math.round(p.rate * 100));
  let yt = $derived(p.isYouTube);
  /** YouTube needs a connection (nothing of it is kept offline). */
  let offline = $derived(yt && !canReachServer());

  /** The switcher's YouTube side: there may be no video yet. */
  async function toYouTube() {
    await p.setSource('youtube');
    if (p.video?.video) return;
    if (p.video?.search && p.video.status === 'unsearched') await p.findVideo();
    if (!p.video?.video) onvideopicker();
  }
  let ready = $derived(loopReady(p.loop));

  function toggleExpanded() {
    p.expanded = !p.expanded;
    p.savePrefs();
  }

  // Mapping: the section to stamp next is the one after the latest section
  // (in sheet order) already stamped at or before where the recording is.
  let nextSection = $derived.by(() => {
    if (!p.mapping || !sections.length) return null;
    let last = -1;
    for (const m of p.draft) {
      if (m.t > p.time + 0.05) continue;
      last = Math.max(last, sections.findIndex((s) => s.line === m.line));
    }
    return sections[last + 1] ?? null;
  });
  const draftTime = (line: number) => p.draft.find((m) => m.line === line)?.t;

  function startMap() {
    p.startMapping(marks);
    menuOpen = false;
  }

  let menuOpen = $state(false);
  function onDocClick(e: MouseEvent) {
    if (menuOpen && !(e.target as Element).closest('.more')) menuOpen = false;
  }
</script>

<svelte:document onclick={onDocClick} />

{#snippet switcher()}
  <div class="seg src" role="group" aria-label="Play from">
    <button class:on={!yt} aria-pressed={!yt} onclick={() => p.setSource('navidrome')}><Icon name="music" size={13} /> Navidrome</button>
    <button class:on={yt} aria-pressed={yt} onclick={toYouTube} disabled={p.finding}><Icon name="play" size={12} /> {p.finding ? 'Finding…' : 'YouTube'}</button>
  </div>
{/snippet}

<div class="player" class:expanded={p.expanded} bind:this={bar} bind:clientHeight={h} role="region" aria-label="Practice player">
  {#if !p.expanded}
    <div class="mini-progress" style:width="{len ? (p.time / len) * 100 : 0}%"></div>
  {/if}
  <div class="inner">
    <div class="head">
      {#if yt}
        <div class="video" class:loaded={p.ytLoaded}>
          <div class="yt-host" {@attach p.videoHost}></div>
          {#if !p.ytLoaded}
            <button class="yt-ph" onclick={() => p.play()} disabled={offline} aria-label="Play the video" title="Play (loads YouTube)">
              <span class="yt-badge"><Icon name="play" size={p.expanded ? 16 : 12} /></span>
              {#if p.expanded}<span class="yt-word">YouTube</span>{/if}
            </button>
          {/if}
        </div>
      {:else}
        <button class="cover" onclick={toggleExpanded} aria-label={p.expanded ? 'Collapse the player' : 'Expand the player'}>
          {#if t.cover_id}<img src={media.coverUrl(t.cover_id, 120)} alt="" />{:else}<Icon name="music" size={18} />{/if}
        </button>
      {/if}
      <button class="titles" onclick={toggleExpanded} aria-label="{t.title} by {t.artist}. {p.expanded ? 'Collapse' : 'Expand'}">
        <b>{t.title}</b>
        <small>
          {#if offline}<span class="warn">Offline</span>{' · '}{:else if p.needsTap && !p.error}<span class="acc">Tap the video to start</span>{' · '}{/if}
          {#if p.mapping}<span class="acc">Mapping sections</span>{:else if p.loop.on && ready}<span class="acc"
              ><Icon name="repeat" size={11} /> {fmtTime(p.loop.a!, true)}–{fmtTime(p.loop.b!, true)}</span
            >{:else if p.rate !== 1}<span class="acc">{ratePct}%</span>{/if}{#if (p.mapping || (p.loop.on && ready) || p.rate !== 1) && t.artist}{' · '}{/if}{t.artist}{#if t.album && p.expanded}{' · '}{t.album}{/if}
        </small>
      </button>
      {#if !p.expanded}
        <span class="time-mini">{fmtTime(p.time)}</span>
      {/if}
      <button
        class="play"
        class:busy={p.buffering && (p.playing || (yt && p.ytLoaded))}
        disabled={offline && !p.playing}
        onclick={() => p.toggle()}
        aria-label={p.playing || p.counting ? 'Pause' : 'Play'}
        title="Play / pause  (K)"
      >
        {#if p.counting}<span class="count">{p.counting}</span>{:else}<Icon name={p.playing ? 'pause' : 'play'} size={18} />{/if}
      </button>
      {#if p.expanded && p.hasRecording}
        <span class="src-inline">{@render switcher()}</span>
      {/if}
      {#if p.expanded}
        <div class="more">
          <button class="icon-btn" onclick={() => (menuOpen = !menuOpen)} aria-label="More" aria-expanded={menuOpen} title="More"
            ><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"
              ><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg
            ></button
          >
          {#if menuOpen}
            <div class="menu" role="menu">
              {#if yt}
                <button role="menuitem" onclick={() => ((menuOpen = false), onvideopicker())}><Icon name="search" size={15} /> Change video</button>
                <a role="menuitem" href={ytWatchUrl(t.id, p.time)} target="_blank" rel="noreferrer external" onclick={() => (p.pause(), (menuOpen = false))}
                  ><Icon name="external" size={15} /> Open on YouTube</a
                >
                {#if p.canMap && sections.length}
                  <button role="menuitem" onclick={startMap}><Icon name="flag" size={15} /> Map sections to the video</button>
                {/if}
              {:else}
                <button role="menuitem" onclick={() => ((menuOpen = false), onpicker())}><Icon name="search" size={15} /> Wrong recording?</button>
                {#if p.canMap && sections.length}
                  <button role="menuitem" onclick={startMap}><Icon name="flag" size={15} /> Map sections to the recording</button>
                {/if}
              {/if}
            </div>
          {/if}
        </div>
      {/if}
      <button class="icon-btn" onclick={toggleExpanded} aria-label={p.expanded ? 'Collapse the player' : 'Expand the player'} title={p.expanded ? 'Collapse' : 'Expand'}
        ><Icon name={p.expanded ? 'chevron-down' : 'chevron-up'} size={18} /></button
      >
    </div>

    {#if p.expanded}
      {#if p.hasRecording}
        <div class="srcrow">{@render switcher()}</div>
      {/if}
      <div class="scrub">
        <Waveform
          peaks={yt ? null : p.peaks}
          time={p.time}
          duration={len}
          loop={p.loop}
          marks={p.mapping ? p.draft : marks}
          onseek={(x) => p.seek(x)}
          onmove={(w, x) => p.moveEnd(w, x)}
        />
        <div class="times">
          <span>{fmtTime(p.time)}</span>
          <span class="lyric" aria-live="off">
            {#if lyric}{lyric}{:else if p.error}<span class="err">{p.error}</span>{:else if offline}<span class="muted">YouTube needs a connection</span>{:else if yt}<span
                class="muted note"
                title="The waveform, synced lyrics and lock-screen controls work with a Navidrome recording">Some tools need a Navidrome recording</span
              >{:else if p.peaksState === 'loading'}<span class="muted">Drawing the waveform…</span>{:else if following}<span class="muted">The sheet follows the recording</span>{/if}
          </span>
          <span>{fmtTime(len)}</span>
        </div>
      </div>

      {#if p.mapping}
        <div class="mapping">
          <p class="hint">
            Play the song and tap each section as it starts. {#if nextSection}Next: <b>{nextSection.label}</b>{:else}All sections are stamped.{/if}
          </p>
          <div class="chips map">
            {#each sections as s (s.line)}
              {@const at = draftTime(s.line)}
              <button class="chip" class:done={at !== undefined} class:next={nextSection?.line === s.line} onclick={() => p.stamp(s.line, s.label)}
                >{s.label}{#if at !== undefined}<span class="at">{fmtTime(at)}</span>{/if}</button
              >
            {/each}
          </div>
          <div class="row">
            {#if nextSection}
              <button class="btn primary stamp" onclick={() => p.stamp(nextSection!.line, nextSection!.label)}><Icon name="flag" size={14} /> {nextSection.label} starts now</button>
            {/if}
            <button class="icon-btn" onclick={() => p.undoStamp()} disabled={!p.draft.length} aria-label="Undo the last stamp" title="Undo"><Icon name="undo" size={16} /></button>
            <span class="spacer"></span>
            <button class="btn ghost" onclick={() => p.cancelMapping()}>Cancel</button>
            <button class="btn primary" onclick={() => p.saveMapping()} disabled={p.saving}>{p.saving ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      {:else}
        <div class="controls">
          <div class="transport">
            <button class="icon-btn" onclick={() => p.skip(-5)} aria-label="Back 5 seconds" title="Back 5 s  (J)"><Icon name="rotate-back" size={17} /><span class="sk">5</span></button>
            <button class="icon-btn" onclick={() => p.skip(5)} aria-label="Forward 5 seconds" title="Forward 5 s"><Icon name="rotate-fwd" size={17} /><span class="sk">5</span></button>
          </div>
          <div class="speed" role="group" aria-label="Speed">
            <span class="lbl">Speed</span>
            <div class="seg">
              {#each RATE_CHIPS as r (r)}
                <button class:on={Math.abs(p.rate - r) < 0.001} onclick={() => p.setRate(r)} aria-pressed={Math.abs(p.rate - r) < 0.001}>{Math.round(r * 100)}</button>
              {/each}
            </div>
            <div class="fine">
              <button class="icon-btn sm" onclick={() => p.setRate(p.rate - 0.05)} disabled={p.rate <= MIN_RATE} aria-label="Slower" title="Slower  ( , )"><Icon name="minus" size={14} /></button>
              <span class="val" class:changed={p.rate !== 1}>{ratePct}%</span>
              <button class="icon-btn sm" onclick={() => p.setRate(p.rate + 0.05)} disabled={p.rate >= MAX_RATE} aria-label="Faster" title="Faster  ( . )"><Icon name="plus" size={14} /></button>
            </div>
          </div>
        </div>
        <div class="loop" role="group" aria-label="Loop">
          <div class="ab">
            <button class="pt" class:set={p.loop.a !== null} onclick={() => p.markA()} title="Set A here  (A)"
              ><b>A</b><span>{p.loop.a !== null ? fmtTime(p.loop.a, true) : 'Set'}</span></button
            >
            {#if p.loop.a !== null}
              <span class="nudge">
                <button onclick={() => p.nudge('a', -0.1)} aria-label="A 0.1 s earlier">−</button><button onclick={() => p.nudge('a', 0.1)} aria-label="A 0.1 s later">+</button>
              </span>
            {/if}
            <button class="pt" class:set={p.loop.b !== null} onclick={() => p.markB()} title="Set B here  (B)"
              ><b>B</b><span>{p.loop.b !== null ? fmtTime(p.loop.b, true) : 'Set'}</span></button
            >
            {#if p.loop.b !== null}
              <span class="nudge">
                <button onclick={() => p.nudge('b', -0.1)} aria-label="B 0.1 s earlier">−</button><button onclick={() => p.nudge('b', 0.1)} aria-label="B 0.1 s later">+</button>
              </span>
            {/if}
          </div>
          <div class="toggles">
            <button class="tg" class:on={p.loop.on} disabled={!ready} onclick={() => p.toggleLoop()} aria-pressed={p.loop.on} title="Loop A–B  (L)"
              ><Icon name="repeat" size={15} /> Loop</button
            >
            <button
              class="tg"
              class:on={p.countIn}
              disabled={!p.canCountIn}
              onclick={() => p.setCountIn(!p.countIn)}
              aria-pressed={p.countIn}
              title={p.canCountIn ? 'Count in one bar before each pass' : "Count-in needs the song's tempo"}><Icon name="metronome" size={15} /> Count-in</button
            >
            {#if p.loop.a !== null || p.loop.b !== null}
              <button class="icon-btn" onclick={() => p.clearLoop()} aria-label="Clear the loop" title="Clear the loop"><Icon name="x" size={15} /></button>
            {/if}
          </div>
        </div>
        {#if suggested && p.canEdit && marks.length}
          <p class="suggest">
            Sections placed from the synced lyrics. <button class="linkish" onclick={startMap}>Check and save</button>
          </p>
        {/if}
      {/if}
    {/if}
  </div>
</div>

<style>
  .player {
    position: fixed;
    left: 0;
    right: 0;
    /* Above the reader's action bar on a phone (the bottom dock, lib/chrome.svelte.ts). */
    bottom: var(--dock-h, 0px);
    z-index: 35;
    transition: bottom 0.22s ease;
    background: color-mix(in srgb, var(--surface) 92%, transparent);
    backdrop-filter: saturate(1.4) blur(14px);
    box-shadow:
      0 -1px 0 var(--line),
      0 -10px 30px rgb(0 0 0 / 0.18);
    padding-bottom: var(--dock-safe, env(safe-area-inset-bottom));
    font-family: var(--font-ui);
    animation: up 0.2s ease-out;
  }
  @keyframes up {
    from {
      transform: translateY(100%);
    }
  }
  .mini-progress {
    position: absolute;
    top: 0;
    left: 0;
    height: 2px;
    background: var(--accent);
    transition: width 0.25s linear;
  }
  .inner {
    max-width: 980px;
    margin: 0 auto;
    padding: 8px 20px;
  }
  .expanded .inner {
    padding: 10px 20px 12px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .cover {
    all: unset;
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 8px;
    overflow: hidden;
    display: grid;
    place-items: center;
    background: var(--surface-2);
    color: var(--muted);
    cursor: pointer;
  }
  .expanded .cover {
    width: 46px;
    height: 46px;
  }
  /* The YouTube video: 16:9, thumbnail-sized (it must stay on screen while it plays). */
  .video {
    position: relative;
    flex: none;
    width: 64px;
    height: 36px;
    border-radius: 7px;
    overflow: hidden;
    background: #111;
    transition:
      width 0.2s ease,
      height 0.2s ease;
  }
  .expanded .video {
    width: 192px;
    height: 108px;
    border-radius: 10px;
  }
  .yt-host {
    position: absolute;
    inset: 0;
  }
  .yt-ph {
    all: unset;
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    cursor: pointer;
    color: #fff;
    background:
      radial-gradient(120% 90% at 30% 20%, color-mix(in srgb, var(--accent) 35%, transparent), transparent 70%),
      linear-gradient(135deg, #22252b, #121316);
  }
  .yt-ph:disabled {
    cursor: default;
    opacity: 0.6;
  }
  .yt-badge {
    display: grid;
    place-items: center;
    width: 26px;
    height: 18px;
    border-radius: 5px;
    background: #e62117;
    color: #fff;
  }
  .expanded .yt-badge {
    width: 38px;
    height: 27px;
    border-radius: 8px;
  }
  .yt-word {
    font: 650 13px var(--font-ui);
    letter-spacing: 0.01em;
    opacity: 0.92;
  }
  .warn {
    color: var(--danger);
    font-weight: 600;
  }
  .note {
    cursor: help;
  }
  .srcrow {
    display: none;
    align-items: center;
    gap: 10px;
    margin-top: 10px;
  }
  .seg.src button {
    padding: 0 10px;
    gap: 5px;
    display: inline-flex;
    align-items: center;
  }
  .seg.src button:disabled {
    cursor: default;
    opacity: 0.6;
  }
  .play:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .menu a {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 9px 10px;
    border-radius: 8px;
    font-size: 14px;
    cursor: pointer;
  }
  .menu a:hover {
    background: var(--surface-2);
  }
  .cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .titles {
    all: unset;
    flex: 1;
    min-width: 0;
    cursor: pointer;
  }
  .titles b,
  .titles small {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .titles b {
    font-size: 14px;
    font-weight: 650;
  }
  .titles small {
    font-size: 12px;
    color: var(--muted);
  }
  .acc {
    color: var(--accent);
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }
  .time-mini {
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .play {
    all: unset;
    flex: none;
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--accent-ink);
    cursor: pointer;
    transition: transform 0.1s;
  }
  .play:active {
    transform: scale(0.94);
  }
  .play.busy {
    animation: breathe 1s ease-in-out infinite;
  }
  @keyframes breathe {
    50% {
      opacity: 0.7;
    }
  }
  .count {
    font: 800 17px var(--font-ui);
  }
  .icon-btn {
    all: unset;
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 9px;
    color: var(--muted);
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .icon-btn:hover:not(:disabled) {
    background: var(--surface-2);
    color: var(--text);
  }
  .icon-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .icon-btn svg circle {
    fill: currentColor;
  }
  .icon-btn.sm {
    width: 28px;
    height: 28px;
  }
  .sk {
    position: absolute;
    font: 700 7.5px var(--font-ui);
    top: 50%;
    left: 50%;
    transform: translate(-50%, -40%);
  }
  .more {
    position: relative;
  }
  .menu {
    position: absolute;
    right: 0;
    bottom: 42px;
    z-index: 2;
    min-width: 250px;
    padding: 6px;
    background: var(--surface);
    border-radius: 12px;
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.2),
      0 12px 32px rgb(0 0 0 / 0.35);
  }
  .menu button {
    all: unset;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 9px 10px;
    border-radius: 8px;
    font-size: 14px;
    cursor: pointer;
  }
  .menu button:hover {
    background: var(--surface-2);
  }
  .scrub {
    margin-top: 14px;
  }
  .times {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 10px;
    margin-top: 6px;
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .lyric {
    text-align: center;
    color: var(--text);
    font-style: italic;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lyric .muted {
    font-style: normal;
  }
  .err {
    color: var(--danger);
    font-style: normal;
  }
  .controls {
    display: flex;
    align-items: center;
    gap: 10px 16px;
    margin-top: 10px;
    flex-wrap: wrap;
  }
  .transport {
    display: flex;
    gap: 2px;
  }
  .speed {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .lbl {
    font-size: 12.5px;
    color: var(--muted);
  }
  .seg {
    display: inline-flex;
    padding: 3px;
    gap: 2px;
    border-radius: 10px;
    background: var(--surface-2);
  }
  .seg button {
    all: unset;
    min-width: 34px;
    height: 28px;
    display: grid;
    place-items: center;
    border-radius: 7px;
    font: 600 12.5px var(--font-ui);
    color: var(--muted);
    cursor: pointer;
    font-variant-numeric: tabular-nums;
    touch-action: manipulation;
  }
  .seg button.on {
    background: var(--bg);
    color: var(--text);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  }
  .fine {
    display: flex;
    align-items: center;
  }
  .val {
    min-width: 42px;
    text-align: center;
    font: 650 13px var(--font-ui);
    font-variant-numeric: tabular-nums;
  }
  .val.changed {
    color: var(--accent);
  }
  .loop {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px 12px;
    margin-top: 8px;
  }
  .ab,
  .toggles {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .pt {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 10px 0 6px;
    border-radius: 9px;
    background: var(--surface-2);
    cursor: pointer;
    font: 600 12.5px var(--font-ui);
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
  .pt b {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font-size: 11px;
  }
  .pt.set {
    color: var(--text);
  }
  .pt.set b {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .nudge {
    display: inline-flex;
    margin-left: -3px;
  }
  .nudge button {
    all: unset;
    width: 22px;
    height: 28px;
    display: grid;
    place-items: center;
    color: var(--muted);
    font: 600 15px var(--font-ui);
    cursor: pointer;
    border-radius: 6px;
  }
  .nudge button:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  .tg {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 11px;
    border-radius: 9px;
    background: var(--surface-2);
    font: 600 12.5px var(--font-ui);
    color: var(--muted);
    cursor: pointer;
  }
  .tg.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tg:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .suggest {
    margin: 8px 0 0;
    font-size: 12.5px;
    color: var(--muted);
  }
  .linkish {
    all: unset;
    color: var(--accent);
    font-weight: 600;
    cursor: pointer;
  }
  .mapping {
    margin-top: 10px;
  }
  .hint {
    margin: 0 0 8px;
    font-size: 13px;
    color: var(--muted);
  }
  .hint b {
    color: var(--text);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    max-height: 92px;
    overflow-y: auto;
  }
  .chip {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 10px;
    border-radius: 999px;
    background: var(--surface-2);
    font: 600 12.5px var(--font-ui);
    color: var(--muted);
    cursor: pointer;
  }
  .chip.done {
    color: var(--text);
  }
  .chip .at {
    color: var(--section);
    font-variant-numeric: tabular-nums;
    font-weight: 500;
  }
  .chip.next {
    background: var(--accent-soft);
    color: var(--accent);
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 10px;
  }
  .spacer {
    flex: 1;
  }
  .stamp {
    height: 36px;
  }
  @media (max-width: 640px) {
    .src-inline {
      display: none;
    }
    .srcrow {
      display: flex;
    }
    .expanded .video {
      width: 112px;
      height: 63px;
    }
    .inner,
    .expanded .inner {
      padding-left: 12px;
      padding-right: 12px;
    }
    .player.expanded {
      border-radius: 18px 18px 0 0;
    }
    .speed .lbl {
      display: none;
    }
    .controls {
      gap: 8px;
    }
    .speed {
      flex: 1;
      justify-content: space-between;
    }
    .seg button {
      min-width: 30px;
    }
    .fine .icon-btn.sm {
      display: none;
    }
    .val {
      min-width: 36px;
    }
    .loop {
      gap: 8px;
    }
    .ab {
      gap: 4px;
    }
    .pt {
      padding: 0 8px 0 5px;
    }
    .mapping .row {
      flex-wrap: wrap;
    }
    .stamp {
      flex: 1 1 100%;
      justify-content: center;
    }
    .chips.map {
      max-height: 72px;
    }
  }
</style>
