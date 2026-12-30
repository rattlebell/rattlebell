import { z } from 'zod';

import { sourcePlaceSchema } from './checks.ts';
import { buildCommandJsonDocumentSchema } from './command-json.ts';
import { packageNameSchema } from './names.ts';

// What the compiler advises against in sources it takes.
const sourceLintSchema = z.object({
  // As the compiler names it, such as unused_variables. A newer compiler can know more.
  name: z.string().min(1),
  subject: z.enum(['contract', 'code']),
  // The compiler can call a finding on a contract a warning even though it fails the job.
  level: z.enum(['warning', 'error']),
  message: z.string(),
  suggestion: z.string().nullable(),
  // Within the root package, its internal crates and programs. Null for a place outside it.
  place: sourcePlaceSchema.nullable(),
});

export type SourceLint = z.infer<typeof sourceLintSchema>;

const lintResultSchema = z.object({
  projectName: packageNameSchema,
  // Absolute. Each place in the result is relative to this folder.
  projectFolder: z.string().min(1),
  lints: z.array(sourceLintSchema),
  allowCodeWarnings: z.literal(true).optional(),
  sarifFile: z.string().min(1).optional(),
});

export type LintResult = z.infer<typeof lintResultSchema>;

export const lintCommandJsonDocumentSchema = buildCommandJsonDocumentSchema(lintResultSchema);

export type LintCommandJsonDocument = z.infer<typeof lintCommandJsonDocumentSchema>;

export type LintGroupName = 'contract' | 'denied' | 'code';

export const getLintGroupName = (lint: SourceLint): LintGroupName =>
{
  if (lint.subject === 'contract')
  {
    return 'contract';
  }

  return lint.level === 'error' ? 'denied' : 'code';
};

// Status 1 belongs to a command error. A complete list of lints can come with 0, 2 or 3.
export const getLintExitStatus = (result: LintResult): 0 | 2 | 3 =>
{
  if (result.lints.some((lint) => getLintGroupName(lint) !== 'code'))
  {
    return 2;
  }

  return result.lints.length === 0 || result.allowCodeWarnings === true ? 0 : 3;
};
