import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { formatPackageDisplayName, formatPackageDisplayNames } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { PackageChange } from '../lib/locked-packages.ts';
import type { Block } from '../output/blocks.ts';
import type { CapabilityReview } from '../resolve/capabilities/capability-review.ts';
import type { InstallReport } from './install.ts';

import { formatNumber } from '../lib/format-number.ts';
import { listLockedRegistryVersions, listPackageChanges } from '../lib/locked-packages.ts';
import { findAbsentPackagesError, parsePackageNameArguments } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { buildStatusRow } from '../output/blocks.ts';
import { listCapabilityReviewBlocks } from '../output/capability-blocks.ts';
import { buildLockfileRow, formatLockfileState, listInstallAttentionBlocks } from '../output/install-report.ts';
import { installReviewedProject } from './install.ts';
import { reviewCapabilities } from './review-capabilities.ts';

export type UpdateResult = InstallReport & {
  lockfileChanged: boolean;
  changes: PackageChange[];
  capabilities: CapabilityReview;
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

const formatPackageChange = (change: PackageChange): string =>
{
  switch (change.kind)
  {
    case 'moved':
      return `${change.leftVersion} → ${change.tookVersion}`;
    case 'added':
      return `added ${change.tookVersion}, a new dependency`;
    case 'removed':
      return `removed ${change.leftVersion}, which no package needs any more`;
  }
};

const buildChangeTable = (changes: PackageChange[]): Block =>
{
  const rows = changes.map((change) => [formatPackageDisplayName(change.name), formatPackageChange(change)]);

  return { kind: 'table', header: null, rows: rows };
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

    const installed = await installReviewedProject({
      context: context,
      projectFolderPath: project.value.folderPath,
      reviewChange: (change) => reviewCapabilities({ context: context, commandText: 'bell update', change: change }),
      buildDraft: (manifest) => manifest,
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

        return resolveInstall(released.value, { kind: 'wait' });
      },
    });

    if (!installed.success)
    {
      return installed;
    }

    const { previous, report, result, review } = installed.value;

    return {
      success: true,
      value: {
        changes: listPackageChanges(previous.lockfile, result.packages),
        lockfileChanged: result.lockfileChanged,
        ...report,
        capabilities: review,
      },
    };
  },
  blocks: (result) =>
  {
    const changesText = result.changes.length === 0 ? 'none moved' : `${formatNumber(result.changes.length)} changed`;

    return [
      {
        kind: 'status',
        rows: [
          buildStatusRow({ state: 'done', title: 'Packages', detail: changesText }),
          buildLockfileRow(formatLockfileState(result.lockfileChanged)),
        ],
        body: [],
      },
      buildChangeTable(result.changes),
      ...listInstallAttentionBlocks(result),
      ...listCapabilityReviewBlocks(result.capabilities),
    ];
  },
};
