import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { YoungFix } from '@rattlebell/resolver/version-refusals';

import { isDeepStrictEqual } from 'node:util';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { hideNoVersion } from '@rattlebell/resolver/version-refusals';

import type { CommandContext, PersonQuestion } from '../command.ts';
import type { PackageChange } from '../lib/locked-packages.ts';
import type { InstalledProjectFiles, ProjectFiles } from '../lib/project-files.ts';
import type { Block } from '../output/blocks.ts';
import type { FindingGroup } from '../output/finding-blocks.ts';
import type { AdvisoryFix } from '../resolve/advisory-fix.ts';
import type { CapabilityReview } from '../resolve/capabilities/capability-review.ts';
import type { HeldFix } from '../resolve/held-fix.ts';
import type { AffectedVersion } from '../resolve/locked-versions.ts';
import type { LoadDocument, LocalPackage } from '../resolve/resolve.ts';
import type { LoadToolchains } from '../resolve/toolchain-lock.ts';

import { formatAdvisoryFixCommand } from '../lib/dependency-lists.ts';
import { formatCount } from '../lib/format-count.ts';
import { listPackageChanges } from '../lib/locked-packages.ts';
import { nameEachMissingDocument } from '../lib/offline.ts';
import { loadLocalPackages } from '../lib/project.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { buildNote, buildStatus, parseProse } from '../output/blocks.ts';
import { listCapabilityReviewBlocks } from '../output/capability-blocks.ts';
import { groupFindings, listGroupedFindingBlocks } from '../output/finding-blocks.ts';
import {
  formatAffectedLine,
  formatNamedPackageCount,
  formatPackageCount,
  listYoungFixBlocks,
} from '../output/install-report.ts';
import { buildChangeTable, listChangeBlocks } from '../output/package-changes.ts';
import { planAdvisoryFix } from '../resolve/advisory-fix.ts';
import { emptyCapabilityReview } from '../resolve/capabilities/capability-review.ts';
import { listHeldFixTexts } from '../resolve/held-fix.ts';
import { installReviewedProject, planResolvedInstall } from './install.ts';
import { reviewCapabilities } from './review-capabilities.ts';
import { loadProjectToolchainEntry } from './toolchain-entry.ts';
import { buildChangedProjectError, reviewStep } from './unconfirmed-step.ts';

type PlannedAuditFix = {
  // Empty where the fix moves nothing and writes nothing.
  changes: PackageChange[];
  resolved: AffectedVersion[];
  held: HeldFix[];
};

export type AuditFix = PlannedAuditFix & {
  capabilities: CapabilityReview;
};

// Of a project no advisory reaches.
export const emptyAuditFix: AuditFix = {
  changes: [],
  resolved: [],
  held: [],
  capabilities: emptyCapabilityReview,
};

export type InstalledAdvisoryFix = {
  fix: AuditFix;
  // The one the project holds now, so the one before where the fix moved nothing.
  lockfile: LockfileFormat2;
};

const listResolvedLines = (resolved: AffectedVersion[]): string[] =>
{
  return resolved.map(({ advisory, name, version }) =>
  {
    return `Resolves ${advisory.id} of ${formatPackageVersionDisplayName(name, version)}`;
  });
};

type HeldGroupName = 'not-fixed' | 'moved-back';

// In the order the groups are shown.
const heldGroups: Record<HeldGroupName, FindingGroup> = {
  'not-fixed': { state: 'attention', title: 'Not fixed', note: null },
  'moved-back': { state: 'attention', title: 'Moved to an older version', note: null },
};

// The first text stands behind the version it is about.
const listHeldLines = (held: HeldFix): string[] =>
{
  const [reasonText = '', ...furtherTexts] = listHeldFixTexts(held);

  return [`${formatPackageVersionDisplayName(held.name, held.lockedVersion)}: ${reasonText}`, ...furtherTexts];
};

const listHeldBlocks = (held: HeldFix[]): Block[] =>
{
  return listGroupedFindingBlocks({
    groupedFindings: groupFindings({
      groups: heldGroups,
      items: held,
      getGroupName: (item) => item.tookVersion === null ? 'not-fixed' : 'moved-back',
    }),
    formatItemCount: formatNamedPackageCount,
    buildLines: (item) => listHeldLines(item).map(parseProse),
  });
};

const buildFixQuestion = (fix: PlannedAuditFix, youngFixes: YoungFix[]): PersonQuestion =>
{
  return {
    blocks: [
      buildStatus({
        state: 'attention',
        title: parseProse(`\`bell audit --fix\` moves ${formatPackageCount(fix.changes.length)}`),
        body: [buildChangeTable(fix.changes), buildNote(...listResolvedLines(fix.resolved))],
      }),
      ...listYoungFixBlocks(youngFixes),
      ...listHeldBlocks(fix.held),
    ],
    question: 'Install it? [y/N]',
  };
};

// The files the fix was planned for.
type PlannedProject = {
  files: InstalledProjectFiles;
  locals: Record<PackageName, LocalPackage>;
};

// null while the project is the one the plan was made for.
const findChangeSincePlan = (params: {
  planned: PlannedProject;
  current: ProjectFiles & Pick<PlannedProject, 'locals'>;
}): string | null =>
{
  if (!isDeepStrictEqual(params.current.project.manifest, params.planned.files.project.manifest))
  {
    return `${MANIFEST_FILE_NAME} holds something else`;
  }

  if (!isDeepStrictEqual(params.current.locals, params.planned.locals))
  {
    return `the ${MANIFEST_FILE_NAME} of a path dependency holds something else`;
  }

  return isDeepStrictEqual(params.current.lockfile, params.planned.files.lockfile)
    ? null
    : `${LOCKFILE_FILE_NAME} locks something else`;
};

