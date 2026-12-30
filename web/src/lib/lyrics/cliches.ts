// Gentle hints, not rules: rhymes and phrases songs have worn smooth. A
// small curated list (ours), shown as dismissible notes.

export const CLICHE_PAIRS = new Set(
  [
    'fire/desire', 'fire/higher', 'heart/apart', 'heart/start', 'baby/maybe', 'love/above', 'love/of', 'night/light',
    'night/tonight', 'night/right', 'night/fight', 'pain/rain', 'pain/again', 'rain/again', 'soul/whole', 'soul/control',
    'cry/goodbye', 'cry/die', 'eyes/lies', 'eyes/skies', 'forever/together', 'kiss/miss', 'true/you', 'blue/you',
    'free/me', 'away/stay', 'day/way', 'tears/years', 'door/more', 'arms/charms', 'dance/romance', 'find/mind',
    'end/friend', 'girl/world', 'hand/understand', 'alone/home', 'sky/fly', 'sky/high', 'sea/free', 'gone/on',
  ].map((p) => p.split('/').sort().join('/')),
);

export const CLICHE_PHRASES = [
  'broken heart', 'heart of gold', 'set me free', 'end of the road', 'tears like rain', 'cold as ice',
  'burning desire', 'deep inside', 'all night long', 'dancing in the rain', 'meant to be', 'only time will tell',
  'take my breath away', 'never let you go', 'hold me tight', 'heart on my sleeve', 'lost without you',
  'shine like the stars', 'like a bird', 'fire in my soul',
];
