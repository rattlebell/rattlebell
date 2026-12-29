import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import type { AskPerson, CommandContext, PersonQuestion } from '../command.ts';

export const isYesAnswer = (answer: string): boolean =>
{
  return ['y', 'yes'].includes(answer.trim().toLowerCase());
};

type ConfirmStepParams = {
  // null where no person reads and answers, so nobody confirms.
  askPerson: AskPerson | null;
  question: PersonQuestion;
  isConfirming: (answer: string) => boolean;
  // The answer that confirms, as the error names it, such as "yes".
  expectedAnswer: string;
  // What the person confirms, such as "the change of the pin".
  step: string;
  // How a person confirms it, as a sentence.
  confirmation: string;
};

// null once a person confirmed the step.
const loadUnconfirmedCause = async (params: ConfirmStepParams): Promise<string | null> =>
{
  if (params.askPerson === null)
  {
    return 'the command runs without a person at a terminal';
  }

  const answer = await params.askPerson(params.question);

  if (answer === null)
  {
    return 'the input ended without an answer';
  }

  return params.isConfirming(answer) ? null : `the answer was not ${params.expectedAnswer}`;
};

// Asks a person for a step before the command changes anything, and ends the command where nobody confirms it.
export const confirmStep = async (params: ConfirmStepParams): Promise<BellResult<null>> =>
{
  const cause = await loadUnconfirmedCause(params);

  if (cause === null)
  {
    return { success: true, value: null };
  }

  return {
    success: false,
    error: {
      code: 'confirmation-required',
      message: `Nobody confirmed ${params.step}, because ${cause}. Nothing was changed.`,
      fix: `${params.confirmation} An AI agent stops here and leaves the answer to its user.`,
    },
  };
};

// For a step the call itself asks for: a person at a terminal can still stop it, and a run without one says what it does
// and goes on.
export const reviewStep = async (
  params: Pick<ConfirmStepParams, 'question' | 'step' | 'confirmation'> & {
    context: Pick<CommandContext, 'askPerson' | 'report'>;
    // What the question shows, as the notice of a run without a person.
    noticeText: string;
  },
): Promise<BellResult<null>> =>
{
  if (params.context.askPerson === null)
  {
    params.context.report({ kind: 'notice', text: params.noticeText });

    return { success: true, value: null };
  }

  return await confirmStep({
    askPerson: params.context.askPerson,
    question: params.question,
    isConfirming: isYesAnswer,
    expectedAnswer: 'yes',
    step: params.step,
    confirmation: params.confirmation,
  });
};

// The end of a command whose project files changed after it showed what its step does, so a yes no longer covers it.
export const buildChangedProjectError = (params: {
  // What the command showed, as the start of a sentence, such as "The proof that failed".
  shown: string;
  // What changed meanwhile, as a clause.
  change: string;
  fix: string;
}): BellError =>
{
  return {
    code: 'confirmation-required',
    message:
      `The project changed while the command ran: ${params.change}. ${params.shown} may differ now, so the command wrote neither ${MANIFEST_FILE_NAME} nor ${LOCKFILE_FILE_NAME}.`,
    fix: params.fix,
  };
};
