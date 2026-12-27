import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { collectEachResult, collectResults } from '@rattlebell/contract/errors';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { KeptPackage } from '../lib/kept-programs.ts';
import type { DeletedCommandLinks } from './keep-programs.ts';

import { parsePackageNameArguments } from '../lib/package-arguments.ts';
import { buildStatus } from '../output/blocks.ts';
import { deleteCommandLinks, findKeptRecords, listRemovedLines } from './keep-programs.ts';

type RemovedKeptPackage = DeletedCommandLinks & {
  name: PackageName;
};

export type RemoveGlobalResult = {
  packages: RemovedKeptPackage[];
};

export const removeGlobalCommand: Command<'remove -g', RemoveGlobalResult> = {
  run: async (input, context) =>
  {
    const { usage } = commandCatalogue['remove -g'];
    const names = parsePackageNameArguments(input.positionals, usage);

    if (!names.success)
    {
      return names;
    }

    return context.keptPrograms.runExclusively(async (changes) =>
    {
      const records = await context.keptPrograms.loadKeptPackages();

      if (!records.success)
      {
        return records;
      }

      const recordsToRemove = findKeptRecords({ records: records.value, names: names.value, usage: usage });

      if (!recordsToRemove.success)
      {
        return recordsToRemove;
      }

      const keptPackages = collectResults(recordsToRemove.value.map((record): BellResult<KeptPackage> =>
      {
        return record.kind === 'loaded'
          ? { success: true, value: record.keptPackage }
          : { success: false, error: record.error };
      }));

      if (!keptPackages.success)
      {
        return keptPackages;
      }

      const removed = await collectEachResult(
        keptPackages.value,
        async (keptPackage): Promise<BellResult<RemovedKeptPackage>> =>
        {
          const links = await deleteCommandLinks(context, keptPackage.commands);

          if (!links.success)
          {
            return links;
          }

          // Last, so a stop before it leaves no link without a record.
          const deleted = await changes.deleteKeptPackage(keptPackage.name);

          return deleted.success ? { success: true, value: { name: keptPackage.name, ...links.value } } : deleted;
        },
      );

      return removed.success ? { success: true, value: { packages: removed.value } } : removed;
    });
  },
  blocks: (result) =>
  {
    return result.packages.map((removed) =>
    {
      return buildStatus({
        state: 'done',
        title: `${formatPackageDisplayName(removed.name)} is no longer kept`,
        lines: [
          ...listRemovedLines(removed.removedCommands),
          ...removed.leftPaths.map((path) => `Left ${path}, which is no link of bell`),
        ],
      });
    });
  },
};
