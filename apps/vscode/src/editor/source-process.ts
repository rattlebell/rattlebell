import type { BuildResultChecked } from '@rattlebell/contract/build-command';

import { checkedBuildJsonDocumentSchema } from '@rattlebell/contract/build-command';

import type { ProjectCall } from './project-process.ts';

import { callProjectCommand } from './project-process.ts';

// Source errors arrive through ProjectSourceError. Success must cover the whole project with its pinned compiler.
export const checkBellSources = async (params: ProjectCall): Promise<void> =>
{
  const result = await callProjectCommand<BuildResultChecked>({
    ...params,
    command: 'build --check',
    args: [],
    read: (document) => checkedBuildJsonDocumentSchema.safeParse(document).data,
    exitStatus: () => 0,
  });

  if (result.selectedProgram !== undefined || result.mode !== 'development' || result.compilerFolderPath !== null)
  {
    throw new Error('bell build --check returned a result for a different build. Check the version of bell.');
  }
};
