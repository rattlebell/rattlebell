import type { TestListing, TestResult } from '@rattlebell/contract/test-command';

import { testCommandJsonDocumentSchema } from '@rattlebell/contract/test-command';

import type { ProjectCall } from './project-process.ts';

import { callProjectCommand } from './project-process.ts';

export const callBellTests = (params: ProjectCall & { args: string[]; }): Promise<TestListing | TestResult> =>
{
  return callProjectCommand<TestListing | TestResult>({
    ...params,
    command: 'test',
    read: (document) => testCommandJsonDocumentSchema.safeParse(document).data,
    exitStatus: (result) =>
    {
      return !result.listed && (result.counts.failed > 0 || result.emptyRunFailed) ? 2 : 0;
    },
  });
};
