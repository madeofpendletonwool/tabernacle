/* eslint-disable @typescript-eslint/no-explicit-any */
// The bookmarklet itself. It runs on Ultimate Guitar pages in the user's own
// browser, so it must be completely self-contained: bookmarkletHref() turns
// this function's source (minified by the production build) into a
// javascript: URL. Don't reference anything outside it.
//
// One bookmark, three modes, picked by where it's clicked:
//
//  1. A UG artist page (www.ultimate-guitar.com/artist/…): reads every page
//     of the artist's tab list, picks the best versions, asks to confirm,
//     saves the plan in window.name and opens the first chosen tab page.
//     The user clicks the bookmark once more there. (Artist pages and tab
//     pages are on different origins with no CORS between them, so no
//     single page can both list and fetch; window.name survives the
//     same-site navigation and carries the plan across. Some browsers and
//     privacy settings clear window.name anyway, so the plan also rides
//     along gzipped in the tab URL's #fragment, which UG leaves alone.)
//  2. A UG tab page with a plan: opens APP/import-batch in a popup, does
//     the postMessage handshake, then fetches each tab politely (one at a
//     time, 1.5 s + jitter apart, backing off on 429/403/5xx) and hands them
//     over in acknowledged chunks.
//  3. Anywhere else: the single-tab import (APP/import#j.<json>).
//
// CFG lists the UG origins it accepts: the real ones only, except in a
// test build (see ugorigins.ts).

export interface UGConfig {
  www: string[];
  tabs: string[];
}

