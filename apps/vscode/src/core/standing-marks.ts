import type { BellErrorCode } from '@rattlebell/contract/errors';

import type { EntryJudgment, EntryMark } from './entry-judgment.ts';
import type { ManifestEntry } from './manifest-text.ts';

export type MarkedEntry = {
  entry: ManifestEntry;
  marks: EntryMark[];
};

export type StandingMarks = {
  // Each at its present place in the text.
  entries: MarkedEntry[];
  // Whether the registry may answer a later question that it left open now.
  isRedrawDue: boolean;
};

// No answer, one that does not read, such as the page of a proxy, and a refusal for now. Every other code answers the
// question, such as not-found for a mistyped name, which would else be asked again for as long as the file is open.
const passingErrorCodes: BellErrorCode[] = ['registry-unreachable', 'internal', 'rate-limited'];

const isPassingFailure = (judgment: EntryJudgment): boolean =>
{
  return judgment.kind === 'unjudged'
    && judgment.reason.kind === 'registry-failed'
    && passingErrorCodes.includes(judgment.reason.error.code);
};

const isSameValue = (left: ManifestEntry['value'], right: ManifestEntry['value']): boolean =>
{
  if (left.kind === 'range' && right.kind === 'range')
  {
    return left.range === right.range;
  }

  return left.kind === right.kind;
};

const isSameEntry = (left: ManifestEntry, right: ManifestEntry): boolean =>
{
  return left.list === right.list && left.name === right.name && isSameValue(left.value, right.value);
};

// An entry without an answer for now keeps the marks of the last draw, unless it changed since.
export const findStandingMarks = (params: {
  judged: { entry: ManifestEntry; judgment: EntryJudgment; }[];
  lastEntries: MarkedEntry[];
}): StandingMarks =>
{
  const entries = params.judged.map(({ entry, judgment }) =>
  {
    if (isPassingFailure(judgment))
    {
      const last = params.lastEntries.find((candidate) => isSameEntry(candidate.entry, entry));

      return { entry: entry, marks: last?.marks ?? [] };
    }

    return { entry: entry, marks: judgment.kind === 'judged' ? judgment.marks : [] };
  });

  return {
    entries: entries,
    isRedrawDue: params.judged.some(({ judgment }) => isPassingFailure(judgment)),
  };
};
