import type { LintGroupName, LintResult, SourceLint } from '@rattlebell/contract/lint-command';

import { getLintExitStatus, getLintGroupName } from '@rattlebell/contract/lint-command';
import { z } from 'zod';

import { lintCommand } from '../lint.ts';
import { ENTRIES_MAX_COUNT } from './answer.ts';
import { defineTool } from './tool.ts';

type LintAnswer = Pick<LintResult, 'projectName'> & {
  // The totals and the default exit status of bell lint always describe the whole project.
  counts: Record<LintGroupName, number>;
  exitStatus: ReturnType<typeof getLintExitStatus>;
  group: LintGroupName | null;
  lints: (SourceLint & { group: LintGroupName; })[];
};

export const lintTool = defineTool({
  name: 'lint',
  title: 'Read project lints',
  description:
    'Read compiler findings on the saved code and contracts. Places are relative to the project. exitStatus covers all groups. It is 2 for a contract lint or a denied lint, 3 for code warnings alone and 0 for no lints. A source the compiler rejects is a call error. The first call may download the toolchain. This runs no proof.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  input: {
    group: z.enum(['contract', 'denied', 'code']).optional().describe(
      'Show only contract lints, code lints the project denies, or ordinary code warnings. Leave it out for all three.',
    ),
  },
  takesTurn: true,
  plan: {
    trustedKeys: ['projectName', 'counts', 'exitStatus', 'group'],
    list: {
      key: 'lints',
      trustedKeys: ['group', 'name', 'level', 'subject', 'place'],
      maxCount: ENTRIES_MAX_COUNT,
      hint: 'Use `group` to narrow the list. Each call lints the saved sources again.',
    },
    wholeHint: 'Run `bell lint --json` in the project for every lint.',
  },
  run: async (input, context) =>
  {
    const linted = await lintCommand.run({
      options: { 'allow-code-warnings': false, 'sarif': null, 'overwrite': false },
      positionals: [],
    }, context);

    if (!linted.success)
    {
      return linted;
    }

    const answer: LintAnswer = {
      projectName: linted.value.projectName,
      counts: { contract: 0, denied: 0, code: 0 },
      exitStatus: getLintExitStatus(linted.value),
      group: input.group ?? null,
      lints: [],
    };

    for (const lint of linted.value.lints)
    {
      const group = getLintGroupName(lint);
      answer.counts[group] += 1;

      if (answer.group === null || answer.group === group)
      {
        answer.lints.push({ ...lint, group: group });
      }
    }

    return { success: true, value: answer };
  },
});
