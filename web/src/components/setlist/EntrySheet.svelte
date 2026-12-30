<script lang="ts">
  // One song's place in the set: the key it's played in, the capo (with the
  // easiest shapes suggested), a cue, and whether a new set starts here.
  import type { EntryInput, SetlistEntry, Song } from '../../lib/api';
  import { keyName, shiftKey } from '../../lib/keys';
  import { capoOptions, keyLine, matchTranspose, originalSounding, resolveEntry, wrapTranspose, type Resolved } from '../../lib/setbuilder';
  import { fmtDuration } from '../../lib/tempo';
  import Icon from '../Icon.svelte';
  import Sheet from './Sheet.svelte';

  let {
    song,
    entry,
    position,
    prev = null,
    prevTitle = '',
    canEdit,
    href,
    onchange,
    onremove,
    onclose,
  }: {
    song: Song;
    entry: SetlistEntry;
    position: number;
    prev?: Resolved | null;
    prevTitle?: string;
    canEdit: boolean;
    href: string;
    onchange: (patch: Partial<EntryInput>) => void;
    onremove: () => void;
    onclose: () => void;
  } = $props();

  let r = $derived(resolveEntry(song, entry));
  let original = $derived(originalSounding(song, entry));
  let options = $derived(capoOptions(song, entry, r.transpose, 9));
  let ideas = $derived(options.length && options[0].shapes.length ? options.slice(0, 3) : []);
  let current = $derived(options.find((o) => o.capo === r.capo));
  let matchT = $derived(prev?.sounding ? matchTranspose(song, entry, prev.sounding) : null);
  let matches = $derived(matchT !== null && matchT === r.transpose);

  const SOURCE: Record<string, string> = { set: 'Set for this setlist', mine: 'Your own setting', sheet: 'As the sheet is written' };
  const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
  const note = (o: { open: number; barres: number; shapes: string[] }) =>
    o.barres === 0 && o.open === o.shapes.length ? 'all open' : o.barres === 0 ? 'no barres' : `${o.barres} barre${o.barres > 1 ? 's' : ''}`;
  const shapeAt = (c: number) => (r.sounding ? keyName(shiftKey(r.sounding, -c)) : '');

  function step(d: number) {
    onchange({ transpose: wrapTranspose(r.transpose + d) });
  }
  let breakOn = $derived(entry.set_break != null);
</script>

