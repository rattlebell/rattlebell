import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { DependencyListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findDependencyList } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { Span, TreeNode } from '../output/blocks.ts';

import { formatWaivingListNote } from '../lib/dependency-lists.ts';
import { formatCount } from '../lib/format-count.ts';
import { collectProjectPackageNames } from '../lib/locked-packages.ts';
import { parsePositiveIntegerOption } from '../lib/positive-integer-option.ts';
import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { buildAside, buildNext, buildNote } from '../output/blocks.ts';
import { buildPackageText } from '../output/locked-package.ts';

type TreePackage = {
  name: PackageName;
  // null when rattlebell.lock holds no entry for it.
  locked: LockedPackage | null;
  // The list of the root rattlebell.json that holds it, null for an indirect dependency.
  list: DependencyListName | null;
};

export type TreeResult = {
  projectName: PackageName;
  // How many levels the text draws, null for all of them. packages holds the whole graph either way.
  depth: number | null;
  // Every package a dependency of the project leads to, once, by name.
  packages: TreePackage[];
};

// Beyond the height of any graph; an option left out draws every level.
const TREE_DEPTH_MAX = 1_000_000;

const buildWaivingNote = (list: DependencyListName | null): Span[] =>
{
  const note = formatWaivingListNote(list);

  return note === '' ? [] : [{ role: 'attention', text: note }];
};

// The direct dependencies with what stands below them. Each package is expanded once, at the first place that has room
// for its dependencies, so a cycle ends and the text grows with the graph and not with its paths.
const buildDependencyNodes = (result: TreeResult): TreeNode[] =>
{
  const packagesByName = new Map(result.packages.map((treePackage) => [treePackage.name, treePackage]));
  const expandedNames = new Set<PackageName>();

  const buildNode = (name: PackageName, level: number): TreeNode =>
  {
    const treePackage = packagesByName.get(name);

    if (treePackage === undefined)
    {
      throw new Error(`${name} is a dependency in the graph that stands in no entry of the result.`);
    }

    const text = [...buildPackageText(name, treePackage.locked), ...buildWaivingNote(treePackage.list)];
    const dependencyNames = treePackage.locked?.dependencies ?? [];

    if (dependencyNames.length === 0)
    {
      return { text: text, children: [] };
    }

    if (expandedNames.has(name))
    {
      return { text: [...text, ...buildAside(' (shown above)')], children: [] };
    }

    if (level === result.depth)
    {
      const dependencies = formatCount(dependencyNames.length, 'dependency', 'dependencies');

      return { text: [...text, ...buildAside(` (${dependencies} not shown)`)], children: [] };
    }

    expandedNames.add(name);

    return {
      text: text,
      children: dependencyNames.map((dependencyName) => buildNode(dependencyName, level + 1)),
    };
  };

  return result.packages
    .filter((treePackage) => treePackage.list !== null)
    .map((treePackage) => buildNode(treePackage.name, 1));
};

export const treeCommand: Command<'tree', TreeResult> = {
  run: async (input, context) =>
  {
    const depth = parsePositiveIntegerOption({
      commandName: 'tree',
      optionName: 'depth',
      text: input.options.depth,
      unit: 'levels',
      maximum: TREE_DEPTH_MAX,
    });

    if (!depth.success)
    {
      return depth;
    }

    const files = await loadInstalledProjectFiles(
      context.cwd,
      depth.value === null ? 'bell tree' : `bell tree --depth ${depth.value}`,
    );

    if (!files.success)
    {
      return files;
    }

    const { project, lockfile } = files.value;
    const names = [...collectProjectPackageNames(project.manifest, lockfile.packages)].toSorted(compareCodeUnits);

    const packages = names.map((name): TreePackage =>
    {
      return {
        name: name,
        locked: findOwnEntry(lockfile.packages, name),
        list: findDependencyList(project.manifest, name),
      };
    });

    return {
      success: true,
      value: { projectName: project.manifest.name, depth: depth.value, packages: packages },
    };
  },
  blocks: (result) =>
  {
    if (result.packages.length === 0)
    {
      return [buildNote('No dependencies')];
    }

    const projectName = formatPackageDisplayName(result.projectName);
    const isInstallMissing = result.packages.some((treePackage) => treePackage.locked === null);

    return [
      { kind: 'tree', roots: [{ text: projectName, children: buildDependencyNodes(result) }] },
      ...(isInstallMissing ? [buildNext({ command: 'install', text: null })] : []),
    ];
  },
};
