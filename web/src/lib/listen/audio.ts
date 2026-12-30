// Getting a clip ready to hear: decoded by the browser (whatever it
// records or plays: Opus, AAC, MP3, WAV…), mixed to mono and resampled by
// the browser to the 22,050 Hz the note model wants; and kept at full rate
// for playback.

export const LISTEN_RATE = 22050;
/** Listen hears at most this much of a clip. */
export const MAX_LISTEN_SECONDS = 60;

export interface Clip {
  /** Mono at LISTEN_RATE, from `from` seconds, at most MAX_LISTEN_SECONDS. */
  samples: Float32Array;
  /** For playing back (the whole clip). */
  buffer: AudioBuffer;
  /** Seconds into the original where `samples` starts. */
  from: number;
  duration: number;
}

function mono(b: AudioBuffer): Float32Array {
  if (b.numberOfChannels === 1) return b.getChannelData(0).slice();
  const out = new Float32Array(b.length);
  for (let c = 0; c < b.numberOfChannels; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i] += d[i] / b.numberOfChannels;
  }
  return out;
}

export async function decodeClip(data: ArrayBuffer, from = 0): Promise<Clip> {
  const Offline = (globalThis as unknown as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext;
  if (!Offline) throw new Error("This browser can't decode audio.");
  const full = await new Offline(1, 1, 44100).decodeAudioData(data.slice(0));
  const len = Math.min(full.duration - from, MAX_LISTEN_SECONDS);
  if (!(len > 0.2)) throw new Error('That recording is too short to hear anything in.');
  // Resample the part to hear with the browser's own resampler.
  const n = Math.ceil(len * LISTEN_RATE);
  const ctx = new Offline(1, n, LISTEN_RATE);
  const src = ctx.createBufferSource();
  src.buffer = full;
  src.connect(ctx.destination);
  src.start(0, from, len);
  const rendered = await ctx.startRendering();
  return { samples: mono(rendered), buffer: full, from, duration: full.duration };
}

/** Peak-normalises to -1 dBFS (quiet recordings hear as well as loud ones). */
export function normalize(x: Float32Array): Float32Array {
  let p = 0;
  for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i]));
  if (p > 1e-5) {
    const g = 0.89 / p;
    for (let i = 0; i < x.length; i++) x[i] *= g;
  }
  return x;
}