<Sheet title={song.title} subtitle="{position}. {[song.artist, original ? `Written in ${original}${r.keyGuessed ? ' (guessed)' : ''}` : ''].filter(Boolean).join(' · ')}" {onclose}>
  <section class="key">
    <div class="big">
      {#if canEdit}
        <button class="round" onclick={() => step(-1)} aria-label="Down a semitone"><Icon name="minus" size={20} /></button>
      {/if}
      <div class="sound">
        <span class="lbl">Sounds in</span>
        <b>{r.soundingName || '—'}</b>
        <span class="muted delta">{r.transpose ? `${signed(r.transpose)} from the sheet` : 'Sheet key'}</span>
      </div>
      {#if canEdit}
        <button class="round" onclick={() => step(1)} aria-label="Up a semitone"><Icon name="plus" size={20} /></button>
      {/if}
    </div>
    <p class="src">
      <span class="dot" class:set={r.transposeFrom === 'set'}></span>{SOURCE[r.transposeFrom]}
      {#if canEdit && entry.transpose != null}
        · <button class="link" onclick={() => onchange({ transpose: null })}>Let each player choose</button>
      {/if}
    </p>
    {#if canEdit && prev?.sounding && matchT !== null}
      <button class="chip wide" class:done={matches} disabled={matches} onclick={() => onchange({ transpose: matchT })}>
        <Icon name={matches ? 'check' : 'link'} size={14} />
        {matches ? `Fits ${prevTitle || 'the previous song'} (${prev.soundingName})` : `Match ${prevTitle || 'the previous song'} · ${prev.soundingName}`}
      </button>
    {/if}
  </section>

  <section>
    <h3>Capo <span class="muted">· {keyLine(r)}</span></h3>
    {#if ideas.length}
      <div class="ideas">
        {#each ideas as o, i (o.capo)}
          <button class="idea" class:on={o.capo === r.capo} disabled={!canEdit} onclick={() => onchange({ capo: o.capo })}>
            <span class="i-top">{o.capo ? `Capo ${o.capo}` : 'No capo'}{#if i === 0}<em>Easiest</em>{/if}</span>
            <span class="i-shapes">{o.shapes.slice(0, 5).join(' ')}</span>
            <span class="muted i-note">{shapeAt(o.capo)} shapes · {note(o)}</span>
          </button>
        {/each}
      </div>
    {/if}
    <div class="frets" role="radiogroup" aria-label="Capo">
      {#each Array.from({ length: 10 }, (_, c) => c) as c (c)}
        <button role="radio" aria-checked={c === r.capo} class:on={c === r.capo} disabled={!canEdit} onclick={() => onchange({ capo: c })}>
          <b>{c}</b>
          {#if shapeAt(c)}<span>{shapeAt(c)}</span>{/if}
        </button>
      {/each}
    </div>
    {#if current && current.shapes.length}
      <p class="muted shapes">Shapes: <span class="mono">{current.shapes.join('  ')}</span></p>
    {/if}
    {#if !r.standardTuning}<p class="warn"><Icon name="alert" size={13} /> {r.tuning} tuning: capo ideas are for standard tuning only.</p>{/if}
    <p class="src">
      <span class="dot" class:set={r.capoFrom === 'set'}></span>{SOURCE[r.capoFrom]}
      {#if canEdit && entry.capo != null}
        · <button class="link" onclick={() => onchange({ capo: null })}>Let each player choose</button>
      {/if}
    </p>
  </section>

  <section class="facts">
    <span><b>{r.bpm ?? '—'}</b> BPM</span>
    <span><b>{fmtDuration(r.seconds)}</b>{r.estimated ? ' est.' : ''}</span>
    {#if r.timeSignature}<span><b>{r.timeSignature}</b></span>{/if}
    <span><b>{r.tuning}</b></span>
  </section>

  {#if canEdit}
    <section>
      <label class="field">
        <span>Cue for the set</span>
        <input class="input" value={entry.notes} maxlength="500" placeholder="Count in slow, segue into the next one…" onchange={(e) => onchange({ notes: e.currentTarget.value })} />
      </label>
      <label class="check">
        <input type="checkbox" checked={breakOn} onchange={(e) => onchange({ set_break: e.currentTarget.checked ? '' : null })} />
        <span>Start a new set here</span>
      </label>
      {#if breakOn}
        <input class="input" value={entry.set_break ?? ''} maxlength="40" placeholder="Set name (Set 2, Encore…)" onchange={(e) => onchange({ set_break: e.currentTarget.value })} />
      {/if}
    </section>
  {:else if entry.notes}
    <p class="cue">{entry.notes}</p>
  {/if}

  {#snippet footer()}
    {#if canEdit}<button class="btn ghost danger" onclick={onremove}>Remove</button>{/if}
    <span class="spacer"></span>
    <a class="btn ghost" {href}><Icon name="play" size={13} /> Open</a>
    <button class="btn primary" onclick={onclose}>Done</button>
  {/snippet}
</Sheet>

<style>
  section {
    padding: 12px 0;
  }
  section + section {
    border-top: 1px solid var(--line);
  }
  h3 {
    margin: 0 0 10px;
    font-size: 14px;
  }
  h3 .muted {
    font-weight: 500;
  }
  .big {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 18px;
  }
  .round {
    all: unset;
    display: grid;
    place-items: center;
    width: 52px;
    height: 52px;
    border-radius: 50%;
    background: var(--surface-2);
    cursor: pointer;
  }
  .round:hover {
    background: var(--hover);
  }
  .round:active {
    transform: scale(0.96);
  }
  .sound {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 120px;
  }
  .sound b {
    font-size: 40px;
    line-height: 1.1;
    color: var(--accent);
    letter-spacing: -0.02em;
  }
  .lbl {
    font-size: 12px;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .delta {
    font-size: 13px;
  }
  .src {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    justify-content: center;
    margin: 8px 0 0;
    font-size: 12.5px;
    color: var(--muted);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--line-strong);
  }
  .dot.set {
    background: var(--accent);
  }
  .link {
    all: unset;
    color: var(--accent);
    cursor: pointer;
  }
  .chip {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 8px 12px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 13.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .chip.wide {
    display: flex;
    justify-content: center;
    margin: 12px auto 0;
    width: fit-content;
  }
  .chip.done {
    background: var(--good-soft);
    color: var(--good);
    cursor: default;
  }
  .ideas {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
    margin-bottom: 10px;
  }
  .idea {
    all: unset;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--surface-2);
    cursor: pointer;
    min-width: 0;
  }
  .idea.on {
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .idea:disabled {
    cursor: default;
  }
  .i-top {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0 6px;
    font-weight: 650;
    font-size: 14px;
  }
  .i-top em {
    font-style: normal;
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--good);
  }
  .i-shapes {
    font: 600 13px var(--font-mono);
    color: var(--chord);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .i-note {
    font-size: 12px;
  }
  .frets {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    padding-bottom: 2px;
    scrollbar-width: none;
  }
  .frets button {
    all: unset;
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 44px;
    padding: 7px 0;
    border-radius: 10px;
    background: var(--surface-2);
    cursor: pointer;
  }
  .frets button b {
    font-size: 15px;
  }
  .frets button span {
    font-size: 11px;
    color: var(--muted);
  }
  .frets button.on {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .frets button.on span {
    color: inherit;
    opacity: 0.8;
  }
  .frets button:disabled:not(.on) {
    cursor: default;
    opacity: 0.7;
  }
  .shapes {
    margin: 10px 0 0;
    font-size: 13px;
  }
  .mono {
    font: 600 13px var(--font-mono);
    color: var(--chord);
  }
  .warn {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 10px 0 0;
    font-size: 12.5px;
    color: var(--danger);
  }
  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    font-size: 13.5px;
    color: var(--muted);
  }
  .facts b {
    color: var(--text);
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .field span {
    font-size: 12.5px;
    font-weight: 550;
    color: var(--muted);
  }
  .check {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 14px 0 8px;
    cursor: pointer;
    font-size: 14px;
  }
  .check input {
    width: 18px;
    height: 18px;
    accent-color: var(--accent);
  }
  .input {
    width: 100%;
    background: var(--bg);
  }
  .cue {
    margin: 0;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--surface-2);
    font-size: 14px;
  }
  .spacer {
    flex: 1;
  }
  @media (max-width: 640px) {
    .ideas {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 6px;
    }
    .idea {
      padding: 9px 9px;
    }
    :global(.sheet) .btn {
      height: 42px;
    }
  }
</style>
