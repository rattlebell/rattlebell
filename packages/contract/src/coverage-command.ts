import { z } from 'zod';

import { checkIdentitySchema } from './checks.ts';
import { buildCommandJsonDocumentSchema } from './command-json.ts';
import { compilerPathSchema, declarationPlaceSchema } from './contracts-document.ts';
import { foreignLineSchema } from './foreign-text.ts';

const contractGapSchema = z.object({
  path: foreignLineSchema,
  compilerPath: compilerPathSchema,
  place: declarationPlaceSchema,
  reason: z.enum(['no-clauses', 'incomplete']),
});

export type ContractGap = z.infer<typeof contractGapSchema>;

const count = z.int().nonnegative();

const docsCoverageSchema = checkIdentitySchema.extend({
  origin: z.enum(['project-build', 'version-build', 'registry']),
  path: z.string().nullable(),
  // Only for the project itself. Earlier versions and dependencies built in the same project omit the folder.
  projectFolder: z.string().min(1).optional(),
  coverage: z.object({ total: count, withClauses: count, withoutClauses: count, incomplete: count }),
  gaps: z.array(contractGapSchema),
  failOnMissing: z.literal(true).optional(),
  sarifFile: z.string().min(1).optional(),
}).superRefine((result, context) =>
{
  const { total, withClauses, withoutClauses, incomplete } = result.coverage;

  if (result.projectFolder !== undefined && result.origin !== 'project-build')
  {
    context.addIssue('The document of a published version has no project folder.');
  }

  if (
    total !== withClauses + result.gaps.length || result.gaps.length !== withoutClauses + incomplete
    || result.gaps.filter((gap) => gap.reason === 'incomplete').length !== incomplete
  )
  {
    context.addIssue('The gap list disagrees with the counts of public functions.');
  }
});

export type DocsCoverage = z.infer<typeof docsCoverageSchema>;

export const coverageCommandJsonDocumentSchema = buildCommandJsonDocumentSchema(docsCoverageSchema);

export const getDocsCoverageExitStatus = (result: DocsCoverage): 0 | 2 | 3 =>
{
  if (!result.failOnMissing)
  {
    return 0;
  }

  const { withoutClauses, incomplete, total } = result.coverage;

  if (withoutClauses > 0)
  {
    return 2;
  }

  return incomplete > 0 || total === 0 ? 3 : 0;
};

export const describeContractGap = ({ path, reason }: ContractGap): { ruleId: string; message: string; } =>
{
  return reason === 'incomplete'
    ? { ruleId: 'incomplete-contract', message: `The compiler could not read the whole contract of ${path}.` }
    : { ruleId: 'missing-contract', message: `${path} has no contract clauses.` };
};
