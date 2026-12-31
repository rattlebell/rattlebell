import type { AdvisorySeverity } from '@rattlebell/contract/advisories';
import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { YoungFix } from '@rattlebell/resolver/version-refusals';

import { advisorySeverities, compareSeverities } from '@rattlebell/contract/advisories';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { formatLimitedList } from '@rattlebell/resolver/format-limited-list';
import { formatVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { Command, CommandContext } from '../command.ts';
import type { DependencyChainLink } from '../lib/dependency-chains.ts';
import type { Block, RichText, Span } from '../output/blocks.ts';
import type { FindingGroup, GroupedFindings } from '../output/finding-blocks.ts';
import type { FixStep, HeldFix, HeldFixAge } from '../resolve/held-fix.ts';
import type {
  AdvisoryReport,
  LockedVersionFinding,
  LockedVersionFindingAdvisory,
  LockedVersionFindingBesideAdvisory,
  LockedVersionFindings,
  UnansweredPackage,
} from '../resolve/locked-versions.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { AuditFix } from './audit-fix.ts';

import { parseSeverityOption } from '../lib/advisory-fields.ts';
import { buildShortestChainFinder } from '../lib/dependency-chains.ts';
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
  listYoungFixBlocks,
} from '../output/install-report.ts';
import { buildPackageText } from '../output/locked-package.ts';
import { formatFixStep, formatFixWait } from '../resolve/held-fix.ts';
import { loadAnsweredLockedVersions } from '../resolve/load-documents.ts';
import { buildAdvisoryReport, listLockedVersionFindings, listLockedYoungFixes } from '../resolve/locked-versions.ts';
import { emptyAuditFix, installAdvisoryFix, listAuditFixBlocks, loadAdvisoryFix } from './audit-fix.ts';
import { buildRunDocumentLoader } from './install.ts';
import { buildRunToolchainLoader } from './toolchain-entry.ts';

// When a version no advisory reaches installs, what it waits for, and how to take it before. The fields keep their
// names, because scripts read them from the --json result.
type FixedReleaseAge = HeldFixAge & {
  version: Version;
  // Those of the held fix.
  steps: FixStep[];
};

type AuditFindingAdvisory = LockedVersionFindingAdvisory & {
  // null unless the minimum release age alone holds the fix of the package back, and where no fix could be planned.
  fixedReleaseAge: FixedReleaseAge | null;
};

type AuditFinding = (AuditFindingAdvisory | LockedVersionFindingBesideAdvisory) & {
  // The shortest chain from a direct dependency of the project to the package, the first bell why lists; empty when no
  // dependency leads to it any more.
  chain: DependencyChainLink[];
};

export type AuditResult = {
  projectName: PackageName;
  // After the fix, where the command made one.
  findings: AuditFinding[];
  unchecked: UnansweredPackage[];
  // The packages whose registry sends no advisories, so one that reaches them is no finding.
  unservedAdvisories: PackageName[];
  // The locked versions that skip the minimum release age, also after the fix, where the command made one.
  youngFixes: YoungFix[];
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

const listReleaseAgeLines = (finding: AuditFinding): RichText[] =>
{
  if (finding.kind !== 'advisory' || finding.fixedReleaseAge === null)
  {
    return [];
  }

  const { version, youngVersions, steps } = finding.fixedReleaseAge;
  const waitText = formatFixWait({
    name: finding.name,
    lockedVersion: finding.version,
    version: version,
    youngVersions: youngVersions,
  });

  return [parseAsideProse(`Waits: ${waitText} To take it now: ${steps.map(formatFixStep).join(' ')}`)];
};

const listFixLines = (finding: AuditFinding, fix: AuditFix | null): RichText[] =>
{
  // The fix left the package where it is, and its list of what it did not fix holds the reason and the steps.
  if (finding.kind === 'advisory' && fix !== null)
  {
    return [];
  }

  return [...listReleaseAgeLines(finding), parseAsideProse(`Fix: ${formatCommandSteps(finding.fixCommands)}`)];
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
  youngFixes: YoungFix[];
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
    locked: locked,
    root: params.manifest,
    compiler: params.lockfile.toolchain?.compiler ?? null,
    registry: registry,
  });

  return {
    ...found,
    advisories: buildAdvisoryReport(locked, registry),
    youngFixes: listLockedYoungFixes({
      locked: locked,
      root: params.manifest,
      lockfile: params.lockfile,
      now: params.context.now(),
    }),
    isUnanswered: locked.length > 0 && found.unchecked.length === locked.length,
  };
};

