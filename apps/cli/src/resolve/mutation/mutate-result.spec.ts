import { describe, expect, it } from 'vitest';

import type { MutantOutcome, MutateResult } from '@rattlebell/contract/mutate-command';

import { getMutateExitStatus } from '@rattlebell/contract/mutate-command';
import { versionSchema } from '@rattlebell/contract/versions';

import { buildSpecMutant, specRootName } from './mutant.fixtures.ts';
import { buildMutateResult } from './mutate-result.ts';

const caught: MutantOutcome = { state: 'caught', message: 'returns', place: null };
const undecided: MutantOutcome = { state: 'undecided', message: 'the timeout' };
const mutants = [buildSpecMutant('a', 1), buildSpecMutant('b', 2), buildSpecMutant('c', 3)];

// Settles the first mutants by the outcomes; --max-mutants let in the first ones up to the count.
const buildSpecResult = (
  outcomes: MutantOutcome[],
  options: { chosenCount?: number; isInterrupted?: boolean; } = {},
): MutateResult =>
{
  return buildMutateResult({
    report: {
      projectFolder: '/work/geometry',
      name: specRootName,
      version: versionSchema.parse('1.0.0'),
      unmutatedFunctions: [],
    },
    mutants: mutants,
    chosenMutants: mutants.slice(0, options.chosenCount ?? mutants.length),
    settledMutants: mutants.flatMap((mutant, index) =>
    {
      const outcome = outcomes[index];

      return outcome === undefined ? [] : [{ mutant: mutant, outcome: outcome }];
    }),
    isInterrupted: options.isInterrupted ?? false,
    failsOnSurvivors: true,
  });
};

it('joins each mutant with its outcome, in the order of the source', () =>
{
  const result = buildSpecResult([caught, { state: 'survived' }]);

  expect(result.mutants.map((mutant) => [mutant.functionPath, mutant.outcome])).toEqual([
    ['geometry::a', caught],
    ['geometry::b', { state: 'survived' }],
    ['geometry::c', null],
  ]);
});

describe('the cause of untried mutants and the exit status', () =>
{
  const survived: MutantOutcome = { state: 'survived' };

  it.each([
    { title: 'all are caught', result: buildSpecResult([caught, caught, caught]), stoppedBy: null, status: 0 },
    { title: 'one survived', result: buildSpecResult([undecided, survived]), stoppedBy: 'timeout', status: 2 },
    { title: 'one is undecided', result: buildSpecResult([caught, undecided, caught]), stoppedBy: null, status: 3 },
    { title: 'the time ran out', result: buildSpecResult([caught]), stoppedBy: 'timeout', status: 3 },
    {
      title: 'the count left some out',
      result: buildSpecResult([caught], { chosenCount: 1, isInterrupted: true }),
      stoppedBy: 'max-mutants',
      status: 0,
    },
    {
      title: 'an interrupt came first',
      result: buildSpecResult([survived], { chosenCount: 2, isInterrupted: true }),
      stoppedBy: 'interrupt',
      status: 130,
    },
  ])('are $stoppedBy and $status where $title', ({ result, stoppedBy, status }) =>
  {
    expect(result.stoppedBy).toBe(stoppedBy);
    expect(getMutateExitStatus(result)).toBe(status);
    expect(getMutateExitStatus({ ...result, failsOnSurvivors: false })).toBe(status === 130 ? 130 : 0);
  });
});
