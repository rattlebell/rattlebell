import type {
  CheckAnswer,
  CheckIdentity,
  CheckProvenance,
  CheckResultDocument,
  UnprovedGoal,
} from '@rattlebell/contract/checks';

import type { ProverOutput } from './prover-job.ts';

import { checkResultDocumentSchema } from '@rattlebell/contract/checks';
import { PLATFORM_CHECK_RESULT_MAX_BYTES } from '@rattlebell/contract/limits';
import { buildNoVerdictAnswer } from '@rattlebell/contract/reported-text';

// The timeout is the one of the check.
export const proverOutputToCheckAnswer = (output: ProverOutput, timeoutSeconds: number): CheckAnswer =>
{
  switch (output.kind)
  {
    case 'answered':
      return output.answer;
    case 'timed-out':
      return { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: timeoutSeconds } };
    case 'failed':
      return buildNoVerdictAnswer(output.reason);
  }
};

const getJsonByteCount = (value: unknown): number =>
{
  return Buffer.byteLength(JSON.stringify(value));
};

const cutGoals = (goals: UnprovedGoal[], maxBytes: number): UnprovedGoal[] =>
{
  let goalsBytes = 0;
  const overflowIndex = goals.findIndex((goal) =>
  {
    // The comma after it counts too.
    goalsBytes += getJsonByteCount(goal) + 1;

    return goalsBytes > maxBytes;
  });

  return overflowIndex === -1 ? goals : goals.slice(0, overflowIndex);
};

// Lists as many goals as fit the bound of a result; the goals are the one part of an answer that can pass it.
export const buildResultDocument = (params: {
  identity: CheckIdentity;
  provenance: CheckProvenance;
  answer: CheckAnswer;
}): CheckResultDocument =>
{
  const document: CheckResultDocument = {
    formatVersion: 2,
    name: params.identity.name,
    version: params.identity.version,
    compiler: params.identity.compiler,
    provenance: params.provenance,
    answer: params.answer,
  };

  if (params.answer.state !== 'refused' || params.answer.cause.kind !== 'goals-unproved')
  {
    return checkResultDocumentSchema.parse(document);
  }

  const cause = params.answer.cause;
  const withoutGoals = { ...document, answer: { state: 'refused', cause: { ...cause, goals: [] } } };
  const goals = cutGoals(cause.goals, PLATFORM_CHECK_RESULT_MAX_BYTES - getJsonByteCount(withoutGoals));

  return checkResultDocumentSchema.parse({
    ...document,
    answer: { state: 'refused', cause: { ...cause, goals: goals } },
  });
};
