import type { FunctionStrength, StrengthResult } from '@rattlebell/contract/strength-command';

import { CHILD_PROCESS_TIMEOUT_MAX_SECONDS } from '@rattlebell/child-process/child-process';
import { getStrengthExitStatus } from '@rattlebell/contract/strength-command';
import { z } from 'zod';

import { strengthCommand } from '../strength.ts';
import { ENTRIES_MAX_COUNT } from './answer.ts';
import { defineTool } from './tool.ts';

type StrengthAnswer = Pick<StrengthResult, 'projectName'> & {
  counts: Record<FunctionStrength['verdict'], number>;
  exitStatus: ReturnType<typeof getStrengthExitStatus>;
  functions: (FunctionStrength & { isMarkedLoose: boolean; })[];
};

export const measureStrengthTool = defineTool({
  name: 'measure_strength',
  title: 'Measure contract strength',
  description:
    'Ask whether a public contract fixes the outcome for the same inputs. A loose contract admits two outcomes. An open question has no answer yet. exitStatus follows bell strength --fail-on-loose across all pages. The first call may download the proof kit. Use check for the verdict on the implementation.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  input: {
    function: z.string().trim().min(1).optional().describe(
      'One public function or method as bell strength names it, such as Buffer::read. Leave it out to check every supported public function in the project.',
    ),
    timeoutSeconds: z.int().min(1).max(CHILD_PROCESS_TIMEOUT_MAX_SECONDS).optional().describe(
      'Stop the compiler after this many seconds. A timeout ends the call without partial answers.',
    ),
  },
  takesTurn: true,
  plan: {
    trustedKeys: ['projectName', 'counts', 'exitStatus'],
    list: {
      key: 'functions',
      trustedKeys: ['name', 'place', 'total', 'verdict', 'isMarkedLoose'],
      maxCount: ENTRIES_MAX_COUNT,
      hint: 'Each call runs the compiler again. Name a function to narrow the run.',
    },
    wholeHint: 'Run `bell strength --json --fail-on-loose` in the project to read the full witnesses and reasons.',
  },
  run: async (input, context) =>
  {
    const measured = await strengthCommand.run({
      options: {
        'timeout': input.timeoutSeconds === undefined ? null : String(input.timeoutSeconds),
        'fail-on-loose': true,
        'default-tactic': false,
        'sarif': null,
        'overwrite': false,
      },
      positionals: input.function === undefined ? [] : [input.function],
    }, context);

    if (!measured.success)
    {
      return measured;
    }

    const counts: StrengthAnswer['counts'] = { fixed: 0, loose: 0, open: 0 };
    const functions = measured.value.functions.map((entry) =>
    {
      counts[entry.verdict] += 1;

      // Preserve the presence of a mark even if the answer has no room for its text.
      return { ...entry, isMarkedLoose: entry.markedLoose !== null };
    });
    const answer: StrengthAnswer = {
      projectName: measured.value.projectName,
      counts: counts,
      exitStatus: getStrengthExitStatus(measured.value),
      functions: functions,
    };

    return { success: true, value: answer };
  },
});
