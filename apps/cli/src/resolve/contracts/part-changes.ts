import type {
  ContractChangeTier,
  FunctionPartKind,
  JudgedChange,
  PartChange,
  TypePartKind,
} from './contract-change.ts';

import { pairEntries } from './pair-entries.ts';

type PartKind = FunctionPartKind | TypePartKind;

export type PartText = {
  // For a person.
  text: string;
  // What two texts share that say the same.
  key: string;
};

export type ComparedPart<TPartKind extends PartKind> = {
  kind: TPartKind;
  name: string | null;
  // As the source writes it; null for a part that is no more than its kind, or that the source does not show.
  written: PartText | null;
  // As the compiler reads it; null where it reads no more than the source says.
  resolved: PartText | null;
};

// Of a part that came, of one that is gone, and of one whose written text changed.
export type PartTiers = Record<'added' | 'removed' | 'changed', ContractChangeTier>;

type PartComparison<TPartKind extends PartKind, TPart extends ComparedPart<TPartKind>> = {
  before: TPart[];
  after: TPart[];
  // Two parts under one key are one part of both versions; the first key pairs first.
  pairKeys: ((part: TPart) => string)[];
  tiers: Record<TPartKind, Pick<PartTiers, 'added' | 'removed'>>;
  getChangedTier: (before: TPart, after: TPart) => ContractChangeTier;
  haveCompilersChanged: boolean;
};

const getShownText = (part: ComparedPart<PartKind>): string | null =>
{
  return (part.written ?? part.resolved)?.text ?? null;
};

// One that came or went. Where the source does not show it and two compilers read the versions, either of them can have
// made the difference.
const judgeSinglePart = <TPartKind extends PartKind, TPart extends ComparedPart<TPartKind>>(params: {
  comparison: PartComparison<TPartKind, TPart>;
  part: TPart;
  change: 'added' | 'removed';
}): JudgedChange<PartChange<TPartKind>> =>
{
  const isShownBySource = params.part.written !== null || params.part.resolved === null;
  const canStemFromCompilers = params.comparison.haveCompilersChanged && !isShownBySource;
  const changedPart = { kind: params.part.kind, name: params.part.name };
  const text = getShownText(params.part);

  return {
    tier: canStemFromCompilers ? 'unknown' : params.comparison.tiers[params.part.kind][params.change],
    detail: params.change === 'added'
      ? { kind: 'part-added', part: changedPart, after: text }
      : { kind: 'part-removed', part: changedPart, before: text },
    canStemFromCompilers: canStemFromCompilers,
  };
};

const judgePairedPart = <TPartKind extends PartKind, TPart extends ComparedPart<TPartKind>>(
  comparison: PartComparison<TPartKind, TPart>,
  pair: { before: TPart; after: TPart; },
): JudgedChange<PartChange<TPartKind>>[] =>
{
  const { before, after } = pair;
  const changedPart = { kind: after.kind, name: after.name };

  if (before.written !== null && after.written !== null && before.written.key !== after.written.key)
  {
    return [{
      tier: comparison.getChangedTier(before, after),
      detail: {
        kind: 'part-changed',
        part: changedPart,
        reading: 'written',
        before: before.written.text,
        after: after.written.text,
      },
      canStemFromCompilers: false,
    }];
  }

  if (before.resolved !== null && after.resolved !== null && before.resolved.key !== after.resolved.key)
  {
    return [{
      tier: 'unknown',
      detail: {
        kind: 'part-changed',
        part: changedPart,
        reading: 'resolved',
        before: before.resolved.text,
        after: after.resolved.text,
      },
      canStemFromCompilers: comparison.haveCompilersChanged,
    }];
  }

  return [];
};

export const compareParts = <TPartKind extends PartKind, TPart extends ComparedPart<TPartKind>>(
  comparison: PartComparison<TPartKind, TPart>,
): JudgedChange<PartChange<TPartKind>>[] =>
{
  const { current, gone } = pairEntries({
    before: comparison.before,
    after: comparison.after,
    pairKeys: comparison.pairKeys,
  });

  return [
    ...current.flatMap(({ before, after }) =>
    {
      return before === null
        ? [judgeSinglePart({ comparison: comparison, part: after, change: 'added' })]
        : judgePairedPart(comparison, { before: before, after: after });
    }),
    ...gone.map((part) => judgeSinglePart({ comparison: comparison, part: part, change: 'removed' })),
  ];
};
