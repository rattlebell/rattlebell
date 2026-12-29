import type { PackageName } from '@rattlebell/contract/names';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { formatVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { Command } from '../command.ts';
import type { DependencyChainLink } from '../lib/dependency-chains.ts';
import type { Span } from '../output/blocks.ts';
import type { FindingGroup, GroupedFindings } from '../output/finding-blocks.ts';
import type { LockedVersionFinding, UncheckedPackage } from '../resolve/locked-versions.ts';

import { collectShortestChains } from '../lib/dependency-chains.ts';
import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { nameEachMissingDocument } from '../lib/offline.ts';
import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { buildAside, buildStatus, parseAsideProse } from '../output/blocks.ts';
import { getGroupedFindingsExitStatus, groupFindings, listGroupedFindingBlocks } from '../output/finding-blocks.ts';
import {
  formatPackageCount,
  formatWaivedLine,
  formatYankedLine,
  listUncheckedBlocks,
} from '../output/install-report.ts';
import { buildPackageText } from '../output/locked-package.ts';
import { listLockedVersionFindings } from '../resolve/locked-versions.ts';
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

// In the order the groups are shown.
const auditGroups: Record<LockedVersionFinding['kind'], FindingGroup> = {
  'advisory': { state: 'broken', title: 'Reached by a security advisory', note: null },
  'yanked': {
    state: 'broken',
    title: 'Yanked',
    note:
      `An update keeps a yanked version when no other one fits what holds it. Then change that: its entry in overrides of ${MANIFEST_FILE_NAME}, the range in the manifest of a path dependency, or, with \`bell add\`, the range of the first package of its path`,
  },
  'unpublished': { state: 'broken', title: 'Unpublished', note: null },
  'not-listed': { state: 'broken', title: 'Not listed by the registry', note: null },
  'not-accepted': { state: 'broken', title: 'Not accepted by the platform', note: null },
  'waived': { state: 'attention', title: 'Waived by the project', note: null },
};

const formatFindingLine = (finding: AuditFinding): string =>
{
  const versionText = formatPackageVersionDisplayName(finding.name, finding.version);

  switch (finding.kind)
  {
    case 'advisory':
      return `${versionText}: ${finding.advisory.id}`;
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

const buildPathLine = (finding: AuditFinding, projectName: PackageName): Span[] =>
{
  const projectText = formatPackageDisplayName(projectName);

  if (finding.chain.length === 0)
  {
    return buildAside(`Path: none, no dependency of ${projectText} leads to it any more`);
  }

  return [
    ...buildAside(`Path: ${projectText}`),
    ...finding.chain.flatMap((link) => [...buildAside(' → '), ...buildPackageText(link.name, link.locked)]),
  ];
};

const formatFixLine = (finding: AuditFinding): string =>
{
  return `Fix: ${finding.fixCommands.map((command) => `\`${command}\``).join(', then ')}`;
};

const groupAuditFindings = (findings: AuditFinding[]): GroupedFindings<AuditFinding>[] =>
{
  return groupFindings({ groups: auditGroups, items: findings, getGroupName: (finding) => finding.kind });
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

    const checked = await nameEachMissingDocument(buildRunDocumentLoader(context), async (loadDocument) =>
    {
      const locked = await loadAnsweredLockedVersions({
        loadDocument: loadDocument,
        versions: listLockedRegistryVersions(lockfile),
      });
      const found = listLockedVersionFindings({
        locked: locked,
        root: project.manifest,
        compiler: lockfile.toolchain?.compiler ?? null,
        now: context.now(),
        registry: findRegistryOption(context),
      });
      const [firstUnchecked] = found.unchecked;

      // Without a single document the audit has no answer to give.
      return firstUnchecked !== undefined && found.unchecked.length === locked.length
        ? { success: false, error: firstUnchecked.error }
        : { success: true, value: found };
    });

    if (!checked.success)
    {
      return checked;
    }

    const chains = collectShortestChains(project.manifest, lockfile.packages);

    return {
      success: true,
      value: {
        projectName: project.manifest.name,
        findings: checked.value.findings.map((finding): AuditFinding =>
        {
          return { ...finding, chain: chains.get(finding.name) ?? [] };
        }),
        unchecked: checked.value.unchecked,
      },
    };
  },
  blocks: (result) =>
  {
    if (result.findings.length === 0 && result.unchecked.length === 0)
    {
      return [buildStatus({ state: 'done', title: 'Nothing in the locked graph is known to be bad' })];
    }

    const findingBlocks = listGroupedFindingBlocks({
      groupedFindings: groupAuditFindings(result.findings),
      formatItemCount: (findings) => formatPackageCount(new Set(findings.map((finding) => finding.name)).size),
      buildLines: (finding) =>
      {
        return [
          formatFindingLine(finding),
          buildPathLine(finding, result.projectName),
          parseAsideProse(formatFixLine(finding)),
        ];
      },
    });

    return [...findingBlocks, ...listUncheckedBlocks(result.unchecked)];
  },
  exitStatus: (result) =>
  {
    const findingsStatus = getGroupedFindingsExitStatus(groupAuditFindings(result.findings));

    // A package without an answer may hide a finding that is broken, so it outweighs one that needs attention.
    return findingsStatus !== 2 && result.unchecked.length > 0 ? 1 : findingsStatus;
  },
};
