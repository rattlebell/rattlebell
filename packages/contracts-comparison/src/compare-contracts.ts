import type { OfferedFunction, OfferedType } from '@rattlebell/contract/contracts-document';

import { isSameCompiler } from '@rattlebell/contract/compilers';

import type {
  ComparedContracts,
  ContractChange,
  ContractChangeOf,
  ContractChangeTier,
  ContractsComparison,
  FunctionChangeDetail,
  JudgedChange,
  SubjectChangeRemoved,
  TypeChangeDetail,
} from './contract-change.ts';

import { contractChangeTiers } from './contract-change.ts';
import { compareFunctions } from './function-changes.ts';
import { buildGenericKindsKey, buildGenericPositions, toPositionalText } from './generic-names.ts';
import { pairEntries } from './pair-entries.ts';
import { compareTypes } from './type-changes.ts';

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

type SubjectComparison<TChange> = {
  // Of each subject of the later version, in its order.
  currentChanges: TChange[];
  goneChanges: TChange[];
  unchangedCount: number;
};

const compareSubjects = <TSubject extends string, TOffered extends Pick<OfferedFunction, 'path' | 'place'>, TDetail>(
  params: {
    subject: TSubject;
    before: TOffered[];
    after: TOffered[];
    pairKeys: ((offered: TOffered) => string)[];
    comparePair: (before: TOffered, after: TOffered) => JudgedChange<TDetail>[];
    judgeNew: (offered: TOffered) => Pick<JudgedChange<TDetail>, 'tier' | 'detail'>;
    goneTier: ContractChangeTier;
  },
): SubjectComparison<ContractChangeOf<TSubject, TDetail | SubjectChangeRemoved>> =>
{
  const { current, gone } = pairEntries({ before: params.before, after: params.after, pairKeys: params.pairKeys });
  const changesBySubject = current.map(({ before, after }) =>
  {
    const changes = before === null
      ? [{ ...params.judgeNew(after), canStemFromCompilers: false }]
      : params.comparePair(before, after);

    // Keep the places while the two declarations are still paired. A path alone can name several functions.
    return changes.map((change) => ({
      subject: params.subject,
      path: after.path,
      beforePlace: before?.place ?? null,
      afterPlace: after.place,
      ...change,
    }));
  });

  return {
    currentChanges: changesBySubject.flat(),
    goneChanges: gone.map((offered) =>
    {
      return {
        subject: params.subject,
        path: offered.path,
        beforePlace: offered.place,
        afterPlace: null,
        tier: params.goneTier,
        detail: { kind: 'removed' },
        canStemFromCompilers: false,
      };
    }),
    unchangedCount: changesBySubject.filter((changes) => changes.length === 0).length,
  };
};

export const compareContracts = (before: ComparedContracts, after: ComparedContracts): ContractsComparison =>
{
  const haveCompilersChanged = !isSameCompiler(before.compiler, after.compiler);
  // A document names a trait only as the owner of its functions.
  const traitKeysBefore = new Set(before.functions.map(buildTraitKey));
  const functions = compareSubjects<'function', OfferedFunction, FunctionChangeDetail>({
    subject: 'function',
    before: before.functions,
    after: after.functions,
    // Two functions can share the path a person reads, and the one of the compiler names an impl by its parameters.
    pairKeys: [
      (offered) => JSON.stringify([offered.path, offered.compilerPath]),
      (offered) => offered.path,
      buildPositionalPath,
    ],
    comparePair: (functionBefore, functionAfter) =>
    {
      return compareFunctions({
        before: functionBefore,
        after: functionAfter,
        haveCompilersChanged: haveCompilersChanged,
      });
    },
    judgeNew: (offered) =>
    {
      const traitKey = buildTraitKey(offered);
      const isInKnownTrait = traitKey !== null && traitKeysBefore.has(traitKey);

      return {
        tier: isInKnownTrait ? 'unknown' : 'added',
        detail: { kind: 'added', isInKnownTrait: isInKnownTrait },
      };
    },
    goneTier: 'breaking',
  });
  const types = compareSubjects<'type', OfferedType, TypeChangeDetail>({
    subject: 'type',
    before: before.types,
    after: after.types,
    // It names no parameter, so a renamed one changes no path.
    pairKeys: [(offered) => offered.path],
    comparePair: (typeBefore, typeAfter) =>
    {
      return compareTypes({ before: typeBefore, after: typeAfter, haveCompilersChanged: haveCompilersChanged });
    },
    judgeNew: () => ({ tier: 'added', detail: { kind: 'added' } }),
    // The compiler lists a type only where a signature names it, so the package can offer it still.
    goneTier: 'unknown',
  });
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
