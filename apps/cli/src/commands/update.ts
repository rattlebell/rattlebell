import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { formatPackageDisplayName, formatPackageDisplayNames } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { PackageChange } from '../lib/locked-packages.ts';
import type { Block } from '../output/blocks.ts';
import type { InstallResult } from './install.ts';

import { formatNumber } from '../lib/format-number.ts';
import { listLockedRegistryVersions, listPackageChanges } from '../lib/locked-packages.ts';
import { parsePackageNameArguments } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { buildStatusRow } from '../output/blocks.ts';
import { buildLockfileRow, formatLockfileState, listInstallAttentionBlocks } from '../output/install-report.ts';
import { installProject } from './install.ts';

export type UpdateResult =
  & Pick<InstallResult, 'lockfileChanged' | 'yanks' | 'platform' | 'passedOver' | 'releaseAgeExclusion'>
  & {
    changes: PackageChange[];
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

  const absentNames = params.names.filter((name) =>
  {
    return !lockedNames.includes(name);
  });

  if (absentNames.length === 0)
  {
    return { success: true, value: new Set(params.names) };
  }

  const absentList = formatPackageDisplayNames(absentNames);

  if (params.lockfile === null)
  {
    return {
      success: false,
      error: {
        code: 'not-found',
        message: `The project has no ${LOCKFILE_FILE_NAME}, so it locks no version of ${absentList}.`,
        fix: `Run \`bell install\` to resolve the dependencies and write ${LOCKFILE_FILE_NAME}.`,
      },
    };
  }

  const lockedList = lockedNames.length === 0 ? 'none' : formatPackageDisplayNames(lockedNames);

  return {
    success: false,
    error: {
      code: 'not-found',
      message:
        `${LOCKFILE_FILE_NAME} locks no version of ${absentList} from the registry; the packages it locks from the registry are: ${lockedList}.`,
      fix:
        `Run \`${params.usage}\` again with only names of the packages ${LOCKFILE_FILE_NAME} locks from the registry: ${lockedList}.`,
    },
  };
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

const listChangeTables = (changes: PackageChange[]): Block[] =>
{
  const rows = changes.map((change) => [formatPackageDisplayName(change.name), formatPackageChange(change)]);

  return rows.length === 0 ? [] : [{ kind: 'table', header: null, rows: rows }];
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

    const installed = await installProject({
      context: context,
      projectFolderPath: project.value.folderPath,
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

        return resolveInstall(released.value);
      },
    });

    if (!installed.success)
    {
      return installed;
    }

    const { previous, result } = installed.value;

    return {
      success: true,
      value: {
        changes: listPackageChanges(previous.lockfile, result.packages),
        lockfileChanged: result.lockfileChanged,
        yanks: result.yanks,
        platform: result.platform,
        passedOver: result.passedOver,
        releaseAgeExclusion: result.releaseAgeExclusion,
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
      ...listChangeTables(result.changes),
      ...listInstallAttentionBlocks(result),
    ];
  },
};
