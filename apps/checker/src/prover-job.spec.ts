import { describe, expect, it } from 'vitest';

import { parseProverOutput } from './prover-job.ts';

const acceptedAnswer = {
  state: 'accepted',
  cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } },
};

describe('parseProverOutput', () =>
{
  it.each([
    { kind: 'answered', answer: acceptedAnswer },
    { kind: 'timed-out' },
    { kind: 'failed', reason: 'the tarball of acme__parser 1.4.0 holds no valid rattlebell.json' },
  ])('reads the one line of an output that is $kind', (output) =>
  {
    expect(parseProverOutput([JSON.stringify(output)])).toEqual(output);
  });

  it('drops what a line says beside the answer, such as a provenance', () =>
  {
    const line = JSON.stringify({ kind: 'answered', answer: acceptedAnswer, provenance: { bellVersion: '9.9.9' } });

    expect(parseProverOutput([line])).toEqual({ kind: 'answered', answer: acceptedAnswer });
  });

  it.each([
    { title: 'more than the runner reads', stdoutLines: null, reason: 'printed more than the runner reads' },
    { title: 'nothing', stdoutLines: [], reason: 'printed 0 lines, not one' },
    {
      title: 'a line of a package beside the answer',
      stdoutLines: [JSON.stringify({ kind: 'answered', answer: acceptedAnswer }), 'hello'],
      reason: 'printed 2 lines, not one',
    },
    { title: 'no JSON', stdoutLines: ['accepted'], reason: 'printed no answer' },
    {
      title: 'a failure with an empty reason',
      stdoutLines: [JSON.stringify({ kind: 'failed', reason: '' })],
      reason: 'printed no answer',
    },
    {
      title: 'an answer the contract does not know',
      stdoutLines: [JSON.stringify({ kind: 'answered', answer: { state: 'accepted', cause: { kind: 'trusted' } } })],
      reason: 'printed no answer',
    },
  ])('fails for $title', (testCase) =>
  {
    expect(parseProverOutput(testCase.stdoutLines)).toEqual({
      kind: 'failed',
      reason: `the prover process ${testCase.reason}`,
    });
  });
});
