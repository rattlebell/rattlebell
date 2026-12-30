import type { ProgramName } from '@rattlebell/contract/names';

import { compilerTargets } from '@rattlebell/contract/compiler-targets';
import { getFileName } from '@rattlebell/contract/file-name';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { getRootProgramName, programNameSchema } from '@rattlebell/contract/names';
import { programRootFileNames } from '@rattlebell/contract/source-folders';

import { PROJECT_TASK_TYPE } from './bell-command.ts';
import { holdsTaskVariable } from './bell-start.ts';
import { isMacCompilerPath } from './mac-compiler.ts';

export const programTaskActions = ['build', 'build --check', 'test'] as const;
export const projectTaskActions = [
  ...programTaskActions,
  'check',
  'prove',
  'lint',
  'fmt --check',
  'strength --fail-on-loose',
  'mutate --list',
] as const;

export const findTaskRootProgram = (text: string): ProgramName | null =>
{
  const manifest = projectManifestSchema.safeParse(parseJsonText(text));
  if (!manifest.success || !programRootFileNames.includes(getFileName(manifest.data.root)))
  {
    return null;
  }

  return getRootProgramName(manifest.data.name);
};

export type ProjectTaskOptions = {
  action: typeof projectTaskActions[number];
  bin?: ProgramName;
  release?: boolean;
  target?: typeof compilerTargets[number];
};

export const takesCompilerTarget = (action: ProjectTaskOptions['action']): boolean =>
{
  return action === 'build' || action === 'build --check';
};

// Keep only the options of our own task type. VS Code applies the label, group and other task settings.
export const readProjectTask = (value: unknown): ProjectTaskOptions | null =>
{
  if (
    typeof value !== 'object' || value === null || !('type' in value) || value.type !== PROJECT_TASK_TYPE
    || !('action' in value)
  )
  {
    return null;
  }

  const action = projectTaskActions.find((candidate) => candidate === value.action);
  if (action === undefined)
  {
    return null;
  }

  const task: ProjectTaskOptions = { action: action };
  const buildsOrTests = programTaskActions.some((candidate) => candidate === action);

  if ('bin' in value)
  {
    const name = programNameSchema.safeParse(value.bin);
    if (!buildsOrTests || !name.success)
    {
      return null;
    }

    task.bin = name.data;
  }

  if ('release' in value)
  {
    if (!buildsOrTests || typeof value.release !== 'boolean')
    {
      return null;
    }

    task.release = value.release;
  }

  if ('target' in value)
  {
    const target = compilerTargets.find((candidate) => candidate === value.target);
    if (!takesCompilerTarget(action) || target === undefined)
    {
      return null;
    }

    task.target = target;
  }

  return task;
};

export const buildProjectTaskArguments = (params: {
  task: ProjectTaskOptions;
  folderPath: string;
  macCompilerPath: string | null;
  bellPath: string;
  registryOrigin: string | null;
}): string[] | null =>
{
  if (
    params.bellPath === '' || params.registryOrigin === null
    || holdsTaskVariable([params.folderPath, params.bellPath, params.registryOrigin])
  )
  {
    return null;
  }

  const { action, release, target, bin } = params.task;
  // Only a fixed action from projectTaskActions can reach here. Its words are separate process arguments.
  const command = action.split(' ');

  if (release === true)
  {
    command.push('--release');
  }

  if (target !== undefined)
  {
    command.push('--target', target);
  }

  // The compiler folder comes from the user's machine settings, never from the project's task definition.
  const compiler = params.macCompilerPath;
  if (target === 'aarch64-darwin' && compiler !== '')
  {
    if (!isMacCompilerPath(compiler))
    {
      return null;
    }

    command.push('--compiler', compiler);
  }

  if (bin !== undefined)
  {
    command.push('--bin', bin);
  }

  return [...command, '--registry', params.registryOrigin];
};
