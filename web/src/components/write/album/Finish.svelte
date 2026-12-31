<script lang="ts">
  // Finishing the album: how loud, each song against the rest and into the
  // next, what to look over, and the files. finishing.svelte.ts does the work.
  import { onDestroy } from 'svelte';
  import './album.css';
  import Icon from '../../Icon.svelte';
  import SongEnds from './SongEnds.svelte';
  import { unlockAudio } from '../../../lib/audio/engine';
  import { stopJam } from '../../../lib/write/jam/engine.svelte';
  import { albumApi } from '../../../lib/write/album/api';
  import { checklist, FORMATS, type Format, going, lengthText, MOST_SECONDS, pickSeconds } from '../../../lib/write/album/export';
  import { finishing, RATE } from '../../../lib/write/album/finishing.svelte';
  import { isRpm, trackTitle } from '../../../lib/write/album/goal';
  import { albumFinish, didText, energyOf, lengthOf, LOUDNESS, masterState, quieter, shapeOf, sticksOut } from '../../../lib/write/album/master';
  import { STALE_MIX, staleMix } from '../../../lib/write/album/stage';
  import type { Album, AlbumFinish, AlbumTrack, TrackPatch } from '../../../lib/write/album/types';

  let { album: a, online, run }: { album: Album; online: boolean; run: (f: () => Promise<Album>) => Promise<Album | null> } = $props();
  // svelte-ignore state_referenced_locally
  const work = finishing(a.id);

  let f = $derived(albumFinish(a));
  let mixed = $derived(a.tracks.filter((t) => t.song?.mix));
  let states = $derived(new Map(a.tracks.map((t) => [t.id, masterState(f, t)])));
  let todo = $derived(mixed.filter((t) => states.get(t.id) !== 'ok'));
  let checks = $derived(checklist(a));
  let job = $derived(work.job);
  const set = (p: Partial<AlbumFinish>) => run(() => albumApi.patch(a.id, { finish: { ...f, ...p } }));
  const setTrack = (t: AlbumTrack, p: TrackPatch) => run(() => albumApi.patchTrack(a.id, t.id, p));

  const stale = (t: AlbumTrack) => (t.song?.mix && t.song.facts ? staleMix(t.song.facts) : '');
  const lufs = (v: number) => `${v.toFixed(1).replace('-', '−')} LUFS`;
  function stateText(t: AlbumTrack): string {
    const r = t.master?.result;
    switch (states.get(t.id)) {
      case 'no-mix':
        return t.song ? 'No mixdown yet' : 'Not started';
      case 'none':
        return 'Not mastered yet';
      case 'old-mix':
        return 'Out of date: it’s been mixed down again since';
      case 'old-settings':
        return 'Out of date: the settings have changed since';
    }
    const q = f.quiet && f.loudness !== 'asis' ? quieter(energyOf(t)) : 0;
    return `${didText(r!)}${q ? `, kept ${q} dB quieter: it’s a quiet song` : ''}`;
  }

  // ---- listening ----
  let hearing = $state<string | null>(null);
  let loading = $state(false);
  let sound = $state('');
  let whole = $state<{ id: number; url: string } | null>(null);
  let source: AudioBufferSourceNode | null = null;
  let quit: AbortController | null = null;
  function hush() {
    quit?.abort();
    quit = null;
    source?.stop();
    source = null;
    hearing = null;
    loading = false;
  }
  function drop() {
    if (whole) URL.revokeObjectURL(whole.url);
    whole = null;
  }
  onDestroy(() => {
    hush();
    drop();
  });
  let next = (t: AlbumTrack) => {
    const l = going(a).map((x) => x.t);
    return l[l.findIndex((x) => x.id === t.id) + 1];
  };
  const ready = (t: AlbumTrack | undefined) => !!t?.master?.result && t.master.mix === t.song?.mix?.uid;
  /** From this song on, one join after another (or just the one). */
  async function join(from: AlbumTrack, on = false) {
    const ctx = unlockAudio();
    hush();
    drop();
    if (!ctx) return;
    stopJam();
    sound = '';
    const mine = (quit = new AbortController());
    try {
      for (let t: AlbumTrack | undefined = from, n = next(from); t && n; t = n, n = next(n)) {
        if (!ready(t) || !ready(n)) {
          if (on) continue;
          break;
        }
        hearing = `${on ? 'all' : 'one'}:${t.id}`;
        loading = true;
        const { chans } = await work.join(t, n, mine.signal);
        if (mine.signal.aborted) return;
        loading = false;
        const b = ctx.createBuffer(2, chans[0].length, RATE);
        chans.forEach((c, i) => b.copyToChannel(c, i));
        const s = (source = ctx.createBufferSource());
        s.buffer = b;
        s.connect(ctx.destination);
        await new Promise<void>((r) => {
          s.onended = () => r();
          s.start();
        });
        s.disconnect();
        if (mine.signal.aborted || !on) break;
      }
      if (quit === mine) hush();
    } catch (e) {
      if (mine.signal.aborted) return;
      sound = (e as Error).message;
      hush();
    }
  }
  async function play(t: AlbumTrack) {
    hush();
    drop();
    sound = '';
    const mine = (quit = new AbortController());
    hearing = `song:${t.id}`;
    loading = true;
    try {
      const b = await work.whole(t, mine.signal);
      if (mine.signal.aborted) return;
      whole = { id: t.id, url: URL.createObjectURL(b) };
    } catch (e) {
      if (!mine.signal.aborted) sound = (e as Error).message;
    }
    if (!mine.signal.aborted) hush();
  }
  let hearingId = $derived(hearing ? Number(hearing.split(':')[1]) : 0);
  let joins = $derived(going(a).filter(({ t }) => ready(t) && ready(next(t))));

  let openId = $state<number | null>(null);
  let openTrack = $derived(a.tracks.find((t) => t.id === openId && t.master?.heard));

  // ---- the files ----
  let formats = $state<Format[]>(work.halted?.formats ?? ['mp3', 'flac']);
  let withSheet = $state(work.halted?.sheet ?? true);
  let list = $derived(going(a));
  let seconds = $derived(list.reduce((n, { t }) => n + pickSeconds(t), 0));
  let about = $derived(formats.reduce((n, k) => n + seconds * FORMATS.find((x) => x.id === k)!.size, 0));
  let picked = $derived(list.find((x) => x.t.id === f.pick)?.t);
  const toggle = (k: Format) => (formats = formats.includes(k) ? formats.filter((x) => x !== k) : [...FORMATS.map((x) => x.id)].filter((x) => x === k || formats.includes(x)));
  const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${n < 9.95e6 ? (n / 1e6).toFixed(1) : Math.round(n / 1e6)} MB`);
  function yearOf(e: Event) {
    const v = Number((e.currentTarget as HTMLInputElement).value);
    set({ year: v >= 1900 && v <= 2200 ? Math.round(v) : undefined });
  }

  let coverBusy = $state(false);
  let coverError = $state('');
  /** Made smaller here first: a photo from a phone can be bigger than the server takes. */
  async function cover(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    coverBusy = true;
    coverError = '';
    try {
      const pic = await createImageBitmap(file).catch(() => {
        throw new Error('That picture can’t be opened here. Try a JPEG or PNG.');
      });
      const k = Math.min(1, 1600 / Math.max(pic.width, pic.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(pic.width * k));
      c.height = Math.max(1, Math.round(pic.height * k));
      const g = c.getContext('2d')!;
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      g.imageSmoothingQuality = 'high';
      g.drawImage(pic, 0, 0, c.width, c.height);
      pic.close();
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.92));
      if (!blob) throw new Error('That picture can’t be used.');
      await run(() => albumApi.setCover(a.id, blob));
    } catch (e) {
      coverError = (e as Error).message;
    }
    coverBusy = false;
  }
</script>

{#snippet progress()}
  <div class="job" role="status">
    <div class="line"><span>{job!.text}…</span><button class="btn" onclick={() => work.stop()}>Stop</button></div>
    <div class="prog"><i style:width="{Math.max(3, job!.share * 100)}%"></i></div>
    <p class="muted small">You can use the rest of the app meanwhile. What’s finished is kept if you stop or close this.</p>
  </div>
{/snippet}

{#if !a.tracks.length}
  <p class="empty">No songs yet. Finishing starts once they have mixdowns.</p>
{:else}
  <div class="finish">
    <section aria-label="Mastering">
      <h3>Make it sound like one record</h3>
      <p class="muted">Sets how loud each song is against the others, evens out the tone a little, and keeps peaks from distorting. It’s called mastering. Your mixdowns stay as they are.</p>
      <div class="loud" role="radiogroup" aria-label="How loud">
        {#each LOUDNESS as l (l.id)}
          <button role="radio" aria-checked={f.loudness === l.id} class:on={f.loudness === l.id} disabled={!online || !!job} onclick={() => set({ loudness: l.id })}><b>{l.label}</b><span>{l.note}{l.lufs ? ` (${String(l.lufs).replace('-', '−')} LUFS)` : ''}</span></button>
        {/each}
      </div>
      <p class="muted small">LUFS is loudness as people hear it. Closer to 0 is louder.</p>
      {#if f.loudness !== 'asis'}
        <label class="check"><input type="checkbox" checked={f.quiet} disabled={!online || !!job} onchange={(e) => set({ quiet: e.currentTarget.checked })} /> Keep quiet songs quieter (going by their energy)</label>
        <label class="check"><input type="checkbox" checked={f.tone} disabled={!online || !!job} onchange={(e) => set({ tone: e.currentTarget.checked })} /> Nudge songs that are much boomier or brighter than the rest</label>
      {/if}
      {#if work.error}<p class="err" role="alert">{work.error}</p>{/if}
      {#if job?.what === 'master'}
        {@render progress()}
      {:else}
        <div class="acts">
          <button class="btn primary" disabled={!online || !!job || !todo.length} onclick={() => work.master()}><Icon name={todo.length ? 'wand' : 'check'} size={15} /> {!mixed.length ? 'No mixdowns yet' : !todo.length ? 'Mastered' : todo.length === mixed.length ? 'Master the album' : `Master ${todo.length} ${todo.length === 1 ? 'song' : 'songs'}`}</button>
          {#if mixed.length > 1 && !todo.length}<button class="btn ghost" disabled={!online || !!job} title="Sets every song against the rest again" onclick={() => work.master(true)}>Do them all again</button>{/if}
        </div>
      {/if}
    </section>

    <section aria-label="Songs">
      <div class="head">
        <h3>Song by song</h3>
        {#if joins.length > 1}
          {#if hearing?.startsWith('all')}<button class="btn" onclick={hush}><Icon name="stop" size={13} /> Stop</button>
          {:else}<button class="btn" onclick={() => join(joins[0].t, true)}><Icon name="play" size={13} /> Hear every join</button>{/if}
        {/if}
      </div>
      {#if sound}<p class="err" role="alert">{sound}</p>{/if}
      <ol>
        {#each a.tracks as t, i (t.id)}
          {@const st = states.get(t.id)}
          {@const r = st === 'ok' ? t.master!.result : null}
          {@const n = next(t)}
          {@const here = hearing === `one:${t.id}` || hearing === `all:${t.id}`}
          <li class:off={st === 'no-mix'}>
            <div class="row">
              <span class="n">{i + 1}</span>
              <div class="what">
                <b>{trackTitle(t)}</b>
                {#if stale(t)}<span class="small warm">{STALE_MIX[stale(t) || 'changed']}. Mix it down again to hear it here</span>{/if}
                <span class="small" class:warm={st === 'old-mix' || st === 'old-settings'} class:muted={st !== 'old-mix' && st !== 'old-settings'}>{stateText(t)}</span>
              </div>
              {#if r}<span class="lufs muted small" title="Loudness, and the highest peak">{lufs(r.lufs)}</span>{/if}
              {#if t.master?.heard && st !== 'old-mix' && st !== 'no-mix'}<span class="len muted small">{lengthText(lengthOf({ ...shapeOf(t, t.master.heard), gap: 0 }))}</span>{/if}
              {#if r}
                <button class="btn ghost icon" aria-label="{hearing === `song:${t.id}` ? 'Stop' : 'Play'} {trackTitle(t)}, mastered" disabled={!online && hearing !== `song:${t.id}`} onclick={() => (hearing === `song:${t.id}` ? hush() : play(t))}>{#if hearing === `song:${t.id}`}<span class="spin"></span>{:else}<Icon name="play" size={14} />{/if}</button>
              {/if}
              {#if t.master?.heard && t.master.mix === t.song?.mix?.uid}<button class="btn ghost icon" aria-label="Start, end and fades of {trackTitle(t)}" title="Start, end and fades" onclick={() => (openId = t.id)}><Icon name="sliders" size={15} /></button>{/if}
            </div>
            {#if whole?.id === t.id}<!-- svelte-ignore a11y_media_has_caption --><audio src={whole.url} controls autoplay></audio>{/if}
            {#if t.master?.mix === t.song?.mix?.uid}{#each sticksOut(f, t, a.tracks) as s (s)}<p class="out small"><Icon name="ear" size={13} /><span>{s}.</span></p>{/each}{/if}
          </li>
          {#if ready(t) && ready(n)}
            <li class="join">
              <button disabled={!online} class:on={here} onclick={() => (here ? hush() : join(t))}>
                {#if here && loading}<span class="spin"></span>{:else}<Icon name={here ? 'stop' : 'play'} size={11} />{/if}
                {here ? (loading ? 'Getting it ready' : `Into ${trackTitle(n)}`) : `Hear the join${shapeOf(t, t.master!.heard).gap ? ` (${shapeOf(t, t.master!.heard).gap} s of quiet)` : ' (no gap)'}`}
              </button>
            </li>
          {/if}
        {/each}
      </ol>
    </section>

    <section aria-label="Before you export">
      <h3>Before you export</h3>
      <ul class="checks">
        {#each checks as c (c.text)}
          <li class:ok={c.ok}><Icon name={c.ok ? 'check' : 'alert'} size={15} /><span>{c.text}{#if c.songs?.length}<span class="muted">{' '}{c.songs.join(', ')}.</span>{/if}</span></li>
        {/each}
      </ul>
      <p class="muted small">Nothing here stops you.</p>
    </section>

    <section aria-label="The files">
      <h3>The files</h3>
      <div class="cover">
        {#if a.cover}<img src={a.cover.url} alt="The cover" />{:else}<span class="none"><Icon name="disc" size={26} /></span>{/if}
        <div>
          <b>Cover</b>
          <span class="muted small">{a.cover ? 'It goes in every file.' : 'Optional. A square picture works best.'}</span>
          <div class="acts">
            <label class="btn" class:disabled={!online || coverBusy}>{coverBusy ? 'Adding…' : a.cover ? 'Change' : 'Add a picture'}<input type="file" accept="image/*" disabled={!online || coverBusy} onchange={cover} /></label>
            {#if a.cover}<button class="btn ghost" disabled={!online} onclick={() => run(() => albumApi.dropCover(a.id))}>Remove</button>{/if}
          </div>
          {#if coverError}<p class="err">{coverError}</p>{/if}
        </div>
      </div>
      <label class="al-label year">Year<input class="al-field" type="number" inputmode="numeric" min="1900" max="2200" value={f.year ?? ''} placeholder={String(new Date().getFullYear())} disabled={!online} onchange={yearOf} /></label>
      <div class="formats" role="group" aria-label="Formats">
        {#each FORMATS as k (k.id)}<label class:on={formats.includes(k.id)}><input type="checkbox" checked={formats.includes(k.id)} disabled={!!job} onchange={() => toggle(k.id)} /><span><b>{k.label}</b><span>{k.note}</span></span></label>{/each}
      </div>
      <label class="check"><input type="checkbox" bind:checked={withSheet} disabled={!!job} /> Add a text file with the track list, lengths and lyrics</label>
      {#if job?.what === 'export'}
        {@render progress()}
      {:else}
        {#if work.halted}<p class="small">The last export was cut short. Carrying on uses what it had finished.</p>{/if}
        <div class="acts">
          <button class="btn primary" disabled={!online || !!job || !list.length || !formats.length} onclick={() => work.export(work.halted ?? { formats, sheet: withSheet })}><Icon name="download" size={15} /> {work.halted ? 'Carry on' : 'Export the album'}</button>
          {#if work.halted}<button class="btn ghost" disabled={!!job} onclick={() => work.clear()}>Start over</button>
          {:else if list.length && formats.length}<span class="muted small">{list.length} {list.length === 1 ? 'song' : 'songs'} in one zip, about {mb(about)}</span>{/if}
        </div>
      {/if}

      <div class="pick">
        <h4>One song to send</h4>
        <p class="muted small">{isRpm(a.preset) ? 'The RPM Challenge asks for one favourite track' : 'For a site that takes a single track'}: an MP3 of at most 10 MB, in the best quality that fits.</p>
        <div class="acts">
          <select class="al-field" aria-label="The song to send" value={picked?.id ?? 0} disabled={!online || !!job} onchange={(e) => set({ pick: Number(e.currentTarget.value) || undefined })}>
            <option value={0}>Pick a song</option>
            {#each list as { t, n } (t.id)}<option value={t.id}>{n}. {trackTitle(t)}</option>{/each}
          </select>
          <button class="btn" disabled={!online || !!job || !picked} onclick={() => picked && work.pick(picked.id)}><Icon name="download" size={14} /> Get the MP3</button>
        </div>
        {#if picked && pickSeconds(picked) >= MOST_SECONDS}<p class="warm small">It runs {lengthText(pickSeconds(picked))}. The rules ask for under about 7 minutes: pick another, or give it an earlier end.</p>{/if}
        {#if job?.what === 'pick'}{@render progress()}{/if}
      </div>

      {#if work.made}
        <div class="made" role="status">
          <b><Icon name="check" size={14} /> {work.made.name}</b>
          <span class="small">{mb(work.made.size)}, {lengthText(work.made.seconds)}{work.made.kbps ? `, ${work.made.kbps} kbit/s` : ''}. It’s in your downloads.{work.made.left?.length ? ` Left out: ${work.made.left.join(', ')}.` : ''}</span>
        </div>
      {/if}
      <p class="muted small">Tabernacle doesn’t publish anything. The files are yours to put where you like{isRpm(a.preset) ? ', and the public link the challenge asks for is yours to make: upload the album to a site of your choice and copy its link' : ''}.</p>
      {#if work.kept > 0 && !job}<p class="muted small keep">Finished files kept on this device for three days: {mb(work.kept)}. <button class="btn ghost" onclick={() => work.clear()}>Clear them</button></p>{/if}
    </section>
  </div>
{/if}

{#if openTrack}
  <SongEnds track={openTrack} last={!next(openTrack)} {online} onset={(finish) => setTrack(openTrack!, { finish })} onplay={() => join(openTrack!)} onclose={() => (openId = null)} />
{/if}

<style>
  .finish {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr);
    gap: 12px;
    align-items: start;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
    padding: 16px 18px 18px;
    border-radius: 16px;
    background: var(--surface);
    font-size: 14px;
  }
  section:nth-child(2) {
    grid-column: 2;
    grid-row: 1 / span 3;
  }
  h3,
  h4,
  p,
  ul,
  ol {
    margin: 0;
  }
  h3 {
    font-size: 15px;
  }
  h4 {
    font-size: 14px;
  }
  .small {
    font-size: 12.5px;
  }
  .warm,
  .err {
    color: var(--danger);
  }
  .empty {
    border: 0;
    border-radius: 16px;
    background: var(--surface);
  }
  .loud,
  .formats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 6px;
  }
  .formats {
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  }
  .loud button,
  .formats label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 12px;
    border: 0;
    border-radius: 12px;
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .formats label {
    flex-direction: row;
    align-items: flex-start;
    gap: 9px;
  }
  .formats label > span {
    display: flex;
    flex-direction: column;
  }
  .loud span,
  .formats span span {
    font-size: 12.5px;
    color: var(--muted);
  }
  .loud .on,
  .formats .on {
    background: var(--accent-soft);
  }
  .loud .on b,
  .formats .on b {
    color: var(--accent);
  }
  .loud button:focus-visible,
  .join button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  input[type='checkbox'] {
    flex: none;
    margin: 3px 0 0;
    accent-color: var(--accent);
  }
  .check {
    display: flex;
    align-items: flex-start;
    gap: 9px;
  }
  .acts,
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .head {
    justify-content: space-between;
    min-height: 34px;
  }
  .job {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-weight: 600;
  }
  .prog {
    height: 6px;
    border-radius: 3px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .prog i {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--accent);
    transition: width 0.3s;
  }
  ol,
  ul {
    padding: 0;
    list-style: none;
  }
  ol li:not(.join) {
    padding: 9px 6px 9px 12px;
    border-radius: 12px;
    background: var(--surface-2);
    margin-top: 6px;
  }
  .off {
    opacity: 0.6;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 36px;
  }
  .row .btn {
    flex: none;
    margin-left: -4px;
  }
  .n {
    flex: none;
    width: 18px;
    color: var(--muted);
    font-size: 13px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .what {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow-wrap: anywhere;
  }
  .lufs,
  .len {
    flex: none;
    font-variant-numeric: tabular-nums;
  }
  .out {
    display: flex;
    gap: 7px;
    margin: 4px 8px 2px 28px;
    color: var(--accent);
  }
  .out > :global(svg),
  .checks :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  audio {
    width: calc(100% - 6px);
    height: 36px;
    margin-top: 6px;
  }
  .join {
    margin: 0 0 -6px;
    padding-left: 34px;
  }
  .join button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 30px;
    padding: 4px 10px;
    border: 0;
    border-radius: 9px;
    background: none;
    color: var(--muted);
    font-size: 12.5px;
    cursor: pointer;
  }
  .join button:hover,
  .join button.on {
    color: var(--accent);
  }
  .spin {
    width: 13px;
    height: 13px;
    border-radius: 50%;
    border: 2px solid var(--accent-soft);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      rotate: 1turn;
    }
  }
  .checks {
    display: flex;
    flex-direction: column;
    gap: 9px;
    font-size: 13.5px;
  }
  .checks li {
    display: flex;
    gap: 9px;
  }
  .checks :global(svg) {
    color: var(--accent);
  }
  .checks .ok :global(svg) {
    color: var(--good);
  }
  .cover {
    display: flex;
    gap: 14px;
    align-items: center;
  }
  .cover > div {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .cover img,
  .none {
    flex: none;
    width: 92px;
    height: 92px;
    border-radius: 12px;
    object-fit: cover;
    background: var(--surface-2);
  }
  .none {
    display: grid;
    place-items: center;
    color: var(--muted);
  }
  .cover input {
    position: absolute;
    opacity: 0;
    width: 1px;
    height: 1px;
  }
  .cover label:focus-within {
    outline: 2px solid var(--accent);
  }
  .disabled {
    opacity: 0.5;
    pointer-events: none;
  }
  .year {
    max-width: 130px;
  }
  .pick {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px;
    border-radius: 14px;
    background: var(--surface-2);
  }
  .pick select {
    flex: 1 1 180px;
    width: auto;
    background: var(--surface);
  }
  .pick .btn {
    background: var(--surface);
  }
  .made {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 12px 14px;
    border-radius: 14px;
    background: var(--good-soft);
    overflow-wrap: anywhere;
  }
  .keep .btn {
    height: auto;
    padding: 2px 6px;
    font-size: 12.5px;
  }
  @media (pointer: coarse) {
    .join button {
      min-height: 40px;
    }
  }
  @media (max-width: 900px) {
    .finish {
      grid-template-columns: minmax(0, 1fr);
    }
    section:nth-child(2) {
      grid-column: auto;
      grid-row: auto;
    }
  }
  @media (max-width: 480px) {
    .lufs {
      display: none;
    }
  }
</style>
