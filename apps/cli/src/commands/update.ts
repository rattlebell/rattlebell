import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import {
  findOwnEntry,
  formatPackageDisplayName,
  formatPackageDisplayNames,
  listSortedPackageEntries,
} from '@rattlebell/contract/names';
import { buildLatestRange, buildUpdatedRange } from '@rattlebell/contract/versions';

import type { Command } from '../command.ts';
import type { PackageChange } from '../lib/locked-packages.ts';
import type { Block } from '../output/blocks.ts';
import type { CapabilityReview } from '../resolve/capabilities/capability-review.ts';
import type { ContractReview, ReviewedPackage } from '../resolve/contracts/contract-review.ts';
import type { HeldBackPackage, ReleasedNames } from '../resolve/contracts/held-back-packages.ts';
import type { InstallParams, InstallPlan, InstallReport, ResolvedInstallPlan } from './install.ts';
import type { ReviewedInstallPlan } from './plan-without-weaker-contracts.ts';
import type { ContractsSource } from './review-contracts.ts';

import { formatUpdateCommand } from '../lib/dependency-lists.ts';
import { findLockedVersion, listLockedRegistryVersions, listPackageChanges } from '../lib/locked-packages.ts';
import { findAbsentPackagesError, parsePackageNameArguments } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { buildNote } from '../output/blocks.ts';
import { listCapabilityReviewBlocks } from '../output/capability-blocks.ts';
import { formatContractNotice, listContractReviewBlocks } from '../output/contract-review-blocks.ts';
import { listInstallAttentionBlocks } from '../output/install-report.ts';
import { listChangeBlocks } from '../output/package-changes.ts';
import { findLeftOutEntry } from '../resolve/contracts/held-back-packages.ts';
import { createServedContractsReader } from '../toolchain/served-contracts.ts';
import { buildRunDocumentLoader, installReviewedProject, previewProjectInstall } from './install.ts';
import { planWithoutWeakerContracts } from './plan-without-weaker-contracts.ts';
import { reviewCapabilities } from './review-capabilities.ts';
import { loadContractReview } from './review-contracts.ts';

type RangeChange = { name: PackageName; from: Range; to: Range; };

type AppliedUpdate = {
  isDryRun?: false;
  lockfileChanged: boolean;
  capabilities: CapabilityReview;
};

type UpdatePreview = {
  isDryRun: true;
  checksForChanges: boolean;
  lockfileChanged: false;
  wouldChangeLockfile: boolean;
  // Reading capabilities needs the archives.
  capabilities: null;
};

export type UpdateResult = InstallReport & (AppliedUpdate | UpdatePreview) & {
  changes: PackageChange[];
  // Only for --latest. A package can move without the range in the manifest changing.
  rangeChanges?: RangeChange[];
  contracts: ContractReview;
  // null without --no-weaker-contracts.
  heldBack: HeldBackPackage[] | null;
};

type UpdatePlan = InstallPlan & Pick<UpdateResult, 'contracts' | 'heldBack'>;

// null when no name is given, which releases every package.
export const parseReleasedNames = (positionals: string[], usage: string): BellResult<PackageName[] | null> =>
{
  if (positionals.length === 0)
  {
    return { success: true, value: null };
  }

  return parsePackageNameArguments(positionals, usage);
};

// With no names, every package the lockfile locks from the registry; a project without a lockfile resolves afresh.
export const findReleasedNames = (params: {
  names: PackageName[] | null;
  lockfile: LockfileFormat2 | null;
  usage: string;
}): BellResult<Set<PackageName>> =>
{
  const lockedNames = params.lockfile === null
    ? []
    : listLockedRegistryVersions(params.lockfile).map((locked) => locked.name);

  if (params.names === null)
  {
    return { success: true, value: new Set(lockedNames) };
  }

  if (params.lockfile === null)
  {
    return {
      success: false,
      error: {
        code: 'not-found',
        message: `The project has no ${LOCKFILE_FILE_NAME}, so it locks no version of ${
          formatPackageDisplayNames(params.names)
        }.`,
        fix: `Run \`bell install\` to resolve the dependencies and write ${LOCKFILE_FILE_NAME}.`,
      },
    };
  }

  const absentError = findAbsentPackagesError({
    names: params.names,
    heldNames: lockedNames,
    usage: params.usage,
    heldText: `the packages ${LOCKFILE_FILE_NAME} locks from the registry`,
    formatMessage: (absentList, lockedList) =>
    {
      return `${LOCKFILE_FILE_NAME} locks no version of ${absentList} from the registry; the packages it locks from the registry are: ${lockedList}.`;
    },
  });

  return absentError === null
    ? { success: true, value: new Set(params.names) }
    : { success: false, error: absentError };
};

