import type { OfferedClause, OfferedFunction } from '@rattlebell/contract/contracts-document';

import type { ClauseChange } from './clause-changes.ts';
import type { ContractChangeTier, FunctionChangeDetail, JudgedChange } from './contract-change.ts';
import type { GenericPositions } from './generic-names.ts';
import type { ComparedPart, PartText, PartTiers } from './part-changes.ts';

import { formatGenerics } from '../contract-text.ts';
import { compareClauses } from './clause-changes.ts';
import { listRenameChanges, matchGenerics, toPositionalText } from './generic-names.ts';
import { compareParts } from './part-changes.ts';
import { comparePromises, hasIoPromise, isIoPromise } from './promise-changes.ts';
import { formatSignatureTokens } from './signature-layout.ts';

type FunctionChange = JudgedChange<FunctionChangeDetail>;

type ComparedPartKind = 'signature' | 'bound';

type FunctionPart = ComparedPart<ComparedPartKind> & { resolved: PartText; };

const isVariadic = (offered: OfferedFunction): boolean =>
{
  return offered.parameters.some((parameter) => parameter.passing === 'variadic');
};

const buildPartTiers = (before: OfferedFunction, after: OfferedFunction): Record<ComparedPartKind, PartTiers> =>
{
  // A variadic function takes any further arguments.
  const canCallsFit = before.parameters.length === after.parameters.length || isVariadic(before) || isVariadic(after);

  return {
    // A type of the signature decides what each clause says.
    signature: { added: 'unknown', removed: 'unknown', changed: canCallsFit ? 'unknown' : 'breaking' },
    bound: { added: 'weaker', removed: 'note', changed: 'unknown' },
  };
};

// The signature with every alias followed, and with the parameters of an impl, which the source writes elsewhere.
const formatResolvedSignature = (offered: OfferedFunction): string =>
{
  const parameterTexts = offered.parameters.map((parameter) => parameter.type?.resolved ?? '...');

  return `${formatGenerics(offered.generics)}(${parameterTexts.join(', ')}) -> ${offered.resultType.resolved}`;
};

// A function has one signature, and a bound is no more than its text.
const buildPartPairKey = (part: FunctionPart): string =>
{
  switch (part.kind)
  {
    case 'signature':
      return part.kind;
    case 'bound':
      return `${part.kind} ${part.resolved.key}`;
  }
};

const listParts = (offered: OfferedFunction, positions: GenericPositions): FunctionPart[] =>
{
  const resolvedSignature = formatResolvedSignature(offered);
  const boundsByKey = new Map(offered.bounds.map((bound) => [toPositionalText(bound, positions), bound]));

  return [
    {
      kind: 'signature',
      name: null,
      written: {
        text: offered.signature,
        key: formatSignatureTokens(toPositionalText(offered.signature, positions)),
      },
      resolved: { text: resolvedSignature, key: toPositionalText(resolvedSignature, positions) },
    },
    ...[...boundsByKey].map(([key, bound]): FunctionPart =>
    {
      return { kind: 'bound', name: null, written: null, resolved: { text: bound, key: key } };
    }),
  ];
};

// Whoever implements the trait has to hold what it now promises, and can have relied on what it asked before.
const raiseTierOfTrait = (tier: ContractChangeTier): ContractChangeTier =>
{
  return tier === 'note' || tier === 'added' ? 'unknown' : tier;
};

export const compareFunctions = (params: {
  before: OfferedFunction;
  after: OfferedFunction;
  haveCompilersChanged: boolean;
}): FunctionChange[] =>
{
  const generics = matchGenerics(params.before.generics, params.after.generics);
  const compareClausesOf = (isCompared: (clause: OfferedClause) => boolean): ClauseChange[] =>
  {
    return compareClauses(
      { clauses: params.before.clauses.filter(isCompared), positions: generics.before },
      { clauses: params.after.clauses.filter(isCompared), positions: generics.after },
    );
  };

  const partTiers = buildPartTiers(params.before, params.after);
  const partChanges = compareParts({
    before: listParts(params.before, generics.before),
    after: listParts(params.after, generics.after),
    pairKeys: [buildPartPairKey],
    tiers: partTiers,
    getChangedTier: (_, after) => partTiers[after.kind].changed,
    haveCompilersChanged: params.haveCompilersChanged,
  });
  const hasWrittenSignatureChanged = partChanges.some(({ detail }) =>
  {
    return detail.kind === 'part-changed' && detail.reading === 'written';
  });
  const allClauseChanges = compareClausesOf(() => true);
  const promiseChanges = comparePromises({
    before: params.before,
    after: params.after,
    canStemFromCompilers: params.haveCompilersChanged && !hasWrittenSignatureChanged && allClauseChanges.length === 0,
  });
  const ioPromiseChange = promiseChanges.find((change) => change.detail.promise === 'io');
  const isIoPromiseGone = hasIoPromise(params.before) && !hasIoPromise(params.after);
  // A step of the promise tells already that the clauses came or went that promise which IO the function does.
  const doesPromiseTellIo = ioPromiseChange !== undefined
    && hasIoPromise(params.before) !== hasIoPromise(params.after);
  // Where the promise on IO rose as its clauses went, a caller can have relied on a call one of them named, so each
  // stays, unknown.
  const goneIoClauseChanges: FunctionChange[] = isIoPromiseGone && ioPromiseChange?.tier === 'added'
    ? compareClausesOf(isIoPromise).map((change): FunctionChange => ({ ...change, tier: 'unknown' }))
    : [];
  const clauseChanges: FunctionChange[] = doesPromiseTellIo
    ? [...compareClausesOf((clause) => !isIoPromise(clause)), ...goneIoClauseChanges]
    : allClauseChanges;
  const contractUnread: FunctionChange = {
    tier: 'unknown',
    detail: { kind: 'contract-unread' },
    canStemFromCompilers: false,
  };
  const contractChanges: FunctionChange[] = [
    ...partChanges,
    ...promiseChanges,
    ...params.before.isComplete && params.after.isComplete ? clauseChanges : [contractUnread],
  ];

  return [
    ...listRenameChanges(params.before.path, generics.renames),
    ...params.after.owner?.kind === 'trait'
      ? contractChanges.map((change) => ({ ...change, tier: raiseTierOfTrait(change.tier) }))
      : contractChanges,
  ];
};
