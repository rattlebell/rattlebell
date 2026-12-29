import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { Mutant, MutantOutcome, MutateResult, SettledMutant, UnmutatedFunction } from './mutant.ts';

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

export const buildMutateResult = (params: {
  name: PackageName;
  version: Version;
  // Of the selected functions, in the order of the source.
  mutants: Mutant[];
  // Those among them that --max-mutants let in.
  chosenMutants: Mutant[];
  settledMutants: SettledMutant[];
  unmutatedFunctions: UnmutatedFunction[];
  isInterrupted: boolean;
  failsOnSurvivors: boolean;
}): MutateResult =>
{
  const outcomes = new Map(params.settledMutants.map((settled) => [settled.mutant, settled.outcome]));

  return {
    name: params.name,
    version: params.version,
    mutants: params.mutants.map((mutant) =>
    {
      return {
        functionPath: mutant.mutatedFunction.path,
        place: mutant.place,
        kind: mutant.kind,
        original: mutant.original,
        replacement: mutant.replacement,
        outcome: outcomes.get(mutant) ?? null,
      };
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

// How a shell names the end of a process by a SIGINT.
const INTERRUPTED_EXIT_STATUS = 130;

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
