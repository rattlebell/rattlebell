import { z } from 'zod';

import { sourcePlaceSchema } from './checks.ts';
import { buildCommandJsonDocumentSchema } from './command-json.ts';

const pathSchema = z.string().min(1);

const failureSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('rejected'),
    path: pathSchema,
    message: z.string(),
    place: sourcePlaceSchema.pick({ line: true, column: true }).nullable(),
  }),
  // Its text changed while the formatter worked on it, so another run formats it.
  z.object({ kind: z.literal('changed-meanwhile'), path: pathSchema }),
]);

const formatProjectSchema = z.object({
  source: z.literal('project'),
  // Absolute. Each file path below is relative to this folder. Older versions of bell omitted it.
  projectFolder: z.string().min(1).optional(),
  isCheck: z.boolean(),
  diff: z.string().optional(),
  fileCount: z.int().nonnegative(),
  // The files the run wrote or, with --check and --diff, those it would write.
  changed: z.array(pathSchema),
  // One line in the original file for each path in changed, in the same order.
  firstDifferences: z.array(z.object({ path: pathSchema, line: z.int().positive() })).optional(),
  failed: z.array(failureSchema),
  skipped: z.array(z.object({ path: pathSchema, message: z.string() })),
  // Without a proof kit the formatter can skip more files.
  hasProofKit: z.boolean(),
}).refine(
  ({ changed, failed, skipped, fileCount }) => changed.length + failed.length + skipped.length <= fileCount,
  { path: ['fileCount'], message: 'is below the number of files reported' },
).refine(
  ({ firstDifferences, changed, isCheck }) =>
  {
    return firstDifferences === undefined
      || (isCheck && firstDifferences.length === changed.length
        && firstDifferences.every(({ path }, index) => path === changed[index]));
  },
  { path: ['firstDifferences'], message: 'must give the first difference of each file the check would change' },
);

const formatStdinSchema = z.object({
  source: z.literal('stdin'),
  isCheck: z.boolean(),
  diff: z.string().optional(),
  isChanged: z.boolean(),
  // The exact source an editor should use, including a byte order mark and the original line ends.
  text: z.string(),
});

export const formatResultSchema = z.discriminatedUnion('source', [formatProjectSchema, formatStdinSchema])
  .refine(({ isCheck, diff }) => diff === undefined || isCheck, {
    path: ['diff'],
    message: 'only a check can give a patch',
  });

export type FormatResult = z.infer<typeof formatResultSchema>;
export type FormatResultProject = z.infer<typeof formatProjectSchema>;
export type FormatResultStdin = z.infer<typeof formatStdinSchema>;

export const formatCommandJsonDocumentSchema = buildCommandJsonDocumentSchema(formatResultSchema);

export type FormatCommandJsonDocument = z.infer<typeof formatCommandJsonDocumentSchema>;

// The command failed on at least one source, a check found changes, or the run finished successfully.
export const getFormatExitStatus = (result: FormatResult): 0 | 1 | 2 =>
{
  if (result.source === 'project' && result.failed.length > 0)
  {
    return 1;
  }

  const changed = result.source === 'stdin' ? result.isChanged : result.changed.length > 0;

  return result.isCheck && changed ? 2 : 0;
};
