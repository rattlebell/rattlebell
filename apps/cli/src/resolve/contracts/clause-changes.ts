import type { OfferedClause } from '@rattlebell/contract/contracts-document';

import type { Conjunct } from './conjuncts.ts';
import type { ContractChangeTier, JudgedChange, PartChange } from './contract-change.ts';
import type { GenericPositions } from './generic-names.ts';

import { parseConjuncts, toWholeConjunct } from './conjuncts.ts';
import { pairEntries } from './pair-entries.ts';
import { IO_CLAUSE_NAME } from './promise-changes.ts';

export type ClauseChange = JudgedChange<PartChange<'clause'>>;

type ClauseTiers = Record<'added' | 'removed' | 'premiseAdded' | 'premiseRemoved', ContractChangeTier>;

// The clauses of one version with the positions of its parameters.
type ClauseSide = {
  clauses: OfferedClause[];
  positions: GenericPositions;
};

type ClauseConjunct = Conjunct & {
  key: string;
  clause: string;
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

const writeKeyword = (clause: OfferedClause): string => clause.isAboutRawMemory ? `${clause.keyword}*` : clause.keyword;

const writeClauseName = (clause: OfferedClause): string =>
{
  return clause.name === null ? writeKeyword(clause) : `${writeKeyword(clause)} ${clause.name}`;
};

// The name of a clause that a caller asks to hold or can rely on is a label alone, but for io, which says that the
// clause is about the calls of the system. Of any other keyword it says which clause it is.
const buildClauseGroupKey = (clause: OfferedClause): string =>
{
  const isLabel = tiersByKeyword.has(clause.keyword) && clause.name !== IO_CLAUSE_NAME;

  return isLabel ? writeKeyword(clause) : writeClauseName(clause);
};

const toClauseConjunct = (clause: OfferedClause, conjunct: Conjunct): ClauseConjunct =>
{
  return {
    ...conjunct,
    key: JSON.stringify([conjunct.premises, conjunct.conclusion]),
    clause: writeClauseName(clause),
  };
};

const listWholeClauses = (side: ClauseSide): ClauseConjunct[] =>
{
  return side.clauses.map((clause) => toClauseConjunct(clause, toWholeConjunct(clause.text, side.positions)));
};

type ClauseParts = {
  // What the clauses say. One that does not split stands whole among them.
  parts: ClauseConjunct[];
  hasSplitWhole: boolean;
};

const listClauseParts = (side: ClauseSide): ClauseParts =>
{
  const parts: ClauseConjunct[] = [];
  let hasSplitWhole = true;

  for (const clause of side.clauses)
  {
    const conjuncts = parseConjuncts(clause.text, side.positions);

    if (conjuncts === null)
    {
      hasSplitWhole = false;
    }

    for (const conjunct of conjuncts ?? [toWholeConjunct(clause.text, side.positions)])
    {
      if (conjunct.conclusion !== TRIVIAL_CONCLUSION)
      {
        parts.push(toClauseConjunct(clause, conjunct));
      }
    }
  }

  return { parts: parts, hasSplitWhole: hasSplitWhole };
};

const findPremiseTier = (params: {
  before: ClauseConjunct;
  after: ClauseConjunct;
  tiers: ClauseTiers;
}): ContractChangeTier =>
{
  const premisesBefore = new Set(params.before.premises);
  const premisesAfter = new Set(params.after.premises);

  if (premisesBefore.isSubsetOf(premisesAfter))
  {
    return params.tiers.premiseAdded;
  }

  return premisesAfter.isSubsetOf(premisesBefore) ? params.tiers.premiseRemoved : 'unknown';
};

const removeRepeats = (conjuncts: ClauseConjunct[]): ClauseConjunct[] =>
{
  return [...new Map(conjuncts.map((entry) => [entry.key, entry])).values()];
};

const compareConjuncts = (params: {
  before: ClauseConjunct[];
  after: ClauseConjunct[];
  tiers: ClauseTiers;
}): ClauseChange[] =>
{
  // The same claim, then the same conclusion under other premises, then another text in the place of one.
  const { current, gone } = pairEntries({
    before: removeRepeats(params.before),
    after: removeRepeats(params.after),
    pairKeys: [(entry) => entry.key, (entry) => entry.conclusion, (entry) => entry.clause],
  });

  return [
    ...current.filter((pair) => pair.before?.key !== pair.after.key).map((pair): ClauseChange =>
    {
      const part = { kind: 'clause' as const, name: pair.after.clause };

      if (pair.before === null)
      {
        return {
          tier: params.tiers.added,
          detail: { kind: 'part-added', part: part, after: pair.after.text },
          canStemFromCompilers: false,
        };
      }

      return {
        tier: pair.before.conclusion === pair.after.conclusion
          ? findPremiseTier({ before: pair.before, after: pair.after, tiers: params.tiers })
          : 'unknown',
        detail: {
          kind: 'part-changed',
          part: part,
          reading: 'written',
          before: pair.before.text,
          after: pair.after.text,
        },
        canStemFromCompilers: false,
      };
    }),
    ...gone.map((entry): ClauseChange =>
    {
      return {
        tier: params.tiers.removed,
        detail: { kind: 'part-removed', part: { kind: 'clause', name: entry.clause }, before: entry.text },
        canStemFromCompilers: false,
      };
    }),
  ];
};

const compareWholeClauses = (before: ClauseSide, after: ClauseSide): ClauseChange[] =>
{
  return compareConjuncts({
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
    ? compareConjuncts({ before: partsBefore.parts, after: partsAfter.parts, tiers: tiers })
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
