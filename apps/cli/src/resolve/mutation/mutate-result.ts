import type {
  ListedMutant,
  MutantOutcome,
  MutateResult,
  MutationList,
  MutationReport,
} from '@rattlebell/contract/mutate-command';

import type { Mutant, SettledMutant } from './mutant.ts';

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
  report: MutationReport;
  // Of this shard, in the order of the source.
  mutants: Mutant[];
  // Those among them that --max-mutants let in.
  chosenMutants: Mutant[];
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
    ...selection.report,
    availableCount: selection.mutants.length,
    mutants: selection.chosenMutants.map(describeMutant),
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
    ...params.report,
    mutants: params.mutants.map((mutant) =>
    {
      return { ...describeMutant(mutant), outcome: outcomes.get(mutant) ?? null };
    }),
    stoppedBy: findStopCause({
      mutants: params.mutants,
      chosenMutants: params.chosenMutants,
      outcomes: outcomes,
      isInterrupted: params.isInterrupted,
    }),
    failsOnSurvivors: params.failsOnSurvivors,
  };
};
