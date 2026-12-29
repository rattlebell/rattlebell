import type { CommandName } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { CommandContext } from '../../command.ts';

import { parseArgumentPackageName } from '../../lib/package-arguments.ts';
import { loadInstalledProjectFiles } from '../../lib/project-files.ts';
import { findGraphPackage } from '../why.ts';

// The package a call names, the project where it names none. Any package but the project and those of its lockfile is
// refused here, so no client has bell load or compile a package of its choice.
export const loadNamedPackage = async (params: {
  context: CommandContext;
  // As the client wrote it; null where the call names none.
  nameText: string | null;
  commandText: `bell ${CommandName}`;
}): Promise<BellResult<PackageName>> =>
{
  const name = params.nameText === null ? null : parseArgumentPackageName(params.nameText);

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
    return { success: true, value: projectName };
  }

  const locked = findGraphPackage({ files: files.value, name: name.value, rerunCommandLine: params.commandText });

  return locked.success ? name : locked;
};
