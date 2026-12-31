import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { AskPerson, CommandEvent } from '../command.ts';

import { buildNote, buildStatus } from '../output/blocks.ts';
import { getSpecError } from '../testing/bell-result.ts';
import { buildSpecPerson } from '../testing/command-context.ts';
import { askForAnswer, confirmStep, isYesAnswer, reviewStep } from './unconfirmed-step.ts';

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

describe('askForAnswer', () =>
{
  const askSpecSize = (askPerson: AskPerson | null): Promise<BellResult<number>> =>
  {
    return askForAnswer({
      askPerson: askPerson,
      question: { blocks: [], question: 'How many?' },
      parseAnswer: (answer) => /^\d+$/u.test(answer) ? Number(answer) : null,
      expectedAnswer: 'a number',
      step: 'the size',
      confirmation: 'Run the command again with --size.',
    });
  };

  it('answers what the parse makes of the answer, a falsy value included', async () =>
  {
    expect(await askSpecSize(buildSpecPerson('12').askPerson)).toEqual({ success: true, value: 12 });
    expect(await askSpecSize(buildSpecPerson('0').askPerson)).toEqual({ success: true, value: 0 });
  });

  it('names the expected answer where the parse takes none', async () =>
  {
    expect(getSpecError(await askSpecSize(buildSpecPerson('many').askPerson)).message).toBe(
      'Nobody confirmed the size, because the answer was not a number. Nothing was changed.',
    );
  });
});

const reviewSpecStep = async (askPerson: AskPerson | null): Promise<{
  reviewed: BellResult<null>;
  events: CommandEvent[];
}> =>
{
  const events: CommandEvent[] = [];
  const reviewed = await reviewStep({
    context: { askPerson: askPerson, report: (event) => events.push(event) },
    question: { blocks: [buildNote('json moves to 1.2.0')], question: 'Install it? [y/N]' },
    step: 'the move of json',
    confirmation: 'Run the command again at a terminal.',
  });

  return { reviewed: reviewed, events: events };
};

describe('reviewStep', () =>
{
  it('goes on without a person, and shows what one reads before the question, without the question', async () =>
  {
    expect(await reviewSpecStep(null)).toEqual({
      reviewed: { success: true, value: null },
      events: [{ kind: 'block-notice', blocks: [buildNote('json moves to 1.2.0')] }],
    });
  });

  it('asks a person, and gives no notice beside the question', async () =>
  {
    const person = buildSpecPerson('y');

    expect(await reviewSpecStep(person.askPerson)).toEqual({ reviewed: { success: true, value: null }, events: [] });
    expect(person.questions).toHaveLength(1);
  });

  it('ends the step on another answer than yes', async () =>
  {
    const { reviewed } = await reviewSpecStep(buildSpecPerson('n').askPerson);

    expect(getSpecError(reviewed)).toMatchObject({
      code: 'confirmation-required',
      message: 'Nobody confirmed the move of json, because the answer was not yes. Nothing was changed.',
    });
  });
});
