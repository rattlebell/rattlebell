import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ManifestDependencyLists } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import {
  findOwnEntry,
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  listSortedPackageNames,
} from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { DependencyChainLink } from '../lib/dependency-chains.ts';
import type { Block, RichText } from '../output/blocks.ts';
import type { LockedVersionFinding, UncheckedPackage } from '../resolve/locked-versions.ts';

import { findShortestChain, formatLink } from '../lib/dependency-chains.ts';
import { collectReachableNames } from '../lib/locked-packages.ts';
import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { buildAside, buildStatus, parseAsideProse } from '../output/blocks.ts';
import {
  formatWaivedLine,
  formatYankedLine,
  listPackageBlocks,
  listUncheckedBlocks,
} from '../output/install-report.ts';
import { listLockedVersionFindings } from '../resolve/locked-versions.ts';
import { formatVersionRefusal } from '../resolve/version-refusals.ts';
import { buildRunDocumentLoader, loadAnsweredLockedVersions } from './install.ts';

type AuditFinding = LockedVersionFinding & {
  // The shortest chain from a direct dependency of the project to the package, the first bell why lists; empty when no
  // dependency leads to it any more.
  chain: DependencyChainLink[];
};

export type AuditResult = {
  projectName: PackageName;
  findings: AuditFinding[];
  unchecked: UncheckedPackage[];
};

type FindingGroup = {
  // broken ends the audit with 2, attention with 3.
  state: 'broken' | 'attention';
  title: string;
  note: string | null;
};

// In the order the groups are shown.
const findingGroups: Record<LockedVersionFinding['kind'], FindingGroup> = {
  'yanked': {
    state: 'broken',
    title: 'Yanked',
    note:
      'An update keeps a yanked version when no other one fits the ranges that lead to it; then give the first package of its path a newer range with `bell add`',
  },
  'unpublished': { state: 'broken', title: 'Unpublished', note: null },
  'not-listed': { state: 'broken', title: 'Not listed by the registry', note: null },
  'not-accepted': { state: 'broken', title: 'Not accepted by the platform', note: null },
  'waived': { state: 'attention', title: 'Waived by the project', note: null },
};

// Object.keys widens the keys of the table to string; the table holds no key beyond the kinds.
const findingKinds = Object.keys(findingGroups) as LockedVersionFinding['kind'][];

// In code-unit order, so the first name to reach a package stands on the first of its shortest chains by name.
const collectReachedPackages = (
  manifest: ManifestDependencyLists,
  packages: LockfileFormat2['packages'],
): Map<PackageName, PackageName | null> =>
{
  return collectReachableNames({
    startNames: listSortedPackageNames(getDirectDependencies(manifest)),
    getNextNames: (name) =>
    {
      return (findOwnEntry(packages, name)?.dependencies ?? []).toSorted(compareCodeUnits);
    },
  });
};

const formatFindingLine = (finding: AuditFinding): string =>
{
  const versionText = formatPackageVersionDisplayName(finding.name, finding.version);

  switch (finding.kind)
  {
    case 'yanked':
      return formatYankedLine(finding);
    case 'unpublished':
    case 'not-listed':
      return versionText;
    case 'not-accepted':
      return `${versionText}: ${formatVersionRefusal(finding.reason)}`;
    case 'waived':
      return formatWaivedLine(finding);
  }
};

const formatPathLine = (finding: AuditFinding, projectName: PackageName): string =>
{
  const projectText = formatPackageDisplayName(projectName);

  return finding.chain.length === 0
    ? `Path: none, no dependency of ${projectText} leads to it any more`
    : `Path: ${[projectText, ...finding.chain.map(formatLink)].join(' → ')}`;
};

const listFindingBlocks = (result: AuditResult): Block[] =>
{
  return findingKinds.flatMap((kind) =>
  {
    const group = findingGroups[kind];

    return listPackageBlocks({
      state: group.state,
      items: result.findings.filter((finding) => finding.kind === kind),
      formatTitle: (packages) => `${group.title}: ${packages}`,
      buildLines: (finding): RichText[] =>
      {
        return [
          formatFindingLine(finding),
          buildAside(formatPathLine(finding, result.projectName)),
          parseAsideProse(`Fix: \`${finding.fixCommand}\``),
        ];
      },
      note: group.note === null ? null : parseAsideProse(group.note),
    });
  });
};

export const auditCommand: Command<'audit', AuditResult> = {
  run: async (_, context) =>
  {
    const files = await loadInstalledProjectFiles(context.cwd, 'bell audit');

    if (!files.success)
    {
      return files;
    }

    const { project, lockfile } = files.value;

    context.report({ kind: 'activity', label: 'Checking the locked versions', progress: null });

    const locked = await loadAnsweredLockedVersions({
      loadDocument: buildRunDocumentLoader(context),
      lockfile: lockfile,
    });
    const { findings, unchecked } = listLockedVersionFindings({
      locked: locked,
      root: project.manifest,
      compiler: lockfile.toolchain?.compiler ?? null,
    });
    const [firstUnchecked] = unchecked;

    // Without a single document the audit has no answer to give.
    if (firstUnchecked !== undefined && unchecked.length === locked.length)
    {
      return { success: false, error: firstUnchecked.error };
    }

    const reachedFrom = collectReachedPackages(project.manifest, lockfile.packages);

    return {
      success: true,
      value: {
        projectName: project.manifest.name,
        findings: findings.map((finding): AuditFinding =>
        {
          const chain = findShortestChain({
            reachedFrom: reachedFrom,
            packages: lockfile.packages,
            targetName: finding.name,
          });

          return { ...finding, chain: chain };
        }),
        unchecked: unchecked,
      },
    };
  },
  blocks: (result) =>
  {
    if (result.findings.length === 0 && result.unchecked.length === 0)
    {
      return [buildStatus({ state: 'done', title: 'Nothing in the locked graph is known to be bad' })];
    }

    return [...listFindingBlocks(result), ...listUncheckedBlocks(result.unchecked)];
  },
  exitStatus: (result) =>
  {
    if (result.findings.some((finding) => findingGroups[finding.kind].state === 'broken'))
    {
      return 2;
    }

    if (result.unchecked.length > 0)
    {
      return 1;
    }

    return result.findings.length === 0 ? 0 : 3;
  },
};
