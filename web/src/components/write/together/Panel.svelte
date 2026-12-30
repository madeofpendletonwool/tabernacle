<script lang="ts">
  // Beside the song (a sheet over it on a phone): what's been said about it,
  // parts people have sent in, and its earlier versions.
  import Icon from '../../Icon.svelte';
  import Comments from './Comments.svelte';
  import Parts from './Parts.svelte';
  import History from './History.svelte';
  import { chrome } from '../../../lib/chrome.svelte';
  import type { JamBar } from '../../../lib/write/jam/plan';
  import type { Studio } from '../../../lib/write/studio/studio.svelte';
  import type { Tab, Together } from '../../../lib/write/together.svelte';
  import type { DraftComment, TrackKind } from '../../../lib/write/types';

  let {
    together: tg,
    tl,
    studio,
    online,
    onjump,
    onrecord,
    onstudio,
    onplay,
    onstop,
    playing,
    onsettled,
  }: {
    together: Together;
    tl: JamBar[];
    studio: Studio | null;
    online: boolean;
    /** Go to a bar, and play from there. */
    onjump: (from: number, play: boolean) => void;
    /** Record a part (answering a request). */
    onrecord: (kind: TrackKind, ask?: DraftComment) => void;
    /** Load the recorder (to listen to a part in the song). */
    onstudio: () => Promise<Studio | null>;
    onplay: (from?: number) => void;
    onstop: () => void;
    playing: boolean;
    /** The song was put back to an earlier version. */
    onsettled: () => void;
  } = $props();

  let tabs = $derived<{ id: Tab; label: string; n: number }[]>([
    ...(tg.active ? [{ id: 'comments' as Tab, label: 'Comments', n: tg.open.length }, { id: 'parts' as Tab, label: 'Parts', n: tg.waitingParts.length }] : []),
    { id: 'history', label: 'Versions', n: 0 },
  ]);
  const close = () => {
    void studio?.listen(null);
    tg.tab = null;
  };
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && !(e.target as HTMLElement)?.closest?.('input, textarea, select, .modal') && close()} />

<aside class="panel" class:phone={chrome.phone} aria-label={tg.active ? 'Comments, parts and versions' : 'Versions'}>
  <header>
    {#if tabs.length > 1}
      <div class="tabs" role="tablist">
        {#each tabs as t (t.id)}
          <button role="tab" aria-selected={tg.tab === t.id} class:on={tg.tab === t.id} onclick={() => tg.show(t.id)}>{t.label}{#if t.n}<span class="n">{t.n}</span>{/if}</button>
        {/each}
      </div>
    {:else}
      <b>Versions</b>
    {/if}
    <span class="grow"></span>
    <button class="btn ghost icon" aria-label="Close" onclick={close}><Icon name="x" size={16} /></button>
  </header>
  {#if tg.error}<p class="err">{tg.error} <button class="btn ghost icon" aria-label="Dismiss" onclick={() => (tg.error = '')}><Icon name="x" size={13} /></button></p>{/if}
  {#if !online}<p class="off"><Icon name="cloud-off" size={14} /> You’re offline: comments, parts and versions need a connection.</p>{/if}
  <div class="body">
    {#if tg.tab === 'comments'}
      <Comments {tg} {tl} {online} {onjump} {onrecord} />
    {:else if tg.tab === 'parts'}
      <Parts {tg} {tl} {studio} {online} {onrecord} {onstudio} {onplay} {onstop} {playing} />
    {:else}
      <History {tg} {online} {onsettled} />
    {/if}
  </div>
</aside>

<style>
  .panel {
    position: fixed;
    z-index: 27;
    top: calc(env(safe-area-inset-top) + 64px);
    right: 12px;
    bottom: 12px;
    width: min(380px, calc(100vw - 24px));
    background: var(--surface);
    border-radius: 18px;
    box-shadow: 0 14px 50px rgb(0 0 0 / 0.28);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    animation: in 0.16s ease-out;
  }
  .panel.phone {
    left: 0;
    right: 0;
    width: auto;
    top: auto;
    bottom: 0;
    height: min(78dvh, 640px);
    border-radius: 20px 20px 0 0;
    padding-bottom: env(safe-area-inset-bottom);
    z-index: 45;
  }
  @keyframes in {
    from {
      opacity: 0;
      transform: translateY(10px);
    }
  }
  header {
    display: flex;
    align-items: center;
    padding: 10px 10px 8px 14px;
  }
  .tabs {
    display: inline-flex;
    background: var(--surface-2);
    border-radius: 11px;
    padding: 3px;
    gap: 2px;
  }
  .tabs button {
    border: 0;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 13px;
    font-weight: 650;
    padding: 5px 11px;
    border-radius: 9px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .phone .tabs button {
    padding: 9px 12px;
  }
  .tabs button.on {
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.1);
  }
  .n {
    font-size: 11px;
    color: var(--accent);
  }
  .grow {
    flex: 1;
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
  }
  .err,
  .off {
    margin: 0 14px 8px;
    padding: 7px 10px;
    border-radius: 10px;
    font-size: 13px;
    background: var(--accent-soft);
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .off {
    background: var(--surface-2);
    color: var(--muted);
  }
</style>
