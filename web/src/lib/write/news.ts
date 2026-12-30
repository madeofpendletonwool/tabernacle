// What's new in a draft since someone last looked, in a few words.

import type { DraftNews } from './types';

const some = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

export function newsLabel(n: DraftNews): string {
  if (n.fresh) return 'New to you';
  return [
    n.comments ? some(n.comments, 'new comment', 'new comments') : '',
    n.parts ? some(n.parts, 'part to hear', 'parts to hear') : '',
    n.answers ? some(n.answers, 'answer to your part', 'answers to your parts') : '',
    n.changed ? 'changed' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
