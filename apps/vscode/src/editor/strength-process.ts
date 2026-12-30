import type { StrengthResult } from '@rattlebell/contract/strength-command';

import { getStrengthExitStatus, strengthCommandJsonDocumentSchema } from '@rattlebell/contract/strength-command';

import type { ProjectCall } from './project-process.ts';

import { callProjectCommand, reportsSameFolder } from './project-process.ts';

export const callBellStrength = async (params: ProjectCall): Promise<StrengthResult> =>
{
  const result = await callProjectCommand<StrengthResult>({
    ...params,
    command: 'strength',
    args: [],
    read: (document) => strengthCommandJsonDocumentSchema.safeParse(document).data,
    exitStatus: getStrengthExitStatus,
  });

  if (!await reportsSameFolder(params.folderPath, result.projectFolder))
  {
    throw new Error('bell strength reported results for another project folder.');
  }

  return result;
};
