// The friend badges: requests waiting for me and feed cards I haven't seen.
// Asked for at start, every couple of minutes while the app is open and
// online, and whenever something here changes them. No push.

import { api, type SocialCounts } from './api';
import { canReachServer } from './offline/data.svelte';

export const social = $state<SocialCounts & { loaded: boolean }>({ requests: 0, feed: 0, loaded: false });

let timer: ReturnType<typeof setInterval> | null = null;
let inflight = false;

export async function refreshCounts(): Promise<void> {
  if (inflight || !canReachServer()) return;
  inflight = true;
  try {
    const c = await api.socialCounts();
    social.requests = c.requests;
    social.feed = c.feed;
    social.loaded = true;
  } catch {
    // Offline or signed out: the last numbers stay.
  }
  inflight = false;
}

/** Start asking (once per signed-in session). */
export function watchCounts(): () => void {
  void refreshCounts();
  if (!timer) timer = setInterval(() => document.visibilityState === 'visible' && void refreshCounts(), 120_000);
  const onVis = () => document.visibilityState === 'visible' && void refreshCounts();
  document.addEventListener('visibilitychange', onVis);
  return () => {
    document.removeEventListener('visibilitychange', onVis);
    if (timer) clearInterval(timer);
    timer = null;
  };
}

/** The feed has been looked at: no unread dot until something new comes. */
export async function markFeedSeen(): Promise<void> {
  social.feed = 0;
  try {
    await api.feedSeen();
  } catch {}
}
