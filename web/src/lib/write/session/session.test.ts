import { expect, it } from 'vitest';
import { endsAt, leftText, over } from './clock';
import { change } from './done';
import { AT, facts, past, T } from './fixtures';
import { finished } from './pace';

const was = (f: ReturnType<typeof facts>, stage = '' as const) => ({ title: 'x', stage, facts: f });

it('says what changed', () => {
  expect(change(was(AT.noBass), was(AT.recorded))).toEqual({ lines: ['bass recorded'], units: { take: 1 } });
  expect(change(was(AT.recorded), was(AT.mixed))).toEqual({ lines: ['mixed down'], units: { mix: 1 } });
  expect(change(was(AT.mixed), { ...was(AT.mixed), stage: 'done' })).toEqual({ lines: ['marked done'], units: { decide: 1 } });
  expect(change(was(AT.halfWritten), was(facts({ lines: 20 })))).toEqual({ lines: ['words for 1 section'], units: { words: 1 } });
  expect(change(was(facts()), was(facts({ lines: 18 })))).toEqual({ lines: ['2 new lines of words'], units: {} });
  expect(change(was(AT.recorded), was({ ...AT.recorded, takes: [...AT.recorded.takes, 'later'] })).lines).toEqual(['1 more take']);
  expect(change(was(facts()), was(facts({ tracks: [T('bass', 0)] })))).toEqual({ lines: ['1 track set up'], units: { tracks: 1 } });
  expect(change(null, was(facts({ sections: 1, lines: 0, no_words: ['Verse'] })))).toEqual({ lines: ['started', 'chords for 1 section'], units: { chords: 1, sections: 1 } });
  // Nothing, or less than before: nothing to say, and nothing to feel bad about.
  expect(change(was(AT.recorded), was(AT.recorded)).lines).toEqual([]);
  expect(change(was(AT.recorded), was(AT.noBass)).lines).toEqual([]);
});

it('knows when it’s over', () => {
  const r = { started: 0, minutes: 25, touched: 20 * 60_000 };
  const min = (m: number) => over(r, m * 60_000);
  expect(min(24)).toBeNull();
  expect(min(34)).toBeNull(); // over time, but only just stopped
  expect(min(36)).toBe(r.touched);
  // The laptop closed five minutes into a long one.
  expect(over({ started: 0, minutes: 240, touched: 300_000 }, 80 * 60_000)).toBeNull();
  expect(over({ started: 0, minutes: 240, touched: 300_000 }, 100 * 60_000)).toBe(300_000);
  expect(endsAt(r)).toBe(1_500_000);
});

it('puts time in whole minutes', () => {
  expect([1_500_000, 61_000, 60_000, 1000, 0, -30_000, -60_000, -150_000].map(leftText)).toEqual(['25 min left', '2 min left', '1 min left', '1 min left', 'Time’s up', 'Time’s up', '1 min over', '2 min over']);
});

it('counts time over sessions until it’s finished', () => {
  expect(finished([past('2027-01-02T10:00:00Z', 25, [1, 'take', 10, 1]), past('2027-01-01T10:00:00Z', 25, [1, 'take', 20, 0], [2, 'take', 20, 2], [null, 'noodle', 9, 3])])).toEqual({ take: [10, 10, 30] });
});
