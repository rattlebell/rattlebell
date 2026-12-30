import type { CheckAnswer } from './checks.ts';

import { z } from 'zod';

import { buildProofAnswerSchema, checkAnswerSchema, checkProvenanceSchema, unprovedGoalSchema } from './checks.ts';
import { buildCommandJsonDocumentSchema } from './command-json.ts';
import { compilerIdentitySchema } from './compilers.ts';
import { versionIdentitySchema } from './version-identity.ts';

// Values for which the facts known at a goal hold and the goal does not. They can include values no run ever reaches.
const breakingValuesSchema = z.object({
  values: z.array(z.object({ name: z.string(), value: z.string() })).min(1),
  caveat: z.string().nullable(),
});

export type BreakingValues = z.infer<typeof breakingValuesSchema>;

const knownFactSchema = z.object({ name: z.string(), text: z.string() });

export type KnownFact = z.infer<typeof knownFactSchema>;

const proofPasteSchema = z.object({
  // An answer to the goal, a tactic for all goals, invariants to fill in, or a text about which nothing more is known.
  purpose: z.enum(['answer', 'default-tactic', 'invariants', 'other']),
  // Relative to the package. In a folder any module will do.
  destination: z.object({ kind: z.enum(['file', 'folder']), path: z.string().min(1) }),
  text: z.string(),
});

export type ProofPaste = z.infer<typeof proofPasteSchema>;

// Only bell prove gives these details. An absent field means the tool gave no hint in a form the adapter knows.
// An empty list or a null value says that the tool named none.
const goalDetailsSchema = z.object({
  brokenBy: breakingValuesSchema.nullable().optional(),
  facts: z.array(knownFactSchema).optional(),
  // What the author has to give, such as a loop invariant, and the type it must have.
  givens: z.array(z.object({ name: z.string(), type: z.string() })).optional(),
  notes: z.array(z.string()).optional(),
  pastes: z.array(proofPasteSchema).optional(),
});

export type GoalDetails = z.infer<typeof goalDetailsSchema>;

const openGoalSchema = unprovedGoalSchema.extend(goalDetailsSchema.shape);

export type OpenGoal = z.infer<typeof openGoalSchema>;

const detailedAnswerSchema = buildProofAnswerSchema(openGoalSchema);

export type DetailedAnswer = z.infer<typeof detailedAnswerSchema>;

// Error counts across the steps that stopped listing errors. A single error may hold several goals.
const truncatedErrorsSchema = z.object({
  found: z.int().positive(),
  // Null where the compiler gave only the total.
  listed: z.int().nonnegative().nullable(),
});

export type TruncatedErrors = z.infer<typeof truncatedErrorsSchema>;

const proofFields = {
  // The paths of the last package are relative to this folder. Older versions of bell did not write it.
  projectFolder: z.string().min(1).optional(),
  truncatedErrors: truncatedErrorsSchema.optional(),
};

// In both commands each package follows the packages it depends on. Only bell check gives a verdict and its provenance.
export const checkCommandResultSchema = z.object({
  ...proofFields,
  compiler: compilerIdentitySchema,
  provenance: checkProvenanceSchema,
  packages: z.array(versionIdentitySchema.extend({ answer: checkAnswerSchema })).min(1),
});

export const proveCommandResultSchema = z.object({
  ...proofFields,
  packages: z.array(versionIdentitySchema.extend({ answer: detailedAnswerSchema })).min(1),
});

export type CheckCommandResult = z.infer<typeof checkCommandResultSchema>;
export type ProveCommandResult = z.infer<typeof proveCommandResultSchema>;

export const checkCommandJsonDocumentSchema = buildCommandJsonDocumentSchema(checkCommandResultSchema);
export const proveCommandJsonDocumentSchema = buildCommandJsonDocumentSchema(proveCommandResultSchema);

export type CheckCommandJsonDocument = z.infer<typeof checkCommandJsonDocumentSchema>;
export type ProveCommandJsonDocument = z.infer<typeof proveCommandJsonDocumentSchema>;

type ProofAnswers = Pick<CheckCommandResult, 'packages'>;

export const getCheckExitStatus = ({ packages }: ProofAnswers): 0 | 2 | 3 =>
{
  if (packages.some(({ answer }) => answer.state === 'refused'))
  {
    return 2;
  }

  return packages.every(({ answer }) => answer.state === 'accepted') ? 0 : 3;
};

// A proof stopped for a cause other than an open goal of this package or a dependency.
export const isStoppedProof = ({ answer }: { answer: CheckAnswer; }): boolean =>
{
  switch (answer.state)
  {
    case 'accepted':
      return false;
    case 'refused':
      return answer.cause.kind === 'source-rejected';
    case 'undecided':
      return answer.cause.kind !== 'not-reached';
    case 'uncheckable':
      return true;
  }
};

export const getProveExitStatus = (result: ProofAnswers): 0 | 1 | 2 =>
{
  if (result.packages.some(isStoppedProof))
  {
    return 1;
  }

  return getCheckExitStatus(result) === 0 ? 0 : 2;
};
