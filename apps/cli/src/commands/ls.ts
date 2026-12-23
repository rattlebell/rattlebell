import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { DependencyListName, PathDependency } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range } from '@rattlebell/contract/versions';

import { findDependencyList, getDirectDependencies } from '@rattlebell/contract/manifest';
import { findPackageEntry, formatPackageDisplayName, listSortedPackageEntries } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { formatWaivingListNote, isUnsafeList } from '../lib/dependency-lists.ts';
import { formatLockedPackage } from '../lib/locked-packages.ts';
import { loadNearestProjectFiles } from '../lib/project-files.ts';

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

const formatLocked = (locked: LockedPackage | null): string =>
{
  return locked === null ? 'not installed' : formatLockedPackage(locked);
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
  text: (result) =>
  {
    if (result.dependencies.length === 0)
    {
      return 'No dependencies.';
    }

    return result.dependencies.map((dependency) =>
    {
      const requestedText = `${formatRequested(dependency.requested)}${formatWaivingListNote(dependency.list)}`;

      return `${formatPackageDisplayName(dependency.name)} ${requestedText}: ${formatLocked(dependency.locked)}`;
    }).join('\n');
  },
};
