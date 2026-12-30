import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { getDirectDependencies, MANIFEST_FILE_NAME, removeManifestDependencies } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, listPackageNames } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { InstallResult } from './install.ts';

import { findAbsentPackagesError, parsePackageNameArguments } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { buildStatusRow } from '../output/blocks.ts';
import { formatLockfileState, listInstallBlocks } from '../output/install-report.ts';
import { installProject } from './install.ts';

export type RemoveResult = {
  removed: PackageName[];
  install: InstallResult;
};

const listDependencyNames = (manifest: ProjectManifest): PackageName[] =>
{
  return listPackageNames(getDirectDependencies(manifest));
};

export const removeCommand: Command<'remove', RemoveResult> = {
  run: async (input, context) =>
  {
    const names = parsePackageNameArguments(input.positionals, commandCatalogue.remove.usage);

    if (!names.success)
    {
      return names;
    }

    const project = await loadProject(context.cwd);

    if (!project.success)
    {
      return project;
    }

    const absentError = findAbsentPackagesError({
      names: names.value,
      heldNames: listDependencyNames(project.value.manifest),
      usage: commandCatalogue.remove.usage,
      heldText: `the dependencies ${MANIFEST_FILE_NAME} holds`,
      formatMessage: (absentList, heldList) =>
      {
        return `${MANIFEST_FILE_NAME} has no dependency ${absentList}; its dependencies are: ${heldList}.`;
      },
    });

    if (absentError !== null)
    {
      return { success: false, error: absentError };
    }

    const installed = await installProject({
      context: context,
      projectFolderPath: project.value.folderPath,
      buildDraft: (manifest) => removeManifestDependencies(manifest, names.value),
      planInstall: (_, resolveInstall) => resolveInstall({ released: new Set(), young: { kind: 'wait' } }),
    });

    if (!installed.success)
    {
      return installed;
    }

    return { success: true, value: { removed: names.value, install: installed.value.result } };
  },
  blocks: (result, reader) =>
  {
    const removedRows = result.removed.map((name) =>
    {
      return buildStatusRow({ state: 'done', title: `Removed ${formatPackageDisplayName(name)}` });
    });

    return [
      { kind: 'status', rows: removedRows, body: [] },
      ...listInstallBlocks({
        result: result.install,
        reader: reader,
        firstRows: [],
        lockfileState: formatLockfileState(result.install.lockfileChanged),
      }),
    ];
  },
};
