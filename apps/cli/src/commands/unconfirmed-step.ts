import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import type { AskPerson, CommandContext, PersonQuestion } from '../command.ts';

export const isYesAnswer = (answer: string): boolean =>
{
  return ['y', 'yes'].includes(answer.trim().toLowerCase());
};

type StepQuestion = {
  // null where no person reads and answers, so nobody confirms.
  askPerson: AskPerson | null;
  question: PersonQuestion;
  // The answers the step takes, as the error names them, such as "yes".
  expectedAnswer: string;
  // What the person confirms, such as "the change of the pin".
  step: string;
  // How a person confirms it, as a sentence.
  confirmation: string;
};

type ConfirmStepParams = StepQuestion & { isConfirming: (answer: string) => boolean; };

const buildUnconfirmedError = (params: Pick<StepQuestion, 'step' | 'confirmation'>, cause: string): BellError =>
{
  return {
    code: 'confirmation-required',
    message: `Nobody confirmed ${params.step}, because ${cause}. Nothing was changed.`,
    fix: `${params.confirmation} An AI agent stops here and leaves the answer to its user.`,
  };
};

// Asks a person before the command changes anything, and ends the command where nobody gives an answer the step takes.
export const askForAnswer = async <TAnswer>(
  params: StepQuestion & {
    // null for an answer the step does not take.
    parseAnswer: (answer: string) => TAnswer | null;
  },
): Promise<BellResult<TAnswer>> =>
{
  if (params.askPerson === null)
  {
    return {
      success: false,
      error: buildUnconfirmedError(params, 'the command runs without a person at a terminal'),
    };
  }

  const answer = await params.askPerson(params.question);

  if (answer === null)
  {
    return { success: false, error: buildUnconfirmedError(params, 'the input ended without an answer') };
  }

  const parsed = params.parseAnswer(answer);

  if (parsed === null)
  {
    return { success: false, error: buildUnconfirmedError(params, `the answer was not ${params.expectedAnswer}`) };
  }

  return { success: true, value: parsed };
};

// The same for a step that takes a yes alone.
export const confirmStep = async (params: ConfirmStepParams): Promise<BellResult<null>> =>
{
  const confirmed = await askForAnswer({
    askPerson: params.askPerson,
    question: params.question,
    parseAnswer: (answer) => params.isConfirming(answer) ? true : null,
    expectedAnswer: params.expectedAnswer,
    step: params.step,
    confirmation: params.confirmation,
  });

  return confirmed.success ? { success: true, value: null } : confirmed;
};

// For a step the call itself asks for: a person at a terminal can still stop it, and a run without one shows what the
// person reads before they answer, and goes on.
export const reviewStep = async (
  params: Pick<ConfirmStepParams, 'question' | 'step' | 'confirmation'> & {
    context: Pick<CommandContext, 'askPerson' | 'report'>;
  },
): Promise<BellResult<null>> =>
{
  if (params.context.askPerson === null)
  {
    params.context.report({ kind: 'block-notice', blocks: params.question.blocks });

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
