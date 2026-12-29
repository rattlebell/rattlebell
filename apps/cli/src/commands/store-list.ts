import type { PackageName } from '@rattlebell/contract/names';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { StoredVersion } from '../lib/store.ts';
import type { Block } from '../output/blocks.ts';

import { formatByteSize } from '../lib/format-byte-size.ts';
import { formatCount } from '../lib/format-count.ts';
import { formatNumber } from '../lib/format-number.ts';
import { parsePackageNameArgument } from '../lib/package-arguments.ts';
import { compareStoredEntries, loadStoreInventory } from '../lib/store-inventory.ts';
import { buildNote } from '../output/blocks.ts';

type ListedVersion = StoredVersion & {
  name: PackageName;
  linkedProjectCount: number;
  projectFolderPaths: string[] | null;
  sizeBytes: number | null;
};

type StoreListResult = {
  name: PackageName | null;
  versions: ListedVersion[];
  totalBytes: number | null;
};

const buildVersionTable = (versions: ListedVersion[], verbose: boolean): Block =>
{
  // A store shared between registries can have more than one archive of the same version.
  const showIntegrity = verbose || versions.some((copy, index) =>
  {
    const previous = versions[index - 1];

    return previous?.name === copy.name && previous.version === copy.version;
  });
  const first = versions[0];
  const header = [
    'Package',
    'Version',
    'Projects',
    ...((first?.sizeBytes ?? null) === null ? [] : ['Size']),
    ...(showIntegrity ? ['Integrity'] : []),
    ...((first?.projectFolderPaths ?? null) === null ? [] : ['Project folder']),
  ];
  const rows = versions.flatMap((copy) =>
  {
    const cells = [
      formatPackageDisplayName(copy.name),
      copy.version,
      formatNumber(copy.linkedProjectCount),
      ...(copy.sizeBytes === null ? [] : [formatByteSize(copy.sizeBytes)]),
      ...(showIntegrity ? [copy.integrity ?? 'earlier layout'] : []),
    ];

    if (copy.projectFolderPaths === null)
    {
      return [cells];
    }

    return copy.projectFolderPaths.length === 0
      ? [[...cells, '—']]
      : copy.projectFolderPaths.map((path, index) =>
      {
        const labels = index === 0 ? cells : cells.map(() => '');

        return [...labels, toOneLine(path)];
      });
  });

  return { kind: 'table', header: header, rows: rows };
};

export const storeListCommand: Command<'store ls', StoreListResult> = {
  run: async (input, context) =>
  {
    let name: PackageName | null = null;

    if (input.positionals.length > 0)
    {
      const parsed = parsePackageNameArgument(input.positionals, commandCatalogue['store ls'].usage);

      if (!parsed.success)
      {
        return parsed;
      }

      name = parsed.value;
    }

    context.report({ kind: 'activity', label: 'Reading the store', progress: null });
    const inventory = await loadStoreInventory(context.store);

    if (!inventory.success)
    {
      return inventory;
    }

    const { storedEntries, projectsByTarget } = inventory.value;
    const versions: ListedVersion[] = [];
    let totalBytes = 0;

    for (const entry of storedEntries.toSorted(compareStoredEntries))
    {
      if (entry.kind !== 'version' || (name !== null && entry.name !== name))
      {
        continue;
      }

      let sizeBytes: number | null = null;

      if (input.options.size)
      {
        const measured = await context.store.measureStoredEntry(entry);

        if (!measured.success)
        {
          return measured;
        }

        // A prune can have removed the folder since the listing.
        if (measured.value === null)
        {
          continue;
        }

        sizeBytes = measured.value;
        totalBytes += sizeBytes;
      }

      const projects = projectsByTarget.get(entry.realFolderPath);
      versions.push({
        name: entry.name,
        version: entry.version,
        integrity: entry.integrity,
        linkedProjectCount: projects?.size ?? 0,
        projectFolderPaths: input.options.projects ? [...(projects ?? [])].toSorted(compareCodeUnits) : null,
        sizeBytes: sizeBytes,
      });
    }

    return {
      success: true,
      value: { name: name, versions: versions, totalBytes: input.options.size ? totalBytes : null },
    };
  },
  blocks: (result, reader) =>
  {
    if (result.versions.length === 0)
    {
      return [
        buildNote(
          result.name === null ? 'No stored packages' : `No stored copy of ${formatPackageDisplayName(result.name)}`,
        ),
      ];
    }

    const count = formatCount(result.versions.length, 'stored copy', 'stored copies');
    const size = result.totalBytes === null ? '' : `, ${formatByteSize(result.totalBytes)}`;

    return [buildVersionTable(result.versions, reader.isVerbose), buildNote(count + size)];
  },
};
