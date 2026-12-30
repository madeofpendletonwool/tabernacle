<script lang="ts" module>
  import type { PartName } from '../../../lib/write/types';
  export type Lane = 'form' | 'chords' | 'lyrics' | PartName;
  export const LANES: { id: Lane; label: string; h: number }[] = [
    { id: 'form', label: 'Form', h: 44 },
    { id: 'chords', label: 'Chords', h: 26 },
    { id: 'lyrics', label: 'Lyrics', h: 24 },
    { id: 'guitar', label: 'Guitar', h: 28 },
    { id: 'bass', label: 'Bass', h: 28 },
    { id: 'drums', label: 'Drums', h: 28 },
    { id: 'perc', label: 'Percussion', h: 28 },
    { id: 'keys', label: 'Keys', h: 28 },
    { id: 'riff', label: 'Riff', h: 34 },
  ];
  export const RULER = 38;
</script>

<script lang="ts">
  // The song as played, left to right in time: a ruler (bars, beats, m:ss,
  // tempo and meter changes, the loop, the playhead) over lanes for the form,
  // chords, lyric lines and each part. Drawn on two canvases, and only what's
  // on screen: the lanes (redrawn on edits, scrolling and zoom) and an
  // overlay (loop, playhead, drag) redrawn every frame while playing. Width
  // follows the tempo map, so slower bars are wider.
  import { onMount, untrack } from 'svelte';
  import { clockLabel, type TempoMap } from '../../../lib/write/arrange/tempo';
  import type { ItemBlock, Layout } from '../../../lib/write/arrange/layout';
  import type { JamBar } from '../../../lib/write/jam/plan';
  import { KIND_COLORS } from '../../../lib/write/types';
  import { sectionLabel } from '../../../lib/write/content';
  import type { Studio } from '../../../lib/write/studio/studio.svelte';
  import type { DraftStructure, Track } from '../../../lib/write/types';
  import { findRegion, kindOf, moveRegion, secondsOf, setFade, type Snap, snapSec, tempoNote, trackColor, trackName, trimRegion } from '../../../lib/write/studio/place';
  import TrackHead from '../studio/TrackHead.svelte';

  let {
    layout,
    map,
    tl,
    zoom = $bindable(24),
    snap = 'bar',
    selected,
    focusPart,
    loop,
    playing,
    follow = true,
    position,
    readOnly,
    onselect,
    onreorder,
    onloop,
    onseek,
    oncursor,
    studio = null,
    regions = new Set(),
    grid = 'beat',
    cursorSec = $bindable(-1),
    onregion,
    marks = [],
    onmark,
  }: {
    layout: Layout;
    map: TempoMap;
    tl: JamBar[];
    /** Pixels a second. */
    zoom?: number;
    snap?: 'bar' | 'section';
    /** Arrangement indices picked. */
    selected: Set<number>;
    focusPart: Lane | null;
    /** Timeline bars [from, to) looping, or null. */
    loop: [number, number] | null;
    playing: boolean;
    follow?: boolean;
    /** Where the jam is now (polled each frame), or null. */
    position: () => { bar: number; tick: number } | null;
    readOnly: boolean;
    onselect: (index: number, lane: Lane, extend: boolean) => void;
    onreorder: (from: number, to: number) => void;
    onloop: (range: [number, number] | null) => void;
    onseek: (bar: number) => void;
    /** The bar the ruler was last clicked at (where Split splits). */
    oncursor?: (bar: number) => void;
    /** The recorder: its tracks are lanes under the jam's. */
    studio?: Studio | null;
    /** Regions picked. */
    regions?: Set<string>;
    /** What dragging a region snaps to. */
    grid?: Snap;
    /** A spot in the song (seconds) set by clicking an audio lane: where a region's cut. */
    cursorSec?: number;
    onregion?: (id: string | null, extend: boolean) => void;
    /** Comments, at their bars. */
    marks?: { id: number; from: number; to: number; title: string; n: number; fresh: boolean; on: boolean }[];
    onmark?: (id: number) => void;
  } = $props();

  const TRACK_H = 58;

  const PAD = 24;
  let scroller = $state<HTMLDivElement | null>(null);
  let base = $state<HTMLCanvasElement | null>(null);
  let over = $state<HTMLCanvasElement | null>(null);
  let viewW = $state(800);
  let scrollX = $state(0);
  let dpr = $state(1);
  let theme = $state(0);
  /** The strip the comments' markers sit in, under the ruler, when there are any. */
  const MARKS_H = 24;
  let lanesTop = $derived(RULER + (marks.length ? MARKS_H : 0));
  let partsH = $derived(LANES.reduce((h, l) => h + l.h, lanesTop));
  // While a region's dragged: the tracks as they'd be if it were let go now.
  let preview = $state.raw<Track[] | null>(null);
  // (Those past the draft's own aren't in the song: a part being listened to, or recorded.)
  let own = $derived(preview ?? studio?.tracks ?? []);
  let tracks = $derived<Track[]>([...own, ...(studio?.heard.slice(studio.tracks.length) ?? [])]);
  let height = $derived(partsH + tracks.length * TRACK_H);
  let audioTo = $derived.by(() => {
    let end = layout.total;
    if (studio) for (const t of tracks) for (const x of t.regions) end = Math.max(end, (secondsOf(studio.place, x) ?? 0) + x.dur);
    return end;
  });
  let contentW = $derived(Math.max(viewW, audioTo * zoom + PAD * 2 + 80));
  const laneTop = (id: Lane) => {
    let y = lanesTop;
    for (const l of LANES) {
      if (l.id === id) return y;
      y += l.h;
    }
    return y;
  };

  let colors = { bg: '#000', surface: '#111', surface2: '#222', text: '#eee', muted: '#999', accent: '#ec8a4c', accentSoft: 'rgba(236,138,76,.15)', line: '#333', danger: '#e5675f', chord: '#f4ab68' };
  function readColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
    colors = {
      bg: v('--bg', colors.bg),
      surface: v('--surface', colors.surface),
      surface2: v('--surface-2', colors.surface2),
      text: v('--text', colors.text),
      muted: v('--muted', colors.muted),
      accent: v('--accent', colors.accent),
      accentSoft: v('--accent-soft', colors.accentSoft),
      line: v('--line', colors.line),
      danger: v('--danger', colors.danger),
      chord: v('--chord', colors.chord),
    };
  }

  const xOf = (sec: number) => PAD + sec * zoom - scrollX;
  const secOf = (x: number) => (x + scrollX - PAD) / zoom;

  /** The bar at a time (clamped), snapped to its start. */
  function barAt(sec: number, roundUp = false): number {
    if (!map.length) return 0;
    if (sec >= map.total) return map.length;
    const p = map.positionAt(Math.max(0, sec));
    const frac = p.tick / (map.bars[p.bar]?.ticks ?? 48);
    return Math.max(0, Math.min(map.length, p.bar + (roundUp ? (frac > 0.5 ? 1 : 0) : 0)));
  }
  /** A bar boundary snapped to the grid in use (sections: the nearest edge of a time through). */
  function snapBar(bar: number): number {
    if (snap !== 'section') return bar;
    let best = bar;
    let d = Infinity;
    for (const b of layout.blocks)
      for (const e of [b.from, b.to])
        if (Math.abs(e - bar) < d) {
          d = Math.abs(e - bar);
          best = e;
        }
    return best;
  }

  function blockAt(sec: number): ItemBlock | null {
    const bs = layout.blocks;
    let lo = 0;
    let hi = bs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const b = bs[mid];
      if (sec < b.t0) hi = mid - 1;
      else if (sec >= b.t1 && b.t1 > b.t0) lo = mid + 1;
      else if (b.t1 === b.t0) return b;
      else return b;
    }
    return null;
  }

  function rr(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
    c.beginPath();
    c.roundRect(x, y, Math.max(0, w), h, Math.min(r, w / 2, h / 2));
  }

  function clipText(c: CanvasRenderingContext2D, s: string, w: number): string {
    if (w <= 8) return '';
    if (c.measureText(s).width <= w) return s;
    let lo = 0;
    let hi = s.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (c.measureText(s.slice(0, mid) + '…').width <= w) lo = mid;
      else hi = mid - 1;
    }
    return lo ? s.slice(0, lo) + '…' : '';
  }

  /** How long the last full draw took (ms), for the perf check. */
  let drawMs = 0;

  function draw() {
    const c = base?.getContext('2d');
    if (!c || !base) return;
    const t0 = performance.now();
    const W = viewW;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, height);
    c.font = '600 11px Inter, system-ui, sans-serif';
    c.textBaseline = 'middle';
    const s0 = secOf(0);
    const s1 = secOf(W);
    const firstBar = Math.max(0, barAt(s0) - 1);
    const lastBar = Math.min(map.length, barAt(s1) + 1);
    // Lanes.
    let y = lanesTop;
    LANES.forEach((l, i) => {
      if (i % 2 === 1) {
        c.fillStyle = colors.surface2;
        c.globalAlpha = 0.45;
        c.fillRect(0, y, W, l.h);
        c.globalAlpha = 1;
      }
      y += l.h;
    });
    // Bar lines, and beat ticks on the ruler.
    const barPx = map.length ? (map.total / map.length) * zoom : 40;
    const every = barPx >= 28 ? 1 : barPx >= 14 ? 2 : barPx >= 7 ? 4 : 8;
    for (let b = firstBar; b <= lastBar; b++) {
      const x = Math.round(xOf(map.secondsAt(b))) + 0.5;
      const strong = b % every === 0;
      c.strokeStyle = colors.line;
      c.globalAlpha = strong ? 1 : 0.5;
      c.beginPath();
      c.moveTo(x, RULER - (strong ? 14 : 8));
      c.lineTo(x, height);
      c.stroke();
      c.globalAlpha = 1;
      if (strong && b < map.length) {
        c.fillStyle = colors.muted;
        c.fillText(String(b + 1), x + 4, 10);
      }
      if (b < map.length && barPx >= 40) {
        const bar = map.bars[b];
        const per = bar.ts.den === 8 && bar.ts.num % 3 === 0 ? 36 : 12;
        c.strokeStyle = colors.muted;
        c.globalAlpha = 0.5;
        for (let t = per; t < bar.ticks; t += per) {
          const bx = Math.round(xOf(map.secondsAt(b, t))) + 0.5;
          c.beginPath();
          c.moveTo(bx, RULER - 5);
          c.lineTo(bx, RULER);
          c.stroke();
        }
        c.globalAlpha = 1;
      }
    }
    // Clock: m:ss every few seconds.
    const stepSec = [1, 2, 5, 10, 15, 30, 60, 120].find((s) => s * zoom >= 56) ?? 240;
    c.fillStyle = colors.muted;
    c.font = '500 10px Inter, system-ui, sans-serif';
    for (let s = Math.max(0, Math.floor(s0 / stepSec) * stepSec); s <= Math.min(s1, map.total + stepSec); s += stepSec) {
      const x = xOf(s);
      c.fillText(clockLabel(s), x + 3, 22);
      c.fillRect(Math.round(x), 16, 1, 4);
    }
    // Ruler marks: tempo, meter, ritardando, hold, stop, coda, key.
    c.font = '650 10px Inter, system-ui, sans-serif';
    let lastX = -1e9;
    for (const m of layout.marks) {
      const x = xOf(m.t);
      if (x < -80 || x > W + 10) continue;
      const w = c.measureText(m.text).width + 10;
      const mx = Math.max(x + 2, lastX + 2);
      c.fillStyle = m.kind === 'stop' ? colors.danger : colors.accentSoft;
      rr(c, mx, 26, w, 12, 6);
      c.fill();
      c.fillStyle = m.kind === 'stop' ? '#fff' : colors.accent;
      c.fillText(m.text, mx + 5, 32.5);
      lastX = mx + w;
    }
    c.font = '600 11px Inter, system-ui, sans-serif';
    // Ramps: a wedge over the bars slowing down / speeding up.
    for (const m of layout.marks) {
      if (m.kind !== 'ramp') continue;
      const bl = layout.blocks.find((b) => b.from <= m.bar && m.bar < b.to);
      if (!bl) continue;
      const xa = xOf(m.t);
      const xb = xOf(bl.t1);
      c.fillStyle = colors.accentSoft;
      c.beginPath();
      c.moveTo(xa, RULER - 1);
      c.lineTo(xb, RULER - 1);
      c.lineTo(xb, RULER - 9);
      c.closePath();
      c.fill();
    }
    // Blocks.
    const formY = laneTop('form');
    for (const bl of layout.blocks) {
      const xa = xOf(bl.t0);
      const xb = bl.t1 > bl.t0 ? xOf(bl.t1) : xa + 18;
      if (xb < -4 || xa > W + 4) continue;
      const w = xb - xa - 3;
      const sel = selected.has(bl.index);
      const col = KIND_COLORS[bl.sec.kind];
      // Form.
      c.fillStyle = col;
      c.globalAlpha = bl.t1 > bl.t0 ? 0.9 : 0.35;
      rr(c, xa + 1.5, formY + 4, w, 36, 9);
      c.fill();
      c.globalAlpha = 1;
      if (sel) {
        c.strokeStyle = colors.accent;
        c.lineWidth = 2.5;
        rr(c, xa + 0.5, formY + 3, w + 2, 38, 10);
        c.stroke();
        c.lineWidth = 1;
      }
      c.fillStyle = '#fff';
      c.font = '700 12px Inter, system-ui, sans-serif';
      const label = sectionLabel(bl.sec) + (bl.item.label ? ` (${bl.item.label})` : '') + (bl.repeat > 1 ? ` ×${bl.repeat}` : '');
      c.fillText(clipText(c, label, w - 14), xa + 9, formY + 16);
      // Energy: dots.
      if (w > 40) {
        for (let k = 0; k < 5; k++) {
          c.globalAlpha = k < bl.energy ? 0.95 : 0.3;
          c.beginPath();
          c.arc(xa + 12 + k * 8, formY + 31, 2.6, 0, Math.PI * 2);
          c.fill();
        }
        c.globalAlpha = 1;
        if (bl.riffs && w > 90) {
          c.font = '600 10px Inter, system-ui, sans-serif';
          c.fillText(`${bl.riffs} tab`, xa + 56, formY + 31);
        }
      }
      // Parts.
      c.font = '600 11px Inter, system-ui, sans-serif';
      for (const part of ['guitar', 'bass', 'drums', 'perc', 'keys', 'riff'] as const) {
        const py = laneTop(part);
        const lh = LANES.find((l) => l.id === part)!.h;
        const p = bl.parts[part];
        if (bl.t1 <= bl.t0) continue;
        const focused = sel && focusPart === part;
        c.fillStyle = p.muted ? colors.surface2 : col;
        c.globalAlpha = p.muted ? 0.9 : 0.22;
        rr(c, xa + 1.5, py + 3, w, lh - 6, 7);
        c.fill();
        c.globalAlpha = 1;
        if (focused) {
          c.strokeStyle = colors.accent;
          c.lineWidth = 2;
          rr(c, xa + 1.5, py + 3, w, lh - 6, 7);
          c.stroke();
          c.lineWidth = 1;
        }
        if (p.muted && p.label) {
          // Hatched: muted here.
          c.save();
          rr(c, xa + 1.5, py + 3, w, lh - 6, 7);
          c.clip();
          c.strokeStyle = colors.muted;
          c.globalAlpha = 0.25;
          for (let hx = xa - lh; hx < xb; hx += 7) {
            c.beginPath();
            c.moveTo(hx, py + lh);
            c.lineTo(hx + lh, py);
            c.stroke();
          }
          c.restore();
        }
        c.fillStyle = p.muted ? colors.muted : colors.text;
        const text = p.muted ? (p.label ? 'Muted' : '') : p.label;
        let tx = xa + 8;
        if (p.own && w > 20) {
          c.fillStyle = colors.accent;
          c.beginPath();
          c.arc(xa + 9, py + lh / 2, 2.5, 0, Math.PI * 2);
          c.fill();
          tx += 7;
          c.fillStyle = p.muted ? colors.muted : colors.text;
        }
        if (part === 'riff' && !p.muted) {
          // The riff lanes' notes, small.
          c.fillStyle = col;
          c.globalAlpha = 0.95;
          for (let b = bl.from; b < bl.to; b++) {
            const bar = tl[b];
            if (!bar) continue;
            for (const r of bar.riffs) {
              if (r.inst === 'bass' || !r.notes.length) continue;
              for (const n of r.notes) {
                const nx = xOf(map.secondsAt(b, n.tick));
                if (nx < -4 || nx > W + 4) continue;
                const nw = Math.max(1.5, xOf(map.secondsAt(b, Math.min(bar.cells * 12, n.tick + n.dur))) - nx - 1);
                const ny = py + lh - 6 - ((n.midi - 36) / 52) * (lh - 12);
                c.fillRect(nx, Math.max(py + 5, Math.min(py + lh - 6, ny)), nw, 2);
              }
            }
          }
          c.globalAlpha = 1;
          continue;
        }
        c.fillText(clipText(c, text, w - (tx - xa) - 6), tx, py + lh / 2);
        if (part === 'drums' && !p.muted && w > 30) {
          // Crash on the downbeat, a fill at the end.
          if (bl.drums.crash) {
            c.fillStyle = colors.accent;
            c.font = '700 11px Inter, system-ui, sans-serif';
            c.fillText('✶', xa + 3, py + 6);
            c.font = '600 11px Inter, system-ui, sans-serif';
          }
          if (bl.drums.fill) {
            const lastX = xOf(map.secondsAt(bl.to - 1));
            c.fillStyle = colors.accent;
            c.globalAlpha = 0.35;
            rr(c, Math.max(xa + 2, lastX + (xb - lastX) * 0.5), py + lh - 8, Math.max(4, (xb - lastX) * 0.5 - 4), 4, 2);
            c.fill();
            c.globalAlpha = 1;
          }
        }
      }
    }
    // Chords.
    const cy = laneTop('chords') + 13;
    c.fillStyle = colors.chord;
    c.font = '650 11.5px Inter, system-ui, sans-serif';
    let cLast = -1e9;
    for (const ch of layout.chords) {
      const x = xOf(ch.t);
      if (x < -60) continue;
      if (x > W) break;
      if (x < cLast + 4) continue;
      c.fillText(ch.name, x + 3, cy);
      cLast = x + c.measureText(ch.name).width + 3;
    }
    // Lyric lines.
    const ly = laneTop('lyrics');
    c.font = '500 10.5px Inter, system-ui, sans-serif';
    for (const l of layout.lyrics) {
      const xa = xOf(l.t);
      const xb = xOf(l.t1);
      if (xb < 0 || xa > W) continue;
      c.fillStyle = colors.surface2;
      rr(c, xa + 2, ly + 4, xb - xa - 4, 16, 6);
      c.fill();
      c.fillStyle = colors.muted;
      c.fillText(clipText(c, l.text, xb - xa - 14), xa + 7, ly + 12.5);
    }
    drawTracks(c, W, s0, s1);
    drawMs = performance.now() - t0;
    if (base) base.dataset.drawMs = drawMs.toFixed(2);
  }

  // ---- audio lanes ----

  const trackTop = (i: number) => partsH + i * TRACK_H;

  /** A take's waveform between two of its seconds, in a box. */
  function drawWave(c: CanvasRenderingContext2D, wave: ArrayLike<number>, rate: number, from: number, x: number, w: number, y: number, h: number, gain = 1) {
    const mid = y + h / 2;
    const lo = Math.max(0, Math.floor(-x));
    const hi = Math.min(w, viewW - x);
    c.beginPath();
    const step = zoom < 30 ? 1 : 1.5;
    for (let px = lo; px < hi; px += step) {
      const a = Math.floor((from + px / zoom) * rate);
      const b = Math.max(a + 1, Math.floor((from + (px + step) / zoom) * rate));
      let top = 0;
      for (let i = Math.max(0, a); i < b && i < wave.length; i++) if (wave[i] > top) top = wave[i];
      const v = Math.min(1, (top / 255) ** 2 * gain) ** 0.6 * (h / 2);
      c.rect(x + px, mid - Math.max(0.5, v), step * 0.8, Math.max(1, v * 2));
    }
    c.fill();
  }

  function drawTracks(c: CanvasRenderingContext2D, W: number, s0: number, s1: number) {
    if (!studio) return;
    const st = studio;
    tracks.forEach((t, i) => {
      const y = trackTop(i);
      const col = trackColor(t);
      c.fillStyle = colors.surface2;
      c.globalAlpha = i % 2 ? 0.2 : 0.5;
      c.fillRect(0, y, W, TRACK_H);
      c.globalAlpha = 1;
      const off = (t.mute && !t.solo) || (tracks.some((x) => x.solo) && !t.solo);
      for (const r of t.regions) {
        const a = secondsOf(st.place, r);
        if (a === null || a > s1 || a + r.dur < s0) continue;
        const x = xOf(a);
        const w = Math.max(3, r.dur * zoom - 1);
        const sel = regions.has(r.id);
        const pick = r.takes[r.pick];
        const info = st.takes.get(pick.take);
        const top = y + 4;
        const h = TRACK_H - 8;
        c.save();
        rr(c, x, top, w, h, 9);
        c.fillStyle = col;
        c.globalAlpha = r.mute || off ? 0.1 : sel ? 0.34 : 0.22;
        c.fill();
        c.clip();
        c.globalAlpha = r.mute || off ? 0.3 : 0.95;
        const wave = st.wave(pick.take);
        const len = st.length(pick.take);
        if (wave && len) drawWave(c, wave, wave.length / len, pick.at, x, w, top + 13, h - 16, 10 ** ((r.gain ?? 0) / 20));
        if (st.missing.has(pick.take) || !info) {
          c.globalAlpha = 0.8;
          c.fillStyle = colors.muted;
          c.font = '500 10.5px Inter, system-ui, sans-serif';
          c.fillText(clipText(c, info ? 'Its audio can’t be fetched now' : 'Not uploaded yet by whoever recorded it', w - 14), Math.max(4, x) + 7, top + h / 2 + 6);
        }
        // Fades: what's cut away, darkened.
        c.globalAlpha = 0.55;
        c.fillStyle = colors.surface;
        const fi = (r.fade_in ?? 0) * zoom;
        const fo = (r.fade_out ?? 0) * zoom;
        const curve = (from: number, dir: 1 | -1, len2: number) => {
          c.beginPath();
          c.moveTo(from, top);
          for (let k = 0; k <= 12; k++) c.lineTo(from + (dir * len2 * k) / 12, top + h * (1 - Math.sin(((k / 12) * Math.PI) / 2)));
          c.closePath();
          c.fill();
        };
        if (fi > 1) curve(x, 1, fi);
        if (fo > 1) curve(x + w, -1, fo);
        // Label: which take, how many, and a tempo it wasn't played at.
        c.globalAlpha = 1;
        c.font = '650 10px Inter, system-ui, sans-serif';
        c.fillStyle = off || r.mute ? colors.muted : colors.text;
        let lx = Math.max(x, 0) + 8;
        const end = Math.min(x + w, W) - 6;
        const note = tempoNote(r, st.place, info?.rec);
        const label = `${info?.name ?? 'Recording'}${r.takes.length > 1 ? ` · ${r.pick + 1}/${r.takes.length}` : ''}`;
        const shown = clipText(c, label, end - lx - (note ? 60 : 0));
        c.fillText(shown, lx, top + 8);
        if (note && end - lx > 60) {
          lx += c.measureText(shown).width + 8;
          c.fillStyle = colors.danger;
          c.fillText(`played at ♩=${note.was}`, lx, top + 8);
        }
        c.restore();
        if (sel) {
          c.strokeStyle = colors.accent;
          c.lineWidth = 2;
          rr(c, x + 1, top + 1, w - 2, h - 2, 8);
          c.stroke();
          c.lineWidth = 1;
          if (!readOnly && regions.size === 1 && w > 40) {
            c.fillStyle = colors.accent;
            for (const hx of [x + Math.max(7, fi), x + w - Math.max(7, fo)]) {
              c.beginPath();
              c.arc(hx, top + 7, 4, 0, Math.PI * 2);
              c.fill();
            }
            for (const hx of [x + 3, x + w - 5]) {
              rr(c, hx, top + h / 2 - 8, 2.5, 16, 1.5);
              c.fill();
            }
          }
        }
      }
    });
  }

  type Grab = { id: string; how: 'move' | 'start' | 'end' | 'fadein' | 'fadeout'; from: number; a: number; track: number };
  let grab: Grab | null = null;

  /** The region under the pointer, and which bit of it. */
  function regionAt(x: number, y: number): Grab | null {
    if (!studio || y < partsH) return null;
    const i = Math.floor((y - partsH) / TRACK_H);
    const t = own[i];
    if (!t) return null;
    const top = trackTop(i) + 4;
    for (const r of [...t.regions].reverse()) {
      const a = secondsOf(studio.place, r);
      if (a === null) continue;
      const xa = xOf(a);
      const xb = xOf(a + r.dur);
      if (x < xa - 3 || x > xb + 3) continue;
      const g = (how: Grab['how']): Grab => ({ id: r.id, how, from: secOf(x), a, track: i });
      const wide = xb - xa > 40;
      if (regions.has(r.id) && wide && y < top + 15) {
        if (Math.abs(x - (xa + Math.max(7, (r.fade_in ?? 0) * zoom))) < 8) return g('fadein');
        if (Math.abs(x - (xb - Math.max(7, (r.fade_out ?? 0) * zoom))) < 8) return g('fadeout');
      }
      const edge = wide ? 7 : 3;
      if (x < xa + edge) return g('start');
      if (x > xb - edge) return g('end');
      return g('move');
    }
    return null;
  }

  /** What the drag does, on a copy (while dragging) or for real (when let go). */
  function applyGrab(st: DraftStructure, g: Grab, sec: number, toTrack: number, free: boolean) {
    const s = studio!;
    const f = findRegion(st, g.id);
    if (!f) return;
    const snapTo = (x: number) => (free ? x : snapSec(s.place, x, grid));
    const d = sec - g.from;
    if (g.how === 'move') {
      const to = st.tracks?.[Math.max(0, Math.min((st.tracks?.length ?? 1) - 1, toTrack))]?.id;
      const by = Math.abs(d) * zoom < 3 ? g.a : snapTo(g.a + d);
      // Several picked: they go together.
      const others = regions.has(g.id) ? [...regions].filter((id) => id !== g.id) : [];
      for (const id of others) {
        const o = findRegion(st, id);
        const oa = o && secondsOf(s.place, o.r);
        if (oa !== null && oa !== undefined) moveRegion(st, s.place, id, Math.max(0, oa + by - g.a));
      }
      moveRegion(st, s.place, g.id, by, others.length ? undefined : to);
    } else if (g.how === 'start') trimRegion(st, s.place, g.id, 'start', snapTo(sec), s.length);
    else if (g.how === 'end') trimRegion(st, s.place, g.id, 'end', snapTo(sec), s.length);
    else if (g.how === 'fadein') setFade(st, g.id, 'in', sec - g.a);
    else setFade(st, g.id, 'out', g.a + f.r.dur - sec);
  }

  function dragRegion(e: PointerEvent, commit: boolean) {
    const box = over!.getBoundingClientRect();
    const sec = Math.max(0, secOf(e.clientX - box.left));
    const to = Math.floor((e.clientY - box.top - partsH) / TRACK_H);
    if (commit) {
      const g = grab!;
      studio!.edit((st) => applyGrab(st, g, sec, to, e.altKey));
      return;
    }
    const copy = { ...studio!.structure, tracks: JSON.parse(JSON.stringify(studio!.structure.tracks ?? [])) } as DraftStructure;
    applyGrab(copy, grab!, sec, to, e.altKey);
    preview = copy.tracks!;
  }

  /** What's being recorded, as it comes in. */
  function drawRecording(c: CanvasRenderingContext2D) {
    const r = studio?.rec;
    if (!r || r.phase === 'ready') return;
    const i = tracks.findIndex((t) => t.id === r.track);
    if (i < 0) return;
    const y = trackTop(i) + 4;
    const h = TRACK_H - 8;
    const x = xOf(r.a);
    const now = playSec < 0 ? r.a : playSec;
    if (Number.isFinite(r.b)) {
      c.strokeStyle = colors.danger;
      c.globalAlpha = 0.5;
      c.setLineDash([4, 4]);
      rr(c, x, y, (r.b - r.a) * zoom - 1, h, 9);
      c.stroke();
      c.setLineDash([]);
      c.globalAlpha = 1;
    }
    const w = (Math.min(now, r.b) - r.a) * zoom;
    if (r.phase !== 'on' || w <= 1) return;
    c.save();
    rr(c, x, y, w, h, 9);
    c.fillStyle = colors.danger;
    c.globalAlpha = 0.2;
    c.fill();
    c.clip();
    c.globalAlpha = 0.95;
    drawWave(c, r.peaks, 50, r.at, x, w, y + 13, h - 16);
    c.font = '650 10px Inter, system-ui, sans-serif';
    c.fillText(r.pass ? `Recording · take ${r.pass + 1}` : 'Recording', Math.max(0, x) + 8, y + 8);
    c.restore();
  }

  // ---- overlay: loop, playhead, drag ----

  let drag = $state<{ kind: 'loop'; a: number; b: number } | { kind: 'move'; index: number; x: number; to: number } | null>(null);
  let playSec = -1;

  function drawOver() {
    const c = over?.getContext('2d');
    if (!c) return;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, viewW, height);
    const lp = drag?.kind === 'loop' ? ([Math.min(drag.a, drag.b), Math.max(drag.a, drag.b)] as [number, number]) : loop;
    if (lp && lp[1] > lp[0]) {
      const xa = xOf(map.secondsAt(lp[0]));
      const xb = xOf(map.secondsAt(lp[1]));
      c.fillStyle = colors.accent;
      c.globalAlpha = 0.85;
      rr(c, xa, 2, xb - xa, 6, 3);
      c.fill();
      c.globalAlpha = 0.08;
      c.fillRect(xa, RULER, xb - xa, height - RULER);
      c.globalAlpha = 1;
    }
    if (drag?.kind === 'move') {
      const mv = drag;
      const b = layout.blocks.find((x) => x.index === mv.index);
      const target = layout.blocks.find((x) => x.index === mv.to) ?? null;
      const tx = target ? xOf(target.t0) : xOf(layout.total);
      c.fillStyle = colors.accent;
      c.fillRect(tx - 1.5, laneTop('form') + 2, 3, 40);
      if (b) {
        const w = Math.max(18, (b.t1 - b.t0) * zoom - 3);
        c.globalAlpha = 0.55;
        c.fillStyle = KIND_COLORS[b.sec.kind];
        rr(c, mv.x - w / 2, laneTop('form') + 6, w, 32, 9);
        c.fill();
        c.globalAlpha = 1;
      }
    }
    if (cursorSec >= 0 && tracks.length) {
      const x = Math.round(xOf(cursorSec)) + 0.5;
      c.strokeStyle = colors.accent;
      c.globalAlpha = 0.6;
      c.setLineDash([3, 3]);
      c.beginPath();
      c.moveTo(x, partsH);
      c.lineTo(x, height);
      c.stroke();
      c.setLineDash([]);
      c.globalAlpha = 1;
    }
    drawRecording(c);
    if (playSec >= 0) {
      const x = Math.round(xOf(playSec)) + 0.5;
      c.strokeStyle = colors.accent;
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(x, 0);
      c.lineTo(x, height);
      c.stroke();
      c.lineWidth = 1;
      c.fillStyle = colors.accent;
      c.beginPath();
      c.moveTo(x - 5, 0);
      c.lineTo(x + 5, 0);
      c.lineTo(x, 7);
      c.closePath();
      c.fill();
    }
  }

  let frame = 0;
  function tick() {
    frame = requestAnimationFrame(tick);
    const p = playing ? position() : null;
    const s = p ? map.secondsAt(p.bar, p.tick) : -1;
    if (s !== playSec) {
      playSec = s;
      if (s >= 0 && follow && scroller) {
        const x = PAD + s * zoom - scroller.scrollLeft;
        if (!grab && (x > viewW * 0.85 || x < 0)) scroller.scrollLeft = Math.max(0, PAD + s * zoom - viewW * 0.2);
      }
      drawOver();
    }
  }

  onMount(() => {
    readColors();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const ro = new ResizeObserver(() => {
      if (scroller) viewW = scroller.clientWidth;
    });
    if (scroller) ro.observe(scroller);
    const obs = new MutationObserver(() => {
      readColors();
      theme++;
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    frame = requestAnimationFrame(tick);
    return () => {
      ro.disconnect();
      obs.disconnect();
      cancelAnimationFrame(frame);
    };
  });

  // Size the canvases to the view.
  $effect(() => {
    for (const cv of [base, over]) {
      if (!cv) continue;
      cv.width = Math.round(viewW * dpr);
      cv.height = Math.round(height * dpr);
      cv.style.width = `${viewW}px`;
      cv.style.height = `${height}px`;
    }
    untrack(() => {
      draw();
      drawOver();
    });
  });

  // Redraw on edits, scroll, zoom, selection, theme.
  $effect(() => {
    void [layout, lanesTop, zoom, scrollX, selected, focusPart, theme, viewW, tl, tracks, regions, studio?.waves, studio?.takes, studio?.missing];
    untrack(draw);
  });
  $effect(() => {
    void [loop, drag, scrollX, zoom, theme, cursorSec, tracks.length, studio?.rec?.phase];
    untrack(drawOver);
  });

  // ---- pointer ----

  function laneAt(y: number): Lane | 'ruler' {
    if (y < lanesTop) return 'ruler';
    let top = lanesTop;
    for (const l of LANES) {
      if (y < top + l.h) return l.id;
      top += l.h;
    }
    return 'riff';
  }

  let down: { x: number; y: number; lane: Lane | 'ruler'; block: ItemBlock | null; shift: boolean; moved: boolean } | null = null;

  function pointerdown(e: PointerEvent) {
    if (e.button !== 0) return;
    const r = over!.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (y >= partsH) {
      grab = regionAt(x, y);
      down = { x, y, lane: 'riff', block: null, shift: e.shiftKey || e.metaKey, moved: false };
      over!.setPointerCapture(e.pointerId);
      return;
    }
    const lane = laneAt(y);
    const block = lane === 'ruler' ? null : blockAt(secOf(x));
    down = { x, y, lane, block, shift: e.shiftKey || e.metaKey, moved: false };
    over!.setPointerCapture(e.pointerId);
    if (lane === 'ruler') {
      const b = snapBar(barAt(secOf(x)));
      drag = { kind: 'loop', a: b, b };
    }
  }

  function pointermove(e: PointerEvent) {
    if (!down) {
      const r = over!.getBoundingClientRect();
      if (e.clientY - r.top >= partsH) {
        const g = regionAt(e.clientX - r.left, e.clientY - r.top);
        over!.style.cursor = !g || readOnly ? 'pointer' : g.how === 'move' ? 'grab' : g.how === 'start' || g.how === 'end' ? 'ew-resize' : 'col-resize';
        return;
      }
      const lane = laneAt(e.clientY - r.top);
      over!.style.cursor = lane === 'ruler' ? 'col-resize' : lane === 'form' && !readOnly ? 'grab' : 'pointer';
      return;
    }
    const r = over!.getBoundingClientRect();
    const x = e.clientX - r.left;
    if (Math.abs(x - down.x) > 4) down.moved = true;
    if (down.y >= partsH) {
      if (Math.abs(e.clientY - r.top - down.y) > 8) down.moved = true;
      if (grab && down.moved && !readOnly) dragRegion(e, false);
      return;
    }
    if (drag?.kind === 'loop') {
      drag = { ...drag, b: snapBar(barAt(secOf(x), true)) };
    } else if (down.lane === 'form' && down.block && down.moved && !readOnly) {
      // Where it would go: before the block under the pointer's midpoint.
      const s = secOf(x);
      let to = layout.blocks.length ? layout.blocks[layout.blocks.length - 1].index + 1 : 0;
      for (const b of layout.blocks)
        if (s < (b.t0 + b.t1) / 2) {
          to = b.index;
          break;
        }
      drag = { kind: 'move', index: down.block.index, x, to };
      over!.style.cursor = 'grabbing';
    }
  }

  function pointerup(e: PointerEvent) {
    const d = down;
    down = null;
    if (!d) return;
    if (d.y >= partsH) {
      const g = grab;
      if (g && d.moved && !readOnly) dragRegion(e, true);
      else {
        cursorSec = studio && g?.how !== 'fadein' && g?.how !== 'fadeout' ? (e.altKey ? secOf(d.x) : snapSec(studio.place, secOf(d.x), grid)) : cursorSec;
        onregion?.(g?.id ?? null, d.shift);
      }
      grab = null;
      preview = null;
      return;
    }
    if (drag?.kind === 'loop') {
      const a = Math.min(drag.a, drag.b);
      const b = Math.max(drag.a, drag.b);
      drag = null;
      if (!d.moved || b - a < 1) {
        const bar = Math.min(map.length - 1, Math.max(0, a));
        oncursor?.(bar);
        onseek(bar);
      } else onloop([a, b]);
      return;
    }
    if (drag?.kind === 'move') {
      const { index, to } = drag;
      drag = null;
      // Index in the list after taking it out.
      if (to !== index && to !== index + 1) onreorder(index, to > index ? to - 1 : to);
      return;
    }
    drag = null;
    if (d.block && d.lane !== 'ruler') onselect(d.block.index, d.lane, d.shift);
  }

  function wheel(e: WheelEvent) {
    if (!(e.ctrlKey || e.metaKey) || !scroller) return;
    e.preventDefault();
    const r = scroller.getBoundingClientRect();
    const px = e.clientX - r.left;
    const anchor = secOf(px);
    const next = Math.max(3, Math.min(160, zoom * Math.exp(-e.deltaY * 0.004)));
    zoom = next;
    requestAnimationFrame(() => {
      if (scroller) scroller.scrollLeft = Math.max(0, PAD + anchor * next - px);
    });
  }

  /** Scrolls a time into view (from the parent: a picked block). */
  export function reveal(sec: number) {
    if (!scroller) return;
    const x = PAD + sec * zoom;
    if (x < scroller.scrollLeft || x > scroller.scrollLeft + viewW - 60) scroller.scrollLeft = Math.max(0, x - 80);
  }
</script>

<div class="tl" class:wide={!!studio?.heard.length}>
  <div class="labels" style="padding-top:{RULER}px">
    {#if marks.length}<div class="lab" style="height:{MARKS_H}px">Comments</div>{/if}
    {#each LANES as l (l.id)}
      <div class="lab" class:on={focusPart === l.id} style="height:{l.h}px">{l.label}</div>
    {/each}
    {#if studio}
      {#each studio.tracks as t, i (t.id)}
        <TrackHead {studio} track={t} name={trackName(t, i)} height={TRACK_H} {readOnly} />
      {/each}
      {#each studio.heard.slice(studio.tracks.length) as t (t.id)}
        <div class="lab guest" style="height:{TRACK_H}px;--k:{trackColor(t)}"><b>{t.name || kindOf(t.kind).label}</b><span>{studio.part ? 'your part' : 'not in the song yet'}</span></div>
      {/each}
    {/if}
  </div>
  <div class="scroller" bind:this={scroller} onscroll={() => (scrollX = scroller!.scrollLeft)} onwheel={wheel}>
    <div class="spacer" style="width:{contentW}px;height:{height}px">
      <div class="view" style="width:{viewW}px;height:{height}px">
      <canvas bind:this={base} class="cv" aria-hidden="true"></canvas>
      <canvas
        bind:this={over}
        class="cv"
        aria-label="Timeline: click a section to pick it, drag it to move it; drag on the ruler to loop, click it to jump"
        onpointerdown={pointerdown}
        onpointermove={pointermove}
        onpointerup={pointerup}
        onpointercancel={() => ((down = null), (drag = null), (grab = null), (preview = null))}
      ></canvas>
      {#each marks as m (m.id)}
        {@const x = PAD + map.secondsAt(m.from) * zoom - scrollX}
        {@const w = Math.max(24, (map.secondsAt(m.to) - map.secondsAt(m.from)) * zoom - 3)}
        {#if x + w > 0 && x < viewW}
          <button class="mark" class:fresh={m.fresh} class:on={m.on} style="left:{Math.max(0, x)}px;top:{RULER + 2}px;width:{Math.min(w, 220, viewW - Math.max(0, x))}px" title={m.title} aria-label="Comment: {m.title}" onclick={() => onmark?.(m.id)}><span>{m.n > 1 ? `${m.n} · ` : ''}{m.title}</span></button>
        {/if}
      {/each}
      </div>
    </div>
  </div>
</div>

<style>
  .tl {
    display: flex;
    background: var(--surface);
    border-radius: 16px;
    overflow: hidden;
    user-select: none;
  }
  .labels {
    flex: 0 0 84px;
    display: flex;
    flex-direction: column;
    box-shadow: 1px 0 0 var(--line);
    z-index: 1;
  }
  .wide .labels {
    flex-basis: 148px;
  }
  .lab {
    display: flex;
    align-items: center;
    padding: 0 12px;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--muted);
  }
  .lab.on {
    color: var(--accent);
  }
  .scroller {
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
    position: relative;
  }
  .spacer {
    position: relative;
  }
  .view {
    position: sticky;
    left: 0;
    top: 0;
  }
  .cv {
    position: absolute;
    left: 0;
    top: 0;
    display: block;
    touch-action: pan-x;
  }
  .mark {
    position: absolute;
    height: 20px;
    border: 0;
    border-radius: 7px 7px 7px 2px;
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    padding: 0 7px;
    cursor: pointer;
    overflow: hidden;
    text-align: left;
  }
  .mark span {
    display: block;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .mark.fresh,
  .mark.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .guest {
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    gap: 1px;
    color: var(--text);
  }
  .guest span {
    font-size: 11px;
    color: var(--muted);
    font-weight: 500;
  }
</style>
