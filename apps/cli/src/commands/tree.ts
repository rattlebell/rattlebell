import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { DependencyListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { findDependencyList } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { TreeNode } from '../output/blocks.ts';

import { formatCount } from '../lib/format-count.ts';
import { collectNamesReachableFromManifest, collectReachableNames } from '../lib/locked-packages.ts';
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
};

// Beyond the height of any graph; an option left out draws every level.
const TREE_DEPTH_MAX = 1_000_000;

// The selected roots with what stands below them. Each package is expanded once, at the first place that has room
// for its dependencies, so a cycle ends and the text grows with the graph and not with its paths.
const buildDependencyNodes = (result: TreeResult): TreeNode[] =>
{
  const packagesByName = new Map(result.packages.map((treePackage) => [treePackage.name, treePackage]));
  const expandedNames = new Set<PackageName>();
  const roots: TreeNode[] = [];
  // Taking the last pending name first preserves the order of the lockfile when siblings go on in reverse.
  const pending = result.rootName === undefined
    ? result.packages.filter((entry) => entry.list !== null).toReversed()
      .map(({ name }) => ({ name: name, level: 1, siblings: roots }))
    : [{ name: result.rootName, level: 0, siblings: roots }];

  for (let next = pending.pop(); next !== undefined; next = pending.pop())
  {
    const { name, level, siblings } = next;
    const treePackage = packagesByName.get(name);

    if (treePackage === undefined)
    {
      throw new Error(`${name} is a dependency in the graph that stands in no entry of the result.`);
    }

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
      const dependencies = formatCount(dependencyNames.length, 'dependency', 'dependencies');

      text.push(...buildAside(` (${dependencies} not shown)`));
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
    const files = await loadInstalledProjectFiles(context.cwd, `bell tree${rootText}${depthText}`);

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

    return {
      success: true,
      value: {
        projectName: project.manifest.name,
        ...(rootName === null ? {} : { rootName: rootName }),
        depth: depth.value,
        packages: packages,
      },
    };
  },
  blocks: (result) =>
  {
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
