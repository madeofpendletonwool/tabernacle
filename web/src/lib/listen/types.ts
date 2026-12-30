// Listen: audio in, notes, tempo, chords and tab out. The shapes passed
// between the worker (which hears) and the page (which quantizes, names
// chords and fingers the notes, cheaply, as the controls move).

/** A heard note, in seconds. vel 0..1. */
export interface HeardNote {
  t: number;
  d: number;
  midi: number;
  vel: number;
}

export type ListenMode = 'auto' | 'mono' | 'poly';

/** Where the beat grid came from. */
export type TempoSource = 'click' | 'estimate' | 'draft' | 'manual';

export interface TempoEstimate {
  bpm: number;
  /** Seconds: a beat lands here (any beat; the bar's first is chosen later). */
  phase: number;
  /** 0..1, how sure. */
  confidence: number;
  source: TempoSource;
}

/** The click a recording was made to (count-in and click on): its tempo and where the first downbeat is. */
export interface GridHint {
  bpm: number;
  beatsPerBar: number;
  /** Seconds from the start of the recording to the first downbeat. */
  offset: number;
}

export interface AnalyzeRequest {
  /** Mono samples at `sampleRate` (22,050 Hz from the page). */
  audio: Float32Array;
  sampleRate: number;
  mode: ListenMode;
  /** Lowest/highest pitch to keep (Hz): an instrument's range. */
  minHz?: number;
  maxHz?: number;
  /** The draft's tempo (a prior for the estimate), and the click if recorded to one. */
  bpmHint?: number;
  grid?: GridHint;
  /** Counted beats per bar (for the grid hint) and cells per beat (compound time). */
  beatsPerBar?: number;
}

export interface Analysis {
  mode: 'mono' | 'poly';
  /** How much it looked like one note at a time, 0..1 (what Auto went by). */
  mononess: number;
  notes: HeardNote[];
  duration: number;
  tempo: TempoEstimate;
  /** Onset strength (for drawing and tapping), `fps` a second. */
  onsets: Float32Array;
  fps: number;
  /** Chroma from the audio itself, 12 per frame, `chromaFps` a second. */
  chroma: Float32Array;
  chromaFps: number;
  /** The note model's backend ('webgl', 'wasm', 'cpu'), or '' when it wasn't needed. */
  backend: string;
  /** Milliseconds per stage. */
  timings: Record<string, number>;
}
