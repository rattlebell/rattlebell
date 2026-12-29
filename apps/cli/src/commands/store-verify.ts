import type { BellResult } from '@rattlebell/contract/errors';

import { commandCatalogue } from '@rattlebell/contract/commands';
import {
  formatPackageDisplayName,
  formatPackageDisplayNames,
  formatPackageVersionDisplayName,
} from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { InstalledProjectFiles } from '../lib/project-files.ts';
import type { CheckedPackage } from '../lib/verify-package.ts';
import type { Block } from '../output/blocks.ts';

import { startCountedActivity } from '../lib/counted-activity.ts';
import { formatCount } from '../lib/format-count.ts';
import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { buildNetworkRequiredError } from '../lib/offline.ts';
import { parsePackageNameArgument } from '../lib/package-arguments.ts';
import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { verifyStoredPackage } from '../lib/verify-package.ts';
import { buildStatus, parseProse, shouldShowDetail } from '../output/blocks.ts';
import { findGraphPackage } from './why.ts';

type VerifyResult = {
  packages: CheckedPackage[];
};

const selectVersions = (files: InstalledProjectFiles, args: string[]): BellResult<LockedRegistryVersion[]> =>
{
  if (args.length === 0)
  {
    return { success: true, value: listLockedRegistryVersions(files.lockfile) };
  }

  const name = parsePackageNameArgument(args, commandCatalogue['store verify'].usage);

  if (!name.success)
  {
    return name;
  }

  const displayName = formatPackageDisplayName(name.value);
  const locked = findGraphPackage({
    files: files,
    name: name.value,
    rerunCommandLine: `bell store verify ${displayName}`,
  });

  if (!locked.success)
  {
    return locked;
  }

  if (locked.value.source === 'path')
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message:
          `${displayName} is a path dependency at ${locked.value.path}. The store holds no copy of it for this project.`,
        fix: 'Check the files in that folder. Run `bell store verify` without a name to check the registry packages.',
      },
    };
  }

  return {
    success: true,
    value: [{ name: name.value, version: locked.value.version, integrity: locked.value.integrity }],
  };
};

const needsRepair = (entry: CheckedPackage): boolean =>
{
  return entry.difference !== null && !entry.repaired;
};

const packageBlock = (entry: CheckedPackage): Block =>
{
  const title = formatPackageVersionDisplayName(entry.name, entry.version);
  const difference = entry.difference;

  if (difference === null)
  {
    return buildStatus({ state: 'done', title: title, detail: 'matches' });
  }

  const detail = `${difference.path ?? 'package folder'}${entry.repaired ? ' was' : ''} ${difference.kind}`;

  return buildStatus({
    state: entry.repaired ? 'done' : 'broken',
    title: entry.repaired ? `Repaired ${title}` : title,
    detail: detail,
    lines: entry.repaired ? [] : [
      parseProse(
        `To replace this package in the shared store, run \`bell store verify ${
          formatPackageDisplayName(entry.name)
        } --repair\`.`,
      ),
    ],
  });
};

export const storeVerifyCommand: Command<'store verify', VerifyResult> = {
  run: async (input, context) =>
  {
    if (context.offline !== null)
    {
      return { success: false, error: buildNetworkRequiredError() };
    }

    const files = await loadInstalledProjectFiles(context.cwd, 'bell store verify');

    if (!files.success)
    {
      return files;
    }

    const selected = selectVersions(files.value, input.positionals);

    if (!selected.success)
    {
      return selected;
    }

    const count = startCountedActivity({
      report: context.report,
      label: 'Checking stored packages',
      total: selected.value.length,
    });
    const checked: CheckedPackage[] = [];

    for (const version of selected.value)
    {
      const result = await verifyStoredPackage({ context: context, version: version, repair: input.options.repair });

      if (!result.success)
      {
        const repaired = checked.filter((entry) => entry.repaired).map((entry) => entry.name);

        if (repaired.length > 0)
        {
          context.report({
            kind: 'notice',
            text: `Already repaired in the shared store: ${formatPackageDisplayNames(repaired)}.`,
          });
        }

        return result;
      }

      checked.push(result.value);
      count();
    }

    return { success: true, value: { packages: checked } };
  },
  blocks: (result, reader) =>
  {
    if (result.packages.length === 0)
    {
      return [buildStatus({ state: 'done', title: 'No registry packages in rattlebell.lock' })];
    }

    const count = formatCount(result.packages.length, 'package', 'packages');
    const changed = result.packages.filter((entry) => entry.difference !== null);

    return [
      buildStatus({
        state: result.packages.some(needsRepair) ? 'attention' : 'done',
        title: `Checked ${count} in the store`,
        detail: changed.length === 0 ? 'all match' : null,
      }),
      ...(shouldShowDetail(reader) ? result.packages : changed).map(packageBlock),
    ];
  },
  exitStatus: (result) => result.packages.some(needsRepair) ? 1 : 0,
};
