// The /import-batch window's receiver, wired to the app: its state is
// reactive for the page, and it answers the bookmarklet as soon as this
// module loads (main.ts imports it first), before the app has booted. Until
// someone is signed in and online it answers "wait", which keeps the UG tab
// waiting while they sign in (SSO included: the page comes back here).

import { api, ApiError, isNetworkError } from './api';
import { auth } from './auth.svelte';
import { canReachServer, net } from './offline/data.svelte';
import { emptyState, Receiver, type Readiness } from './importbatch';
import { UG_ORIGINS } from './ugorigins';

export const batchState = $state(emptyState());

export const isBatchPath = (path: string) => /^\/import-batch\/?$/.test(path);

export function batchReadiness(): Readiness {
  if (!auth.loaded) return 'loading';
  if (!auth.user || net.sessionExpired) return 'signin';
  if (!canReachServer()) return 'offline';
  if (!auth.verified) return 'loading';
  return 'ready';
}

const receiver = new Receiver(
  { known: api.knownImports, batch: api.importBatch },
  batchReadiness,
  UG_ORIGINS,
  batchState,
  // Worth another go: the connection, the server, or a session that's being renewed.
  (e) => isNetworkError(e) || (e instanceof ApiError && (e.status >= 500 || e.status === 401 || e.status === 429)),
);

if (typeof window !== 'undefined' && isBatchPath(location.pathname)) {
  addEventListener('message', (e) => void receiver.handle(e as MessageEvent & { source: Window }));
}
