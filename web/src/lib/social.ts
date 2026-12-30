// Friends, the feed and recommendations: what a card says, why a song is
// recommended, day headings, reactions and badges. Pure functions, tested in
// social.test.ts.

import { personName, type FeedCard, type FeedPage, type FriendStatus, type Person, type ReactionEmoji, type Rec, type RecReason } from './api';
import { dayDiff, formatGig } from './home';

export const REACTIONS: { id: ReactionEmoji; emoji: string; label: string }[] = [
  { id: 'fire', emoji: '🔥', label: 'Fire' },
  { id: 'guitar', emoji: '🎸', label: 'Guitar' },
  { id: 'heart', emoji: '❤️', label: 'Love it' },
];

/** How many songs a card names before "show all". */
export const CARD_SONGS = 3;

/** "Sam's", "Benchers'". */
export const possessive = (name: string) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);

const n = (count: number, one: string, many = one + 's') => `${count} ${count === 1 ? one : many}`;

/** "Sam", or "You" for me. */
export const who = (p: Person, me: number) => (p.id === me ? 'You' : personName(p));

/** "A, B and 2 others" (total: how many there are, when only some are listed). */
export function names(people: Person[], max = 2, total = people.length): string {
  const shown = people.slice(0, max).map(personName);
  const rest = Math.max(total, people.length) - shown.length;
  if (rest > 0) return `${shown.join(', ')} and ${n(rest, 'other')}`;
  if (shown.length <= 1) return shown[0] ?? '';
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/**
 * What a card says after the person's name: "added 12 songs by Radiohead",
 * "imported Creep", "favorited 3 songs", "is practicing Wonderwall",
 * "scheduled a gig: Friday at The Crown", "joined Benchers", "and Sam are now friends".
 */
export function cardLine(c: FeedCard, me: number, now: Date = new Date()): string {
  const songs = c.songs ?? [];
  const what = () => {
    if (c.count === 1 && songs[0]) return songs[0].title;
    const by = c.artist?.name ? ` by ${c.artist.name}` : '';
    return n(c.count, 'song') + by;
  };
  switch (c.kind) {
    case 'song_added': {
      const verb = c.via === 'import' ? 'imported' : c.via === 'copy' ? 'saved' : c.via === 'new' ? 'wrote up' : 'added';
      return `${verb} ${what()}`;
    }
    case 'favorite':
      return `favorited ${what()}`;
    case 'practice':
      return `practiced ${what()}`;
    case 'setlist_created':
      return `made a setlist: ${c.setlist?.name ?? ''}`.trim();
    case 'gig_scheduled': {
      // The card shows the date and venue under it; the line stays short.
      const l = c.setlist;
      void now;
      return l ? `scheduled a gig: ${l.name}` : 'scheduled a gig';
    }
    case 'band_joined':
      return `joined ${c.group?.name ?? 'a band'}`;
    case 'idea_shared':
      // A notebook draft shared with you (drafts make no other feed news).
      return songs[0] ? `shared a new song idea: ${songs[0].title}` : 'shared a new song idea';
    case 'files_imported':
      // One card for a whole bulk import, however many files.
      return `imported ${c.count.toLocaleString('en')} ${c.count === 1 ? 'score' : 'scores'} (Guitar Pro and friends)`;
    case 'friends': {
      if (!c.other) return 'made a new friend';
      if (c.actor.id === me) return `and ${personName(c.other)} are now friends`;
      if (c.other.id === me) return 'and you are now friends';
      return `and ${personName(c.other)} are now friends`;
    }
  }
  return '';
}

/** The whole sentence, for screen readers and the Home list: "Sam imported 3 songs". */
export const cardSentence = (c: FeedCard, me: number, now?: Date) => `${who(c.actor, me)} ${cardLine(c, me, now)}`;

/** The songs a card shows (all once "show all" is open), and how many more there are. */
export function cardSongs(c: FeedCard, open: boolean): { shown: NonNullable<FeedCard['songs']>; more: number } {
  const all = c.songs ?? [];
  if (open || all.length <= CARD_SONGS + 1) return { shown: all, more: 0 };
  return { shown: all.slice(0, CARD_SONGS), more: all.length - CARD_SONGS };
}

/** Day headings for the feed: "Today", "Yesterday", "Earlier this week", "Last week", then months ("November", "November 2025"). */
export function dayHeading(iso: string, now: Date): string {
  const t = new Date(iso);
  if (isNaN(t.getTime())) return '';
  const d = dayDiff(t, now);
  if (d <= 0) return 'Today';
  if (d === 1) return 'Yesterday';
  if (d < 7) return 'Earlier this week';
  if (d < 14) return 'Last week';
  const month = t.toLocaleString('en', { month: 'long' });
  return t.getFullYear() === now.getFullYear() ? month : `${month} ${t.getFullYear()}`;
}

/** Cards in runs under one heading each. */
export function byDay(cards: FeedCard[], now: Date): { heading: string; cards: FeedCard[] }[] {
  const out: { heading: string; cards: FeedCard[] }[] = [];
  for (const c of cards) {
    const h = dayHeading(c.at, now);
    const last = out[out.length - 1];
    if (last && last.heading === h) last.cards.push(c);
    else out.push({ heading: h, cards: [c] });
  }
  return out;
}

/** Another page under the ones shown; a card already there (its items overlapping) isn't repeated. */
export function appendPage(cards: FeedCard[], page: Pick<FeedPage, 'cards'>): FeedCard[] {
  const seen = new Set(cards.flatMap((c) => c.ids));
  return [...cards, ...page.cards.filter((c) => !c.ids.some((id) => seen.has(id)))];
}

/** A card with my reaction turned on or off (shown at once, before the server answers). */
export function toggleReaction(c: FeedCard, e: ReactionEmoji): FeedCard {
  const on = !c.mine.includes(e);
  const count = Math.max(0, (c.reactions[e] ?? 0) + (on ? 1 : -1));
  const reactions = { ...c.reactions, [e]: count };
  if (!count) delete reactions[e];
  return { ...c, reactions, mine: on ? [...c.mine, e] : c.mine.filter((x) => x !== e) };
}

/** A badge's number: "", "3", "9+". */
export const badge = (count: number, cap = 9) => (count <= 0 ? '' : count > cap ? `${cap}+` : String(count));

/** Whether a card has something to react to (not my own, not friendships). */
export const reactable = (c: FeedCard, me: number) => c.actor.id !== me && c.kind !== 'friends';

/** One reason, in words: "Ana and Ben love it", "On your Benchers setlist for Friday". */
export function reasonText(r: RecReason, now: Date = new Date()): string {
  switch (r.kind) {
    case 'gig': {
      const l = r.setlist;
      const when = l?.gig_date ? ' for ' + formatGig(l.gig_date, now) : '';
      const band = r.group ? possessive(r.group.name) : 'an upcoming';
      return l ? `On ${band} setlist ${l.name}${when}` : 'On an upcoming setlist';
    }
    case 'friend_favs': {
      const p = r.people ?? [];
      const total = r.count ?? p.length;
      if (!p.length) return 'Friends love it';
      return `${names(p, 2, total)} ${total > 1 ? 'love' : 'loves'} it`;
    }
    case 'friend_practice': {
      const p = r.people ?? [];
      const total = r.count ?? p.length;
      if (!p.length) return 'Friends are practicing it';
      return `${names(p, 2, total)} ${total > 1 ? 'are' : 'is'} practicing it`;
    }
    case 'top_artist':
      return r.count ? `You play ${n(r.count, 'song')} by ${r.artist}` : `You play ${r.artist}`;
    case 'fav_artist':
      return `You love ${r.artist}`;
    case 'chords_known':
      return 'Uses only chords you know';
    case 'one_new_chord':
      return r.chord ? `Just one new chord: ${r.chord}` : 'Just one new chord';
    case 'new':
      return 'New this week';
    case 'source': {
      const p = r.people ?? [];
      if (r.group) return `In ${possessive(r.group.name)} library`;
      return p.length ? `From ${possessive(names(p, 1))} library` : 'Shared with you';
    }
  }
  return '';
}

/** The reason a card leads with, and the rest (the source line goes last). */
export function recReasons(r: Rec, now?: Date): { lead: string; more: string[]; source: string } {
  const rs = r.reasons ?? [];
  const src = rs.find((x) => x.kind === 'source');
  const rest = rs.filter((x) => x.kind !== 'source').map((x) => reasonText(x, now));
  return { lead: rest[0] ?? (src ? reasonText(src, now) : ''), more: rest.slice(1), source: src && rest.length ? reasonText(src, now) : '' };
}

/** Friend button label and what it does, by where we stand. */
export function friendAction(s: FriendStatus): { label: string; act: 'request' | 'accept' | 'cancel' | 'unfriend' | null } {
  switch (s) {
    case 'none':
      return { label: 'Add friend', act: 'request' };
    case 'incoming':
      return { label: 'Accept', act: 'accept' };
    case 'outgoing':
      return { label: 'Requested', act: 'cancel' };
    case 'friends':
      return { label: 'Friends', act: 'unfriend' };
  }
  return { label: '', act: null };
}

/** Why someone is suggested. */
export function suggestionWhy(reason: string | undefined, bands: { name: string }[]): string {
  if (bands.length) return bands.length === 1 ? `In ${bands[0].name} with you` : `In ${n(bands.length, 'band')} with you`;
  if (reason === 'invited') return 'You invited them';
  if (reason === 'inviter') return 'Invited you';
  return '';
}

/** The profile path of a person. */
export const profilePath = (p: Pick<Person, 'username'>) => `/u/${encodeURIComponent(p.username)}`;
