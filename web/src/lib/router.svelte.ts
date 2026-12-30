// Minimal history-API router.

class Router {
  path = $state(location.pathname);
  search = $state(location.search);
  /**
   * Asked before leaving the current page (e.g. unsaved edits); return false
   * to stay. Set by the page that needs it, cleared when it goes away.
   */
  guard: (() => boolean) | null = null;

  constructor() {
    addEventListener('popstate', () => {
      if (this.guard && !this.guard()) {
        // Back/forward already changed the URL: put it back.
        history.pushState(depthState(1), '', this.path + this.search);
        return;
      }
      this.sync();
    });
  }

  sync() {
    this.path = location.pathname;
    this.search = location.search;
  }

  go(href: string, replace = false) {
    if (this.guard && !this.guard()) return;
    if (replace) history.replaceState(history.state, '', href);
    else history.pushState(depthState(1), '', href);
    this.sync();
    if (!replace) scrollTo(0, 0);
  }

  get query(): URLSearchParams {
    return new URLSearchParams(this.search);
  }
}

export const router = new Router();

/** In-app history depth (see canGoBack in chrome.svelte.ts): one more than the current entry's. */
function depthState(add: number) {
  const d = (history.state as { d?: number } | null)?.d;
  return { d: (typeof d === 'number' ? d : 0) + add };
}

/** Send same-origin link clicks through the router instead of reloading. */
export function interceptLinks(e: MouseEvent) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as Element).closest('a');
  if (!a || a.target || a.hasAttribute('download') || a.getAttribute('rel') === 'external') return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || url.protocol === 'javascript:') return;
  e.preventDefault();
  router.go(url.pathname + url.search);
}
