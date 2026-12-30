<script lang="ts">
  // The one-page stage run sheet: order, the key each song sounds in, capo and
  // shapes, tempo, length, retunes and capo moves flagged, set breaks, total.
  import type { EntryInput, SetlistEntry } from '../../lib/api';
  import { fmtLength, resolveEntry, sameTuning, summarize, type PlanSong } from '../../lib/setbuilder';
  import { fmtDuration } from '../../lib/tempo';

  let {
    name,
    songs,
    entries,
    targetSec = null,
    gig = '',
  }: { name: string; songs: PlanSong[]; entries: (SetlistEntry | EntryInput)[]; targetSec?: number | null; gig?: string } = $props();

  let resolved = $derived(songs.map((s, i) => resolveEntry(s, entries[i])));
  let sum = $derived(summarize(songs, resolved, entries, targetSec));
  const retune = (i: number) => i > 0 && !sameTuning(songs[i - 1].tuning, songs[i].tuning);
  const capoMove = (i: number) => i > 0 && resolved[i - 1].capo !== resolved[i].capo;
</script>

<section class="run">
  <header>
    <h1>{name}</h1>
    <p>
      {[gig, `${sum.count} songs`, `${fmtLength(sum.seconds)}${sum.estimated ? ' (est.)' : ''}`, targetSec ? `target ${fmtLength(targetSec)}` : ''].filter(Boolean).join(' · ')}
    </p>
  </header>
  {#each sum.sets as set (set.start)}
    {#if sum.sets.length > 1}
      <h2>{set.label} <span>{fmtLength(set.seconds)}</span></h2>
    {/if}
    <table>
      <thead>
        <tr><th class="n">#</th><th>Song</th><th>Key</th><th>Capo</th><th class="r">BPM</th><th class="r">Time</th><th>Cues</th></tr>
      </thead>
      <tbody>
        {#each songs.slice(set.start, set.end) as s, k (set.start + k)}
          {@const i = set.start + k}
          {@const r = resolved[i]}
          <tr>
            <td class="n">{i + 1}</td>
            <td class="song">
              <b>{s.title}</b>{#if s.artist}<span> · {s.artist}</span>{/if}
              {#if retune(i) || entries[i]?.notes}<span class="inline">{#if retune(i)}<span class="tag">RETUNE {r.tuning}</span>{/if}{entries[i]?.notes ?? ''}</span>{/if}
            </td>
            <td class="key">{r.soundingName || '—'}</td>
            <td class="capo" class:flag={capoMove(i)}>{r.capo ? `${r.capo} · ${r.shapesName}` : '—'}</td>
            <td class="r">{r.bpm ? Math.round(r.bpm) : ''}{r.timeSignature && r.timeSignature !== '4/4' ? ` ${r.timeSignature}` : ''}</td>
            <td class="r">{fmtDuration(r.seconds)}</td>
            <td class="cue">
              {#if retune(i)}<span class="tag">RETUNE {r.tuning}</span>{:else if i === 0 && !r.standardTuning}<span class="tag">{r.tuning}</span>{/if}
              {entries[i]?.notes ?? ''}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/each}
  <footer>
    Keys: {sum.keys.join(', ') || '—'} · {sum.capoChanges} capo {sum.capoChanges === 1 ? 'change' : 'changes'} · {sum.tuningChanges}
    {sum.tuningChanges === 1 ? 'retune' : 'retunes'}{sum.avgBpm ? ` · avg ${sum.avgBpm} BPM` : ''}
  </footer>
</section>

<style>
  .run {
    font-size: 13px;
  }
  header h1 {
    margin: 0;
    font-size: 24px;
  }
  header p {
    margin: 2px 0 14px;
    color: var(--muted);
  }
  h2 {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin: 16px 0 4px;
    font-size: 15px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  h2 span {
    font-weight: 500;
    color: var(--muted);
    text-transform: none;
    letter-spacing: 0;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th {
    text-align: left;
    font-size: 11px;
    font-weight: 650;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
    padding: 4px 6px;
  }
  td {
    padding: 6px;
    border-top: 1px solid var(--line);
    vertical-align: baseline;
  }
  .n {
    width: 26px;
    color: var(--muted);
    font-family: var(--font-mono);
  }
  .song > span:not(.inline) {
    color: var(--muted);
  }
  .key {
    font-weight: 750;
    font-size: 15px;
    white-space: nowrap;
  }
  .capo {
    white-space: nowrap;
  }
  .capo.flag {
    font-weight: 750;
  }
  .r {
    text-align: right;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .cue {
    font-size: 12px;
  }
  table {
    table-layout: fixed;
  }
  th:nth-child(1) {
    width: 5%;
  }
  th:nth-child(3) {
    width: 8%;
  }
  th:nth-child(4) {
    width: 11%;
  }
  th:nth-child(5) {
    width: 9%;
  }
  th:nth-child(6) {
    width: 8%;
  }
  th:nth-child(7) {
    width: 26%;
  }
  .inline {
    display: none;
  }
  @media screen and (max-width: 640px) {
    th:nth-child(7),
    td:nth-child(7) {
      display: none;
    }
    th:nth-child(1) {
      width: 8%;
    }
    th:nth-child(3) {
      width: 13%;
    }
    th:nth-child(4) {
      width: 17%;
    }
    th:nth-child(5) {
      width: 14%;
    }
    th:nth-child(6) {
      width: 14%;
    }
    .song {
      white-space: normal !important;
    }
    .inline {
      display: block;
      font-size: 12px;
    }
  }
  .song {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tag {
    display: inline-block;
    margin-right: 4px;
    padding: 0 5px;
    border-radius: 4px;
    font-size: 10.5px;
    font-weight: 750;
    background: var(--danger);
    color: #fff;
  }
  footer {
    margin-top: 12px;
    color: var(--muted);
    font-size: 12px;
  }
  @media print {
    .run {
      color: #000;
    }
    td {
      border-color: #bbb;
    }
    header p,
    th,
    .n,
    .song > span:not(.inline),
    footer,
    h2 span {
      color: #444;
    }
    .tag {
      background: none;
      color: #000;
      border: 1.5px solid #000;
    }
  }
</style>
