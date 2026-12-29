import type { OfferedClause } from '@rattlebell/contract/contracts-document';

import { isIoClause } from '@rattlebell/contract/contracts-document';

import type { Conjunct } from './conjuncts.ts';
import type { ContractChangeTier, JudgedChange, PartChange } from './contract-change.ts';
import type { GenericPositions } from './generic-names.ts';
import type { ComparedPart, PartText } from './part-changes.ts';

import { parseConjuncts, toWholeConjunct } from './conjuncts.ts';
import { compareParts } from './part-changes.ts';

export type ClauseChange = JudgedChange<PartChange<'clause'>>;

type ClauseTiers = Record<'added' | 'removed' | 'premiseAdded' | 'premiseRemoved', ContractChangeTier>;

// The clauses of one version with the positions of its parameters.
type ClauseSide = {
  clauses: OfferedClause[];
  positions: GenericPositions;
};

// One claim of a clause, which its name names.
type ClausePart =
  & ComparedPart<'clause'>
  & Pick<Conjunct, 'premises' | 'usedBinders' | 'conclusion'>
  & {
    name: string;
    written: PartText;
  };

const promiseTiers: ClauseTiers = {
  added: 'added',
  removed: 'weaker',
  premiseAdded: 'weaker',
  premiseRemoved: 'note',
};

const demandTiers: ClauseTiers = {
  added: 'weaker',
  removed: 'note',
  premiseAdded: 'note',
  premiseRemoved: 'weaker',
};

// Those whose texts tell which of two asks for more. Any other one is unknown once it changes.
const tiersByKeyword = new Map([['ensures', promiseTiers], ['always', promiseTiers], ['requires', demandTiers]]);

const unorderedTiers: ClauseTiers = {
  added: 'unknown',
  removed: 'unknown',
  premiseAdded: 'unknown',
  premiseRemoved: 'unknown',
};

// A clause that says it says nothing.
const TRIVIAL_CONCLUSION = '⊤';

// Whether a caller can rely on the clause, and does not have to show it.
export const isPromisingClause = (clause: OfferedClause): boolean =>
{
  return tiersByKeyword.get(clause.keyword) === promiseTiers;
};

const formatKeyword = (clause: OfferedClause): string =>
{
  return clause.isAboutRawMemory ? `${clause.keyword}*` : clause.keyword;
};

const formatClauseName = (clause: OfferedClause): string =>
{
  return clause.name === null ? formatKeyword(clause) : `${formatKeyword(clause)} ${clause.name}`;
};

// The name of a clause that a caller asks to hold or can rely on is a label alone, but for one on IO. Of any other
// keyword it says which clause it is.
const buildClauseGroupKey = (clause: OfferedClause): string =>
{
  const isLabel = tiersByKeyword.has(clause.keyword) && !isIoClause(clause);

  return isLabel ? formatKeyword(clause) : formatClauseName(clause);
};

const toClausePart = (clause: OfferedClause, conjunct: Conjunct): ClausePart =>
{
  return {
    kind: 'clause',
    name: formatClauseName(clause),
    written: { text: conjunct.text, key: conjunct.key },
    resolved: null,
    premises: conjunct.premises,
    usedBinders: conjunct.usedBinders,
    conclusion: conjunct.conclusion,
  };
};

const listWholeClauses = (side: ClauseSide): ClausePart[] =>
{
  return side.clauses.map((clause) => toClausePart(clause, toWholeConjunct(clause.text, side.positions)));
};

type ClauseParts = {
  // What the clauses say. One that does not split stands whole among them.
  parts: ClausePart[];
  hasSplitWhole: boolean;
};

