import type { DocsCoverage } from '@rattlebell/contract/coverage-command';

import { coverageCommandJsonDocumentSchema, getDocsCoverageExitStatus } from '@rattlebell/contract/coverage-command';

import type { ProjectCall } from './project-process.ts';

import { callProjectCommand, reportsSameFolder } from './project-process.ts';

export const callBellCoverage = async (params: ProjectCall): Promise<DocsCoverage> =>
{
  const result = await callProjectCommand<DocsCoverage>({
    ...params,
    command: 'docs --contract-coverage',
    args: [],
    read: (document) => coverageCommandJsonDocumentSchema.safeParse(document).data,
    exitStatus: getDocsCoverageExitStatus,
  });

  // Even a dependency can have origin 'project-build'. Older versions of bell did not report the project folder.
  if (result.projectFolder === undefined)
  {
    throw new Error('bell docs did not report a project folder. Check the version of bell.');
  }

  if (!await reportsSameFolder(params.folderPath, result.projectFolder))
  {
    throw new Error('bell docs reported coverage for another project folder.');
  }

  if (result.path !== null || result.failOnMissing === true || result.sarifFile !== undefined)
  {
    throw new Error('Expected the contract coverage of the whole project with no extra options.');
  }

  return result;
};