// A waiver covers only the range the author agreed to. The range of a path is for publishing, and an override
// already replaces the range of its name everywhere. Leave all three alone.
const mapUpdateRanges = (
  manifest: ProjectManifest,
  names: PackageName[] | null,
  map: (name: PackageName, declared: Range) => Range,
): ProjectManifest['dependencies'] =>
{
  const dependencies = { ...manifest.dependencies };
  const selected = names === null ? null : new Set(names);

  for (const [name, declared] of listSortedPackageEntries(manifest.dependencies))
  {
    if (
      typeof declared === 'string' && (selected === null || selected.has(name))
      && !Object.hasOwn(manifest.overrides, name)
    )
    {
      dependencies[name] = map(name, declared);
    }
  }

  return dependencies;
};

// The temporary ranges of --latest, which belong to the search alone.
const draftLatestManifest = (params: {
  manifest: ProjectManifest;
  names: ReleasedNames;
  lockfile: LockfileFormat2 | null;
}): ProjectManifest =>
{
  const dependencies = mapUpdateRanges(params.manifest, params.names, (name, declared) =>
  {
    return buildLatestRange(declared, findLockedVersion(params.lockfile, name));
  });

  return { ...params.manifest, dependencies: dependencies };
};

// The manifest of the plan with the entries the project declares, settled on what the whole graph took.
const settleLatestManifest = (params: {
  declared: ProjectManifest;
  names: ReleasedNames;
  plan: InstallPlan;
}): ProjectManifest =>
{
  const dependencies = mapUpdateRanges(params.declared, params.names, (name, declared) =>
  {
    const version = findLockedVersion(params.plan.lockfile, name);

    return version === null ? declared : buildUpdatedRange(declared, version);
  });

  return { ...params.plan.manifest, dependencies: dependencies };
};

const listRangeChanges = (before: ProjectManifest, after: ProjectManifest): RangeChange[] =>
{
  return listSortedPackageEntries(before.dependencies).flatMap(([name, from]): RangeChange[] =>
  {
    const to = findOwnEntry(after.dependencies, name);

    return typeof from === 'string' && typeof to === 'string' && from !== to
      ? [{ name: name, from: from, to: to }]
      : [];
  });
};

const listRangeBlocks = (changes: RangeChange[]): Block[] =>
{
  if (changes.length === 0)
  {
    return [];
  }

  const rows = changes.map((change) => [formatPackageDisplayName(change.name), `${change.from} → ${change.to}`]);

  return [{ kind: 'section', title: MANIFEST_FILE_NAME, body: [{ kind: 'table', header: null, rows: rows }] }];
};

