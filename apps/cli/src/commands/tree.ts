import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { DependencyListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { foreignLineSchema } from '@rattlebell/contract/foreign-text';
import { findDependencyList } from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName, listPackageEntries } from '@rattlebell/contract/names';
import { collectReachableNames } from '@rattlebell/proof-system/crate/graph';

import type { Command } from '../command.ts';
import type { Span, TreeNode } from '../output/blocks.ts';

import { formatWaivingListNote } from '../lib/dependency-lists.ts';
import { formatCount } from '../lib/format-count.ts';
import { collectDependents, collectNamesReachableFromManifest, formatLockedPackage } from '../lib/locked-packages.ts';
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
  // With --invert, the packages that name this one. A non-null list adds the project itself.
  dependents?: PackageName[];
};

export type TreeResult = {
  projectName: PackageName;
  // Only for a tree that starts at a named dependency. Its entry stands in packages too.
  rootName?: PackageName;
  // With --invert, follow dependents from the named package back to the project.
  inverted?: true;
  // How many levels the text draws, null for all of them. packages holds the entire selected graph either way.
  depth: number | null;
  // Every package of the tree once, by name.
  packages: TreePackage[];
  // Only with --dot, the drawing of the selected graph up to the requested depth.
  dot?: string;
};

// Beyond the height of any graph; an option left out draws every level.
const TREE_DEPTH_MAX = 1_000_000;

// The project has no lockfile entry. It starts the whole tree and ends each branch of an inverted one.
type NodeKey = PackageName | null;
type DrawingNode = { entry: TreePackage | null; next: NodeKey[]; };
type NodeLookup = (key: NodeKey) => DrawingNode;

const buildNodeLookup = (result: TreeResult): NodeLookup =>
{
  const nodes = new Map<NodeKey, DrawingNode>();
  const direct: PackageName[] = [];

  for (const entry of result.packages)
  {
    if (entry.list !== null && result.rootName === undefined)
    {
      direct.push(entry.name);
    }

    const names = entry.dependents ?? entry.locked?.dependencies ?? [];
    const leadsToProject = result.inverted === true && entry.list !== null;

    nodes.set(entry.name, { entry: entry, next: leadsToProject ? [null, ...names] : names });
  }

  nodes.set(null, { entry: null, next: direct });

  return (key) =>
  {
    const node = nodes.get(key);

    if (node === undefined)
    {
      throw new Error(`${key} is a dependency in the graph that stands in no entry of the result.`);
    }

    return node;
  };
};

