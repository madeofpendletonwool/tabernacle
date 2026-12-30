<script lang="ts">
  // Every track by stage: columns on a wide screen, a list by stage on a narrow one.
  import './album.css';
  import Icon from '../../Icon.svelte';
  import { fmtDuration } from '../../../lib/tempo';
  import { mapTrack } from '../../../lib/write/album/cohesion';
  import { trackSeconds, trackTitle } from '../../../lib/write/album/goal';
  import { earlyTakes, STAGES, trackMissing, trackStage, type RealStage } from '../../../lib/write/album/stage';
  import type { Album, AlbumTrack } from '../../../lib/write/album/types';
  import { canEdit, type Stage } from '../../../lib/write/types';
  import StageSelect from './StageSelect.svelte';

  let {
    album,
    online,
    onstage,
    onopen,
    onstart,
  }: { album: Album; online: boolean; onstage: (t: AlbumTrack, s: Stage) => void; onopen: (t: AlbumTrack) => void; onstart: (t: AlbumTrack) => void } = $props();

  let rows = $derived(album.tracks.map((t, i) => ({ t, n: i + 1, at: trackStage(t), m: mapTrack(t), len: trackSeconds(t), missing: trackMissing(t), early: earlyTakes(t, album.start_date) })));
  let columns = $derived(STAGES.map((s) => ({ ...s, rows: rows.filter((r) => r.at.stage === s.id) })));
  let startDay = $derived(album.start_date ? new Date(`${album.start_date}T00:00:00`).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : '');
  const mayStage = (t: AlbumTrack) => !!t.song && (!t.song.written || canEdit(t.song.access));

  let dragging = $state<AlbumTrack | null>(null);
  let over = $state<RealStage | null>(null);
</script>

<div class="board">
  {#each columns as c (c.id)}
    <section
      class:none={!c.rows.length}
      class:over={over === c.id}
      aria-label={c.label}
      ondragover={(e) => dragging && (e.preventDefault(), (over = c.id))}
      ondragleave={() => (over = null)}
      ondrop={(e) => {
        e.preventDefault();
        if (dragging && trackStage(dragging).stage !== c.id) onstage(dragging, c.id);
        over = dragging = null;
      }}
      role="group"
    >
      <h3>{c.label} <span>{c.rows.length || ''}</span></h3>
      {#each c.rows as { t, n, at, m, len, missing, early } (t.id)}
        <article
          class:planned={!t.song}
          class:lifted={dragging === t}
          draggable={online && mayStage(t)}
          ondragstart={() => (dragging = t)}
          ondragend={() => (over = dragging = null)}
        >
          <div class="top">
            <span class="n">{n}</span>
            {#if t.song}<a class="name" href={t.song.written ? `/write/${t.song.id}` : `/song/${t.song.id}`} draggable="false">{trackTitle(t)}</a>
            {:else}<button class="name" onclick={() => onopen(t)}>{trackTitle(t)}</button>{/if}
            <button class="more" aria-label="About {trackTitle(t)}" title="Note, energy, mood" onclick={() => onopen(t)}><Icon name="more" size={15} /></button>
          </div>
          {#if m.keyName || m.bpm || t.mood || (t.song && at.stage !== 'idea')}
            <div class="facts">
              {#if m.keyName}<b>{m.keyName}</b>{/if}
              {#if m.bpm}<span>{Math.round(m.bpm)} BPM</span>{/if}
              {#if t.song && !(len.estimated && at.stage === 'idea')}<span>{len.estimated ? '~' : ''}{fmtDuration(len.seconds)}</span>{/if}
              {#if !t.song && t.mood}<span>{t.mood}</span>{/if}
            </div>
          {/if}
          {#if t.note}<p class="note">{t.note}</p>{/if}
          {#if missing.length}
            <ul>
              {#each missing.slice(0, 3) as x (x.code)}<li>{x.text}</li>{/each}
              {#if missing.length > 3}<li title={missing.slice(3).map((x) => x.text).join(', ')}>and {missing.length - 3} more</li>{/if}
            </ul>
          {/if}
          {#if early}<p class="early"><Icon name="clock" size={12} /> {early === 1 ? 'One take is' : `${early} takes are`} from before {startDay}</p>{/if}
          {#if t.song}
            <div class="foot"><StageSelect {at} disabled={!online || !mayStage(t)} onset={(s) => onstage(t, s)} /></div>
          {:else if !t.gone}
            <div class="foot"><button class="btn start" disabled={!online} onclick={() => onstart(t)}>Start this song</button></div>
          {/if}
        </article>
      {/each}
    </section>
  {/each}
</div>

<style>
  .board {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 10px;
    align-items: start;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-height: 90px;
    border-radius: 14px;
    transition: background 0.12s;
  }
  section.over {
    background: var(--accent-soft);
  }
  h3 {
    margin: 0;
    padding: 0 4px;
    font-size: 13px;
    font-weight: 650;
    color: var(--muted);
  }
  h3 span {
    margin-left: 4px;
    font-weight: 500;
    opacity: 0.8;
  }
  article {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 11px 12px 12px;
    border-radius: 14px;
    background: var(--surface);
    font-size: 13px;
  }
  article[draggable='true'] {
    cursor: grab;
  }
  .lifted {
    opacity: 0.5;
  }
  .planned {
    background: color-mix(in srgb, var(--surface) 55%, var(--bg));
  }
  .top {
    display: flex;
    align-items: flex-start;
    gap: 7px;
  }
  .n {
    flex: none;
    color: var(--muted);
    font: 600 12px/20px var(--font-mono);
  }
  .name {
    flex: 1;
    min-width: 0;
    padding: 0;
    border: 0;
    background: none;
    color: var(--text);
    font-size: 14.5px;
    font-weight: 650;
    line-height: 20px;
    text-align: left;
    text-decoration: none;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  .name:hover {
    color: var(--accent);
  }
  .more {
    flex: none;
    display: grid;
    place-items: center;
    width: 26px;
    height: 24px;
    margin: -2px -6px 0 0;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .more:hover {
    background: var(--surface-2);
  }
  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 1px 9px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .facts:empty {
    display: none;
  }
  .facts b {
    color: var(--chord);
  }
  .note {
    margin: 0;
    color: var(--muted);
    overflow-wrap: anywhere;
    white-space: pre-line;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    line-height: 1.5;
  }
  .early {
    display: flex;
    align-items: baseline;
    gap: 5px;
    margin: 0;
    font-size: 12px;
    color: var(--muted);
  }
  .early :global(svg) {
    flex: none;
    transform: translateY(2px);
  }
  .foot {
    margin-top: 2px;
  }
  .start {
    height: 28px;
    padding: 0 10px;
    font-size: 12.5px;
  }
  @media (max-width: 1080px) {
    .board {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 20px 10px;
    }
  }
  @media (max-width: 640px) {
    .board {
      grid-template-columns: 1fr;
      gap: 18px;
    }
    section {
      min-height: 0;
    }
    section.none {
      display: none;
    }
    article {
      padding: 13px 14px;
    }
    .more {
      width: 38px;
      height: 34px;
      margin: -7px -8px -7px 0;
    }
    .start {
      height: 36px;
    }
  }
</style>
