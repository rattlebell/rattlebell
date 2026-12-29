import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { DependencyListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { findDependencyList, getDirectDependencies } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName, listPackageNames } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { DependencyChainLink } from '../lib/dependency-chains.ts';
import type { InstalledProjectFiles } from '../lib/project-files.ts';
import type { TreeNode } from '../output/blocks.ts';

import { isUnsafeList } from '../lib/dependency-lists.ts';
import { formatCount } from '../lib/format-count.ts';
import { collectNamesLeadingTo } from '../lib/locked-packages.ts';
import { parsePackageNameArgument } from '../lib/package-arguments.ts';
import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { buildNote, parseAsideProse } from '../output/blocks.ts';
import { buildPackageText, buildWaivingListSpan } from '../output/locked-package.ts';

export type WhyResult = {
  projectName: PackageName;
  name: PackageName;
  locked: LockedPackage;
  // The list of the root rattlebell.json that holds it, null when none does.
  list: DependencyListName | null;
  // Whether that list is unsafeDependencies.
  isUnsafe: boolean;
  // Each chain runs from a direct dependency of the project to the package; empty when no chain reaches it.
  chains: DependencyChainLink[][];
};

// The entry of a package a call names, for a command that takes none but those of the lockfile.
export const findGraphPackage = (params: {
  files: InstalledProjectFiles;
  name: PackageName;
  // What the fix runs again.
  rerunCommandLine: string;
}): BellResult<LockedPackage> =>
{
  const { project, lockfile } = params.files;
  const locked = findOwnEntry(lockfile.packages, params.name);

  if (locked !== null)
  {
    return { success: true, value: locked };
  }

  const displayName = formatPackageDisplayName(params.name);

  return {
    success: false,
    error: {
      code: 'not-in-graph',
      message:
        `${LOCKFILE_FILE_NAME} in ${project.folderPath} holds no package ${displayName}, so no dependency of the project leads to it.`,
      fix:
        `Check the spelling of ${displayName}; \`bell ls\` lists the direct dependencies of the project. If rattlebell.json declares ${displayName} already, run \`bell install\` in ${project.folderPath} to lock it, then run \`${params.rerunCommandLine}\` again.`,
    },
  };
};

const formatChainKey = (chain: DependencyChainLink[]): string =>
{
  // A space sorts below every character of a package name, so the keys order like the lists of names.
  return chain.map((link) => link.name).join(' ');
};

// Shortest first, then by the names in code-unit order, so every machine prints the chains alike.
const compareChains = (left: DependencyChainLink[], right: DependencyChainLink[]): number =>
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
  packages: LockfileFormat2['packages'];
  targetName: PackageName;
}): DependencyChainLink[][] =>
{
  // Only a package that leads to the target can carry a chain, so the walk enters no other.
  const leadingNames = collectNamesLeadingTo(params.packages, params.targetName);

  const findChainsFrom = (name: PackageName, chainBefore: DependencyChainLink[]): DependencyChainLink[][] =>
  {
    const locked = findOwnEntry(params.packages, name);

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

// One branch for each package the chains start with, in the order of the chains. Every chain ends at the same package and
// holds it once, so none is the start of another.
const buildChainNodes = (chains: DependencyChainLink[][]): TreeNode[] =>
{
  const chainsByStart = Map.groupBy(chains.filter((chain) => chain.length > 0), (chain) => chain[0]?.name);

  return [...chainsByStart.values()].flatMap((started): TreeNode[] =>
  {
    const start = started[0]?.[0];

    return start === undefined
      ? []
      : [{
        text: buildPackageText(start.name, start.locked),
        children: buildChainNodes(started.map((chain) => chain.slice(1))),
      }];
  });
};

export const whyCommand: Command<'why', WhyResult> = {
  run: async (input, context) =>
  {
    const name = parsePackageNameArgument(input.positionals, commandCatalogue.why.usage);

    if (!name.success)
    {
      return name;
    }

    const commandLine = `bell why ${formatPackageDisplayName(name.value)}`;
    const files = await loadInstalledProjectFiles(context.cwd, commandLine);

    if (!files.success)
    {
      return files;
    }

    const locked = findGraphPackage({ files: files.value, name: name.value, rerunCommandLine: commandLine });

    if (!locked.success)
    {
      return locked;
    }

    const { project, lockfile } = files.value;
    const rootDependencyNames = listPackageNames(getDirectDependencies(project.manifest));
    const chains = findDependencyChains({
      rootDependencyNames: rootDependencyNames,
      packages: lockfile.packages,
      targetName: name.value,
    });

    const list = findDependencyList(project.manifest, name.value);

    return {
      success: true,
      value: {
        projectName: project.manifest.name,
        name: name.value,
        locked: locked.value,
        list: list,
        isUnsafe: isUnsafeList(list),
        chains: chains,
      },
    };
  },
  blocks: (result) =>
  {
    const target = buildPackageText(result.name, result.locked);
    const waivingSpan = buildWaivingListSpan(result.list);
    const projectName = formatPackageDisplayName(result.projectName);

    if (result.chains.length === 0)
    {
      const unreachedStatement = ` is in ${LOCKFILE_FILE_NAME}, but no dependency of ${projectName} leads to it`;

      return [
        buildNote(
          [...target, waivingSpan, { role: 'content', text: unreachedStatement }],
          parseAsideProse('The next `bell install` removes it'),
        ),
      ];
    }

    const chains = formatCount(result.chains.length, 'chain', 'chains');
    const chainsStatement = ` is in the graph of ${projectName} through ${chains}`;

    return [
      buildNote([...target, waivingSpan, { role: 'content', text: chainsStatement }]),
      { kind: 'tree', roots: [{ text: projectName, children: buildChainNodes(result.chains) }] },
    ];
  },
};
