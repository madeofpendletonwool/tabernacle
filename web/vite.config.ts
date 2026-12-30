import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { alphaTab } from '@coderline/alphatab-vite';
import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * alphaTab's music font and sound font, served from our own origin under
 * /alphatab/ (emitted into the build; in dev, straight from node_modules).
 * Not precached: the service worker keeps them the first time a score opens.
 */
const ALPHATAB_DIST = 'node_modules/@coderline/alphatab/dist';
/**
 * Spotify's Basic Pitch note model (Apache-2.0), for Listen, likewise
 * under /listen/basic-pitch/: fetched by the Listen worker the first time
 * chords are heard.
 */
const BASIC_PITCH = 'node_modules/@spotify/basic-pitch';
const SERVED_ASSETS: Record<string, string> = {
  'alphatab/font/Bravura.woff2': join(ALPHATAB_DIST, 'font/Bravura.woff2'),
  'alphatab/font/Bravura-OFL.txt': join(ALPHATAB_DIST, 'font/Bravura-OFL.txt'),
  'alphatab/soundfont/sonivox.sf2': join(ALPHATAB_DIST, 'soundfont/sonivox.sf2'),
  'alphatab/soundfont/LICENSE': join(ALPHATAB_DIST, 'soundfont/LICENSE'),
  'listen/basic-pitch/model.json': join(BASIC_PITCH, 'model/model.json'),
  'listen/basic-pitch/group1-shard1of1.bin': join(BASIC_PITCH, 'model/group1-shard1of1.bin'),
  'listen/basic-pitch/LICENSE': join(BASIC_PITCH, 'LICENSE'),
  // The MP3 encoder's licence (LGPL-3.0), next to its unmodified code.
  'licenses/lamejs.txt': 'node_modules/@breezystack/lamejs/LICENSE',
};
function alphaTabAssets(): Plugin {
  return {
    name: 'tabernacle-served-assets',
    generateBundle() {
      for (const [out, src] of Object.entries(SERVED_ASSETS)) {
        this.emitFile({ type: 'asset', fileName: out, source: readFileSync(src) });
      }
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0].replace(/^\//, '');
        const file = SERVED_ASSETS[path];
        if (!file) return next();
        res.setHeader('Content-Length', statSync(file).size);
        createReadStream(file).pipe(res);
      });
    },
  };
}

/**
 * Built files only fetched when they're needed: alphaTab's code and assets
 * (a score opens), the lyric tools' worker and word lists (lyric tools used),
 * Listen's worker, its chunks (TensorFlow.js), WebAssembly and note model;
 * the MP3 encoder (a chunk of the recorder's worker, which itself is
 * precached: recording works offline from the start).
 */
export function isLazy(file: string, out: { type: string; moduleIds?: string[] }): boolean {
  if (file.startsWith('licenses/')) return true;
  if (file.startsWith('alphatab/') || /alphaTab/i.test(file)) return true;
  if (/^assets\/(cmudict|related)-[\w-]+\.bin$/.test(file) || /^assets\/lyric\.worker-[\w-]+\.js$/.test(file)) return true;
  if (file.startsWith('listen/') || /^assets\/listen\.worker-[\w-]+\.js$/.test(file) || /^assets\/w-[\w.-]+\.js$/.test(file) || /^assets\/tfjs-backend-wasm[\w-]*\.wasm$/.test(file)) return true;
  return out.type === 'chunk' && !!out.moduleIds?.length && out.moduleIds.every((m) => m.includes('@coderline/alphatab'));
}

/**
 * Writes dist/sw.js from pwa/sw.js after a build, with the list of files to
 * precache (every built file plus web/public) and a version derived from
 * their contents. A new build gives a new worker, which the app offers as
 * "Update available".
 */
function serviceWorker(): Plugin {
  let outDir = 'dist';
  return {
    name: 'tabernacle-sw',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    writeBundle(_, bundle) {
      const hash = createHash('sha256');
      const urls = new Set<string>(['/']);
      const lazy = new Set<string>();
      for (const [file, out] of Object.entries(bundle)) {
        if (file.endsWith('.map') || file === 'index.html') {
          if (file === 'index.html') hash.update(out.type === 'asset' ? out.source : '');
          continue;
        }
        hash.update(file);
        if (isLazy(file, out as { type: string; moduleIds?: string[] })) lazy.add('/' + file);
        else urls.add('/' + file);
      }
      for (const file of readdirSync('public')) {
        if (file.startsWith('.')) continue;
        urls.add('/' + file);
        hash.update(file).update(readFileSync(join('public', file)));
      }
      const template = readFileSync('pwa/sw.js', 'utf8');
      hash.update(template);
      const version = hash.digest('hex').slice(0, 12);
      const list = JSON.stringify([...urls].sort(), null, 2);
      const sw = template
        .replace('__VERSION__', version)
        .replace('/* __PRECACHE__ */ []', list)
        .replace('/* __LAZY__ */ []', JSON.stringify([...lazy].sort(), null, 2));
      writeFileSync(join(outDir, 'sw.js'), sw);
    },
  };
}

export default defineConfig({
  // alphaTab's plugin bundles its render worker and audio worklet; its own
  // asset copying is off (alphaTabAssets does it, outside public/).
  plugins: [svelte(), alphaTab({ assetOutputDir: false }), alphaTabAssets(), serviceWorker()],
  build: { target: 'es2022', chunkSizeWarningLimit: 800 },
  // Workers are ES modules so they can load parts on demand (Listen loads
  // TensorFlow.js only when chords need hearing); their chunks are w-*.js.
  worker: { format: 'es', rollupOptions: { output: { chunkFileNames: 'assets/w-[name]-[hash].js' } } },
  server: {
    proxy: { '/api': 'http://localhost:8080' },
  },
});
