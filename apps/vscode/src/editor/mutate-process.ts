import type { MutateResult } from '@rattlebell/contract/mutate-command';

import { getMutateExitStatus, mutateCommandJsonDocumentSchema } from '@rattlebell/contract/mutate-command';

import type { ProjectCall } from './project-process.ts';

import { callProjectCommand, reportsSameFolder } from './project-process.ts';

export const callBellMutate = async (params: ProjectCall): Promise<MutateResult> =>
{
  const result = await callProjectCommand({
    ...params,
    command: 'mutate',
    args: [],
    read: (document) => mutateCommandJsonDocumentSchema.safeParse(document).data,
    exitStatus: (read) => read.listed === true ? 0 : getMutateExitStatus(read),
  });

  if (!await reportsSameFolder(params.folderPath, result.projectFolder))
  {
    throw new Error('bell mutate reported results for another project folder.');
  }

  if (
    result.listed === true || result.kinds !== undefined || result.shard !== undefined || result.failsOnSurvivors
    || result.sarifFile !== undefined
  )
  {
    throw new Error('Expected a mutation run on the whole project with no extra options.');
  }

  return result;
};
