// A working session ("I have 25 minutes") and what's remembered of past
// ones (work.go).

/** What there is to do, in the order a song usually goes; then what isn't about one song. */
export type StepKind =
  | 'chords'
  | 'words'
  | 'sections'
  | 'arrange'
  | 'tracks'
  | 'practise'
  | 'take'
  | 'listen'
  | 'rough'
  | 'mix'
  | 'decide'
  | 'master'
  | 'export'
  | 'start'
  | 'idea'
  | 'noodle'
  | 'new';

/** One thing worked on; `units`: how many of it got finished (parts recorded, sections given words). */
export interface PastStep {
  song_id: number | null;
  kind: StepKind;
  /** Time at it, not time gone by. */
  seconds: number;
  units: number;
}

export interface PastSession {
  uid: string;
  started_at: string;
  ended_at: string;
  minutes: number;
  quiet: boolean;
  steps: PastStep[];
}

/** A line from the person to themselves about a song. '' = dealt with. */
export interface SelfNote {
  song_id: number;
  text: string;
  at: string;
}

export interface Work {
  sessions: PastSession[];
  notes: SelfNote[];
}
