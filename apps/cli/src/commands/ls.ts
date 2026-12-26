import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { DependencyListName, PathDependency } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range } from '@rattlebell/contract/versions';

import { findDependencyList, getDirectDependencies } from '@rattlebell/contract/manifest';
import { findPackageEntry, formatPackageDisplayName, listSortedPackageEntries } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { RichText } from '../output/blocks.ts';

import { formatWaivingListNote, isUnsafeList } from '../lib/dependency-lists.ts';
import { formatLockedPackage } from '../lib/locked-packages.ts';
import { loadNearestProjectFiles } from '../lib/project-files.ts';
import { buildNext, buildNote } from '../output/blocks.ts';

type LsDependency = {
  name: PackageName;
  requested: Range | PathDependency;
  // The list of rattlebell.json that holds it.
  list: DependencyListName;
  // Whether that list is unsafeDependencies.
  isUnsafe: boolean;
  // null when the lockfile holds no entry for the dependency.
  locked: LockedPackage | null;
};

export type LsResult = {
  dependencies: LsDependency[];
};

const formatRequested = (requested: Range | PathDependency): string =>
{
  if (typeof requested === 'string')
  {
    return requested;
  }

  if (requested.version === undefined)
  {
    return `path ${requested.path}`;
  }

  return `path ${requested.path} (${requested.version})`;
};

const buildLockedCell = (locked: LockedPackage | null): RichText =>
{
  return locked === null ? [{ role: 'attention', text: 'not installed' }] : formatLockedPackage(locked);
};

export const lsCommand: Command<'ls', LsResult> = {
  run: async (_, context) =>
  {
    const files = await loadNearestProjectFiles(context.cwd);

    if (!files.success)
    {
      return files;
    }

    const { project, lockfile } = files.value;
    const requestedByName = listSortedPackageEntries(getDirectDependencies(project.manifest));

    const dependencies = requestedByName.map(([name, requested]): LsDependency =>
    {
      const list = findDependencyList(project.manifest, name);

      if (list === null)
      {
        throw new Error(`${name} is a direct dependency that stands in no list of the manifest.`);
      }

      return {
        name: name,
        requested: requested,
        list: list,
        isUnsafe: isUnsafeList(list),
        locked: lockfile === null ? null : findPackageEntry(lockfile.packages, name),
      };
    });

    return { success: true, value: { dependencies: dependencies } };
  },
  blocks: (result) =>
  {
    if (result.dependencies.length === 0)
    {
      return [buildNote('No dependencies')];
    }

    const rows = result.dependencies.map((dependency): RichText[] =>
    {
      return [
        formatPackageDisplayName(dependency.name),
        `${formatRequested(dependency.requested)}${formatWaivingListNote(dependency.list)}`,
        buildLockedCell(dependency.locked),
      ];
    });
    const isInstallMissing = result.dependencies.some((dependency) => dependency.locked === null);

    return [
      { kind: 'table', header: ['Package', 'Requested', 'Locked'], rows: rows },
      ...(isInstallMissing ? [buildNext({ command: 'install', text: null })] : []),
    ];
  },
};
