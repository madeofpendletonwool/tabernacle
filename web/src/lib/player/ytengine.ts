// The YouTube IFrame Player API, loaded only when someone presses play on a
// YouTube video (nothing comes from YouTube before that). The iframe is made
// here, not by the API, so it gets the privacy-enhanced host
// (youtube-nocookie.com), playsinline for iPhones, and a referrer policy
// that sends the origin: YouTube refuses to play embeds that send no
// referrer at all (error 153).

import { ytRate } from './youtube';

/* The few IFrame API types used here. */
interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  setPlaybackRate(rate: number): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  destroy(): void;
}
interface YTNamespace {
  Player: new (
    el: HTMLIFrameElement | string,
    opts: {
      events: {
        onReady?: (e: { target: YTPlayer }) => void;
        onStateChange?: (e: { data: number; target: YTPlayer }) => void;
        onError?: (e: { data: number }) => void;
        onPlaybackRateChange?: (e: { data: number }) => void;
      };
    },
  ) => YTPlayer;
}
declare global {
  interface Window {
    YT?: YTNamespace & { loaded?: number };
    onYouTubeIframeAPIReady?: () => void;
  }
}

export const IFRAME_API = 'https://www.youtube.com/iframe_api';
export const EMBED_HOST = 'https://www.youtube-nocookie.com';

let api: Promise<YTNamespace> | null = null;

/** Loads the IFrame API script once (rejects when it can't be loaded). */
export function loadYouTubeApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (api) return api;
  api = new Promise<YTNamespace>((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      if (window.YT) resolve(window.YT);
    };
    const s = document.createElement('script');
    s.src = IFRAME_API;
    s.async = true;
    s.onerror = () => {
      api = null;
      s.remove();
      reject(new Error("Couldn't load YouTube"));
    };
    document.head.append(s);
  });
  return api;
}

/** The embed URL for a video (autoplay: started by the press of play that made it). */
export function embedUrl(id: string, start: number, origin: string): string {
  const q = new URLSearchParams({
    enablejsapi: '1',
    playsinline: '1',
    autoplay: '1',
    rel: '0',
    iv_load_policy: '3',
    fs: '0',
    disablekb: '1',
    origin,
  });
  if (start > 0) q.set('start', String(Math.floor(start)));
  return `${EMBED_HOST}/embed/${encodeURIComponent(id)}?${q}`;
}

export interface YouTubeEvents {
  onReady: (duration: number) => void;
  onState: (state: number) => void;
  onError: (code: number) => void;
}

export class YouTubeEngine {
  readonly id: string;
  private player: YTPlayer | null = null;
  private iframe: HTMLIFrameElement;
  private gone = false;
  private pending: (() => void)[] = [];

  constructor(host: HTMLElement, id: string, start: number, ev: YouTubeEvents, title = 'YouTube video') {
    this.id = id;
    const f = document.createElement('iframe');
    f.src = embedUrl(id, start, location.origin);
    f.title = title;
    f.allow = 'autoplay; encrypted-media; picture-in-picture';
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.setAttribute('frameborder', '0');
    f.style.cssText = 'width:100%;height:100%;border:0;display:block';
    host.replaceChildren(f);
    this.iframe = f;
    loadYouTubeApi()
      .then((YT) => {
        if (this.gone) return;
        new YT.Player(f, {
          events: {
            onReady: (e) => {
              if (this.gone) return;
              this.player = e.target;
              for (const fn of this.pending.splice(0)) fn();
              ev.onReady(e.target.getDuration() || 0);
            },
            onStateChange: (e) => !this.gone && ev.onState(e.data),
            onError: (e) => !this.gone && ev.onError(e.data),
          },
        });
      })
      .catch(() => !this.gone && ev.onError(-1));
  }

  get ready() {
    return !!this.player;
  }

  /** Runs now, or once the player is ready. */
  private when(fn: (p: YTPlayer) => void) {
    if (this.player) fn(this.player);
    else this.pending.push(() => this.player && fn(this.player));
  }

  play() {
    this.when((p) => p.playVideo());
  }
  pause() {
    this.when((p) => p.pauseVideo());
  }
  seek(t: number) {
    this.when((p) => p.seekTo(Math.max(0, t), true));
  }
  setRate(r: number) {
    this.when((p) => p.setPlaybackRate(ytRate(r)));
  }
  time(): number {
    try {
      return this.player?.getCurrentTime() ?? 0;
    } catch {
      return 0;
    }
  }
  duration(): number {
    try {
      return this.player?.getDuration() ?? 0;
    } catch {
      return 0;
    }
  }
  state(): number {
    try {
      return this.player?.getPlayerState() ?? -1;
    } catch {
      return -1;
    }
  }

  destroy() {
    this.gone = true;
    this.pending = [];
    try {
      this.player?.destroy();
    } catch {}
    this.player = null;
    this.iframe.remove();
  }
}
