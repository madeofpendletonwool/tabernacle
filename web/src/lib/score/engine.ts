// alphaTab, loaded only when a score opens (its own chunks: the library,
// its render worker and audio worklet). Its font (Bravura) and sound font
// (Sonivox) are served from our own origin under /alphatab/ (vite.config.ts
// copies them there); the service worker keeps them after first use.
//
// alphaTab is MPL-2.0. Its "♪ alphaTab.net" attribution in the rendered
// score stays visible: nothing here hides it.

import type * as AT from '@coderline/alphatab';
import { layoutMode, scoreColors, staveProfile, type ScoreLayout } from './score';

export type AlphaTab = typeof AT;
export type ScoreApi = AT.AlphaTabApi;

export const FONT_DIR = '/alphatab/font/';
export const SOUND_FONT = '/alphatab/soundfont/sonivox.sf2';

let loading: Promise<AlphaTab> | null = null;

export function loadAlphaTab(): Promise<AlphaTab> {
  loading ??= import('@coderline/alphatab').catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}

const css = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n);

/** alphaTab's settings for our layout and theme. */
export function scoreSettings(at: AlphaTab, layout: ScoreLayout, scrollElement: HTMLElement | string, offsetY: number): AT.Settings {
  const s = new at.Settings();
  s.core.fontDirectory = FONT_DIR;
  // Only the woff2 is served (every browser we support reads it).
  s.core.smuflFontSources = new Map([[2 /* FontFileFormat.Woff2 */, FONT_DIR + 'Bravura.woff2']]) as never;
  s.core.logLevel = at.LogLevel.Warning;
  s.display.staveProfile = staveProfile(layout.stave) as AT.StaveProfile;
  s.display.layoutMode = layoutMode(layout.flow) as AT.LayoutMode;
  s.display.scale = layout.zoom;
  applyTheme(at, s);
  s.player.playerMode = at.PlayerMode.EnabledSynthesizer;
  s.player.soundFont = SOUND_FONT;
  s.player.enableCursor = true;
  s.player.enableAnimatedBeatCursor = true;
  s.player.enableElementHighlighting = true;
  s.player.enableUserInteraction = true;
  s.player.scrollElement = scrollElement;
  s.player.scrollOffsetY = offsetY;
  s.player.scrollMode = at.ScrollMode.Off; // Continuous while playing (ScoreReader)
  return s;
}

/** The theme's colours into alphaTab's settings (after a theme switch: then updateSettings and render). */
export function applyTheme(at: AlphaTab, s: AT.Settings) {
  const c = scoreColors(css);
  const r = s.display.resources as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(c)) {
    try {
      r[k] = at.model.Color.fromJson(v);
    } catch {}
  }
}
