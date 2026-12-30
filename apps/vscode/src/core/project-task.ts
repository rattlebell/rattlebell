import type { ProgramName } from '@rattlebell/contract/names';

import { getFileName } from '@rattlebell/contract/file-name';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { getRootProgramName, programNameSchema } from '@rattlebell/contract/names';
import { programRootFileNames } from '@rattlebell/contract/source-folders';

import { holdsTaskVariable } from './bell-start.ts';

export const programTaskActions = ['build', 'test'] as const;
export const projectTaskActions = [...programTaskActions, 'check', 'prove', 'lint', 'fmt --check'] as const;

export const findTaskRootProgram = (text: string): ProgramName | null =>
{
  const manifest = projectManifestSchema.safeParse(parseJsonText(text));
  if (!manifest.success || !programRootFileNames.includes(getFileName(manifest.data.root)))
  {
    return null;
  }

  return getRootProgramName(manifest.data.name);
};

// A task in tasks.json names one action. Its text never becomes a command line.
export const buildProjectTaskArguments = (params: {
  action: unknown;
  bin?: unknown;
  folderPath: string;
  bellPath: string;
  registryOrigin: string | null;
}): string[] | null =>
{
  const action = projectTaskActions.find((candidate) => candidate === params.action);

  if (
    action === undefined || params.bellPath === '' || params.registryOrigin === null
    || holdsTaskVariable([params.folderPath, params.bellPath, params.registryOrigin])
  )
  {
    return null;
  }

  const command: string[] = action === 'fmt --check' ? ['fmt', '--check'] : [action];

  if (params.bin !== undefined)
  {
    const name = programNameSchema.safeParse(params.bin);
    if (!programTaskActions.some((candidate) => candidate === action) || !name.success)
    {
      return null;
    }

    command.push('--bin', name.data);
  }

  return [...command, '--registry', params.registryOrigin];
};
