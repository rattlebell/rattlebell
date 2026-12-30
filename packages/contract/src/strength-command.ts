import { z } from 'zod';

import { sourcePlaceSchema } from './checks.ts';
import { buildCommandJsonDocumentSchema } from './command-json.ts';
import { packageNameSchema } from './names.ts';

// Two outcomes the compiler checked against the same contract and inputs.
export const strengthWitnessSchema = z.object({
  inputs: z.string(),
  first: z.string().min(1),
  second: z.string().min(1),
});

const functionSchema = z.object({
  name: z.string().min(1),
  place: sourcePlaceSchema,
  total: z.boolean(),
  // The author's reason for leaving the outcome open to a choice.
  markedLoose: z.string().trim().min(1).nullable(),
});

const functionStrengthSchema = z.discriminatedUnion('verdict', [
  functionSchema.extend({ verdict: z.literal('fixed') }),
  functionSchema.extend({ verdict: z.literal('loose'), witness: strengthWitnessSchema }),
  functionSchema.extend({ verdict: z.literal('open'), reason: z.string().min(1) }),
]);

export type FunctionStrength = z.infer<typeof functionStrengthSchema>;

const strengthResultSchema = z.object({
  projectName: packageNameSchema,
  projectFolder: z.string().min(1),
  functions: z.array(functionStrengthSchema),
  failOnLoose: z.literal(true).optional(),
  sarifFile: z.string().min(1).optional(),
});

export type StrengthResult = z.infer<typeof strengthResultSchema>;

export const strengthCommandJsonDocumentSchema = buildCommandJsonDocumentSchema(strengthResultSchema);

export const getStrengthExitStatus = (result: StrengthResult): 0 | 2 | 3 =>
{
  if (result.failOnLoose !== true)
  {
    return 0;
  }

  if (result.functions.some((entry) => entry.verdict === 'loose' && entry.markedLoose === null))
  {
    return 2;
  }

  return result.functions.length === 0 || result.functions.some((entry) => entry.verdict === 'open') ? 3 : 0;
};
