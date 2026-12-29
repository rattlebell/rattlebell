import type { AdvisorySeverity } from '@rattlebell/contract/advisories';
import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { advisorySeverities, compareSeverities } from '@rattlebell/contract/advisories';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { formatLimitedList, formatReleaseAgeEnd, formatVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { Command, CommandContext } from '../command.ts';
import type { DependencyChainLink } from '../lib/dependency-chains.ts';
import type { Block, RichText, Span } from '../output/blocks.ts';
import type { FindingGroup, GroupedFindings } from '../output/finding-blocks.ts';
import type {
  AdvisoryReport,
  LockedVersionFinding,
  LockedVersionFindings,
  UncheckedPackage,
} from '../resolve/locked-versions.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { AuditFix } from './audit-fix.ts';

import { parseSeverityOption } from '../lib/advisory-fields.ts';
import { collectShortestChains } from '../lib/dependency-chains.ts';
import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { nameEachMissingDocument } from '../lib/offline.ts';
import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { buildAside, buildStatus, parseAsideProse } from '../output/blocks.ts';
import { getGroupedFindingsExitStatus, groupFindings, listGroupedFindingBlocks } from '../output/finding-blocks.ts';
import {
  formatAffectedLine,
  formatNamedPackageCount,
  formatPackageCount,
  formatWaivedLine,
  formatYankedLine,
  listUncheckedBlocks,
} from '../output/install-report.ts';
import { buildPackageText } from '../output/locked-package.ts';
import { buildAdvisoryReport, listLockedVersionFindings } from '../resolve/locked-versions.ts';
import { emptyAuditFix, installAdvisoryFix, listAuditFixBlocks } from './audit-fix.ts';
import { buildRunDocumentLoader, loadAnsweredLockedVersions } from './install.ts';

type AuditFinding = LockedVersionFinding & {
  // The shortest chain from a direct dependency of the project to the package, the first bell why lists; empty when no
  // dependency leads to it any more.
  chain: DependencyChainLink[];
};

export type AuditResult = {
  projectName: PackageName;
  // After the fix, where the command made one.
  findings: AuditFinding[];
  unchecked: UncheckedPackage[];
  // The packages whose registry sends no advisories, so one that reaches them is no finding.
  unservedAdvisories: PackageName[];
  // The lowest severity of an advisory that ends the command with 2.
  failingSeverity: AdvisorySeverity;
  // null without --fix.
  fix: AuditFix | null;
};

type AuditGroupName = LockedVersionFinding['kind'] | 'advisory-below-level';

// So the line stays readable for a project whose registry sends no advisories at all.
const UNSERVED_NAME_MAX_COUNT = 5;

// In the order the groups are shown.
const buildAuditGroups = (failingSeverity: AdvisorySeverity): Record<AuditGroupName, FindingGroup> =>
{
  return {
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
    'advisory-below-level': {
      state: 'noted',
      title: `Reached by a security advisory below --severity ${failingSeverity}`,
      note: null,
    },
  };
};

const getAuditGroupName = (finding: AuditFinding, failingSeverity: AdvisorySeverity): AuditGroupName =>
{
  return finding.kind === 'advisory' && compareSeverities(finding.advisory.severity, failingSeverity) < 0
    ? 'advisory-below-level'
    : finding.kind;
};

const formatFindingLine = (finding: AuditFinding): string =>
{
  const versionText = formatPackageVersionDisplayName(finding.name, finding.version);

  switch (finding.kind)
  {
    case 'advisory':
      return formatAffectedLine(finding);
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

const formatCommandSteps = (commands: string[]): string =>
{
  return commands.map((command) => `\`${command}\``).join(', then ');
};

// When a fixed version that is only too young installs, and how to take it before.
const listReleaseAgeLines = (finding: AuditFinding): RichText[] =>
{
  if (finding.kind !== 'advisory' || finding.fixedReleaseAge === null)
  {
    return [];
  }

  const { takingCommands, wait } = finding.fixedReleaseAge;
  const takingText = takingCommands.length === 0
    ? `${formatCommandSteps(finding.fixCommands)} names how to take it now`
    : `To take it now, run ${formatCommandSteps(takingCommands)}`;

  return [
    parseAsideProse(`${finding.advisory.fixed} installs from ${formatReleaseAgeEnd(wait)}. ${takingText}`),
  ];
};

const groupAuditFindings = (
  result: Pick<AuditResult, 'findings' | 'failingSeverity'>,
): GroupedFindings<AuditFinding>[] =>
{
  return groupFindings({
    groups: buildAuditGroups(result.failingSeverity),
    items: result.findings,
    getGroupName: (finding) => getAuditGroupName(finding, result.failingSeverity),
  });
};

const listUnservedBlocks = (names: PackageName[]): Block[] =>
{
  if (names.length === 0)
  {
    return [];
  }

  const namesText = formatLimitedList({
    texts: names.map(formatPackageDisplayName),
    limit: UNSERVED_NAME_MAX_COUNT,
    separator: ', ',
  });
  const pronoun = names.length === 1 ? 'it' : 'them';

  return [
    buildStatus({
      state: 'attention',
      title: `No word on security advisories for ${formatPackageCount(names.length)}`,
      lines: [
        `${namesText}: the registry sends no advisories for ${pronoun}, so one that reaches ${pronoun} would not show here`,
      ],
    }),
  ];
};

type GraphAudit = LockedVersionFindings & {
  advisories: AdvisoryReport;
  // Whether no document loaded of a graph that locks a package of the registry.
  isUnanswered: boolean;
};

const loadGraphAudit = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  manifest: ProjectManifest;
  lockfile: LockfileFormat2;
}): Promise<GraphAudit> =>
{
  const registry = findRegistryOption(params.context);
  const locked = await loadAnsweredLockedVersions({
    loadDocument: params.loadDocument,
    versions: listLockedRegistryVersions(params.lockfile),
  });
  const found = listLockedVersionFindings({
    packages: params.lockfile.packages,
    locked: locked,
    root: params.manifest,
    compiler: params.lockfile.toolchain?.compiler ?? null,
    now: params.context.now(),
    registry: registry,
  });

  return {
    ...found,
    advisories: buildAdvisoryReport(locked, registry),
    isUnanswered: locked.length > 0 && found.unchecked.length === locked.length,
  };
};

// Without the option every advisory counts, so the least severe one does.
const parseFailingSeverity = (severityOption: string | null): BellResult<AdvisorySeverity> =>
{
  return severityOption === null
    ? { success: true, value: advisorySeverities[0] }
    : parseSeverityOption(severityOption);
};

export const auditCommand: Command<'audit', AuditResult> = {
  run: async (input, context) =>
  {
    const failingSeverity = parseFailingSeverity(input.options.severity);

    if (!failingSeverity.success)
    {
      return failingSeverity;
    }

    const files = await loadInstalledProjectFiles(context.cwd, 'bell audit');

    if (!files.success)
    {
      return files;
    }

    const { project, lockfile } = files.value;
    const runLoadDocument = buildRunDocumentLoader(context);

    context.report({ kind: 'activity', label: 'Checking the locked versions', progress: null });

    const audited = await nameEachMissingDocument(
      runLoadDocument,
      async (loadDocument): Promise<BellResult<GraphAudit>> =>
      {
        const audit = await loadGraphAudit({
          context: context,
          loadDocument: loadDocument,
          manifest: project.manifest,
          lockfile: lockfile,
        });
        const [firstUnchecked] = audit.unchecked;

        // Without a single document the audit has no answer to give.
        return firstUnchecked !== undefined && audit.isUnanswered
          ? { success: false, error: firstUnchecked.error }
          : { success: true, value: audit };
      },
    );

    if (!audited.success)
    {
      return audited;
    }

    const buildResult = (audit: GraphAudit, auditedLockfile: LockfileFormat2, fix: AuditFix | null): AuditResult =>
    {
      const chains = collectShortestChains(project.manifest, auditedLockfile.packages);

      return {
        projectName: project.manifest.name,
        findings: audit.findings.map((finding): AuditFinding =>
        {
          return { ...finding, chain: chains.get(finding.name) ?? [] };
        }),
        unchecked: audit.unchecked,
        unservedAdvisories: audit.advisories.unserved,
        failingSeverity: failingSeverity.value,
        fix: fix,
      };
    };

    const { affected } = audited.value.advisories;

    if (!input.options.fix || affected.length === 0)
    {
      return {
        success: true,
        value: buildResult(audited.value, lockfile, input.options.fix ? emptyAuditFix : null),
      };
    }

    const fixed = await installAdvisoryFix({
      context: context,
      files: files.value,
      affected: affected,
      loadDocument: runLoadDocument,
    });

    if (!fixed.success)
    {
      return fixed;
    }

    const { fix, lockfile: fixedLockfile } = fixed.value;
    const left = fix.changes.length === 0 ? audited.value : await loadGraphAudit({
      context: context,
      loadDocument: runLoadDocument,
      manifest: project.manifest,
      lockfile: fixedLockfile,
    });

    return { success: true, value: buildResult(left, fixedLockfile, fix) };
  },
  blocks: (result) =>
  {
    const findingBlocks = listGroupedFindingBlocks({
      groupedFindings: groupAuditFindings(result),
      formatItemCount: formatNamedPackageCount,
      buildLines: (finding) =>
      {
        return [
          formatFindingLine(finding),
          buildPathLine(finding, result.projectName),
          ...listReleaseAgeLines(finding),
          parseAsideProse(`Fix: ${formatCommandSteps(finding.fixCommands)}`),
        ];
      },
    });
    const isClean = result.findings.length === 0 && result.unchecked.length === 0;

    return [
      ...(result.fix === null ? [] : listAuditFixBlocks(result.fix)),
      ...(isClean ? [buildStatus({ state: 'done', title: 'Nothing in the locked graph is known to be bad' })] : []),
      ...findingBlocks,
      ...listUncheckedBlocks(result.unchecked),
      ...listUnservedBlocks(result.unservedAdvisories),
    ];
  },
  exitStatus: (result) =>
  {
    const findingsStatus = getGroupedFindingsExitStatus(groupAuditFindings(result));

    // A package without an answer may hide a finding that is broken, so it outweighs one that needs attention.
    return findingsStatus !== 2 && result.unchecked.length > 0 ? 1 : findingsStatus;
  },
};
