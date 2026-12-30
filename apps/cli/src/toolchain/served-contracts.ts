import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageAtVersion } from '@rattlebell/contract/names';

import { contractsDocumentSchema } from '@rattlebell/contract/contracts-document';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { CommandContext } from '../command.ts';
import type { ServedContracts } from '../resolve/loaded-contracts.ts';

import { startCountedActivity } from '../lib/counted-activity.ts';
import { createReadAhead } from '../resolve/read-ahead.ts';

const requestServedContracts = async (
  context: CommandContext,
  { name, version }: PackageAtVersion,
): Promise<BellResult<ServedContracts>> =>
{
  if (context.offline !== null)
  {
    return { success: true, value: { kind: 'not-served', cause: 'offline' } };
  }

  const reading = await context.registry.packages.getContractsDocument({ name: name, version: version });

  if (!reading.success)
  {
    // A registry without the route says so too.
    return reading.error.code === 'not-found'
      ? { success: true, value: { kind: 'not-served', cause: 'not-found' } }
      : reading;
  }

  switch (reading.value.state)
  {
    case 'available':
      // The schema drops the state, which is no field of the document.
      return {
        success: true,
        value: {
          kind: 'served',
          contracts: { origin: 'registry', document: contractsDocumentSchema.parse(reading.value) },
        },
      };
    case 'pending':
    case 'none':
      return { success: true, value: { kind: 'not-served', cause: reading.value.state } };
  }
};

export const loadServedContracts = async (
  params: PackageAtVersion & { context: CommandContext; },
): Promise<BellResult<ServedContracts>> =>
{
  if (params.context.offline === null)
  {
    params.context.report({
      kind: 'activity',
      label: `Asking the registry for the contracts of ${formatPackageVersionDisplayName(params.name, params.version)}`,
      progress: null,
    });
  }

  return requestServedContracts(params.context, params);
};

export type ServedContractsReader = {
  // The answer of the first call for the version, a failure too.
  load: (version: PackageAtVersion) => Promise<BellResult<ServedContracts>>;
  // Asks for each version nobody asked for before, several at a time, and waits for all of them. Offline it does nothing.
  loadAhead: (versions: PackageAtVersion[]) => Promise<void>;
};

// One per run of a command, so the run asks for each version once.
export const createServedContractsReader = (context: CommandContext): ServedContractsReader =>
{
  const toKey = ({ name, version }: PackageAtVersion): string =>
  {
    return `${name}@${version}`;
  };
  const askedKeys = new Set<string>();
  const readAhead = createReadAhead({
    load: (version: PackageAtVersion) => requestServedContracts(context, version),
    getKey: toKey,
    knownKeys: new Set(),
  });

  return {
    load: readAhead.load,
    loadAhead: async (versions) =>
    {
      if (context.offline !== null)
      {
        return;
      }

      const newVersions = new Map(
        versions.map((version): [string, PackageAtVersion] => [toKey(version), version])
          .filter(([key]) => !askedKeys.has(key)),
      );
      const countOneDone = startCountedActivity({
        report: context.report,
        label: 'Asking the registry for contracts',
        total: newVersions.size,
      });

      readAhead.start(newVersions.values());

      // In the order they started, so the wait for one never sends a request beside those of the reader.
      for (const [key, version] of newVersions)
      {
        await readAhead.load(version);
        askedKeys.add(key);
        countOneDone();
      }
    },
  };
};