export const updateCommand: Command<'update', UpdateResult> = {
  run: async (input, context) =>
  {
    const names = parseReleasedNames(input.positionals, commandCatalogue.update.usage);

    if (!names.success)
    {
      return names;
    }

    const project = await loadProject(context.cwd);

    if (!project.success)
    {
      return project;
    }

    const { latest, check } = input.options;
    const registry = findRegistryOption(context);
    const loadDocument = buildRunDocumentLoader(context);
    // Beside the plan, which is made anew for an edit of the project, so no attempt asks for a version again.
    const contractsSource: ContractsSource = { reader: createServedContractsReader(context), registry: registry };

    const draftManifest = (draftParams: Parameters<typeof draftLatestManifest>[0]): ProjectManifest =>
    {
      return latest ? draftLatestManifest(draftParams) : draftParams.manifest;
    };
    const settleManifest = (declared: ProjectManifest, plan: InstallPlan): ProjectManifest =>
    {
      return latest ? settleLatestManifest({ declared: declared, names: names.value, plan: plan }) : plan.manifest;
    };

    const params: InstallParams<UpdatePlan> = {
      context: context,
      projectFolderPath: project.value.folderPath,
      loadDocument: loadDocument,
      buildDraft: (manifest, lockfile) =>
      {
        return draftManifest({ manifest: manifest, names: names.value, lockfile: lockfile });
      },
      planInstall: async (inputs, resolveInstall) =>
      {
        const released = findReleasedNames({
          names: names.value,
          lockfile: inputs.lockfile,
          usage: commandCatalogue.update.usage,
        });

        if (!released.success)
        {
          return released;
        }

        const loadReviewedPlan = async (leftOut: ReviewedPackage[]): Promise<BellResult<ReviewedInstallPlan>> =>
        {
          const resolved = await resolveInstall({
            released: released.value,
            young: { kind: 'wait' },
            isVersionHidden: (name, version) =>
            {
              return findLeftOutEntry({ leftOut: leftOut, name: name, version: version }) !== null;
            },
          });

          if (!resolved.success)
          {
            return resolved;
          }

          const contracts = await loadContractReview({
            source: contractsSource,
            previousLockfile: inputs.lockfile,
            lockfile: resolved.value.lockfile,
          });

          return { success: true, value: { ...resolved.value, contracts: contracts } };
        };
        const resolveNextCall = async (
          plan: ReviewedInstallPlan,
          callNames: ReleasedNames,
        ): Promise<BellResult<ResolvedInstallPlan>> =>
        {
          const callReleased = findReleasedNames({
            names: callNames,
            lockfile: plan.lockfile,
            usage: commandCatalogue.update.usage,
          });

          if (!callReleased.success)
          {
            return callReleased;
          }

          const draft = draftManifest({
            manifest: settleManifest(inputs.project.manifest, plan),
            names: callNames,
            lockfile: plan.lockfile,
          });

          return resolveInstall({
            released: callReleased.value,
            young: { kind: 'wait' },
            project: { manifest: draft, lockfile: plan.lockfile },
          });
        };
        const loadUpdatePlan = async (): Promise<BellResult<UpdatePlan>> =>
        {
          if (input.options['weaker-contracts'] === false)
          {
            return planWithoutWeakerContracts({
              source: contractsSource,
              loadDocument: loadDocument,
              now: context.now(),
              previousLockfile: inputs.lockfile,
              loadReviewedPlan: loadReviewedPlan,
              resolveNextCall: resolveNextCall,
              updateOptions: { latest: latest },
              updateNames: names.value,
              unrestrictedCommand: formatUpdateCommand({
                options: { 'latest': latest, 'dry-run': input.options['dry-run'], 'check': check },
                registry: registry,
                names: names.value ?? [],
              }),
            });
          }

          const reviewed = await loadReviewedPlan([]);

          return reviewed.success ? { success: true, value: { ...reviewed.value, heldBack: null } } : reviewed;
        };
        const plan = await loadUpdatePlan();

        if (!plan.success)
        {
          return plan;
        }

        const manifest = settleManifest(inputs.project.manifest, plan.value);

        return { success: true, value: { ...plan.value, manifest: manifest } };
      },
    };

    const update = check || input.options['dry-run']
      ? await previewProjectInstall(params)
      : await installReviewedProject({
        ...params,
        reviewChange: (change) =>
        {
          const contractNotice = formatContractNotice(change.plan.contracts);

          if (contractNotice !== null)
          {
            context.report({ kind: 'notice', text: contractNotice });
          }

          return reviewCapabilities({ context: context, commandText: 'bell update', change: change });
        },
      });

    if (!update.success)
    {
      return update;
    }

    const { previous, plan, report } = update.value;
    const changes: Pick<UpdateResult, 'changes' | 'rangeChanges' | 'contracts' | 'heldBack'> = {
      changes: listPackageChanges(previous.lockfile, plan.lockfile.packages),
      contracts: plan.contracts,
      heldBack: plan.heldBack,
    };

    if (latest)
    {
      changes.rangeChanges = listRangeChanges(previous.project.manifest, plan.manifest);
    }

    if ('review' in update.value)
    {
      return {
        success: true,
        value: {
          ...changes,
          lockfileChanged: update.value.result.lockfileChanged,
          ...report,
          capabilities: update.value.review,
        },
      };
    }

    return {
      success: true,
      value: {
        ...changes,
        isDryRun: true,
        checksForChanges: check,
        lockfileChanged: false,
        wouldChangeLockfile: update.value.wouldChangeLockfile,
        ...report,
        capabilities: null,
      },
    };
  },
  blocks: (result, reader) =>
  {
    const changes = result.isDryRun === true
      ? [
        buildNote('Dry run. Project files unchanged. Skipped package downloads and the capability review.'),
        ...listChangeBlocks(result.changes, result.wouldChangeLockfile, true),
      ]
      : listChangeBlocks(result.changes, result.lockfileChanged);

    return [
      ...changes,
      ...listRangeBlocks(result.rangeChanges ?? []),
      ...listInstallAttentionBlocks(result),
      ...listContractReviewBlocks({
        contracts: result.contracts,
        heldBack: result.heldBack,
        isDryRun: result.isDryRun === true,
        reader: reader,
      }),
      ...(result.capabilities === null ? [] : listCapabilityReviewBlocks(result.capabilities)),
    ];
  },
  exitStatus: (result) =>
  {
    if (result.isDryRun !== true || !result.checksForChanges)
    {
      return 0;
    }

    return result.wouldChangeLockfile || (result.rangeChanges?.length ?? 0) > 0 ? 2 : 0;
  },
};
