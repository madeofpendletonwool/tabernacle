// The Listen evaluation (npm run eval:listen): synthesized clips through the
// whole engine (the note model on TensorFlow.js's WebAssembly backend, in
// Node), scored against what was played. Not part of `vitest run`: it takes
// a minute. LISTEN_EVAL_OUT=<dir> also writes each clip's WAV and what was
// heard as MIDI.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['src/**/*.eval.ts'], testTimeout: 600_000, hookTimeout: 600_000 },
});