const findFixedReleaseAge = (heldFixes: HeldFix[], name: PackageName): FixedReleaseAge | null =>
{
  const held = heldFixes.find((candidate) => candidate.name === name);

  return held === undefined || held.reason.kind !== 'too-young'
    ? null
    : { ...held.reason.releaseAge, version: held.reason.version, steps: held.steps };
};

const buildAuditFinding = (params: {
  finding: LockedVersionFinding;
  heldFixes: HeldFix[];
  chain: DependencyChainLink[];
}): AuditFinding =>
{
  return params.finding.kind === 'advisory'
    ? {
      ...params.finding,
      fixedReleaseAge: findFixedReleaseAge(params.heldFixes, params.finding.name),
      chain: params.chain,
    }
    : { ...params.finding, chain: params.chain };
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

    const buildResult = (params: {
      audit: GraphAudit;
      // The one of the audit.
      lockfile: LockfileFormat2;
      heldFixes: HeldFix[];
      fix: AuditFix | null;
    }): AuditResult =>
    {
      const findChain = buildShortestChainFinder(project.manifest, params.lockfile.packages);

      return {
        projectName: project.manifest.name,
        findings: params.audit.findings.map((finding) =>
        {
          return buildAuditFinding({
            finding: finding,
            heldFixes: params.heldFixes,
            chain: findChain(finding.name) ?? [],
          });
        }),
        unchecked: params.audit.unchecked,
        unservedAdvisories: params.audit.advisories.unserved,
        youngFixes: params.audit.youngFixes,
        failingSeverity: failingSeverity.value,
        fix: params.fix,
      };
    };

    const { affected } = audited.value.advisories;

    if (affected.length === 0)
    {
      return {
        success: true,
        value: buildResult({
          audit: audited.value,
          lockfile: lockfile,
          heldFixes: [],
          fix: input.options.fix ? emptyAuditFix : null,
        }),
      };
    }

    const loadToolchains = buildRunToolchainLoader(context);
    const loaded = await loadAdvisoryFix({
      context: context,
      files: files.value,
      affected: affected,
      loadDocument: runLoadDocument,
      loadToolchains: loadToolchains,
    });

    if (!input.options.fix)
    {
      // The audit answers from the lockfile alone, so a plan that needs more and does not load costs only the wait.
      if (!loaded.success)
      {
        context.report({
          kind: 'notice',
          text:
            `The audit could not plan a fix, so it does not say whether one waits for the minimum release age. ${loaded.error.message}`,
        });
      }

      return {
        success: true,
        value: buildResult({
          audit: audited.value,
          lockfile: lockfile,
          heldFixes: loaded.success ? loaded.value.plan.held : [],
          fix: null,
        }),
      };
    }

    if (!loaded.success)
    {
      return loaded;
    }

    const fixed = await installAdvisoryFix({
      context: context,
      loaded: loaded.value,
      loadDocument: runLoadDocument,
      loadToolchains: loadToolchains,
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

    return {
      success: true,
      value: buildResult({ audit: left, lockfile: fixedLockfile, heldFixes: fix.held, fix: fix }),
    };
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
          ...listFixLines(finding, result.fix),
        ];
      },
    });
    const isClean = result.findings.length === 0 && result.unchecked.length === 0;

    return [
      ...(result.fix === null ? [] : listAuditFixBlocks(result.fix)),
      ...(isClean ? [buildStatus({ state: 'done', title: 'Nothing in the locked graph is known to be bad' })] : []),
      ...findingBlocks,
      ...listYoungFixBlocks(result.youngFixes),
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
