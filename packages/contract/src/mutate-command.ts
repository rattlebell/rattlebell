import { z } from 'zod';

import { sourcePlaceSchema } from './checks.ts';
import { buildCommandJsonDocumentSchema } from './command-json.ts';
import { MUTATION_KINDS } from './commands.ts';
import { toOneLine } from './foreign-text.ts';
import { INTERRUPTED_EXIT_STATUS } from './interrupted-exit-status.ts';
import { packageNameSchema } from './names.ts';
import { versionSchema } from './versions.ts';

const mutationKindSchema = z.enum(MUTATION_KINDS);

export type MutationKind = z.infer<typeof mutationKindSchema>;

const mutantOutcomeSchema = z.discriminatedUnion('state', [
  // The message says what refused it.
  z.object({ state: z.literal('caught'), message: z.string(), place: sourcePlaceSchema.nullable() }),
  z.object({ state: z.literal('survived') }),
  z.object({ state: z.literal('not-compiled'), message: z.string() }),
  z.object({ state: z.literal('undecided'), message: z.string() }),
]);

export type MutantOutcome = z.infer<typeof mutantOutcomeSchema>;

const listedMutantSchema = z.object({
  functionPath: z.string().min(1),
  // Where the change starts, in a file of the root package.
  place: sourcePlaceSchema,
  kind: mutationKindSchema,
  original: z.string(),
  replacement: z.string(),
});

export type ListedMutant = z.infer<typeof listedMutantSchema>;

const reportedMutantSchema = listedMutantSchema.extend({
  // null for one left untried.
  outcome: mutantOutcomeSchema.nullable(),
});

export type ReportedMutant = z.infer<typeof reportedMutantSchema>;

const unmutatedFunctionSchema = z.object({
  path: z.string().min(1),
  place: sourcePlaceSchema,
  // unreadable-body is a gap of bell, no-mutant a fact about the code.
  reason: z.enum(['no-contract', 'no-body', 'unreadable-body', 'no-mutant']),
});

export type UnmutatedFunction = z.infer<typeof unmutatedFunctionSchema>;

const count = z.int().nonnegative();

const mutationReportSchema = z.object({
  // The chosen kinds in the order of the call, once each. Absent where all kinds count by default.
  kinds: z.array(mutationKindSchema).min(1).optional(),
  // totalCount counts the selected changes of every shard together, before --max-mutants.
  shard: z.object({ index: z.int().positive(), count: z.int().positive(), totalCount: count }).optional(),
  // The original project. Places are relative to it even when a proof runs on a copy.
  projectFolder: z.string().min(1),
  name: packageNameSchema,
  version: versionSchema,
  unmutatedFunctions: z.array(unmutatedFunctionSchema),
});

export type MutationReport = z.infer<typeof mutationReportSchema>;

export type MutationShard = Omit<NonNullable<MutationReport['shard']>, 'totalCount'>;

const mutationListSchema = mutationReportSchema.extend({
  listed: z.literal(true),
  // In this shard, before --max-mutants.
  availableCount: count,
  // The chosen changes, in the order bell takes them.
  mutants: z.array(listedMutantSchema),
});

export type MutationList = z.infer<typeof mutationListSchema>;

const mutateResultSchema = mutationReportSchema.extend({
  listed: z.literal(false).optional(),
  sarifFile: z.string().min(1).optional(),
  // Every change in this shard, in the order of the source.
  mutants: z.array(reportedMutantSchema),
  // What left mutants untried; null where each was tried.
  stoppedBy: z.enum(['max-mutants', 'timeout', 'interrupt']).nullable(),
  failsOnSurvivors: z.boolean(),
}).superRefine((result, context) =>
{
  if (result.mutants.some((mutant) => mutant.outcome === null) !== (result.stoppedBy !== null))
  {
    context.addIssue('The untried changes disagree with what stopped the run.');
  }
});

export type MutateResult = z.infer<typeof mutateResultSchema>;

export const mutateCommandJsonDocumentSchema = buildCommandJsonDocumentSchema(
  z.union([mutationListSchema, mutateResultSchema]),
);

// 2 says that a mutant survived, 3 that none did but one is undecided or was left untried for the time. Mutants beyond
// --max-mutants, which the caller chose, change nothing, and neither does one that does not compile.
export const getMutateExitStatus = (result: MutateResult): number =>
{
  const states = result.mutants.map((mutant) => mutant.outcome?.state);

  if (result.stoppedBy === 'interrupt')
  {
    return INTERRUPTED_EXIT_STATUS;
  }

  if (!result.failsOnSurvivors)
  {
    return 0;
  }

  if (states.includes('survived'))
  {
    return 2;
  }

  return states.includes('undecided') || result.stoppedBy === 'timeout' ? 3 : 0;
};

const SOURCE_TEXT_MAX_LENGTH = 60;

// A replaced body can be long, and its place names it well enough.
export const formatMutatedText = (text: string): string =>
{
  const characters = [...toOneLine(text)];

  return characters.length > SOURCE_TEXT_MAX_LENGTH
    ? `${characters.slice(0, SOURCE_TEXT_MAX_LENGTH - 1).join('')}…`
    : characters.join('');
};

export const formatMutantEdit = (mutant: ListedMutant): string =>
{
  const original = formatMutatedText(mutant.original);
  const replacement = formatMutatedText(mutant.replacement);

  return replacement === '' ? `\`${original}\` was left out` : `\`${original}\` became \`${replacement}\``;
};

export const SURVIVED_MUTANT_ADVICE = 'The proof accepted this change. Check whether it alters the behavior you want.';
