import type { CommandError } from '@rattlebell/contract/command-json';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { BuildMode, SourceError } from '@rattlebell/proof-system/proof-system';

import { programNameSchema } from '@rattlebell/contract/names';
import { z } from 'zod';

import { buildCommand } from '../build.ts';
import { ENTRIES_MAX_COUNT } from './answer.ts';
import { defineTool } from './tool.ts';

type SourceCheck = {
  projectName: PackageName;
  program: ProgramName | null;
  mode: BuildMode;
  errorCount: number;
  errors: SourceError[];
};

export const checkSourcesTool = defineTool({
  name: 'check_sources',
  title: 'Check the sources',
  description:
    'Check the saved sources and their types with the pinned compiler. Use this while editing. A clean answer has errorCount zero. A place is relative to the package named by crateName. The first call may download the compiler. This writes no program and proves no contract. Use `check` for the proof verdict.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  input: {
    program: programNameSchema.optional().describe(
      'One program by the name bell run --list gives it, such as serve. Leave it out to check the whole project.',
    ),
    release: z.boolean().optional().describe('Check the release build. The default is development.'),
  },
  takesTurn: true,
  plan: {
    trustedKeys: ['projectName', 'program', 'mode', 'errorCount'],
    list: {
      key: 'errors',
      trustedKeys: ['crateName', 'place'],
      maxCount: ENTRIES_MAX_COUNT,
      hint: 'Each call checks the saved sources again.',
    },
    wholeHint: 'Run `bell build --check --json` with the same `--bin` and `--release` options for all source errors.',
  },
  run: async (input, context) =>
  {
    const program = input.program ?? null;
    const release = input.release ?? false;
    const checked = await buildCommand.run({
      options: { check: true, bin: program, release: release, compiler: null, target: null },
      positionals: [],
    }, context);

    // Rejected sources answer the question. A missing compiler, a stale install or a bad choice of program does not.
    let projectName: PackageName;
    let errors: SourceError[];
    if (checked.success)
    {
      projectName = checked.value.name;
      errors = [];
    }
    else
    {
      const error: CommandError = checked.error;
      if (error.rejectedSources === undefined)
      {
        return checked;
      }

      projectName = error.rejectedSources.projectName;
      errors = error.rejectedSources.errors;
    }

    const answer: SourceCheck = {
      projectName: projectName,
      program: program,
      mode: release ? 'release' : 'development',
      errorCount: errors.length,
      errors: errors,
    };

    return { success: true, value: answer };
  },
});
