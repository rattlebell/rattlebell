import type { OfferedClause, OfferedFunction } from '@rattlebell/contract/contracts-document';

import type { ClauseChange } from './clause-changes.ts';
import type { ContractChangeTier, FunctionChangeDetail, JudgedChange } from './contract-change.ts';
import type { GenericPositions } from './generic-names.ts';
import type { ComparedPart, PartTiers } from './part-changes.ts';

import { compareClauses } from './clause-changes.ts';
import { formatGenerics, listRenameChanges, matchGenerics, toPositionalText } from './generic-names.ts';
import { compareParts } from './part-changes.ts';
import { comparePromises, IO_CLAUSE_NAME } from './promise-changes.ts';
import { formatSignatureTokens } from './signature-layout.ts';

type FunctionChange = JudgedChange<FunctionChangeDetail>;

type ComparedPartKind = 'signature' | 'bound';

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

const listParts = (offered: OfferedFunction, positions: GenericPositions): ComparedPart<ComparedPartKind>[] =>
{
  const resolvedSignature = formatResolvedSignature(offered);
  const boundsByKey = new Map(offered.bounds.map((bound) => [toPositionalText(bound, positions), bound]));

  return [
    {
      kind: 'signature',
      name: null,
      pairKey: 'signature',
      written: {
        text: offered.signature,
        key: formatSignatureTokens(toPositionalText(offered.signature, positions)),
      },
      resolved: { text: resolvedSignature, key: toPositionalText(resolvedSignature, positions) },
    },
    ...[...boundsByKey].map(([key, bound]): ComparedPart<ComparedPartKind> =>
    {
      return {
        kind: 'bound',
        name: null,
        pairKey: `bound ${key}`,
        written: null,
        resolved: { text: bound, key: key },
      };
    }),
  ];
};

const isIoClause = (clause: OfferedClause): boolean => clause.name === IO_CLAUSE_NAME;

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

  const partChanges = compareParts({
    before: listParts(params.before, generics.before),
    after: listParts(params.after, generics.after),
    tiers: buildPartTiers(params.before, params.after),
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
  // A step of the promise tells already that the clauses on IO came or went.
  const doesPromiseTellIo = promiseChanges.some((change) => change.detail.promise === 'io')
    && params.before.clauses.some(isIoClause) !== params.after.clauses.some(isIoClause);
  const clauseChanges = doesPromiseTellIo ? compareClausesOf((clause) => !isIoClause(clause)) : allClauseChanges;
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
