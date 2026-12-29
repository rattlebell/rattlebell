import type { CommandName } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { CommandContext } from '../../command.ts';

import { parseArgumentPackageName } from '../../lib/package-arguments.ts';
import { loadInstalledProjectFiles } from '../../lib/project-files.ts';
import { findGraphPackage } from '../why.ts';

export type NamedPackage = {
  name: PackageName;
  // Whether it is the project itself, which its lockfile holds no entry of.
  isProject: boolean;
};

// The package a call names, the project where it names none. Any package but the project and those of its lockfile is
// refused here, so no client has bell load or compile a package of its choice.
export const loadNamedPackage = async (params: {
  context: CommandContext;
  // As the client wrote it.
  nameText: string | undefined;
  commandText: `bell ${CommandName}`;
}): Promise<BellResult<NamedPackage>> =>
{
  const name = params.nameText === undefined ? null : parseArgumentPackageName(params.nameText);

  if (name?.success === false)
  {
    return name;
  }

  const files = await loadInstalledProjectFiles(params.context.cwd, params.commandText);

  if (!files.success)
  {
    return files;
  }

  const projectName = files.value.project.manifest.name;

  if (name === null || name.value === projectName)
  {
    return { success: true, value: { name: projectName, isProject: true } };
  }

  const locked = findGraphPackage({ files: files.value, name: name.value, rerunCommandLine: params.commandText });

  return locked.success ? { success: true, value: { name: name.value, isProject: false } } : locked;
};
