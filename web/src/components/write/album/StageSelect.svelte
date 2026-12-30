<script lang="ts">
  // A song's stage: the one its contents suggest, or one set by hand. The
  // same control wherever a song shows (the board, the editor).
  import './album.css';
  import { STAGES, stageLabel, type TrackStage } from '../../../lib/write/album/stage';
  import type { Stage } from '../../../lib/write/types';

  let { at, disabled = false, onset }: { at: TrackStage; disabled?: boolean; onset: (s: Stage) => void } = $props();
</script>

<select
  class="al-stage s-{at.stage}"
  aria-label="Stage"
  title={at.byHand ? `Set by hand. What’s in the song says ${stageLabel(at.suggested).toLowerCase()}` : 'From what’s in the song'}
  value={at.byHand ? at.stage : ''}
  {disabled}
  onchange={(e) => onset((e.currentTarget as HTMLSelectElement).value as Stage)}
>
  <option value="">{stageLabel(at.suggested)}{at.byHand ? ' (from the song)' : ''}</option>
  <optgroup label="Set by hand">
    {#each STAGES as s (s.id)}<option value={s.id}>{s.label}</option>{/each}
  </optgroup>
</select>
