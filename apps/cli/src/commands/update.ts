import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage, Lockfile } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { formatPackageDisplayName, listPackageEntries } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { LockfileYankReport } from '../resolve/locked-yanks.ts';

import { findRegistryVersion } from '../lib/locked-packages.ts';
import { loadLockfile } from '../lib/lockfile.ts';
import { parsePackageNameArguments } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { formatLockfileLine, formatLockfileYankReportLines, installReleasedLocks } from './install.ts';

type PackageChangeMoved = {
  kind: 'moved';
  name: PackageName;
  leftVersion: Version;
  tookVersion: Version;
};

type PackageChangeAdded = {
  kind: 'added';
  name: PackageName;
  tookVersion: Version;
};

type PackageChangeRemoved = {
  kind: 'removed';
  name: PackageName;
  leftVersion: Version;
};

type PackageChange = PackageChangeMoved | PackageChangeAdded | PackageChangeRemoved;

export type UpdateResult = {
  changes: PackageChange[];
  lockfileChanged: boolean;
  yanks: LockfileYankReport;
};

const listRegistryNames = (packages: Lockfile['packages']): PackageName[] =>
{
  const registryEntries = listPackageEntries(packages).filter(([, entry]) =>
  {
    return entry.source === 'registry';
  });

  return registryEntries.map(([name]) => name);
};

// null when no name is given, which releases every package.
export const parseReleasedNames = (positionals: string[], usage: string): BellResult<PackageName[] | null> =>
{
  if (positionals.length === 0)
  {
    return { success: true, value: null };
  }

  return parsePackageNameArguments(positionals, usage);
};

// With no names, every package the lockfile locks from the registry; a project without a lockfile resolves afresh.
export const findReleasedNames = (params: {
  names: PackageName[] | null;
  lockfile: Lockfile | null;
  usage: string;
}): BellResult<Set<PackageName>> =>
{
  const lockedNames = params.lockfile === null ? [] : listRegistryNames(params.lockfile.packages);

  if (params.names === null)
  {
    return { success: true, value: new Set(lockedNames) };
  }

  const absentNames = params.names.filter((name) =>
  {
    return !lockedNames.includes(name);
  });

  if (absentNames.length === 0)
  {
    return { success: true, value: new Set(params.names) };
  }

  const absentList = absentNames.map(formatPackageDisplayName).join(', ');

  if (params.lockfile === null)
  {
    return {
      success: false,
      error: {
        code: 'not-found',
        message: `The project has no ${LOCKFILE_FILE_NAME}, so it locks no version of ${absentList}.`,
        fix: `Run \`bell install\` to resolve the dependencies and write ${LOCKFILE_FILE_NAME}.`,
      },
    };
  }

  const lockedList = lockedNames.length === 0 ? 'none' : lockedNames.map(formatPackageDisplayName).join(', ');

  return {
    success: false,
    error: {
      code: 'not-found',
      message:
        `${LOCKFILE_FILE_NAME} locks no version of ${absentList} from the registry; the packages it locks from the registry are: ${lockedList}.`,
      fix:
        `Run \`${params.usage}\` again with only names of the packages ${LOCKFILE_FILE_NAME} locks from the registry: ${lockedList}.`,
    },
  };
};

// A path entry holds no version, so a name that switches between the registry and a path lists no change.
const findPackageChange = (params: {
  name: PackageName;
  left: LockedPackage | null;
  took: LockedPackage | null;
}): PackageChange | null =>
{
  const leftVersion = findRegistryVersion(params.left);
  const tookVersion = findRegistryVersion(params.took);

  if (params.left === null && tookVersion !== null)
  {
    return { kind: 'added', name: params.name, tookVersion: tookVersion };
  }

  if (params.took === null && leftVersion !== null)
  {
    return { kind: 'removed', name: params.name, leftVersion: leftVersion };
  }

  if (leftVersion !== null && tookVersion !== null && leftVersion !== tookVersion)
  {
    return { kind: 'moved', name: params.name, leftVersion: leftVersion, tookVersion: tookVersion };
  }

  return null;
};

const listPackageChanges = (previous: Lockfile | null, packages: Lockfile['packages']): PackageChange[] =>
{
  const leftEntries = new Map<PackageName, LockedPackage>(
    previous === null ? [] : listPackageEntries(previous.packages),
  );
  const tookEntries = new Map<PackageName, LockedPackage>(listPackageEntries(packages));
  const names = new Set([...leftEntries.keys(), ...tookEntries.keys()]);
  const changes = [...names].toSorted().map((name) =>
  {
    return findPackageChange({ name: name, left: leftEntries.get(name) ?? null, took: tookEntries.get(name) ?? null });
  });

  return changes.filter((change): change is PackageChange => change !== null);
};

const formatPackageChange = (change: PackageChange): string =>
{
  const packageText = formatPackageDisplayName(change.name);

  switch (change.kind)
  {
    case 'moved':
      return `Moved ${packageText} from ${change.leftVersion} to ${change.tookVersion}.`;
    case 'added':
      return `Added ${packageText} ${change.tookVersion}, a new dependency.`;
    case 'removed':
      return `Removed ${packageText} ${change.leftVersion}, which no package needs any more.`;
  }
};

export const updateCommand: Command<'update', UpdateResult> = {
  run: async (input, context) =>
  {
    const names = parseReleasedNames(input.positionals, commandCatalogue.update.usage);

    if (!names.success)
    {
      return names;
    }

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

    const released = findReleasedNames({
      names: names.value,
      lockfile: lockfile.value,
      usage: commandCatalogue.update.usage,
    });

    if (!released.success)
    {
      return released;
    }

    const installed = await installReleasedLocks({
      context: context,
      project: project.value,
      lockfile: lockfile.value,
      released: released.value,
    });

    if (!installed.success)
    {
      return installed;
    }

    return {
      success: true,
      value: {
        changes: listPackageChanges(lockfile.value, installed.value.packages),
        lockfileChanged: installed.value.lockfileChanged,
        yanks: installed.value.yanks,
      },
    };
  },
  text: (result) =>
  {
    const changeLines = result.changes.length === 0
      ? ['No package moved.']
      : result.changes.map(formatPackageChange);

    return [
      ...changeLines,
      formatLockfileLine(result.lockfileChanged),
      ...formatLockfileYankReportLines(result.yanks),
    ].join('\n');
  },
};
