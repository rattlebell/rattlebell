import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { getDirectDependencies, MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, listPackageEntries, listPackageNames } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { InstallResult } from './install.ts';

import { parsePackageNameArguments } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { formatInstallSummary, installChangedManifest } from './install.ts';

export type RemoveResult = {
  removed: PackageName[];
  install: InstallResult;
};

const listDependencyNames = (manifest: Manifest): PackageName[] =>
{
  return listPackageNames(getDirectDependencies(manifest));
};

// Takes each name out of whichever of the two lists of dependencies holds it.
export const removeManifestDependencies = (manifest: Manifest, names: PackageName[]): Manifest =>
{
  const removedNames = new Set(names);
  const isKeptEntry = (entry: [PackageName, unknown]): boolean =>
  {
    return !removedNames.has(entry[0]);
  };

  return {
    ...manifest,
    dependencies: Object.fromEntries(listPackageEntries(manifest.dependencies).filter(isKeptEntry)),
    unsafeDependencies: Object.fromEntries(listPackageEntries(manifest.unsafeDependencies).filter(isKeptEntry)),
  };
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
      const absentList = absentNames.map(formatPackageDisplayName).join(', ');
      const heldList = dependencyNames.length === 0
        ? 'none'
        : dependencyNames.map(formatPackageDisplayName).join(', ');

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

    const draftManifest = removeManifestDependencies(project.value.manifest, names.value);

    const installed = await installChangedManifest({
      context: context,
      project: project.value,
      draftManifest: draftManifest,
      settleManifest: () =>
      {
        return draftManifest;
      },
    });

    if (!installed.success)
    {
      return installed;
    }

    return { success: true, value: { removed: names.value, install: installed.value } };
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
