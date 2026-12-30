import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { DependencyListName, ManifestDependencyLists } from '@rattlebell/contract/manifest';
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

import { refuseArguments } from '../command.ts';
import { buildShortestChainFinder } from '../lib/dependency-chains.ts';
import { isUnsafeList } from '../lib/dependency-lists.ts';
import { formatCount } from '../lib/format-count.ts';
import { findFirstChains } from '../lib/limited-chains.ts';
import { collectNamesLeadingTo } from '../lib/locked-packages.ts';
import { parsePackageNameArgument } from '../lib/package-arguments.ts';
import { parsePositiveIntegerOption } from '../lib/positive-integer-option.ts';
import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { buildNote, parseAsideProse } from '../output/blocks.ts';
import { buildPackageText, buildWaivingListSpan } from '../output/locked-package.ts';

export const WHY_LIMIT_MAX = 1_000_000;

export type WhyResult = {
  projectName: PackageName;
  name: PackageName;
  locked: LockedPackage;
  // The list of the root rattlebell.json that holds it, null when none does.
  list: DependencyListName | null;
  // Whether that list is unsafeDependencies.
  isUnsafe: boolean;
  // Present only when --shortest asked for the first chain alone.
  shortestOnly?: true;
  // Present together only when --limit bounds the search.
  limit?: number;
  hasMore?: boolean;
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

// Every chain without a repeated package from a direct dependency of the project to the target, or the first alone.
const findDependencyChains = (params: {
  manifest: ManifestDependencyLists;
  packages: LockfileFormat2['packages'];
  targetName: PackageName;
  shortest: boolean;
}): DependencyChainLink[][] =>
{
  if (params.shortest)
  {
    const findChain = buildShortestChainFinder(params.manifest, params.packages);
    const chain = findChain(params.targetName);

    return chain === null ? [] : [chain];
  }

  // Only a package that leads to the target can carry a chain, so the walk enters no other.
  const leadingNames = collectNamesLeadingTo(params.packages, params.targetName);

  const chains: DependencyChainLink[][] = [];
  const chain: DependencyChainLink[] = [];
  const onChain = new Set<PackageName>();
  const pending = [listPackageNames(getDirectDependencies(params.manifest)).values()];

  // Each added link opens an iterator over its dependencies. Take it back when that iterator ends,
  // so another branch can reach the same package. Copy a chain only when it reaches the target.
  while (pending.length > 0)
  {
    const next = pending.at(-1)?.next();
    if (next === undefined || next.done === true)
    {
      pending.pop();
      const last = chain.pop();
      if (last !== undefined)
      {
        onChain.delete(last.name);
      }

      continue;
    }

    const name = next.value;
    if (!leadingNames.has(name) || onChain.has(name))
    {
      continue;
    }

    const locked = findOwnEntry(params.packages, name);
    if (locked === null)
    {
      continue;
    }

    const link = { name: name, locked: locked };
    if (name === params.targetName)
    {
      chains.push([...chain, link]);
      continue;
    }

    chain.push(link);
    onChain.add(name);
    pending.push(locked.dependencies.values());
  }

  return chains.sort(compareChains);
};

// One branch for each package the chains start with, in the order of the chains. Every chain ends at the same package and
// holds it once, so none is the start of another.
const buildChainNodes = (chains: DependencyChainLink[][]): TreeNode[] =>
{
  const [only] = chains;

  if (chains.length === 1 && only !== undefined)
  {
    return only.reduceRight<TreeNode[]>((children, link) =>
    {
      return [{ text: buildPackageText(link.name, link.locked), children: children }];
    }, []);
  }

  // A shared prefix has a single set of children. Add them in the order the chains first reach them.
  type Branches = { nodes: TreeNode[]; byName: Map<PackageName, Branches>; };
  const roots: Branches = { nodes: [], byName: new Map() };

  for (const chain of chains)
  {
    let parent = roots;
    for (const link of chain)
    {
      let child = parent.byName.get(link.name);
      if (child === undefined)
      {
        child = { nodes: [], byName: new Map() };
        parent.byName.set(link.name, child);
        parent.nodes.push({ text: buildPackageText(link.name, link.locked), children: child.nodes });
      }

      parent = child;
    }
  }

  return roots.nodes;
};

export const whyCommand: Command<'why', WhyResult> = {
  run: async (input, context) =>
  {
    const limit = parsePositiveIntegerOption({
      commandName: 'why',
      optionName: 'limit',
      text: input.options.limit,
      maximum: WHY_LIMIT_MAX,
    });

    if (!limit.success)
    {
      return limit;
    }

    if (limit.value !== null && input.options.shortest)
    {
      return refuseArguments('why', 'Use either --shortest or --limit to select chains.');
    }

    const name = parsePackageNameArgument(input.positionals, commandCatalogue.why.usage);

    if (!name.success)
    {
      return name;
    }

    const commandLine = `bell why ${formatPackageDisplayName(name.value)}${
      input.options.shortest ? ' --shortest' : limit.value === null ? '' : ` --limit ${limit.value}`
    }`;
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
    const graph = { manifest: project.manifest, packages: lockfile.packages, targetName: name.value };
    const answer = limit.value === null
      ? { chains: findDependencyChains({ ...graph, shortest: input.options.shortest }) }
      : { limit: limit.value, ...findFirstChains({ ...graph, limit: limit.value }) };

    const list = findDependencyList(project.manifest, name.value);

    return {
      success: true,
      value: {
        projectName: project.manifest.name,
        name: name.value,
        locked: locked.value,
        list: list,
        isUnsafe: isUnsafeList(list),
        ...(input.options.shortest ? { shortestOnly: true } : {}),
        ...answer,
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
    const summary = result.shortestOnly === true
      ? buildNote([{ role: 'content', text: `A shortest chain from ${projectName} to ` }, ...target, waivingSpan])
      : buildNote([...target, waivingSpan, {
        role: 'content',
        text: result.hasMore === true
          ? ` is in the graph of ${projectName}. Showing ${chains}. More chains exist.`
          : ` is in the graph of ${projectName} through ${chains}`,
      }]);

    return [
      summary,
      { kind: 'tree', roots: [{ text: projectName, children: buildChainNodes(result.chains) }] },
    ];
  },
};
