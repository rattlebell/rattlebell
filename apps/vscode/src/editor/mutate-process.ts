import type { MutateResult } from '@rattlebell/contract/mutate-command';

import { toOneLine } from '@rattlebell/contract/foreign-text';
import { getMutateExitStatus, mutateCommandJsonDocumentSchema } from '@rattlebell/contract/mutate-command';

import type { ProjectCall } from './project-process.ts';

import { callProjectCommand, reportsSameFolder } from './project-process.ts';

type MutateCall = ProjectCall & {
  // Relative to the project folder, with forward slashes; null for the whole project.
  filePath: string | null;
};

export const callBellMutate = async ({ filePath, ...params }: MutateCall): Promise<MutateResult> =>
{
  const result = await callProjectCommand({
    ...params,
    command: 'mutate',
    // bell reads no option behind the separator, so a file whose name starts with a hyphen stays a file.
    args: filePath === null ? [] : ['--', filePath],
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
    const scope = filePath === null ? 'the whole project' : 'the selected file';

    throw new Error(`Expected a mutation run on ${scope} with no extra options.`);
  }

  if (filePath !== null && result.mutants.some((mutant) => mutant.place.path !== filePath))
  {
    throw new Error(`bell mutate reported changes outside ${toOneLine(filePath)}.`);
  }

  return result;
};