const omittedText = (result: TreeResult, count: number): string =>
{
  const text = result.inverted === true
    ? formatCount(count, 'dependent', 'dependents')
    : formatCount(count, 'dependency', 'dependencies');

  return ` (${text} not shown)`;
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
const collectLevels = (result: TreeResult, lookup: NodeLookup): Map<NodeKey, number> =>
{
  const levels = new Map<NodeKey, number>([[result.rootName ?? null, 0]]);

  for (const [name, level] of levels)
  {
    if (level === result.depth)
    {
      continue;
    }

    for (const next of lookup(name).next)
    {
      if (!levels.has(next))
      {
        levels.set(next, level + 1);
      }
    }
  }

  return levels;
};

const formatDotLabel = (result: TreeResult, entry: TreePackage | null): string =>
{
  if (entry === null)
  {
    return formatPackageDisplayName(result.projectName);
  }

  const locked = entry.locked === null ? 'not installed' : formatLockedPackage(entry.locked);

  return `${formatPackageDisplayName(entry.name)} ${locked}${formatWaivingListNote(entry.list)}`;
};

const buildDependencyDot = (result: TreeResult): string =>
{
  const lines = ['digraph dependencies {', '  rankdir=LR;', '  node [shape=box];'];
  const lookup = buildNodeLookup(result);

  for (const [name, level] of collectLevels(result, lookup))
  {
    const { entry, next } = lookup(name);
    const cut = level === result.depth && next.length > 0;
    const label = formatDotLabel(result, entry) + (cut ? omittedText(result, next.length) : '');

    lines.push(dotNode(name ?? '.', label, level === 0));

    if (cut)
    {
      continue;
    }

    for (const child of next)
    {
      lines.push(`  "${name ?? '.'}" -> "${child ?? '.'}";`);
    }
  }

  return `${lines.join('\n')}\n}\n`;
};

// Expand each package once, so a cycle ends and the text grows with the graph. With a depth limit,
// reserve that expansion for a shortest path so a longer path cannot hide a dependency within reach.
const buildDependencyNodes = (result: TreeResult): TreeNode[] =>
{
  const lookup = buildNodeLookup(result);
  const levels = result.depth === null ? null : collectLevels(result, lookup);
  const expandedNames = new Set<NodeKey>();
  const roots: TreeNode[] = [];
  const pending = [{ name: result.rootName ?? null, level: 0, siblings: roots }];

  for (let next = pending.pop(); next !== undefined; next = pending.pop())
  {
    const { name, level, siblings } = next;
    const node = lookup(name);
    const { entry } = node;
    const text: Span[] = entry === null
      ? [{ role: 'content', text: formatPackageDisplayName(result.projectName) }]
      : [...buildPackageText(entry.name, entry.locked), buildWaivingListSpan(entry.list)];
    const children: TreeNode[] = [];

    siblings.push({ text: text, children: children });

    if (node.next.length === 0)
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
      text.push(...buildAside(omittedText(result, node.next.length)));
      continue;
    }

    if (levels !== null && levels.get(name) !== level)
    {
      text.push(...buildAside(' (shown below)'));
      continue;
    }

    expandedNames.add(name);

    // Taking the last pending name first keeps siblings in order when they go on in reverse.
    for (const child of node.next.toReversed())
    {
      pending.push({ name: child, level: level + 1, siblings: children });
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

    if (input.options.invert || input.positionals.length > 0)
    {
      const parsed = parsePackageNameArgument(input.positionals, commandCatalogue.tree.usage);

      if (!parsed.success)
      {
        return parsed;
      }

      rootName = parsed.value;
    }

    const rootText = rootName === null ? '' : ` ${formatPackageDisplayName(rootName)}`;
    const directionText = input.options.invert ? ' --invert' : '';
    const depthText = depth.value === null ? '' : ` --depth ${depth.value}`;
    const dotText = input.options.dot ? ' --dot' : '';
    const files = await loadInstalledProjectFiles(
      context.cwd,
      `bell tree${rootText}${directionText}${depthText}${dotText}`,
    );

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

    // Stale packages can name the same dependency. They have no path back to this project.
    const dependents = input.options.invert
      ? collectDependents(listPackageEntries(lockfile.packages).filter(([name]) => projectGraph.has(name)))
      : null;
    const graph = rootName === null
      ? projectGraph
      : collectReachableNames({
        startNames: [rootName],
        getNextNames: (name) =>
          dependents === null
            ? findOwnEntry(lockfile.packages, name)?.dependencies ?? []
            : dependents.get(name) ?? [],
      });
    const packages = [...graph.keys()].toSorted(compareCodeUnits).map((name): TreePackage =>
    {
      return {
        name: name,
        locked: findOwnEntry(lockfile.packages, name),
        list: findDependencyList(project.manifest, name),
        ...(dependents === null ? {} : { dependents: [...new Set(dependents.get(name))].toSorted(compareCodeUnits) }),
      };
    });

    const result: TreeResult = {
      projectName: project.manifest.name,
      ...(rootName === null ? {} : { rootName: rootName }),
      ...(input.options.invert ? { inverted: true } : {}),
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

    return [
      { kind: 'tree', roots: buildDependencyNodes(result) },
      ...listInstallSteps(result.packages),
    ];
  },
};
