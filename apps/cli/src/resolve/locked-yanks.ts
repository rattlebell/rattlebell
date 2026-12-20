import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument, YankedVersion } from '@rattlebell/contract/index-document';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';

import { listLockedRegistryVersions } from '../lib/locked-packages.ts';

// A package of the lockfile whose index document did not load, so whether its locked version is yanked is unknown.
export type UncheckedPackage = {
  name: PackageName;
  error: BellError;
};

export type LockfileYankReport = {
  yanked: YankedVersion[];
  unchecked: UncheckedPackage[];
};

// The documents hold the answer of each registry package of the lockfile, by its name. A locked version its document
// does not list counts as not yanked.
export const buildLockfileYankReport = (params: {
  lockfile: Lockfile;
  documents: Map<PackageName, BellResult<IndexDocument>>;
}): LockfileYankReport =>
{
  const report: LockfileYankReport = { yanked: [], unchecked: [] };

  for (const locked of listLockedRegistryVersions(params.lockfile))
  {
    const document = params.documents.get(locked.name);

    if (document === undefined)
    {
      throw new Error(`The documents of the yank report hold no answer for the locked package ${locked.name}.`);
    }

    if (!document.success)
    {
      report.unchecked.push({ name: locked.name, error: document.error });
      continue;
    }

    const indexVersion = document.value.versions.find((candidate) =>
    {
      return candidate.version === locked.version;
    });

    if (indexVersion === undefined || indexVersion.yank === null)
    {
      continue;
    }

    report.yanked.push({ name: locked.name, version: locked.version, yank: indexVersion.yank });
  }

  return report;
};
