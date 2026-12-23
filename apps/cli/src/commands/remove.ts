import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { getDirectDependencies, MANIFEST_FILE_NAME, removeManifestDependencies } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, formatPackageDisplayNames, listPackageNames } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { InstallResult } from './install.ts';

import { parsePackageNameArguments } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { formatInstallSummary, installProject, planResolvedInstall } from './install.ts';

export type RemoveResult = {
  removed: PackageName[];
  install: InstallResult;
};

const listDependencyNames = (manifest: Manifest): PackageName[] =>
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

    const dependencyNames = listDependencyNames(project.value.manifest);
    const absentNames = names.value.filter((name) =>
    {
      return !dependencyNames.includes(name);
    });

    if (absentNames.length > 0)
    {
      const absentList = formatPackageDisplayNames(absentNames);
      const heldList = dependencyNames.length === 0 ? 'none' : formatPackageDisplayNames(dependencyNames);

      return {
        success: false,
        error: {
          code: 'not-found',
          message: `${MANIFEST_FILE_NAME} has no dependency ${absentList}; its dependencies are: ${heldList}.`,
          fix:
            `Run \`${commandCatalogue.remove.usage}\` again with only names of the dependencies ${MANIFEST_FILE_NAME} holds: ${heldList}.`,
        },
      };
    }

    const installed = await installProject({
      context: context,
      projectFolderPath: project.value.folderPath,
      buildDraft: (manifest) => removeManifestDependencies(manifest, names.value),
      planInstall: (inputs, loadDocument) =>
      {
        return planResolvedInstall({
          context: context,
          loadDocument: loadDocument,
          inputs: inputs,
          released: new Set(),
        });
      },
    });

    if (!installed.success)
    {
      return installed;
    }

    return { success: true, value: { removed: names.value, install: installed.value.result } };
  },
  text: (result) =>
  {
    const removedLines = result.removed.map((name) =>
    {
      return `Removed ${formatPackageDisplayName(name)}.`;
    });

    return [...removedLines, formatInstallSummary(result.install)].join('\n');
  },
};
