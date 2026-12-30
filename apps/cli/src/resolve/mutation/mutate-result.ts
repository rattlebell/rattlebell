import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type {
  ListedMutant,
  Mutant,
  MutantOutcome,
  MutateResult,
  MutationList,
  SettledMutant,
  UnmutatedFunction,
} from './mutant.ts';

import { INTERRUPTED_EXIT_STATUS } from '../../lib/interrupted-exit-status.ts';

const findStopCause = (params: {
  mutants: Mutant[];
  chosenMutants: Mutant[];
  outcomes: Map<Mutant, MutantOutcome>;
  isInterrupted: boolean;
}): MutateResult['stoppedBy'] =>
{
  // A run settles every chosen mutant unless the person or the time ends it, since an error leaves no result.
  if (params.chosenMutants.some((mutant) => !params.outcomes.has(mutant)))
  {
    return params.isInterrupted ? 'interrupt' : 'timeout';
  }

  return params.chosenMutants.length < params.mutants.length ? 'max-mutants' : null;
};

export type MutationSelection = {
  projectFolder: string;
  name: PackageName;
  version: Version;
  // Of the selected functions, in the order of the source.
  mutants: Mutant[];
  // Those among them that --max-mutants let in.
  chosenMutants: Mutant[];
  unmutatedFunctions: UnmutatedFunction[];
};

const describeMutant = (mutant: Mutant): ListedMutant =>
{
  return {
    functionPath: mutant.mutatedFunction.path,
    place: mutant.place,
    kind: mutant.kind,
    original: mutant.original,
    replacement: mutant.replacement,
  };
};

export const buildMutationList = (selection: MutationSelection): MutationList =>
{
  return {
    listed: true,
    projectFolder: selection.projectFolder,
    name: selection.name,
    version: selection.version,
    availableCount: selection.mutants.length,
    mutants: selection.chosenMutants.map(describeMutant),
    unmutatedFunctions: selection.unmutatedFunctions,
  };
};

export const buildMutateResult = (
  params: MutationSelection & {
    settledMutants: SettledMutant[];
    isInterrupted: boolean;
    failsOnSurvivors: boolean;
  },
): MutateResult =>
{
  const outcomes = new Map(params.settledMutants.map((settled) => [settled.mutant, settled.outcome]));

  return {
    projectFolder: params.projectFolder,
    name: params.name,
    version: params.version,
    mutants: params.mutants.map((mutant) =>
    {
      return { ...describeMutant(mutant), outcome: outcomes.get(mutant) ?? null };
    }),
    unmutatedFunctions: params.unmutatedFunctions,
    stoppedBy: findStopCause({
      mutants: params.mutants,
      chosenMutants: params.chosenMutants,
      outcomes: outcomes,
      isInterrupted: params.isInterrupted,
    }),
    failsOnSurvivors: params.failsOnSurvivors,
  };
};

// 2 says that a mutant survived, 3 that none did but one is undecided or was left untried for the time. Mutants beyond
// --max-mutants, which the caller chose, change nothing, and neither does one that does not compile.
export const getMutateExitStatus = (result: MutateResult): number =>
{
  const states = result.mutants.map((mutant) => mutant.outcome?.state);

  if (result.stoppedBy === 'interrupt')
  {
    return INTERRUPTED_EXIT_STATUS;
  }

  if (!result.failsOnSurvivors)
  {
    return 0;
  }

  if (states.includes('survived'))
  {
    return 2;
  }

  return states.includes('undecided') || result.stoppedBy === 'timeout' ? 3 : 0;
};
