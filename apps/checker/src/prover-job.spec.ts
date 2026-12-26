import type { CheckAnswer } from '@rattlebell/contract/checks';

import { describe, expect, it } from 'vitest';

import { acceptedAnswer } from './checked-packages.fixtures.ts';
import { parseProverAnswer } from './prover-job.ts';

describe('parseProverAnswer', () =>
{
  it.each<CheckAnswer>([
    acceptedAnswer,
    { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 3600 } },
  ])('reads the one line of an answer that is $state', (answer) =>
  {
    expect(parseProverAnswer([JSON.stringify(answer)])).toEqual(answer);
  });

  it('drops what a line says beside the answer, such as a provenance', () =>
  {
    const line = JSON.stringify({ ...acceptedAnswer, provenance: { bellVersion: '9.9.9' } });

    expect(parseProverAnswer([line])).toEqual(acceptedAnswer);
  });

  it.each([
    { title: 'more than the runner reads', stdoutLines: null, reason: 'printed more than the runner reads' },
    { title: 'nothing', stdoutLines: [], reason: 'printed 0 lines, not one' },
    {
      title: 'a line of a package beside the answer',
      stdoutLines: [JSON.stringify(acceptedAnswer), 'hello'],
      reason: 'printed 2 lines, not one',
    },
    { title: 'no JSON', stdoutLines: ['accepted'], reason: 'printed no answer' },
    {
      title: 'no verdict with an empty reason',
      stdoutLines: [JSON.stringify({ state: 'undecided', cause: { kind: 'no-verdict', message: '' } })],
      reason: 'printed no answer',
    },
    {
      title: 'an answer the contract does not know',
      stdoutLines: [JSON.stringify({ state: 'accepted', cause: { kind: 'trusted' } })],
      reason: 'printed no answer',
    },
  ])('answers no verdict for $title', (testCase) =>
  {
    expect(parseProverAnswer(testCase.stdoutLines)).toEqual({
      state: 'undecided',
      cause: { kind: 'no-verdict', message: `the prover process ${testCase.reason}` },
    });
  });
});