const buildChangedPlanError = (change: string, fixCommand: string): BellError =>
{
  return buildChangedProjectError({
    shown: 'The plan of the fix',
    change: change,
    fix: `Run \`${fixCommand}\` again, which plans the fix for the project as it stands now.`,
  });
};

export type LoadedAdvisoryFix = {
  planned: PlannedProject;
  plan: AdvisoryFix;
};

// Asks nothing, reports no notice, and writes nothing.
export const loadAdvisoryFix = async (params: {
  context: CommandContext;
  files: InstalledProjectFiles;
  // Of the advisory report of the lockfile.
  affected: AffectedVersion[];
  // The one of the run, which read the document of each locked package.
  loadDocument: LoadDocument;
  loadToolchains: LoadToolchains;
}): Promise<BellResult<LoadedAdvisoryFix>> =>
{
  const locals = await loadLocalPackages(params.files.project);

  if (!locals.success)
  {
    return locals;
  }

  const toolchain = await loadProjectToolchainEntry({
    manifest: params.files.project.manifest,
    lockfile: params.files.lockfile,
    loadToolchains: params.loadToolchains,
  });

  if (!toolchain.success)
  {
    return toolchain;
  }

  params.context.report({ kind: 'activity', label: 'Planning the fix', progress: null });

  const compiler = toolchain.value?.compiler ?? null;
  const plan = await nameEachMissingDocument(params.loadDocument, (loadDocument) =>
  {
    return planAdvisoryFix({
      root: params.files.project.manifest,
      compiler: compiler,
      locals: locals.value,
      loadDocument: loadDocument,
      now: params.context.now(),
      lockfile: params.files.lockfile,
      affected: params.affected,
      registry: findRegistryOption(params.context),
    });
  });

  return plan.success
    ? { success: true, value: { planned: { files: params.files, locals: locals.value }, plan: plan.value } }
    : plan;
};

// Moves the packages an advisory reaches, once a person at a terminal said yes to the plan. It writes nothing where none
// can move.
export const installAdvisoryFix = async (params: {
  context: CommandContext;
  loaded: LoadedAdvisoryFix;
  // Those the plan was loaded with.
  loadDocument: LoadDocument;
  loadToolchains: LoadToolchains;
}): Promise<BellResult<InstalledAdvisoryFix>> =>
{
  const { plan, planned } = params.loaded;
  const fix: PlannedAuditFix = {
    changes: listPackageChanges(planned.files.lockfile, plan.lockfile.packages),
    resolved: plan.resolved,
    held: plan.held,
  };

  if (fix.changes.length === 0)
  {
    return {
      success: true,
      value: { fix: { ...fix, capabilities: emptyCapabilityReview }, lockfile: planned.files.lockfile },
    };
  }

  const fixCommand = formatAdvisoryFixCommand(findRegistryOption(params.context));
  const reviewed = await reviewStep({
    context: params.context,
    question: buildFixQuestion(fix, plan.youngFixes),
    step: 'the fix of the security advisories',
    confirmation: `Run \`${fixCommand}\` again at a terminal and answer the question with y.`,
  });

  if (!reviewed.success)
  {
    return reviewed;
  }

  const installed = await installReviewedProject({
    context: params.context,
    projectFolderPath: planned.files.project.folderPath,
    reviewChange: (change) =>
    {
      return reviewCapabilities({ context: params.context, commandText: 'bell audit --fix', change: change });
    },
    loadDocument: params.loadDocument,
    loadToolchains: params.loadToolchains,
    buildDraft: (manifest) => manifest,
    planInstall: (inputs) =>
    {
      const change = findChangeSincePlan({ planned: planned, current: inputs });

      if (change !== null)
      {
        return Promise.resolve({ success: false, error: buildChangedPlanError(change, fixCommand) });
      }

      // With every lock of the plan in place and no name released, the resolution takes exactly the plan.
      return planResolvedInstall({
        context: params.context,
        loadDocument: params.loadDocument,
        loadToolchains: params.loadToolchains,
        manifest: inputs.draft,
        lockfile: plan.lockfile,
        locals: inputs.locals,
        released: new Set(),
        young: { kind: 'wait' },
        isVersionHidden: hideNoVersion,
      });
    },
  });

  if (!installed.success)
  {
    return installed;
  }

  return {
    success: true,
    value: {
      fix: { ...fix, capabilities: installed.value.review },
      lockfile: installed.value.plan.lockfile,
    },
  };
};

// None for a project no advisory reached, whose audit says it all.
export const listAuditFixBlocks = (fix: AuditFix): Block[] =>
{
  if (isDeepStrictEqual(fix, emptyAuditFix))
  {
    return [];
  }

  return [
    ...listChangeBlocks(fix.changes, fix.changes.length > 0),
    ...(fix.resolved.length === 0 ? [] : [
      buildStatus({
        state: 'done',
        title: `Resolved: ${formatCount(fix.resolved.length, 'security advisory', 'security advisories')}`,
        lines: fix.resolved.map(formatAffectedLine),
      }),
    ]),
    ...listHeldBlocks(fix.held),
    ...listCapabilityReviewBlocks(fix.capabilities),
  ];
};
