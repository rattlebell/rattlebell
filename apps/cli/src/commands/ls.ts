import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { PathDependency } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range } from '@rattlebell/contract/versions';

import { getDirectDependencies, isUnsafeDependency } from '@rattlebell/contract/manifest';
import { findPackageEntry, formatPackageDisplayName, listSortedPackageEntries } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { formatLockedPackage } from '../lib/locked-packages.ts';
import { loadLockfile } from '../lib/lockfile.ts';
import { loadProject } from '../lib/project.ts';

type LsDependency = {
  name: PackageName;
  requested: Range | PathDependency;
  // It stands in unsafeDependencies, else in dependencies.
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
    const project = await loadProject(context.cwd);

    if (!project.success)
    {
      return project;
    }

    const lockfile = await loadLockfile(project.value.folderPath);

    if (!lockfile.success)
    {
      return lockfile;
    }

    const requestedByName = listSortedPackageEntries(getDirectDependencies(project.value.manifest));

    const dependencies = requestedByName.map(([name, requested]): LsDependency =>
    {
      return {
        name: name,
        requested: requested,
        isUnsafe: isUnsafeDependency(project.value.manifest, name),
        locked: lockfile.value === null ? null : findPackageEntry(lockfile.value.packages, name),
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
      const unsafeText = dependency.isUnsafe ? ' (in unsafeDependencies)' : '';

      return `${formatPackageDisplayName(dependency.name)} ${formatRequested(dependency.requested)}${unsafeText}: ${
        formatLocked(dependency.locked)
      }`;
    }).join('\n');
  },
};
