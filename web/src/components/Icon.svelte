<script lang="ts" module>
  // Simple stroke icons on a 24px grid.
  const PATHS: Record<string, string> = {
    minus: 'M5 12h14',
    disc: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
    heart: 'M19.5 12.6 12 20l-7.5-7.4A4.9 4.9 0 0 1 12 6.3a4.9 4.9 0 0 1 7.5 6.3z',
    'user-plus': 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm10-3v6m3-3h-6',
    'user-check': 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm7 0 2 2 4-4',
    sparkle: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
    lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
    'eye-off': 'M3 3l18 18M10.6 5.1A9.8 9.8 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6A16.8 16.8 0 0 0 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
    metronome: 'M9.5 3h5l4 18h-13zM6.4 16h11.2M12 16l5.5-10',
    fork: 'M8 2v7a4 4 0 0 0 8 0V2M12 13v9',
    mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3',
    'chevron-down': 'm6 9 6 6 6-6',
    check: 'M20 6 9 17l-5-5',
    stop: 'M7 7h10v10H7z',
    plus: 'M12 5v14M5 12h14',
    pause: 'M9 5v14M15 5v14',
    'chevron-left': 'm15 18-6-6 6-6',
    'chevron-right': 'm9 18 6-6-6-6',
    grid: 'M6 3h12v18H6zM10 3v18M14 3v18M6 9h12M6 15h12',
    wrap: 'M3 6h18M3 12h15a3 3 0 1 1 0 6h-4M3 18h7m9-4-2 2 2 2',
    mirror: 'M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3m8-18h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3M12 2v2m0 4v2m0 4v2m0 4v2',
    type: 'M4 7V4h16v3M9 20h6M12 4v16',
    star: 'M12 2.5l2.94 5.96 6.56.95-4.75 4.63 1.12 6.54L12 17.5l-5.87 3.08 1.12-6.54L2.5 9.41l6.56-.95z',
    pencil: 'M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z',
    'list-plus': 'M11 12H3m13-6H3m13 12H3m15-9v6m3-3h-6',
    sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41',
    moon: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z',
    external: 'M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
    search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm10 17-4.35-4.35',
    share: 'M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm12 7a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm-9.41-8.49 6.83 3.98m-.01-10.98-6.82 3.98',
    link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
    printer: 'M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z',
    maximize: 'M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3',
    x: 'M18 6 6 18M6 6l12 12',
    download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
    bulb: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z',
    cloud: 'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9z',
    'cloud-off': 'm2 2 20 20M5.78 5.78A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.31-.19M21.53 16.5A4.5 4.5 0 0 0 17.5 10h-1.79A7 7 0 0 0 10 5.07',
    refresh: 'M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5',
    radio: 'M4.9 19.1a10 10 0 0 1 0-14.2M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M19.1 4.9a10 10 0 0 1 0 14.2M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2z',
    crown: 'M3 8l4 4 5-7 5 7 4-4-2 11H5z',
    volume: 'M11 5 6 9H2v6h4l5 4zM15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14',
    'volume-off': 'M11 5 6 9H2v6h4l5 4zM22 9l-6 6M16 9l6 6',
    view: 'M4 6h16M4 10.5h10M4 15h16M4 19.5h7',
    repeat: 'm17 2 4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3',
    music: 'M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zm12-2a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
    'chevron-up': 'm18 15-6-6-6 6',
    redo: 'M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13',
    notebook: 'M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6zM4 7h4M4 12h4M4 17h4M11 8h5M11 12h5',
    trash: 'M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15M10 11v6M14 11v6',
    record: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z',
    undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
    flag: 'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7',
    'rotate-back': 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
    'rotate-fwd': 'M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5',
    // Instruments (song parts): a guitar, a bass clef, a round-bodied ukulele, a drum.
    guitar:
      'M11.5 12.5 19.5 4.5M17.5 2.5l4 4M9.6 10.4c-1.5-1.5-4-1.1-4.9.8-.3.6-.8 1.1-1.4 1.4-1.9.9-2.3 3.4-.8 4.9l.5.5c1.5 1.5 4 1.1 4.9-.8.3-.6.8-1.1 1.4-1.4 1.9-.9 2.3-3.4.8-4.9zM6.5 14.5l3 3',
    bass: 'M4 8.5a5 5 0 0 1 10 0c0 5.5-4.5 9.5-10 11.5M18.5 7h.01M18.5 12h.01',
    ukulele: 'M12 12l6.5-6.5M16.5 3.5l4 4M8.5 10a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM8.5 14.5h.01',
    drums: 'M3 9.5c0-1.7 4-3 9-3s9 1.3 9 3v6c0 1.7-4 3-9 3s-9-1.3-9-3zM3 9.5c0 1.7 4 3 9 3s9-1.3 9-3M7 2.5l4 5M17 2.5l-4 5',
    // Phone chrome: More, back, the tab bar's sections, display options.
    more: 'M5 11.2a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zM12 11.2a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zM19 11.2a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6z',
    'arrow-left': 'M19 12H5m7 7-7-7 7-7',
    home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
    library: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5',
    list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
    columns: 'M4 4h16v16H4zM12 4v16',
    fit: 'M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4',
    keys: 'M3 5h18v14H3zM8 5v9M13 5v9M18 5v9M6 14h4M11 14h4M16 14h4',
    grip: 'M9 5h.01M9 12h.01M9 19h.01M15 5h.01M15 12h.01M15 19h.01',
    wand: 'M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8 19 13M17.8 6.2 19 5M12.2 6.2 11 5M3 21l9-9',
    ear: 'M6 8.5a6 6 0 1 1 12 0c0 3.5-2.5 4.6-3.6 6.3-.9 1.4-.9 3.2-2.4 4.4A3.2 3.2 0 0 1 7 18M9.5 8.5a2.5 2.5 0 0 1 5 0c0 1.4-1.2 1.9-1.6 2.8',
    chat: 'M21 12a8 8 0 0 1-8 8H4l2.2-3.1A8 8 0 1 1 21 12z',
    clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
    pin: 'M12 17v5M9 10.76V6h6v4.76l2 3.24H7zM8 2h8',
    sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
    alert: 'M12 3 2 21h20zM12 10v4M12 17.5h.01',
    users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm13 10v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
    // Score files: upload, the score itself, zoom, layout.
    upload: 'M12 16V4m-5 5 5-5 5 5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
    score: 'M3 6h18M3 10h18M3 14h18M3 18h18M9 6v12M17 8v8',
    'zoom-in': 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm10 3-5-5M11 8v6M8 11h6',
    'zoom-out': 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm10 3-5-5M8 11h6',
    pages: 'M5 3h10l4 4v14H5zM14 3v5h5',
    scroll: 'M3 7h18M3 12h18M3 17h18',
    'skip-back': 'M19 20 9 12l10-8zM5 19V5',
  };
</script>

<script lang="ts">
  let { name, size = 16, filled = false }: { name: string; size?: number; filled?: boolean } = $props();
</script>

{#if name === 'play'}
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" fill="currentColor" /></svg>
{:else}
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill={filled ? 'currentColor' : 'none'}
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"><path d={PATHS[name]} /></svg
  >
{/if}
