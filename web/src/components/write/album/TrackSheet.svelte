<script lang="ts">
  // One track of an album: what's planned for a placeholder, or what the
  // album keeps about a song (its note, energy and mood).
  import './album.css';
  import Icon from '../../Icon.svelte';
  import Sheet from '../../setlist/Sheet.svelte';
  import { keyName, parseKey } from '../../../lib/keys';
  import { clampBpm } from '../../../lib/tempo';
  import { ENERGY_LABELS } from '../../../lib/write/jam/plan';
  import { trackTitle } from '../../../lib/write/album/goal';
  import { trackStage } from '../../../lib/write/album/stage';
  import type { AlbumTrack, TrackPatch } from '../../../lib/write/album/types';
  import StageSelect from './StageSelect.svelte';

  let {
    track: t,
    position,
    online,
    onpatch,
    onstart,
    onremove,
    onclose,
  }: { track: AlbumTrack; position: number; online: boolean; onpatch: (p: TrackPatch) => void; onstart: () => void; onremove: () => void; onclose: () => void } = $props();

  const TONICS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const KEYS = [...TONICS, ...TONICS.map((k) => keyName({ pc: parseKey(k)!.pc, minor: true }))];
  const MOODS = ['calm', 'warm', 'bright', 'wistful', 'dark', 'tense', 'playful', 'driving'];
  let planned = $derived(!t.song && !t.gone);
  const val = (e: Event) => (e.currentTarget as HTMLInputElement).value;
</script>

<Sheet title={trackTitle(t)} subtitle="Track {position}{planned ? ', not started' : ''}" {onclose}>
  <fieldset disabled={!online}>
    {#if planned}
      <label class="al-label">Working title<input class="al-field" value={t.title} maxlength="120" placeholder="Slow closer" onchange={(e) => onpatch({ title: val(e) })} /></label>
      <div class="two">
        <label class="al-label"
          >Key<select class="al-field" value={t.key} onchange={(e) => onpatch({ key: val(e) })}
            ><option value="">Any</option>{#if t.key && !KEYS.includes(t.key)}<option value={t.key}>{t.key}</option>{/if}{#each KEYS as k (k)}<option value={k}>{k}</option>{/each}</select
          ></label
        >
        <label class="al-label"
          >Tempo<input
            class="al-field"
            type="number"
            min="30"
            max="300"
            value={t.bpm ?? ''}
            placeholder="Any"
            onchange={(e) => onpatch({ bpm: Number(val(e)) ? clampBpm(Number(val(e))) : null })}
          /></label
        >
      </div>
    {:else if t.song && !t.song.written}
      <div class="al-label">Stage<span><StageSelect at={trackStage(t)} disabled={!online} onset={(stage) => onpatch({ stage })} /></span></div>
    {/if}
    <div class="al-label" role="group" aria-label="Energy">
      Energy
      <div class="energy">
        {#each [1, 2, 3, 4, 5] as e (e)}
          <button type="button" class="al-chip" class:on={t.energy === e} aria-pressed={t.energy === e} onclick={() => onpatch({ energy: t.energy === e ? null : e })}>{ENERGY_LABELS[e]}</button>
        {/each}
      </div>
      {#if t.song && t.energy == null}<span class="small">{t.song.facts?.energy ? `${t.song.facts.energy} of 5, from its arrangement` : 'Pick one, or set energies in the arrangement'}</span>{/if}
    </div>
    <div class="al-label">
      <label for="track-mood">Mood</label>
      <input id="track-mood" class="al-field" value={t.mood} maxlength="60" placeholder="In a word or two" onchange={(e) => onpatch({ mood: val(e).trim() })} />
      <div class="al-chips">
        {#each MOODS as m (m)}<button type="button" class="al-chip" class:on={t.mood === m} onclick={() => onpatch({ mood: t.mood === m ? '' : m })}>{m}</button>{/each}
      </div>
    </div>
    <label class="al-label">Note<textarea class="al-field" rows="2" maxlength="1000" value={t.note} placeholder="What this one’s for" onchange={(e) => onpatch({ note: val(e) })}></textarea></label>
  </fieldset>
  {#snippet footer()}
    <button class="btn ghost danger" disabled={!online} onclick={onremove}>Take off the album</button>
    <span class="spacer"></span>
    {#if planned}
      <button class="btn primary" disabled={!online} onclick={onstart}><Icon name="pencil" size={15} /> Start this song</button>
    {:else if t.song}
      <a class="btn primary" href={t.song.written ? `/write/${t.song.id}` : `/song/${t.song.id}`}>Open the song</a>
    {/if}
  {/snippet}
</Sheet>

<style>
  fieldset {
    all: unset;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  .energy {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .small {
    font-size: 12.5px;
  }
  .spacer {
    flex: 1;
  }
</style>
