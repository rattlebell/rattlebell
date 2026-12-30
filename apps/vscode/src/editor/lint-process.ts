import type { LintResult } from '@rattlebell/contract/lint-command';

import { getLintExitStatus, lintCommandJsonDocumentSchema } from '@rattlebell/contract/lint-command';

import type { ProjectCall } from './project-process.ts';

import { callProjectCommand } from './project-process.ts';

export const callBellLint = (params: ProjectCall): Promise<LintResult> =>
{
  return callProjectCommand<LintResult>({
    ...params,
    command: 'lint',
    args: [],
    read: (document) => lintCommandJsonDocumentSchema.safeParse(document).data,
    exitStatus: getLintExitStatus,
  });
};
