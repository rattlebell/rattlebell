import type { OfferedFunction } from '@rattlebell/contract/contracts-document';

import { isSameCompiler } from '@rattlebell/contract/compilers';

import type {
  ComparedContracts,
  ContractChange,
  ContractsComparison,
  FunctionContractChange,
  TypeContractChange,
} from './contract-change.ts';

import { contractChangeTiers } from './contract-change.ts';
import { compareFunctions } from './function-changes.ts';
import { buildGenericKindsKey, buildGenericPositions, toPositionalText } from './generic-names.ts';
import { pairEntries } from './pair-entries.ts';
import { compareTypes } from './type-changes.ts';

type SubjectComparison<TChange> = {
  // Of each subject of the later version, in its order.
  currentChanges: TChange[];
  goneChanges: TChange[];
  unchangedCount: number;
};

const buildPositionalPath = (offered: OfferedFunction): string =>
{
  return JSON.stringify([
    toPositionalText(offered.path, buildGenericPositions(offered.generics)),
    buildGenericKindsKey(offered.generics),
  ]);
};

// null for a function no trait declares. The name of a trait holds its parameters, which can be renamed.
const buildTraitKey = (offered: OfferedFunction): string | null =>
{
  return offered.owner?.kind === 'trait'
    ? toPositionalText(offered.owner.trait, buildGenericPositions(offered.generics))
    : null;
};

const compareAllFunctions = (
  before: ComparedContracts,
  after: ComparedContracts,
): SubjectComparison<FunctionContractChange> =>
{
  const haveCompilersChanged = !isSameCompiler(before.compiler, after.compiler);
  // A document names a trait only as the owner of its functions.
  const traitKeysBefore = new Set(before.functions.map(buildTraitKey));
  const { current, gone } = pairEntries({
    before: before.functions,
    after: after.functions,
    // Two functions can share the path a person reads, and the one of the compiler names an impl by its parameters.
    pairKeys: [
      (offered) => JSON.stringify([offered.path, offered.compilerPath]),
      (offered) => offered.path,
      buildPositionalPath,
    ],
  });
  const changesByFunction = current.map((pair): FunctionContractChange[] =>
  {
    if (pair.before !== null)
    {
      return compareFunctions({
        before: pair.before,
        after: pair.after,
        haveCompilersChanged: haveCompilersChanged,
      }).map((change) => ({ subject: 'function', path: pair.after.path, ...change }));
    }

    const traitKey = buildTraitKey(pair.after);
    // Whoever implements the trait lacks the new function.
    const isNewInKnownTrait = traitKey !== null && traitKeysBefore.has(traitKey);

    return [{
      subject: 'function',
      path: pair.after.path,
      tier: isNewInKnownTrait ? 'unknown' : 'added',
      detail: { kind: 'added' },
      canStemFromCompilers: false,
    }];
  });

  return {
    currentChanges: changesByFunction.flat(),
    goneChanges: gone.map((offered) =>
    {
      return {
        subject: 'function',
        path: offered.path,
        tier: 'breaking',
        detail: { kind: 'removed' },
        canStemFromCompilers: false,
      };
    }),
    unchangedCount: changesByFunction.filter((changes) => changes.length === 0).length,
  };
};

const compareAllTypes = (
  before: ComparedContracts,
  after: ComparedContracts,
): SubjectComparison<TypeContractChange> =>
{
  const haveCompilersChanged = !isSameCompiler(before.compiler, after.compiler);
  const { current, gone } = pairEntries({
    before: before.types,
    after: after.types,
    // It names no parameter, so a renamed one changes no path.
    pairKeys: [(offered) => offered.path],
  });
  const changesByType = current.map((pair): TypeContractChange[] =>
  {
    if (pair.before !== null)
    {
      return compareTypes({
        before: pair.before,
        after: pair.after,
        haveCompilersChanged: haveCompilersChanged,
      }).map((change) => ({ subject: 'type', path: pair.after.path, ...change }));
    }

    return [{
      subject: 'type',
      path: pair.after.path,
      tier: 'added',
      detail: { kind: 'added' },
      canStemFromCompilers: false,
    }];
  });

  return {
    currentChanges: changesByType.flat(),
    goneChanges: gone.map((offered) =>
    {
      return {
        subject: 'type',
        path: offered.path,
        // The compiler lists a type only where a signature names it, so the package can offer it still.
        tier: 'unknown',
        detail: { kind: 'removed' },
        canStemFromCompilers: false,
      };
    }),
    unchangedCount: changesByType.filter((changes) => changes.length === 0).length,
  };
};

export const compareContracts = (before: ComparedContracts, after: ComparedContracts): ContractsComparison =>
{
  const functions = compareAllFunctions(before, after);
  const types = compareAllTypes(before, after);
  const changes: ContractChange[] = [
    ...functions.currentChanges,
    ...types.currentChanges,
    ...functions.goneChanges,
    ...types.goneChanges,
  ];

  return {
    changes: contractChangeTiers.flatMap((tier) => changes.filter((change) => change.tier === tier)),
    unchangedFunctionCount: functions.unchangedCount,
    unchangedTypeCount: types.unchangedCount,
  };
};
