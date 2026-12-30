<script lang="ts">
  // A plain textarea over a highlighted copy of its text: chords and section
  // headers get color while typing, selection and undo stay native.
  import { convertPlain, highlight, looksLikeChordsOverLyrics } from '../lib/editor';

  let {
    value = $bindable(),
    onpasteconvert,
  }: {
    value: string;
    /** A paste was converted from chords-over-lyrics; the range is what got inserted. */
    onpasteconvert?: (info: { start: number; end: number; original: string }) => void;
  } = $props();

  let ta: HTMLTextAreaElement;
  let pre: HTMLPreElement;
  let html = $derived(highlight(value));

  function syncScroll() {
    pre.scrollTop = ta.scrollTop;
    pre.scrollLeft = ta.scrollLeft;
  }

  /**
   * Replace the text with `next` as one edit the browser can undo: only the
   * changed middle is swapped in, through the textarea's own editing. Falls
   * back to a plain assignment (no undo) when the textarea isn't on screen.
   */
  export function apply(next: string, caret?: number) {
    const cur = ta.value;
    if (next === cur) return;
    let a = 0;
    while (a < cur.length && a < next.length && cur[a] === next[a]) a++;
    let b = 0;
    while (b < cur.length - a && b < next.length - a && cur[cur.length - 1 - b] === next[next.length - 1 - b]) b++;
    const insert = next.slice(a, next.length - b);
    let done = false;
    if (ta.offsetParent !== null) {
      const top = ta.scrollTop;
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(a, cur.length - b);
      // execCommand keeps the change on the native undo stack (deprecated, but nothing replaces it).
      done = insert ? document.execCommand('insertText', false, insert) : document.execCommand('delete');
      ta.scrollTop = top;
    }
    if (!done || ta.value !== next) {
      ta.value = next;
      value = next;
    }
    const at = caret ?? a + insert.length;
    ta.setSelectionRange(at, at);
    revealCaret();
  }

  /** Insert text at the caret (or over the selection), undoably. */
  export function insertAt(start: number, end: number, text: string, caret?: number) {
    apply(ta.value.slice(0, start) + text + ta.value.slice(end), caret);
  }

  export function selection() {
    return { start: ta.selectionStart, end: ta.selectionEnd };
  }

  export function focus() {
    ta.focus();
  }

  /** Scroll the textarea so the caret's line is visible. */
  function revealCaret() {
    const line = ta.value.slice(0, ta.selectionStart).split('\n').length - 1;
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
    const y = line * lh;
    if (y < ta.scrollTop || y > ta.scrollTop + ta.clientHeight - lh * 2) ta.scrollTop = Math.max(0, y - ta.clientHeight / 3);
    syncScroll();
  }

  function onpaste(e: ClipboardEvent) {
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (!text || text.includes('[ch]') || !looksLikeChordsOverLyrics(text)) return;
    e.preventDefault();
    const converted = convertPlain(text);
    const start = ta.selectionStart;
    if (!document.execCommand('insertText', false, converted)) {
      ta.setRangeText(converted, start, ta.selectionEnd, 'end');
      value = ta.value;
    }
    onpasteconvert?.({ start, end: start + converted.length, original: text });
  }
</script>

<div class="ed">
  <pre class="hl" bind:this={pre} aria-hidden="true">{@html html}</pre>
  <textarea
    bind:this={ta}
    bind:value
    onscroll={syncScroll}
    oninput={syncScroll}
    {onpaste}
    spellcheck="false"
    autocapitalize="off"
    autocomplete="off"
    wrap="off"
    aria-label="Song text"
    placeholder={'[Verse 1]\n[ch]G[/ch]        [ch]D[/ch]\nWalking down the river road\n\nor paste chords over lyrics:\nG        D\nWalking down the river road'}
  ></textarea>
</div>

<style>
  .ed {
    position: relative;
    height: 100%;
    min-height: 240px;
    border-radius: var(--radius);
    background: var(--surface);
    overflow: hidden;
  }
  .hl,
  textarea {
    position: absolute;
    inset: 0;
    margin: 0;
    padding: 14px 16px 40vh;
    font: 13.5px/1.6 var(--font-mono);
    tab-size: 4;
    white-space: pre;
    overflow: auto;
    border: 0;
    letter-spacing: 0;
  }
  .hl {
    color: var(--text);
    pointer-events: none;
    scrollbar-width: none;
  }
  .hl::-webkit-scrollbar {
    display: none;
  }
  textarea {
    width: 100%;
    height: 100%;
    resize: none;
    outline: none;
    background: transparent;
    color: transparent;
    caret-color: var(--text);
    border-radius: var(--radius);
  }
  textarea::placeholder {
    color: var(--muted);
    opacity: 0.7;
  }
  textarea::selection {
    background: color-mix(in srgb, var(--accent) 30%, transparent);
  }
  .hl :global(.h-ch) {
    color: var(--chord);
    font-weight: 700;
  }
  .hl :global(.h-tag) {
    color: var(--muted);
    opacity: 0.55;
  }
  .hl :global(.h-sec) {
    color: var(--section);
    font-weight: 700;
  }
</style>
