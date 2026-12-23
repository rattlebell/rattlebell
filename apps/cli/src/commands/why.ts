import type { BellError } from '@rattlebell/contract/errors';
import type { LockedPackage, Lockfile } from '@rattlebell/contract/lockfile';
import type { DependencyListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { findDependencyList, getDirectDependencies } from '@rattlebell/contract/manifest';
import {
  findPackageEntry,
  formatPackageDisplayName,
  listPackageEntries,
  listPackageNames,
} from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { formatWaivingListNote, isUnsafeList } from '../lib/dependency-lists.ts';
import { collectReachableNames, formatLockedPackage } from '../lib/locked-packages.ts';
import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { parsePackageNameArgument } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';

type WhyChainLink = {
  name: PackageName;
  locked: LockedPackage;
};

export type WhyResult = {
  projectName: PackageName;
  name: PackageName;
  locked: LockedPackage;
  // The list of the root rattlebell.json that holds it, null when none does.
  list: DependencyListName | null;
  // Whether that list is unsafeDependencies.
  isUnsafe: boolean;
  // Each chain runs from a direct dependency of the project to the package; empty when no chain reaches it.
  chains: WhyChainLink[][];
};

const buildNotInGraphError = (params: {
  projectFolderPath: string;
  name: PackageName;
}): BellError =>
{
  const displayName = formatPackageDisplayName(params.name);

  return {
    code: 'not-in-graph',
    message:
      `${LOCKFILE_FILE_NAME} in ${params.projectFolderPath} holds no package ${displayName}, so no dependency of the project leads to it.`,
    fix:
      `Check the spelling of ${displayName}; \`bell ls\` lists the direct dependencies of the project. If rattlebell.json declares ${displayName} already, run \`bell install\` in ${params.projectFolderPath} to lock it, then run \`bell why ${displayName}\` again.`,
  };
};

const collectDependentNamesByName = (packages: Lockfile['packages']): Map<PackageName, PackageName[]> =>
{
  const dependentNamesByName = new Map<PackageName, PackageName[]>();

  for (const [name, lockedPackage] of listPackageEntries(packages))
  {
    for (const dependencyName of lockedPackage.dependencies)
    {
      dependentNamesByName.set(dependencyName, [...(dependentNamesByName.get(dependencyName) ?? []), name]);
    }
  }

  return dependentNamesByName;
};

const formatChainKey = (chain: WhyChainLink[]): string =>
{
  // A space sorts below every character of a package name, so the keys order like the lists of names.
  return chain.map((link) => link.name).join(' ');
};

// Shortest first, then by the names in code-unit order, so every machine prints the chains alike.
const compareChains = (left: WhyChainLink[], right: WhyChainLink[]): number =>
{
  if (left.length !== right.length)
  {
    return left.length - right.length;
  }

  return compareCodeUnits(formatChainKey(left), formatChainKey(right));
};

// Every chain without a repeated package from a direct dependency of the project to the target.
const findDependencyChains = (params: {
  rootDependencyNames: PackageName[];
  packages: Lockfile['packages'];
  targetName: PackageName;
}): WhyChainLink[][] =>
{
  const dependentNamesByName = collectDependentNamesByName(params.packages);
  // Only a package that leads to the target can carry a chain, so the walk enters no other.
  const leadingNames = collectReachableNames({
    startNames: [params.targetName],
    getNextNames: (name) =>
    {
      return dependentNamesByName.get(name) ?? [];
    },
  });

  const findChainsFrom = (name: PackageName, chainBefore: WhyChainLink[]): WhyChainLink[][] =>
  {
    const locked = findPackageEntry(params.packages, name);

    if (locked === null)
    {
      return [];
    }

    const chain = [...chainBefore, { name: name, locked: locked }];

    if (name === params.targetName)
    {
      return [chain];
    }

    return locked.dependencies
      .filter((dependencyName) =>
      {
        return leadingNames.has(dependencyName) && !chain.some((link) => link.name === dependencyName);
      })
      .flatMap((dependencyName) => findChainsFrom(dependencyName, chain));
  };

  return params.rootDependencyNames
    .filter((name) => leadingNames.has(name))
    .flatMap((name) => findChainsFrom(name, []))
    .toSorted(compareChains);
};

const formatLink = (link: WhyChainLink): string =>
{
  return `${formatPackageDisplayName(link.name)} ${formatLockedPackage(link.locked)}`;
};

const formatHeadLine = (result: WhyResult): string =>
{
  const target = `${formatLink(result)}${formatWaivingListNote(result.list)}`;
  const projectName = formatPackageDisplayName(result.projectName);

  switch (result.chains.length)
  {
    case 0:
      return `${target} is in ${LOCKFILE_FILE_NAME}, but no dependency of ${projectName} leads to it, so the next \`bell install\` removes it.`;
    case 1:
      return `${target} is in the graph of ${projectName} through 1 chain:`;
    default:
      return `${target} is in the graph of ${projectName} through ${result.chains.length} chains, shortest first:`;
  }
};

export const whyCommand: Command<'why', WhyResult> = {
  run: async (input, context) =>
  {
    const name = parsePackageNameArgument(input.positionals, commandCatalogue.why.usage);

    if (!name.success)
    {
      return name;
    }

    const project = await loadProject(context.cwd);

    if (!project.success)
    {
      return project;
    }

    const lockfile = await loadInstalledLockfile(
      project.value.folderPath,
      `bell why ${formatPackageDisplayName(name.value)}`,
    );

    if (!lockfile.success)
    {
      return lockfile;
    }

    const locked = findPackageEntry(lockfile.value.packages, name.value);

    if (locked === null)
    {
      return {
        success: false,
        error: buildNotInGraphError({ projectFolderPath: project.value.folderPath, name: name.value }),
      };
    }

    const rootDependencyNames = listPackageNames(getDirectDependencies(project.value.manifest));
    const chains = findDependencyChains({
      rootDependencyNames: rootDependencyNames,
      packages: lockfile.value.packages,
      targetName: name.value,
    });

    const list = findDependencyList(project.value.manifest, name.value);

    return {
      success: true,
      value: {
        projectName: project.value.manifest.name,
        name: name.value,
        locked: locked,
        list: list,
        isUnsafe: isUnsafeList(list),
        chains: chains,
      },
    };
  },
  text: (result) =>
  {
    const projectName = formatPackageDisplayName(result.projectName);
    const chainLines = result.chains.map((chain) =>
    {
      return `  ${[projectName, ...chain.map(formatLink)].join(' → ')}`;
    });

    return [formatHeadLine(result), ...chainLines].join('\n');
  },
};
