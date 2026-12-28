import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { KeptPackageRecord } from '../lib/kept-programs.ts';

import { selectHeldPackages } from '../lib/package-arguments.ts';

export const findKeptRecords = (params: {
  records: KeptPackageRecord[];
  // null when the call names no package.
  names: PackageName[] | null;
  usage: string;
}): BellResult<KeptPackageRecord[]> =>
{
  const selected = selectHeldPackages({
    names: params.names,
    held: params.records,
    usage: params.usage,
    heldText: 'kept packages',
    formatMessage: (absentList, keptList) =>
    {
      return `No program of ${absentList} is kept; the kept packages are: ${keptList}.`;
    },
  });

  if (selected.success || params.records.length > 0)
  {
    return selected;
  }

  return {
    success: false,
    error: { ...selected.error, fix: 'Keep the programs of a package with `bell add -g <name>` first.' },
  };
};
