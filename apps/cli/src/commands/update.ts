import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { findLockedRegistryPackage, LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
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
import type { InstallParams, InstallReport } from './install.ts';

import { listLockedRegistryVersions, listPackageChanges } from '../lib/locked-packages.ts';
import { findAbsentPackagesError, parsePackageNameArguments } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { buildNote } from '../output/blocks.ts';
import { listCapabilityReviewBlocks } from '../output/capability-blocks.ts';
import { listInstallAttentionBlocks } from '../output/install-report.ts';
import { listChangeBlocks } from '../output/package-changes.ts';
import { installReviewedProject, previewProjectInstall } from './install.ts';
import { reviewCapabilities } from './review-capabilities.ts';

type RangeChange = { name: PackageName; from: Range; to: Range; };

type AppliedUpdate = {
  isDryRun?: false;
  lockfileChanged: boolean;
  capabilities: CapabilityReview;
};

type UpdatePreview = {
  isDryRun: true;
  lockfileChanged: false;
  wouldChangeLockfile: boolean;
  // Reading capabilities needs the archives.
  capabilities: null;
};

export type UpdateResult = InstallReport & (AppliedUpdate | UpdatePreview) & {
  changes: PackageChange[];
  // Only for --latest. A package can move without the range in the manifest changing.
  rangeChanges?: RangeChange[];
};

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

    const params: InstallParams = {
      context: context,
      projectFolderPath: project.value.folderPath,
      buildDraft: (manifest, lockfile) =>
      {
        if (!input.options.latest)
        {
          return manifest;
        }

        const dependencies = mapUpdateRanges(manifest, names.value, (name, declared) =>
        {
          return buildLatestRange(declared, findLockedRegistryPackage(lockfile, name)?.version ?? null);
        });

        return { ...manifest, dependencies: dependencies };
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

        const plan = await resolveInstall(released.value, { kind: 'wait' });

        if (!plan.success || !input.options.latest)
        {
          return plan;
        }

        // The temporary ranges belong to the search alone. Settle the original entries on what the whole graph took.
        const dependencies = mapUpdateRanges(inputs.project.manifest, names.value, (name, declared) =>
        {
          const locked = findLockedRegistryPackage(plan.value.lockfile, name);

          return locked === null ? declared : buildUpdatedRange(declared, locked.version);
        });
        const manifest = { ...plan.value.manifest, dependencies: dependencies };

        return { success: true, value: { ...plan.value, manifest: manifest } };
      },
    };

    const update = input.options['dry-run']
      ? await previewProjectInstall(params)
      : await installReviewedProject({
        ...params,
        reviewChange: (change) => reviewCapabilities({ context: context, commandText: 'bell update', change: change }),
      });

    if (!update.success)
    {
      return update;
    }

    const { previous, report, lockfile, manifest } = update.value;
    const changes = {
      changes: listPackageChanges(previous.lockfile, lockfile.packages),
      ...(input.options.latest ? { rangeChanges: listRangeChanges(previous.project.manifest, manifest) } : {}),
    };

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
        lockfileChanged: false,
        wouldChangeLockfile: update.value.wouldChangeLockfile,
        ...report,
        capabilities: null,
      },
    };
  },
  blocks: (result) =>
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
      ...(result.capabilities === null ? [] : listCapabilityReviewBlocks(result.capabilities)),
    ];
  },
};
