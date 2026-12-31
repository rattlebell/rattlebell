import type { MutantOutcome, MutateResult } from '@rattlebell/contract/mutate-command';

import { mutateCommandJsonDocumentSchema } from '@rattlebell/contract/mutate-command';
import { describe, expect, it } from 'vitest';

import { describeMutation } from './project-mutation.ts';

const place = { path: 'src/lib.rt', line: 6, column: 3 };
const caught: MutantOutcome = { state: 'caught', message: 'a goal is open', place: null };
const rejected: MutantOutcome = { state: 'not-compiled', message: 'expected u8' };

const findings = (
  outcomes: (MutantOutcome | null)[],
  stoppedBy: MutateResult['stoppedBy'] = null,
  path = place.path,
) =>
{
  const document = mutateCommandJsonDocumentSchema.parse({
    ok: true,
    result: {
      projectFolder: '/work',
      name: 'app',
      version: '1.0.0',
      unmutatedFunctions: [],
      mutants: outcomes.map((outcome) => ({
        functionPath: 'app::scale',
        place: { ...place, path: path },
        kind: 'arithmetic',
        original: '*',
        replacement: '/',
        outcome: outcome,
      })),
      stoppedBy: stoppedBy,
      failsOnSurvivors: false,
    },
  });

  if (!document.ok || document.result.listed === true)
  {
    throw new Error('Expected a run.');
  }

  return describeMutation(document.result);
};

describe('describeMutation', () =>
{
  it('warns of each change the proof accepted or could not decide, and leaves the others out', () =>
  {
    expect(findings([caught, { state: 'survived' }, rejected, { state: 'undecided', message: 'the try timed out' }]))
      .toEqual([
        {
          code: 'survived-mutation',
          isError: false,
          message: 'In app::scale, `*` became `/`.\n'
            + 'The proof accepted this change. Check whether it alters the behavior you want.',
          place: place,
        },
        {
          code: 'undecided-mutation',
          isError: false,
          message: 'In app::scale, `*` became `/`.\n'
            + 'The run could not decide whether the contract catches this change: the try timed out',
          place: place,
        },
      ]);
  });

  it('finds nothing where every change that compiled was caught', () =>
  {
    expect(findings([caught, rejected])).toEqual([]);
  });

  it('never reads a run that tried nothing, or not everything, as a clean one', () =>
  {
    expect(findings([])).toMatchObject([{ code: 'no-mutations', place: null }]);
    expect(findings([rejected, rejected])).toMatchObject([{ code: 'no-compiled-mutations', place: null }]);
    expect(findings([caught, null, null], 'timeout')).toMatchObject([{
      code: 'untried-mutations',
      message: 'Time ran out with 2 of 3 changes untried. Run bell mutate on fewer functions in the terminal.',
      place: null,
    }]);
  });

  it('leaves a change outside the project in Output', () =>
  {
    expect(findings([{ state: 'survived' }], null, 'C:\\lib.rt')).toMatchObject([{
      code: 'survived-mutation',
      place: null,
    }]);
  });
});
