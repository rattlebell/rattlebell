import type {
  CheckAnswer,
  CheckedProgram,
  CheckIdentity,
  CheckProvenance,
  CheckResultDocument,
  UnprovedGoal,
} from '@rattlebell/contract/checks';
import type { ProgramName } from '@rattlebell/contract/names';

import { checkResultDocumentSchema } from '@rattlebell/contract/checks';
import { PLATFORM_CHECK_RESULT_MAX_BYTES } from '@rattlebell/contract/limits';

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
  // The saved ones.
  programs: CheckedProgram[];
  unsavedPrograms: ProgramName[];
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

  if (params.programs.length > 0)
  {
    document.programs = params.programs;
  }

  if (params.unsavedPrograms.length > 0)
  {
    document.unsavedPrograms = params.unsavedPrograms;
  }

  if (params.answer.state !== 'refused' || params.answer.cause.kind !== 'goals-unproved')
  {
    return checkResultDocumentSchema.parse(document);
  }

  const withoutGoals = { ...document, answer: { state: 'refused', cause: { ...params.answer.cause, goals: [] } } };
  const goals = cutGoals(params.answer.cause.goals, PLATFORM_CHECK_RESULT_MAX_BYTES - getJsonByteCount(withoutGoals));

  return checkResultDocumentSchema.parse({
    ...document,
    answer: { state: 'refused', cause: { ...params.answer.cause, goals: goals } },
  });
};
