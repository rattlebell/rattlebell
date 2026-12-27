import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { KeptPackageRecord } from '../lib/kept-programs.ts';

import { findAbsentPackagesError } from '../lib/package-arguments.ts';

// The records of the names in their order, or the error for the names nothing is kept of.
export const findKeptRecords = (params: {
  records: KeptPackageRecord[];
  names: PackageName[];
  usage: string;
}): BellResult<KeptPackageRecord[]> =>
{
  const absentError = findAbsentPackagesError({
    names: params.names,
    heldNames: params.records.map((record) => record.name),
    usage: params.usage,
    heldText: 'kept packages',
    formatMessage: (absentList, keptList) =>
    {
      return `No program of ${absentList} is kept; the kept packages are: ${keptList}.`;
    },
  });

  if (absentError === null)
  {
    return {
      success: true,
      value: params.names.flatMap((name) => params.records.filter((record) => record.name === name)),
    };
  }

  return {
    success: false,
    error: params.records.length === 0
      ? { ...absentError, fix: 'Keep the programs of a package with `bell add -g <name>` first.' }
      : absentError,
  };
};
