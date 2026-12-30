import { z } from 'zod';

import { buildCommandJsonDocumentSchema } from './command-json.ts';
import { compilerTargetSchema } from './compilers.ts';
import { packageNameSchema, programNameSchema } from './names.ts';

const count = z.int().nonnegative();

const buildResultBase = z.object({
  // Of the package at the root of the project.
  name: packageNameSchema,
  mode: z.enum(['development', 'release']),
  target: compilerTargetSchema,
  // Absolute for --compiler, null for the toolchain the project pins.
  compilerFolderPath: z.string().min(1).nullable(),
  // Of the build alone, without what bell downloaded or waited for before it.
  durationMs: count,
  // Null where the compiler did not report the counts in a form bell knows.
  functions: z.object({
    total: count,
    proved: count,
    contractWithoutProof: count,
    withoutContract: count,
    foreign: count,
  }).nullable(),
});

export type BuildResultBase = z.infer<typeof buildResultBase>;

// Only a response to bell build --check. A regular build of a library can also leave no programs.
const checkedBuild = buildResultBase.extend({
  checkOnly: z.literal(true),
  selectedProgram: programNameSchema.optional(),
  outputPath: z.null(),
  programs: z.tuple([]),
});

export type BuildResultChecked = z.infer<typeof checkedBuild>;

export const checkedBuildJsonDocumentSchema = buildCommandJsonDocumentSchema(checkedBuild);
