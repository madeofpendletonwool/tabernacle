// The lyric worker: the pronouncing dictionary, rhymes and the line
// analysis, off the page's thread so typing never waits on them. The data
// files are fetched the first time (the service worker keeps them).

import { answer, bytesToText, createHandler, type Envelope } from './protocol';

const handle = createHandler(async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`couldn't load ${url} (${res.status})`);
  return bytesToText(new Uint8Array(await res.arrayBuffer()));
});

self.onmessage = async (e: MessageEvent<Envelope>) => {
  (self as unknown as Worker).postMessage(await answer(handle, e.data));
};