const listClauseParts = (side: ClauseSide): ClauseParts =>
{
  const parsedClauses = side.clauses.map((clause) =>
  {
    return { clause: clause, ...parseConjuncts(clause.text, side.positions) };
  });

  return {
    parts: parsedClauses.flatMap(({ clause, conjuncts }) =>
    {
      return conjuncts
        .filter((conjunct) => conjunct.conclusion !== TRIVIAL_CONCLUSION)
        .map((conjunct) => toClausePart(clause, conjunct));
    }),
    hasSplitWhole: parsedClauses.every((parsed) => parsed.hasSplit),
  };
};

const findPremiseTier = (params: {
  before: ClausePart;
  after: ClausePart;
  tiers: ClauseTiers;
}): ContractChangeTier =>
{
  const premisesBefore = new Set(params.before.premises);
  const premisesAfter = new Set(params.after.premises);
  const hasBinderChanged = params.before.usedBinders.some((premise) => !premisesAfter.has(premise))
    || params.after.usedBinders.some((premise) => !premisesBefore.has(premise));

  if (hasBinderChanged)
  {
    return 'unknown';
  }

  if (premisesBefore.isSubsetOf(premisesAfter))
  {
    return params.tiers.premiseAdded;
  }

  return premisesAfter.isSubsetOf(premisesBefore) ? params.tiers.premiseRemoved : 'unknown';
};

const removeRepeats = (parts: ClausePart[]): ClausePart[] =>
{
  return [...new Map(parts.map((part) => [part.written.key, part])).values()];
};

const compareClauseParts = (params: {
  before: ClausePart[];
  after: ClausePart[];
  tiers: ClauseTiers;
}): ClauseChange[] =>
{
  return compareParts({
    before: removeRepeats(params.before),
    after: removeRepeats(params.after),
    // The same claim, then the same conclusion under other premises, then another text in the place of one.
    pairKeys: [(part) => part.written.key, (part) => part.conclusion, (part) => part.name],
    tiers: { clause: params.tiers },
    getChangedTier: (before, after) =>
    {
      return before.conclusion === after.conclusion
        ? findPremiseTier({ before: before, after: after, tiers: params.tiers })
        : 'unknown';
    },
    // The source shows every clause.
    haveCompilersChanged: false,
  });
};

const compareWholeClauses = (before: ClauseSide, after: ClauseSide): ClauseChange[] =>
{
  return compareClauseParts({
    before: listWholeClauses(before),
    after: listWholeClauses(after),
    tiers: unorderedTiers,
  });
};

const compareClauseGroup = (before: ClauseSide, after: ClauseSide): ClauseChange[] =>
{
  const [firstClause] = [...after.clauses, ...before.clauses];
  const tiers = tiersByKeyword.get(firstClause?.keyword ?? '');

  if (tiers === undefined)
  {
    return compareWholeClauses(before, after);
  }

  const partsBefore = listClauseParts(before);
  const partsAfter = listClauseParts(after);
  const haveBothSplit = partsBefore.hasSplitWhole && partsAfter.hasSplitWhole;
  const doesOneSayNothing = partsBefore.parts.length === 0 || partsAfter.parts.length === 0;

  // Parts of one version against a whole clause of the other would tell of claims that came or went where none did, and
  // a text not read in parts does not tell which of two asks for more. Against nothing, either tells it.
  return haveBothSplit || doesOneSayNothing
    ? compareClauseParts({ before: partsBefore.parts, after: partsAfter.parts, tiers: tiers })
    : compareWholeClauses(before, after);
};

export const compareClauses = (before: ClauseSide, after: ClauseSide): ClauseChange[] =>
{
  const clausesBefore = Map.groupBy(before.clauses, buildClauseGroupKey);
  const clausesAfter = Map.groupBy(after.clauses, buildClauseGroupKey);

  return [...new Set([...clausesAfter.keys(), ...clausesBefore.keys()])].flatMap((key) =>
  {
    return compareClauseGroup(
      { clauses: clausesBefore.get(key) ?? [], positions: before.positions },
      { clauses: clausesAfter.get(key) ?? [], positions: after.positions },
    );
  });
};