export function ugBookmarklet(APP: string, CFG: UGConfig) {
  'use strict';
  const DELAY_MS = 1500; // gap between UG requests
  const JITTER_MS = 500; // plus 0..JITTER_MS
  const CHUNK = 10; // tabs per message to Tabernacle
  const PLAN_KEY = 'tabernacle-plan:';
  const HASH_KEY = 'tabernacle-plan=';
  // The plan as gzipped base64url (for the #fragment), and back.
  async function packPlan(plan: any): Promise<string> {
    const gz = new Blob([JSON.stringify(plan)]).stream().pipeThrough(new CompressionStream('gzip'));
    const bytes = new Uint8Array(await new Response(gz).arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as any);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function unpackPlan(text: string): Promise<any> {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const raw = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(raw).text());
  }
  const ACCENT = '#ec8a4c';
  // UG's type names (as in its page data; "Drum Tabs" is confirmed there).
  const TEXT_TYPES: Record<string, string> = { Chords: 'chords', Tabs: 'tab', 'Ukulele Chords': 'ukulele', 'Bass Tabs': 'bass', 'Drum Tabs': 'drums' };
  const KINDS = ['chords', 'tab', 'ukulele', 'bass', 'drums'];
  const app = APP.replace(/\/$/, '');
  const appOrigin = new URL(app).origin;

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const esc = (s: any) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  const plural = (n: number, one: string, many?: string) => n + ' ' + (n === 1 ? one : many || one + 's');

  function storeFrom(doc: Document, win?: any): any {
    try {
      if (win && win.UGAPP && win.UGAPP.store && win.UGAPP.store.page) return win.UGAPP.store.page;
    } catch (e) {}
    const el = doc.querySelector('.js-store');
    if (!el) return null;
    try {
      return JSON.parse(el.getAttribute('data-content') || '{}').store.page;
    } catch (e) {
      return null;
    }
  }
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

  // ---------- polite fetching ----------
  let lastReq = 0;
  async function politeFetch(url: string, ctl?: any): Promise<string> {
    let strikes = 0;
    for (;;) {
      const wait = lastReq + DELAY_MS + Math.random() * JITTER_MS - Date.now();
      if (wait > 0) await sleep(wait);
      if (ctl && ctl.cancelled) throw new Error('cancelled');
      lastReq = Date.now();
      const r = await fetch(url, { credentials: 'include' });
      if (r.ok) return r.text();
      if (r.status === 404) throw new Error('HTTP 404');
      if (r.status === 429 || r.status === 403 || r.status >= 500) {
        if (++strikes > 3) throw new Error('HTTP ' + r.status + ' (gave up after waiting)');
        const ra = parseInt(r.headers.get('retry-after') || '', 10);
        const backoff = (ra > 0 ? ra : 30 * Math.pow(2, strikes - 1)) * 1000; // 30 s, 60 s, 120 s
        if (ctl && ctl.onBackoff) ctl.onBackoff(r.status, backoff);
        await sleep(backoff);
        continue;
      }
      throw new Error('HTTP ' + r.status);
    }
  }

  // ---------- the panel ----------
  // A shadow root keeps UG's styles out and ours in.
  const CSS =
    ':host{all:initial}' +
    '.p{position:fixed;z-index:2147483647;top:16px;right:16px;width:372px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);overflow:auto;box-sizing:border-box;' +
    'background:#1a1d22;color:#e6e8eb;font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border-radius:18px;padding:18px 20px 18px;' +
    'box-shadow:0 24px 60px rgba(0,0,0,.45),0 4px 14px rgba(0,0,0,.3);-webkit-font-smoothing:antialiased}' +
    '*{box-sizing:border-box}' +
    '.h{display:flex;align-items:center;gap:8px;margin-bottom:12px;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:' + ACCENT + '}' +
    '.dot{width:8px;height:8px;border-radius:50%;background:' + ACCENT + '}' +
    '.x{margin-left:auto;all:unset;cursor:pointer;color:#8a919b;font-size:18px;line-height:1;padding:2px 6px;border-radius:8px}.x:hover{background:#22262c;color:#e6e8eb}' +
    'h2{margin:0 0 4px;font-size:19px;line-height:1.25;font-weight:650;letter-spacing:-.01em;color:#fff}' +
    'p{margin:8px 0}.m{color:#8a919b}.s{font-size:12.5px}.e{color:#f08a80}' +
    '.card{background:#22262c;border-radius:12px;padding:12px 14px;margin:12px 0}' +
    '.big{font-size:16px;font-weight:600;color:#fff}' +
    'label{display:flex;align-items:center;gap:10px;padding:7px 2px;cursor:pointer;font-size:13.5px}' +
    'input[type=checkbox]{appearance:none;-webkit-appearance:none;margin:0;flex:none;width:34px;height:20px;border-radius:999px;background:#3a4049;position:relative;cursor:pointer;transition:background .15s}' +
    'input[type=checkbox]::after{content:"";position:absolute;top:3px;left:3px;width:14px;height:14px;border-radius:50%;background:#e6e8eb;transition:transform .15s}' +
    'input[type=checkbox]:checked{background:' + ACCENT + '}input[type=checkbox]:checked::after{transform:translateX(14px);background:#1f1009}' +
    '.row{display:flex;gap:8px;margin-top:14px;flex-wrap:wrap}' +
    '.seg{display:flex;gap:3px;padding:3px;margin-top:12px;border-radius:11px;background:#22262c}' +
    'button.sg{all:unset;box-sizing:border-box;flex:1;text-align:center;height:30px;line-height:30px;border-radius:8px;color:#8a919b;font:600 12.5px system-ui,-apple-system,sans-serif;cursor:pointer}' +
    'button.sg:hover{color:#e6e8eb}button.sg.on{background:#353b43;color:#fff}' +
    'button.b{all:unset;box-sizing:border-box;height:36px;padding:0 16px;border-radius:10px;background:#2c3138;color:#e6e8eb;font:500 13.5px system-ui,-apple-system,sans-serif;cursor:pointer;display:inline-flex;align-items:center}' +
    'button.b:hover{background:#353b43}button.b.pr{background:' + ACCENT + ';color:#1f1009;font-weight:650}button.b.pr:hover{filter:brightness(1.07)}' +
    'button.b:disabled{opacity:.45;cursor:default}' +
    '.bar{height:8px;border-radius:999px;background:#2c3138;overflow:hidden;margin:14px 0 8px}' +
    '.bar i{display:block;height:100%;border-radius:999px;background:' + ACCENT + ';transition:width .3s}' +
    '.bar.ind i{width:35%;animation:tbn 1.2s ease-in-out infinite}@keyframes tbn{0%{transform:translateX(-100%)}100%{transform:translateX(290%)}}' +
    'ul{list-style:none;margin:8px 0 0;padding:0;max-height:160px;overflow:auto}li{padding:5px 0;font-size:13px;color:#b9bec6}' +
    'li a{color:' + ACCENT + ';text-decoration:none}';

  let panelRoot: ShadowRoot | null = null;
  function panel(html: string): ShadowRoot {
    if (!panelRoot || !document.getElementById('tbn-host')) {
      document.getElementById('tbn-host')?.remove();
      const host = document.createElement('div');
      host.id = 'tbn-host';
      document.documentElement.appendChild(host);
      panelRoot = host.attachShadow({ mode: 'open' });
    }
    panelRoot.innerHTML =
      '<style>' + CSS + '</style><div class="p" role="dialog" aria-label="Tabernacle"><div class="h"><span class="dot"></span>Tabernacle' +
      '<button class="x" aria-label="Close" title="Close">×</button></div>' + html + '</div>';
    (panelRoot.querySelector('.x') as HTMLElement).onclick = () => (onClose ? onClose() : closePanel());
    return panelRoot;
  }
  let onClose: (() => void) | null = null;
  function closePanel() {
    document.getElementById('tbn-host')?.remove();
    panelRoot = null;
  }
  const $ = (sel: string) => panelRoot!.querySelector(sel) as HTMLElement;
  const click = (sel: string) => new Promise<void>((r) => ($(sel).onclick = () => r()));

  // ---------- version rules ----------
  // Bayesian average: a 5.0 from one vote doesn't beat a 4.8 from sixty.
  const score = (t: any) => {
    const v = +t.votes || 0;
    return (v * (+t.rating || 0) + 5 * 4.0) / (v + 5);
  };
  function better(a: any, b: any) {
    const d = score(a) - score(b);
    if (Math.abs(d) > 1e-9) return d > 0;
    if ((a.votes || 0) !== (b.votes || 0)) return (a.votes || 0) > (b.votes || 0);
    return (a.version || 0) < (b.version || 0);
  }
  function pickVersions(tabs: any[], opts: any) {
    const songs: Record<string, any> = {};
    const order: string[] = [];
    const skipped = { locked: 0, other: 0 };
    tabs.forEach((t) => {
      if (!t.type || t.marketing_type) return; // ad slots
      if (t.type === 'Pro' || t.type === 'Power' || t.type === 'Official' || (t.tab_access_type && t.tab_access_type !== 'public')) {
        skipped.locked++;
        return;
      }
      const kind = TEXT_TYPES[t.type];
      if (!kind) {
        skipped.other++;
        return;
      }
      const key = t.song_id ? 's' + t.song_id : 'n' + (t.artist_name + '|' + t.song_name).toLowerCase();
      if (!songs[key]) {
        songs[key] = {};
        order.push(key);
      }
      if (!songs[key][kind] || better(t, songs[key][kind])) songs[key][kind] = t;
    });
    const chosen: any[] = [];
    const counts: Record<string, number> = { chords: 0, tab: 0, ukulele: 0, bass: 0, drums: 0 };
    let n = 0;
    order.forEach((k) => {
      const s = songs[k];
      let any = false;
      KINDS.forEach((kind) => {
        if (opts[kind] && s[kind]) {
          chosen.push(s[kind]);
          counts[kind]++;
          any = true;
        }
      });
      if (!any && opts.fallback) {
        // None of the wanted kinds: take the song's best text version anyway.
        const alt = KINDS.map((x) => s[x])
          .filter(Boolean)
          .sort((a, b) => (better(a, b) ? -1 : 1))[0];
        if (alt) {
          chosen.push(alt);
          counts[TEXT_TYPES[alt.type]]++;
          any = true;
        }
      }
      if (any) n++;
    });
    return { chosen, counts, songs: n, totalSongs: order.length, skipped };
  }

  // ---------- mode 1: artist page ----------
  async function artistMode() {
    const page = storeFrom(document, window);
    if (!page || !page.data || !page.data.artist) {
      panel('<h2>No artist here</h2><p class="m">This page has no artist data Tabernacle can read.</p>');
      return;
    }
    const d = page.data;
    const a = d.artist;
    panel('<h2>' + esc(a.name) + '</h2><p class="m" id="st">Reading the tab list…</p><div class="bar ind"><i></i></div>');
    let all: any[] = (d.other_tabs || []).slice();
    let feat: any[] = (d.feat_tabs || []).slice();
    const per = d.tabs_per_page || 100;
    let maxPage = Math.max(1, Math.ceil((a.tabscount || d.tabs_count || 0) / per));
    const grow = (pg: any) => ((pg && pg.pages) || []).forEach((p: any) => p.page > maxPage && (maxPage = p.page));
    grow(d.pagination);
    const base = location.pathname; // always "all types, by name", from page 1
    const errors: string[] = [];
    let first = 2;
    if ((d.current_page || 1) !== 1 || location.search) {
      all = [];
      feat = [];
      first = 1;
    }
    for (let n = first; n <= maxPage; n++) {
      $('#st').textContent = 'Reading page ' + n + ' of ' + maxPage + '…';
      try {
        const pd = storeFrom(parse(await politeFetch(base + (n > 1 ? '?page=' + n : '')))).data;
        all = all.concat(pd.other_tabs || []);
        if (n === 1) feat = pd.feat_tabs || [];
        if (!(pd.other_tabs || []).some((t: any) => t.type && !t.marketing_type)) break; // past the end
        grow(pd.pagination);
      } catch (e: any) {
        errors.push('page ' + n + ': ' + e.message);
      }
    }
    // Ad slots first (they reuse the real Pro tab's id), then de-dupe by id.
    const seen: Record<string, 1> = {};
    all = all.filter((t) => t.type && !t.marketing_type && !seen[t.id] && (seen[t.id] = 1));
    let cover = null;
    for (const t of all) {
      const c = t.artist_cover && t.artist_cover.web_artist_cover;
      if (c && c.small) {
        cover = c.small;
        break;
      }
    }
    let links = [];
    try {
      links = JSON.parse(a.urls || '[]');
    } catch (e) {}
    const artist = {
      ug_artist_id: a.id,
      name: a.name,
      url: location.origin + base,
      image: cover,
      tab_count: a.tabscount,
      text_tab_count: a.text_tabs_count,
      songs_count: d.songs_count,
      links,
      discogs_id: a.discogs_id || null,
      country: a.country_code || null,
      followers: a.subscribe_count || null,
      updated: a.upd_tabs || null,
    };

    const opts: any = { chords: true, tab: true, ukulele: false, bass: false, drums: false, fallback: true, feat: false };
    // Presets: the default (chords + tab), or every instrument on one song page.
    const PRESETS: Record<string, any> = {
      default: { chords: true, tab: true, ukulele: false, bass: false, drums: false },
      all: { chords: true, tab: true, ukulele: true, bass: true, drums: true },
    };
    const presetOf = () => Object.keys(PRESETS).find((k) => KINDS.every((x) => !!opts[x] === PRESETS[k][x])) || '';
    const render = () => {
      const res = pickVersions(opts.feat ? all.concat(feat) : all, opts);
      const c = res.counts;
      const parts = [];
      if (c.chords) parts.push(plural(c.chords, 'chords', 'chords'));
      if (c.tab) parts.push(plural(c.tab, 'tab'));
      if (c.ukulele) parts.push(c.ukulele + ' ukulele');
      if (c.bass) parts.push(c.bass + ' bass');
      if (c.drums) parts.push(c.drums + ' drums');
      const mins = Math.max(1, Math.ceil((res.chosen.length * (DELAY_MS + JITTER_MS / 2 + 300)) / 60000));
      const box = (k: string, label: string) =>
        '<label><input type="checkbox" data-k="' + k + '"' + (opts[k] ? ' checked' : '') + '>' + label + '</label>';
      panel(
        '<h2>Import ' + esc(a.name) + '</h2>' +
          '<p class="m">' + plural(all.length, 'tab') + ' on Ultimate Guitar, ' + plural(res.totalSongs, 'song') + '.</p>' +
          '<div class="seg" role="group" aria-label="Presets">' +
          '<button class="sg' + (presetOf() === 'default' ? ' on' : '') + '" data-p="default">Chords + tab</button>' +
          '<button class="sg' + (presetOf() === 'all' ? ' on' : '') + '" data-p="all">All instruments</button></div>' +
          '<div style="margin-top:6px">' +
          box('chords', 'Best chords version') + box('tab', 'Best tab version') + box('bass', 'Best bass version') +
          box('ukulele', 'Best ukulele version') + box('drums', 'Best drums version') + box('fallback', 'Otherwise, the best version there is') +
          (feat.length ? box('feat', 'Songs by others featuring ' + esc(a.name) + ' (' + feat.length + ')') : '') +
          '</div><div class="card"><div class="big">' + plural(res.songs, 'song') + ', ' + plural(res.chosen.length, 'tab') + '</div>' +
          '<div class="m s">' + (parts.join(' · ') || 'nothing selected') +
          (res.skipped.locked ? ' · skips ' + res.skipped.locked + ' Pro/Official' : '') + '</div>' +
          '<div class="m s">About ' + plural(mins, 'minute') + ', one page every couple of seconds.</div></div>' +
          (errors.length ? '<p class="e s">' + esc(errors.join('; ')) + '</p>' : '') +
          '<div class="row"><button class="b pr" id="go"' + (res.chosen.length ? '' : ' disabled') + '>Continue</button>' +
          '<button class="b" id="no">Cancel</button></div>' +
          '<p class="m s" style="margin-top:14px">Next, the first tab opens here. <b style="color:#e6e8eb">Click the bookmark again on that page</b> to start. ' +
          'UG keeps artist pages and tabs on separate sites, so it takes two clicks.</p>',
      );
      panelRoot!.querySelectorAll('button[data-p]').forEach((b: any) => {
        b.onclick = () => {
          Object.assign(opts, PRESETS[b.dataset.p]);
          render();
        };
      });
      panelRoot!.querySelectorAll('input[data-k]').forEach((i: any) => {
        i.onchange = () => {
          opts[i.dataset.k] = i.checked;
          render();
        };
      });
      $('#no').onclick = closePanel;
      $('#go').onclick = () => {
        if (!res.chosen.length) return;
        const plan = {
          v: 1,
          batch_id: a.id + '-' + Date.now(),
          artist,
          app,
          created: Date.now(),
          items: res.chosen.map((t: any) => ({
            id: t.id,
            song_id: t.song_id,
            version: t.version,
            type: t.type,
            path: new URL(t.tab_url).pathname,
            url: t.tab_url,
            song: t.song_name,
            artist: t.artist_name,
            artist_url: t.artist_url,
          })),
        };
        window.name = PLAN_KEY + JSON.stringify(plan);
        const first = plan.items[0].url.split('#')[0];
        packPlan(plan)
          .then((packed) => (location.href = first + '#' + HASH_KEY + packed))
          .catch(() => (location.href = first));
      };
    };
    render();
  }

  // ---------- tempo ----------
  // UG keeps strumming patterns at page.data.tab_view.strummings (confirmed
  // on a live page): an array with one entry per song part,
  // {part, denuminator, bpm, is_triplet, measures: [{measure: <code>}]}.
  // It's sent raw (the server parses it, see strum.go), cut to whole parts
  // that fit in `max` characters of JSON.
  const STRUM_MAX = 50000;
  const FRAG_MAX = 60000; // single import: how long the /import#j. URL may grow for strummings
  function fitStrum(s: any, max: number): any {
    if (!s || typeof s !== 'object') return null;
    if (JSON.stringify(s).length <= max) return s;
    if (!Array.isArray(s)) return null;
    const out: any[] = [];
    let len = 2;
    for (const part of s) {
      const n = JSON.stringify(part).length + 1;
      if (len + n > max) break;
      out.push(part);
      len += n;
    }
    return out.length ? out : null;
  }
  const bpmOf = (v: any) => {
    const n = typeof v === 'string' ? parseFloat(v) : v;
    return typeof n === 'number' && n >= 30 && n <= 300 ? n : null;
  };
  // An explicit tempo field, wherever UG might keep one (none seen on real
  // pages so far; the strummings' bpm is the usual source).
  function tempoFrom(t: any, tv: any, meta: any): number | null {
    const c = [meta.bpm, meta.tempo, tv.bpm, tv.tempo, t.bpm, t.tempo, tv.song && tv.song.bpm, tv.tab && tv.tab.bpm];
    for (const v of c) if (bpmOf(v) !== null) return bpmOf(v);
    return null;
  }
  // The first part's BPM, kept as a hint when the strummings have to go.
  function firstStrumBpm(s: any): number | null {
    if (!Array.isArray(s)) return null;
    for (const p of s) if (p && bpmOf(p.bpm) !== null) return bpmOf(p.bpm);
    return null;
  }

  // ---------- a tab page's data, in the single-import format ----------
  function payloadFrom(page: any, url: string, html: Document | null) {
    const t = page.data.tab || {};
    const tv = page.data.tab_view || {};
    const meta = tv.meta || {};
    let content = tv.wiki_tab && tv.wiki_tab.content;
    let format = 'ug';
    if (!content) {
      // No UG markup: take the <pre> text, as a plain-text tab.
      const pre = (html || document).querySelector('pre') as HTMLElement | null;
      const text = pre ? (html ? pre.textContent : pre.innerText) : '';
      if (text && text.trim()) {
        content = text;
        format = 'text';
      }
    }
    const tuning = meta.tuning || {};
    const num = (v: any) => (typeof v === 'number' ? v : null);
    return {
      format,
      content,
      source_url: url.split('#')[0],
      ug_id: t.id || null,
      title: t.song_name || document.title.replace(/\s*\(.*$/, ''),
      artist: t.artist_name || '',
      type: t.type || (format === 'text' ? 'Tab' : ''),
      key: meta.tonality || t.tonality_name || '',
      capo: parseInt(meta.capo || t.capo || 0, 10) || 0,
      tuning: tuning.value || '',
      tuning_name: tuning.name || '',
      difficulty: meta.difficulty || t.difficulty || '',
      rating: num(t.rating),
      votes: num(t.votes),
      ug_song_id: t.song_id || null,
      version: t.version || null,
      artist_url: t.artist_url || null,
      bpm: tempoFrom(t, tv, meta),
      strummings: fitStrum(tv.strummings, STRUM_MAX),
    };
  }

  // ---------- the channel to Tabernacle's /import-batch window ----------
  function openChannel() {
    // A popup window, not a tab, so this UG tab stays visible: Chrome slows
    // timers in hidden tabs, which would stretch the polite delays a lot.
    const win = window.open(app + '/import-batch', 'tabernacle-batch', 'popup,width=560,height=700');
    if (!win) throw new Error('The Tabernacle window was blocked. Allow pop-ups for this site and try again.');
    const waiters: any[] = [];
    const onMsg = (e: MessageEvent) => {
      if (e.source !== win || e.origin !== appOrigin || !e.data || typeof e.data !== 'object') return;
      waiters.slice().forEach((w) => {
        if (w.test(e.data)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(e.data);
        }
      });
    };
    addEventListener('message', onMsg);
    const waitFor = (test: (m: any) => boolean, ms: number) =>
      new Promise<any>((resolve, reject) => {
        const w = { test, resolve };
        waiters.push(w);
        setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) {
            waiters.splice(i, 1);
            reject(new Error('timeout'));
          }
        }, ms);
      });
    const send = (m: any) => {
      if (win.closed) throw Object.assign(new Error('The Tabernacle window was closed.'), { lost: true });
      win.postMessage(m, appOrigin);
    };
    return {
      win,
      close: () => removeEventListener('message', onMsg),
      // Ping until Tabernacle is ready. "wait" means it's there but not yet
      // (signing in, offline): then keep going for much longer.
      async handshake(ugIds: number[], onWait: (reason: string) => void, ctl: any) {
        const start = Date.now();
        let waiting = false;
        for (;;) {
          if (ctl.cancelled) throw new Error('cancelled');
          send({ type: 'ug:hello', v: 2, ug_ids: ugIds });
          try {
            const m = await waitFor((m) => m.type === 'tabernacle:ready' || m.type === 'tabernacle:wait', 500);
            if (m.type === 'tabernacle:ready') return m;
            if (!waiting || m.reason !== waiting) onWait(m.reason || '');
            waiting = m.reason || 'wait';
            await sleep(500);
          } catch (e: any) {
            if (e.lost) throw e;
          }
          const limit = waiting ? 20 * 60_000 : 20_000;
          if (Date.now() - start > limit) throw new Error("Tabernacle didn't answer. Is this server's address right?");
        }
      },
      // Resend up to 3 times until acknowledged. A "nack" with retry means
      // Tabernacle couldn't store it yet; without, it never will.
      async sendAcked(m: any) {
        let last = 'no answer';
        for (let i = 0; i < 3; i++) {
          send(m);
          try {
            const r = await waitFor(
              (x) => (x.type === 'tabernacle:ack' || x.type === 'tabernacle:nack') && x.batch_id === m.batch_id && x.seq === m.seq,
              20000,
            );
            if (r.type === 'tabernacle:ack') return r;
            last = r.error || 'not stored';
            if (!r.retry) throw Object.assign(new Error(last), { nack: true });
            await sleep(3000);
          } catch (e: any) {
            if (e.lost || e.nack) throw e;
          }
        }
        throw Object.assign(new Error('Tabernacle stopped answering (' + last + ').'), { lost: true });
      },
    };
  }

  // ---------- mode 2: batch import from a tab page ----------
  async function batchMode(plan: any) {
    window.name = ''; // consumed; put back if we don't get going
    const restore = () => (window.name = PLAN_KEY + JSON.stringify(plan));
    const ctl: any = { cancelled: false };
    const name = esc(plan.artist.name);
    panel(
      '<h2>' + name + '</h2><p>Ready to import ' + plural(plan.items.length, 'tab') + ' into Tabernacle at <span class="m">' + esc(app) + '</span>.</p>' +
        '<p class="m s">A Tabernacle window opens alongside. Keep this tab open while it works.</p>' +
        '<div class="row"><button class="b pr" id="go">Start import</button><button class="b" id="no">Discard plan</button></div>',
    );
    onClose = () => {
      restore();
      closePanel();
    };
    $('#no').onclick = () => {
      onClose = null;
      closePanel();
    };
    // A real click, so the popup isn't blocked.
    await click('#go');
    onClose = () => (ctl.cancelled = true);
    const status = (h: string, extra = '') => {
      panel('<h2>' + name + '</h2>' + h + extra + '<div class="row"><button class="b" id="no">Cancel</button></div>');
      $('#no').onclick = () => (ctl.cancelled = true);
    };
    status('<p class="m">Connecting to Tabernacle…</p><div class="bar ind"><i></i></div>');
    let ch: any;
    let ready: any;
    try {
      ch = openChannel();
      ready = await ch.handshake(
        plan.items.map((i: any) => i.id),
        (reason: string) =>
          status(
            '<p>' +
              (reason === 'offline'
                ? "Tabernacle is offline. It'll carry on when it's back."
                : reason === 'signin'
                  ? '<b>Sign in</b> in the Tabernacle window. This tab will carry on by itself.'
                  : 'Waiting for Tabernacle…') +
              '</p>',
            '<div class="bar ind"><i></i></div>',
          ),
        ctl,
      );
    } catch (e: any) {
      ch && ch.close();
      restore();
      onClose = null;
      panel(
        '<h2>' + name + '</h2><p class="' + (e.message === 'cancelled' ? 'm' : 'e') + '">' +
          esc(e.message === 'cancelled' ? 'Cancelled.' : e.message) + '</p><p class="m s">The plan is kept: click the bookmark again to retry.</p>',
      );
      return;
    }

    // Already have some? Offer to skip them.
    let items = plan.items;
    const known: Record<string, 1> = {};
    (ready.known || []).forEach((id: number) => (known[id] = 1));
    const fresh = items.filter((i: any) => !known[i.id]);
    if (fresh.length < items.length) {
      panel(
        '<h2>' + name + '</h2><p>You already have ' + (items.length - fresh.length) + ' of these ' + items.length + ' tabs.</p>' +
          '<div class="row">' + (fresh.length ? '<button class="b pr" id="new">Only the ' + fresh.length + ' new</button>' : '') +
          '<button class="b' + (fresh.length ? '' : ' pr') + '" id="all">Update all ' + items.length + '</button>' +
          '<button class="b" id="no">Cancel</button></div>',
      );
      const pick = await new Promise<string>((r) => {
        if (fresh.length) $('#new').onclick = () => r('new');
        $('#all').onclick = () => r('all');
        $('#no').onclick = () => r('no');
        onClose = () => r('no');
      });
      if (pick === 'no') {
        ch.close();
        restore();
        onClose = null;
        closePanel();
        return;
      }
      if (pick === 'new') items = fresh;
    }
    onClose = () => (ctl.cancelled = true);

    const total = items.length;
    const t0 = Date.now();
    let done = 0;
    let stored = 0;
    let seq = 0;
    let buf: any[] = [];
    let bufFrom = 0; // index of the first tab in buf
    let lost: string | null = null;
    const failed: any[] = [];
    const draw = (msg?: string) => {
      const pct = Math.round((done / total) * 100);
      const el = (Date.now() - t0) / 1000;
      const eta = done ? Math.ceil(((el / done) * (total - done)) / 60) : Math.ceil((total * 2) / 60);
      const going = done < total && !ctl.cancelled && !lost;
      panel(
        '<h2>' + name + '</h2><div class="bar"><i style="width:' + pct + '%"></i></div>' +
          '<div><b style="color:#fff">' + done + '</b> <span class="m">of ' + total + '</span>' +
          (failed.length ? ' <span class="e">· ' + failed.length + ' failed</span>' : '') +
          (going ? '<span class="m"> · about ' + plural(Math.max(1, eta), 'min') + ' left</span>' : '') + '</div>' +
          (msg ? '<p class="' + (/^(Done|Cancelled)/.test(msg) ? '' : 'm ') + 's">' + esc(msg) + '</p>' : '') +
          (going ? '<p class="m s">Keep this tab open. You can switch windows.</p>' : '') +
          (!going && failed.length
            ? '<ul>' + failed.map((f) => '<li>' + (f.url ? '<a href="' + esc(f.url) + '">' + esc(f.song || f.ug_id) + '</a>' : esc(f.song || '')) + ' <span class="m">· ' + esc(f.error) + '</span></li>').join('') + '</ul>'
            : '') +
          '<div class="row"><button class="b' + (going ? '' : ' pr') + '" id="no">' + (going ? 'Cancel' : 'Close') + '</button></div>',
      );
      $('#no').onclick = () => {
        if (going) {
          ctl.cancelled = true;
          draw('Cancelling…');
        } else closePanel();
      };
    };
    ctl.onBackoff = (st: number, ms: number) => draw('UG answered ' + st + '. Waiting ' + Math.round(ms / 1000) + ' s before trying again…');
    const flush = async () => {
      if (!buf.length || lost) return;
      const chunk = buf;
      buf = [];
      try {
        await ch.sendAcked({ type: 'ug:batch-chunk', batch_id: plan.batch_id, seq: ++seq, items: chunk });
        stored += chunk.length;
      } catch (e: any) {
        if (e.lost) {
          lost = e.message;
          return;
        }
        chunk.forEach((p) => failed.push({ ug_id: p.ug_id, url: p.source_url, song: p.title, error: 'Not stored: ' + e.message }));
      }
      bufFrom = done;
    };

    try {
      await ch.sendAcked({
        type: 'ug:batch-start',
        batch_id: plan.batch_id,
        seq: 0,
        artist: plan.artist,
        total,
        plan: items.map((i: any) => ({ ug_id: i.id, url: i.url, song: i.song, type: i.type })),
      });
    } catch (e: any) {
      ch.close();
      restore();
      onClose = null;
      panel('<h2>' + name + '</h2><p class="e">' + esc(e.message) + '</p><p class="m s">The plan is kept: click the bookmark again to retry.</p>');
      return;
    }
    draw();
    for (let i = 0; i < total && !ctl.cancelled && !lost; i++) {
      const it = items[i];
      try {
        const html = await politeFetch(it.path, ctl);
        const doc = parse(html);
        const page = storeFrom(doc);
        if (!page || !page.data || !page.data.tab) throw new Error('no tab data (blocked, or UG changed its pages)');
        const p = payloadFrom(page, it.url, doc);
        if (!p.content) throw new Error('no text in this tab');
        if (!p.artist_url) p.artist_url = it.artist_url;
        buf.push(p);
        if (buf.length >= CHUNK) {
          done = i + 1;
          await flush();
        }
      } catch (e: any) {
        if (e.message === 'cancelled') break;
        failed.push({ ug_id: it.id, url: it.url, song: it.song, error: e.message });
        if (/gave up/.test(e.message)) {
          ctl.cancelled = true;
          draw('Stopped: UG keeps refusing. Try again later.');
        }
      }
      done = i + 1;
      draw(it.song);
    }
    await flush();
    const remaining = lost ? items.slice(bufFrom) : ctl.cancelled ? items.slice(done) : [];
    if (!lost) {
      try {
        await ch.sendAcked({
          type: 'ug:batch-end',
          batch_id: plan.batch_id,
          seq: ++seq,
          ok: stored,
          failed,
          cancelled: ctl.cancelled,
          remaining,
        });
      } catch (e: any) {
        lost = e.message;
      }
    }
    ch.close();
    onClose = null;
    const secs = Math.round((Date.now() - t0) / 1000);
    draw(
      lost
        ? 'Stopped: ' + lost + ' ' + stored + ' stored. Run the import again to fetch the rest.'
        : (ctl.cancelled ? 'Cancelled. ' : 'Done. ') + plural(stored, 'tab') + ' imported in ' + (secs < 90 ? secs + ' s' : Math.round(secs / 60) + ' min') + '.',
    );
    (window as any).__tbnResult = { stored, failed, remaining: remaining.length, lost, seconds: secs };
  }

  // ---------- mode 3: one tab ----------
  function singleMode() {
    const page = storeFrom(document, window);
    const p: any =
      page && page.data && page.data.tab
        ? payloadFrom(page, location.href, null)
        : payloadFrom({ data: {} }, location.href, null);
    if (!p.content) {
      panel('<h2>Nothing to import</h2><p class="m">No text tab on this page. Guitar Pro and “Official” tabs aren\'t text, so they can\'t be imported.</p>');
      return;
    }
    const base = app + '/import#j.';
    let href = base + encodeURIComponent(JSON.stringify(p));
    if (href.length > FRAG_MAX && p.strummings) {
      // Keep the URL a sane size: trim the strummings (encoding can triple
      // their length), or drop them and keep just the first part's BPM.
      if (!p.bpm) p.bpm = firstStrumBpm(p.strummings);
      const strum = p.strummings;
      p.strummings = null;
      const room = FRAG_MAX - (base + encodeURIComponent(JSON.stringify(p))).length;
      p.strummings = room > 300 ? fitStrum(strum, Math.floor(room / 3)) : null;
      href = base + encodeURIComponent(JSON.stringify(p));
    }
    const w = window.open(href, '_blank');
    if (!w) panel('<h2>Blocked</h2><p class="m">The Tabernacle window was blocked. Allow pop-ups for this site and try again.</p>');
  }

  // ---------- which mode ----------
  let plan: any = null;
  if (window.name.indexOf(PLAN_KEY) === 0) {
    try {
      plan = JSON.parse(window.name.slice(PLAN_KEY.length));
    } catch (e) {}
  }
  const hasItems = (p: any) => !!(p && p.items && p.items.length);
  const hashAt = location.hash ? location.hash.indexOf(HASH_KEY) : -1;
  const onWww = CFG.www.indexOf(location.origin) >= 0;
  const onTabs = CFG.tabs.indexOf(location.origin) >= 0;
  if (onWww && /^\/artist\//.test(location.pathname)) artistMode();
  else if (onTabs && hasItems(plan)) batchMode(plan);
  else if (onTabs && hashAt >= 0)
    // window.name was cleared on the way here: take the plan from the #fragment.
    unpackPlan(location.hash.slice(hashAt + HASH_KEY.length))
      .then((p) => {
        history.replaceState(history.state, '', location.pathname + location.search);
        if (hasItems(p)) batchMode(p);
        else singleMode();
      })
      .catch(() => singleMode());
  else singleMode();
}
