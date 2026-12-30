import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { DependencyListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { foreignLineSchema } from '@rattlebell/contract/foreign-text';
import { findDependencyList } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { TreeNode } from '../output/blocks.ts';

import { formatWaivingListNote } from '../lib/dependency-lists.ts';
import { formatCount } from '../lib/format-count.ts';
import {
  collectNamesReachableFromManifest,
  collectReachableNames,
  formatLockedPackage,
} from '../lib/locked-packages.ts';
import { parsePackageNameArgument } from '../lib/package-arguments.ts';
import { parsePositiveIntegerOption } from '../lib/positive-integer-option.ts';
import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { buildAside, buildNote } from '../output/blocks.ts';
import { buildPackageText, buildWaivingListSpan, listInstallSteps } from '../output/locked-package.ts';

type TreePackage = {
  name: PackageName;
  // null when rattlebell.lock holds no entry for it.
  locked: LockedPackage | null;
  // The list of the root rattlebell.json that holds it, null for an indirect dependency.
  list: DependencyListName | null;
};

export type TreeResult = {
  projectName: PackageName;
  // Only for a tree that starts at a named dependency. Its entry stands in packages too.
  rootName?: PackageName;
  // How many levels the text draws, null for all of them. packages holds the entire selected graph either way.
  depth: number | null;
  // Every package of the tree once, by name.
  packages: TreePackage[];
  // Only with --dot, the drawing of the selected graph up to the requested depth.
  dot?: string;
};

// Beyond the height of any graph; an option left out draws every level.
const TREE_DEPTH_MAX = 1_000_000;

const listRoots = (result: TreeResult): PackageName[] =>
{
  return result.rootName === undefined
    ? result.packages.filter((entry) => entry.list !== null).map(({ name }) => name)
    : [result.rootName];
};

const buildPackageLookup = (result: TreeResult): (name: PackageName) => TreePackage =>
{
  const packagesByName = new Map(result.packages.map((entry) => [entry.name, entry]));

  return (name) =>
  {
    const entry = packagesByName.get(name);

    if (entry === undefined)
    {
      throw new Error(`${name} is a dependency in the graph that stands in no entry of the result.`);
    }

    return entry;
  };
};

const omittedText = (count: number): string =>
{
  return ` (${formatCount(count, 'dependency', 'dependencies')} not shown)`;
};

// Package names are the node IDs. The project has no lockfile entry, and "." cannot be a package name.
// A label can contain a path with spaces, quotes or backslashes. Keep it on one line and quote it for DOT.
const dotNode = (id: string, label: string, isRoot: boolean): string =>
{
  const quoted = JSON.stringify(foreignLineSchema.parse(label));

  return `  "${id}" [label=${quoted}${isRoot ? ', penwidth=2' : ''}];`;
};

// Visit names in insertion order, one level at a time. A shared package belongs at its shortest
// distance from the root, even where a longer path to it comes first in the text tree.
const collectLevels = (
  result: TreeResult,
  roots: PackageName[],
  getPackage: (name: PackageName) => TreePackage,
): Map<PackageName, number> =>
{
  const levels = new Map<PackageName, number>(roots.map((name) => [name, result.rootName === undefined ? 1 : 0]));

  for (const [name, level] of levels)
  {
    if (level === result.depth)
    {
      continue;
    }

    for (const dependency of getPackage(name).locked?.dependencies ?? [])
    {
      if (!levels.has(dependency))
      {
        levels.set(dependency, level + 1);
      }
    }
  }

  return levels;
};

const buildDependencyDot = (result: TreeResult): string =>
{
  const lines = ['digraph dependencies {', '  rankdir=LR;', '  node [shape=box];'];
  const getPackage = buildPackageLookup(result);
  const roots = listRoots(result);
  const levels = collectLevels(result, roots, getPackage);

  if (result.rootName === undefined)
  {
    lines.push(dotNode('.', formatPackageDisplayName(result.projectName), true));

    for (const name of roots)
    {
      lines.push(`  "." -> "${name}";`);
    }
  }

  for (const [name, level] of levels)
  {
    const entry = getPackage(name);
    const dependencies = entry.locked?.dependencies ?? [];
    const cut = level === result.depth && dependencies.length > 0;
    const locked = entry.locked === null ? 'not installed' : formatLockedPackage(entry.locked);
    const label = `${formatPackageDisplayName(name)} ${locked}${formatWaivingListNote(entry.list)}`
      + (cut ? omittedText(dependencies.length) : '');

    lines.push(dotNode(name, label, name === result.rootName));

    if (cut)
    {
      continue;
    }

    for (const dependency of dependencies)
    {
      lines.push(`  "${name}" -> "${dependency}";`);
    }
  }

  return `${lines.join('\n')}\n}\n`;
};

// Expand each package once, so a cycle ends and the text grows with the graph. With a depth limit,
// reserve that expansion for a shortest path so a longer path cannot hide a dependency within reach.
const buildDependencyNodes = (result: TreeResult): TreeNode[] =>
{
  const getPackage = buildPackageLookup(result);
  const rootNames = listRoots(result);
  const levels = result.depth === null ? null : collectLevels(result, rootNames, getPackage);
  const expandedNames = new Set<PackageName>();
  const roots: TreeNode[] = [];
  // Taking the last pending name first preserves the order of the lockfile when siblings go on in reverse.
  const pending = rootNames.toReversed().map((name) =>
  {
    return { name: name, level: result.rootName === undefined ? 1 : 0, siblings: roots };
  });

  for (let next = pending.pop(); next !== undefined; next = pending.pop())
  {
    const { name, level, siblings } = next;
    const treePackage = getPackage(name);
    const text = [...buildPackageText(name, treePackage.locked), buildWaivingListSpan(treePackage.list)];
    const dependencyNames = treePackage.locked?.dependencies ?? [];
    const children: TreeNode[] = [];

    siblings.push({ text: text, children: children });

    if (dependencyNames.length === 0)
    {
      continue;
    }

    if (expandedNames.has(name))
    {
      text.push(...buildAside(' (shown above)'));
      continue;
    }

    if (level === result.depth)
    {
      text.push(...buildAside(omittedText(dependencyNames.length)));
      continue;
    }

    if (levels !== null && levels.get(name) !== level)
    {
      text.push(...buildAside(' (shown below)'));
      continue;
    }

    expandedNames.add(name);

    for (const dependencyName of dependencyNames.toReversed())
    {
      pending.push({ name: dependencyName, level: level + 1, siblings: children });
    }
  }

  return roots;
};

export const treeCommand: Command<'tree', TreeResult> = {
  run: async (input, context) =>
  {
    const depth = parsePositiveIntegerOption({
      commandName: 'tree',
      optionName: 'depth',
      text: input.options.depth,
      maximum: TREE_DEPTH_MAX,
    });

    if (!depth.success)
    {
      return depth;
    }

    let rootName: PackageName | null = null;

    if (input.positionals.length > 0)
    {
      const parsed = parsePackageNameArgument(input.positionals, commandCatalogue.tree.usage);

      if (!parsed.success)
      {
        return parsed;
      }

      rootName = parsed.value;
    }

    const rootText = rootName === null ? '' : ` ${formatPackageDisplayName(rootName)}`;
    const depthText = depth.value === null ? '' : ` --depth ${depth.value}`;
    const dotText = input.options.dot ? ' --dot' : '';
    const files = await loadInstalledProjectFiles(context.cwd, `bell tree${rootText}${depthText}${dotText}`);

    if (!files.success)
    {
      return files;
    }

    const { project, lockfile } = files.value;
    const projectGraph = collectNamesReachableFromManifest(project.manifest, lockfile.packages);

    // A stale entry can still stand in the lockfile. Only start from a package the project actually reaches.
    if (rootName !== null && !projectGraph.has(rootName))
    {
      return {
        success: false,
        error: {
          code: 'not-in-graph',
          message: `No dependency of ${formatPackageDisplayName(project.manifest.name)} leads to ${
            formatPackageDisplayName(rootName)
          }.`,
          fix: 'Run `bell tree` to see the dependencies of the project and check the package name.',
        },
      };
    }

    const graph = rootName === null
      ? projectGraph
      : collectReachableNames({
        startNames: [rootName],
        getNextNames: (name) => findOwnEntry(lockfile.packages, name)?.dependencies ?? [],
      });
    const packages = [...graph.keys()].toSorted(compareCodeUnits).map((name): TreePackage =>
    {
      return {
        name: name,
        locked: findOwnEntry(lockfile.packages, name),
        list: findDependencyList(project.manifest, name),
      };
    });

    const result: TreeResult = {
      projectName: project.manifest.name,
      ...(rootName === null ? {} : { rootName: rootName }),
      depth: depth.value,
      packages: packages,
    };

    return { success: true, value: input.options.dot ? { ...result, dot: buildDependencyDot(result) } : result };
  },
  blocks: (result) =>
  {
    if (result.dot !== undefined)
    {
      return [{ kind: 'verbatim', text: result.dot }];
    }

    if (result.packages.length === 0)
    {
      return [buildNote('No dependencies')];
    }

    const nodes = buildDependencyNodes(result);
    const roots = result.rootName === undefined
      ? [{ text: formatPackageDisplayName(result.projectName), children: nodes }]
      : nodes;

    return [
      { kind: 'tree', roots: roots },
      ...listInstallSteps(result.packages),
    ];
  },
};
