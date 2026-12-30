// Noodle's listening: features as the audio comes in, a piece at a time,
// and the phrases in them when asked. Off the page's thread and nowhere near
// the one that writes the recording, so it can't hold either up.

import { FeatureStream } from './features';
import { findIdeas, type Found, playedIn } from './phrases';

export type Ask =
  | { type: 'open'; session: string }
  | { type: 'audio'; session: string; n: number; x: Float32Array<ArrayBuffer> }
  | { type: 'find'; session: string }
  | { type: 'trim'; session: string; a: number; b: number }
  | { type: 'close'; session: string };

const streams = new Map<string, { s: FeatureStream; next: number }>();

function handle(m: Ask): Found | { a: number; b: number } | null | number {
  if (m.type === 'open') {
    if (!streams.has(m.session)) streams.set(m.session, { s: new FeatureStream(), next: 0 });
    return streams.get(m.session)!.next;
  }
  const at = streams.get(m.session);
  if (!at) throw new Error('not open');
  switch (m.type) {
    case 'audio':
      if (m.n === at.next) {
        at.s.push(m.x);
        at.next++;
      }
      return at.next;
    case 'find':
      return findIdeas(at.s.peek());
    case 'trim':
      return playedIn(at.s.peek(), m.a, m.b);
    case 'close':
      streams.delete(m.session);
      return null;
  }
}

self.onmessage = ({ data: m }: MessageEvent<Ask & { id: number }>) => {
  const post = (x: unknown) => (self as unknown as Worker).postMessage(x);
  try {
    post({ id: m.id, ok: handle(m) });
  } catch (e) {
    post({ id: m.id, error: (e as Error).message });
  }
};
