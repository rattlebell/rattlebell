import { z } from 'zod';

import { projectProofSchema, sourcePlaceSchema } from './checks.ts';
import { buildCommandJsonDocumentSchema } from './command-json.ts';
import { internalCrateFolderNameSchema, packageNameSchema, programNameSchema, testFileNameSchema } from './names.ts';
import { hasUniqueTexts } from './unique-texts.ts';

// --lib takes all the libraries of the package, its internal crates among them.
const testTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('library') }),
  z.object({ kind: z.literal('program'), name: programNameSchema }),
  z.object({ kind: z.literal('test-file'), name: testFileNameSchema }),
  z.object({ kind: z.literal('documentation') }),
]);

export type TestTarget = z.infer<typeof testTargetSchema>;

// The answer names the internal crate even though the call cannot choose one alone.
const testAnswerTargetSchema = z.discriminatedUnion('kind', [
  ...testTargetSchema.options,
  z.object({ kind: z.literal('internal-crate'), name: internalCrateFolderNameSchema }),
]);

export type TestAnswerTarget = z.infer<typeof testAnswerTargetSchema>;

const listedTestSchema = z.object({ target: testAnswerTargetSchema, name: z.string().min(1) });

export type ListedTest = z.infer<typeof listedTestSchema>;

// The adapter cuts neither the message nor printedText, so a reader that shows them bounds them.
const testFailureSchema = z.object({
  crateName: packageNameSchema,
  message: z.string(),
  place: sourcePlaceSchema.nullable(),
  // What the test printed beside the message and the place. Empty for nothing.
  printedText: z.string(),
});

export type TestFailure = z.infer<typeof testFailureSchema>;

const testAnswerSchema = z.discriminatedUnion('outcome', [
  listedTestSchema.extend({ outcome: z.literal('passed') }),
  // A test the sources mark as ignored has a null reason.
  listedTestSchema.extend({ outcome: z.literal('left-out'), reason: z.string().nullable() }),
  listedTestSchema.extend({ outcome: z.literal('failed'), failure: testFailureSchema }),
]);

export type TestAnswer = z.infer<typeof testAnswerSchema>;

const countSchema = z.int().nonnegative();

export const TEST_SHARD_COUNT_MAX = 256;

// Every library shares one --lib choice. The compiler can name individual programs and test files.
const targetKey = (target: TestAnswerTarget): string =>
{
  if (target.kind === 'internal-crate')
  {
    return 'library';
  }

  return 'name' in target ? `${target.kind}/${target.name}` : target.kind;
};

const testShardSchema = z.object({
  index: z.int().positive(),
  count: z.int().positive().max(TEST_SHARD_COUNT_MAX),
  // Number of target groups before splitting, including those with no matching name.
  totalCount: countSchema,
  targets: z.array(testTargetSchema),
}).superRefine((shard, context) =>
{
  const expected = Math.floor((shard.totalCount - shard.index) / shard.count) + 1;

  if (shard.index > shard.count || shard.targets.length !== expected)
  {
    context.addIssue('The target count does not match the shard.');
  }

  if (!hasUniqueTexts(shard.targets.map(targetKey)))
  {
    context.addIssue('A shard lists the same target twice.');
  }
});

export type TestShard = z.infer<typeof testShardSchema>;

const testSelectionSchema = z.object({
  name: packageNameSchema,
  // The root for places in this package. Earlier versions of bell did not write it.
  projectFolder: z.string().min(1).optional(),
  // A single target, or null where the call takes every target or a shard of them.
  target: testTargetSchema.nullable(),
  shard: testShardSchema.optional(),
  nameFilter: z.string().nullable(),
  exact: z.literal(true).optional(),
  ignoredOnly: z.literal(true).optional(),
  skipExamples: z.literal(true).optional(),
  skipFilters: z.array(z.string().min(1)).min(1).optional(),
  release: z.literal(true).optional(),
  jobs: z.int().positive().optional(),
  durationMs: countSchema,
});

export type TestSelection = z.infer<typeof testSelectionSchema>;

const testListingSchema = testSelectionSchema.extend({
  listed: z.literal(true),
  tests: z.array(listedTestSchema.extend({ outcome: z.never().optional() })),
  counts: z.never().optional(),
  proof: z.never().optional(),
  emptyRunFailed: z.never().optional(),
  failFast: z.never().optional(),
  junitFile: z.never().optional(),
});

export type TestListing = z.infer<typeof testListingSchema>;

const testResultSchema = testSelectionSchema.extend({
  listed: z.undefined().optional(),
  tests: z.array(testAnswerSchema),
  counts: z.object({ passed: countSchema, failed: countSchema, leftOut: countSchema }),
  // Only when --fail-on-empty gives the run its status. No individual test failed in this case.
  emptyRunFailed: z.literal(true).optional(),
  // Only for a run that asks the compiler to stop after the first failing target.
  failFast: z.literal(true).optional(),
  // The absolute path written after a completed run with --junit.
  junitFile: z.string().min(1).optional(),
  proof: projectProofSchema.nullable(),
}).superRefine((result, context) =>
{
  const { passed, failed, leftOut } = result.counts;
  const counts = { passed: 0, failed: 0, 'left-out': 0 };

  for (const test of result.tests)
  {
    counts[test.outcome] += 1;
  }

  if (passed !== counts.passed || failed !== counts.failed || leftOut !== counts['left-out'])
  {
    context.addIssue('The counts disagree with the outcomes of the tests.');
  }

  if (result.emptyRunFailed && passed + failed > 0)
  {
    context.addIssue('A run that ran a test cannot have failed for being empty.');
  }
});

export type TestResult = z.infer<typeof testResultSchema>;

// One document on stdout, also with exit status 2. A listing carries no outcome or proof.
export const testCommandJsonDocumentSchema = buildCommandJsonDocumentSchema(
  z.discriminatedUnion('listed', [testListingSchema, testResultSchema]).superRefine((result, context) =>
  {
    if (result.shard === undefined)
    {
      return;
    }

    const selected = new Set(result.shard.targets.map(targetKey));

    if (result.target !== null || result.tests.some((test) => !selected.has(targetKey(test.target))))
    {
      context.addIssue('The selection or a test lies outside the shard.');
    }
  }),
);

export type TestCommandJsonDocument = z.infer<typeof testCommandJsonDocumentSchema>;
