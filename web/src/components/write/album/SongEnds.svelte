<script lang="ts">
  // One song's place on the finished album: a touch louder or quieter,
  // where it starts and ends, its fades, and the quiet after it.
  import './album.css';
  import Icon from '../../Icon.svelte';
  import Sheet from '../../setlist/Sheet.svelte';
  import { lengthText } from '../../../lib/write/album/export';
  import { trackTitle } from '../../../lib/write/album/goal';
  import { shapeOf } from '../../../lib/write/album/master';
  import type { AlbumTrack, TrackFinish } from '../../../lib/write/album/types';

  let { track: t, last, online, onset, onplay, onclose }: { track: AlbumTrack; last: boolean; online: boolean; onset: (f: TrackFinish | null) => void; onplay: () => void; onclose: () => void } = $props();

  let h = $derived(t.master!.heard);
  let s = $derived(shapeOf(t, h, last));
  let f = $derived(t.finish ?? {});
  let set = $derived(Object.keys(f).length > 0);
  const put = (k: keyof TrackFinish, v: number | undefined) => {
    const next = { ...f };
    if (v === undefined || !Number.isFinite(v)) delete next[k];
    else next[k] = Math.round(v * 100) / 100;
    onset(Object.keys(next).length ? next : null);
  };
  const lim = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const show = (v: number) => String(Math.round(v * 100) / 100);
  let nudge = $derived(f.nudge ?? 0);
  const nudgeText = $derived(!nudge ? 'As worked out' : `${Math.abs(nudge)} dB ${nudge > 0 ? 'louder' : 'quieter'}`);
</script>

{#snippet field(label: string, k: keyof TrackFinish, v: number, lo: number, hi: number, step: number, note: string)}
  <div class="al-label">
    <label for="end-{k}">{label}</label>
    <div class="num">
      <button type="button" class="btn icon" aria-label="{label}: less" onclick={() => put(k, lim(v - step, lo, hi))}><Icon name="minus" size={14} /></button>
      <input id="end-{k}" class="al-field" type="number" inputmode="decimal" min={lo} max={hi} {step} value={show(v)} onchange={(e) => put(k, e.currentTarget.value === '' ? undefined : lim(Number(e.currentTarget.value), lo, hi))} />
      <button type="button" class="btn icon" aria-label="{label}: more" onclick={() => put(k, lim(v + step, lo, hi))}><Icon name="plus" size={14} /></button>
    </div>
    <span class="small">{note}</span>
  </div>
{/snippet}

<Sheet title={trackTitle(t)} subtitle="{lengthText(s.to - s.from)} on the album. Its mixdown isn’t changed" {onclose}>
  <fieldset disabled={!online}>
    <div class="al-label" role="group" aria-label="Loudness">
      Loudness
      <div class="num">
        <button type="button" class="btn icon" aria-label="Quieter" onclick={() => put('nudge', lim(nudge - 0.5, -6, 6) || undefined)}><Icon name="minus" size={14} /></button>
        <span class="say">{nudgeText}</span>
        <button type="button" class="btn icon" aria-label="Louder" onclick={() => put('nudge', lim(nudge + 0.5, -6, 6) || undefined)}><Icon name="plus" size={14} /></button>
      </div>
      <span class="small">Changing this means mastering it again</span>
    </div>
    <div class="two">
      {@render field('Start at', 'start', s.from, 0, Math.max(0, s.to - 1), 0.25, f.start === undefined ? 'Seconds in. Where the sound begins' : 'Seconds in')}
      {@render field('End at', 'end', s.to, s.from + 1, h.seconds, 0.5, f.end === undefined ? 'Seconds in. Where the sound stops' : `Seconds in, of ${show(h.seconds)}`)}
      {@render field('Fade in', 'fade_in', f.fade_in ?? 0, 0, 30, 0.5, 'Seconds')}
      {@render field('Fade out', 'fade_out', s.fadeOut < 0.1 ? 0 : s.fadeOut, 0, 30, 1, h.cut && f.fade_out === undefined ? 'Seconds. Added, as it stops suddenly' : 'Seconds')}
      {#if !last}{@render field('Quiet after it', 'gap', s.gap, 0, 30, 0.5, 'Seconds before the next song. 0 runs them together')}{/if}
    </div>
  </fieldset>
  {#snippet footer()}
    <button class="btn ghost" disabled={!online || !set} onclick={() => onset(null)}>As worked out</button>
    <span class="grow"></span>
    {#if !last && t.master?.result}<button class="btn" onclick={onplay}><Icon name="play" size={13} /> Hear it into the next</button>{/if}
    <button class="btn primary" onclick={onclose}>Done</button>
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
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: 14px 16px;
  }
  .num {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .num .al-field {
    text-align: center;
    color: var(--text);
    font-size: 14.5px;
    appearance: textfield;
  }
  .num .al-field::-webkit-inner-spin-button {
    display: none;
  }
  .num .btn {
    flex: none;
  }
  .say {
    min-width: 128px;
    text-align: center;
    color: var(--text);
    font-size: 14.5px;
  }
  .small {
    font-size: 12px;
  }
  .grow {
    flex: 1;
  }
</style>
