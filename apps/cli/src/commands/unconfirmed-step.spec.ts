import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { AskPerson } from '../command.ts';

import { buildNote, buildStatus } from '../output/blocks.ts';
import { getSpecError } from '../testing/bell-result.ts';
import { buildSpecPerson } from '../testing/command-context.ts';
import { confirmStep, isYesAnswer } from './unconfirmed-step.ts';

const confirmSpecStep = (askPerson: AskPerson | null): Promise<BellResult<null>> =>
{
  return confirmStep({
    askPerson: askPerson,
    question: {
      blocks: [buildStatus({ state: 'attention', title: 'serve is new here' }), buildNote('It runs with your rights')],
      question: 'Run it? [y/N]',
    },
    isConfirming: isYesAnswer,
    expectedAnswer: 'yes',
    step: 'the run of serve',
    confirmation: 'Run the command again with --yes.',
  });
};

describe('confirmStep', () =>
{
  it.each(['y', 'yes', ' YES '])('takes the answer "%s", and shows every block before the question', async (answer) =>
  {
    const person = buildSpecPerson(answer);

    expect(await confirmSpecStep(person.askPerson)).toEqual({ success: true, value: null });
    expect(person.questions).toHaveLength(1);
    expect(person.questions[0]).toMatch(/serve is new here[^]*It runs with your rights[^]*Run it\? \[y\/N\]$/u);
  });

  it.each([
    { title: 'another answer', askPerson: buildSpecPerson('n').askPerson, cause: 'the answer was not yes' },
    { title: 'an empty line', askPerson: buildSpecPerson('').askPerson, cause: 'the answer was not yes' },
    {
      title: 'the end of the input',
      askPerson: buildSpecPerson(null).askPerson,
      cause: 'the input ended without an answer',
    },
    { title: 'no person', askPerson: null, cause: 'the command runs without a person at a terminal' },
  ])('answers confirmation-required for $title', async (testCase) =>
  {
    expect(getSpecError(await confirmSpecStep(testCase.askPerson))).toEqual({
      code: 'confirmation-required',
      message: `Nobody confirmed the run of serve, because ${testCase.cause}. Nothing was changed.`,
      fix: 'Run the command again with --yes. An AI agent stops here and leaves the answer to its user.',
    });
  });
});
