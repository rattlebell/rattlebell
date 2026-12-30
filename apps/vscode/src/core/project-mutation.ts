import type { MutateResult } from '@rattlebell/contract/mutate-command';

import { removeUnseenCharacters, toOneLine } from '@rattlebell/contract/foreign-text';
import { formatMutantEdit, SURVIVED_MUTANT_ADVICE } from '@rattlebell/contract/mutate-command';
import { cutMessage } from '@rattlebell/contract/reported-text';

import type { ProjectProblem } from './project-problem.ts';

import { localPlace } from './project-problem.ts';

const buildNote = (code: string, message: string): ProjectProblem =>
{
  return { code: code, isError: false, message: message, place: null };
};

// What the run as a whole leaves open. Without it, a run that tried nothing reads like one that caught everything.
const listRunNotes = ({ mutants, stoppedBy }: MutateResult): ProjectProblem[] =>
{
  if (mutants.length === 0)
  {
    return [buildNote('no-mutations', 'No function has both a contract and a body that bell can change.')];
  }

  const untriedCount = mutants.filter((mutant) => mutant.outcome === null).length;

  if (stoppedBy !== null)
  {
    const cause = stoppedBy === 'timeout' ? 'Time ran out' : 'The run stopped';

    return [buildNote(
      'untried-mutations',
      `${cause} with ${untriedCount} of ${mutants.length} changes untried. Run bell mutate on fewer functions in the terminal.`,
    )];
  }

  return mutants.every((mutant) => mutant.outcome?.state === 'not-compiled')
    ? [buildNote('no-compiled-mutations', 'No change compiled, so the run says nothing about the contracts.')]
    : [];
};

export const describeMutation = (result: MutateResult): ProjectProblem[] =>
{
  const findings = result.mutants.flatMap((mutant): ProjectProblem[] =>
  {
    const { outcome } = mutant;

    if (outcome?.state !== 'survived' && outcome?.state !== 'undecided')
    {
      return [];
    }

    const explanation = outcome.state === 'survived'
      ? SURVIVED_MUTANT_ADVICE
      : `The run could not decide whether the contract catches this change: ${outcome.message}`;

    return [{
      code: `${outcome.state}-mutation`,
      isError: false,
      message: removeUnseenCharacters(
        cutMessage(`In ${toOneLine(mutant.functionPath)}, ${formatMutantEdit(mutant)}.\n${explanation}`),
      ),
      place: localPlace(mutant.place),
    }];
  });

  return [...findings, ...listRunNotes(result)];
};
