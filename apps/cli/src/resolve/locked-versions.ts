import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument, YankedVersion } from '@rattlebell/contract/index-document';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { PlatformCheckState } from '@rattlebell/contract/platform-checks';
import type { Version } from '@rattlebell/contract/versions';

import { findPackageEntry } from '@rattlebell/contract/names';

import type { UnacceptedPlatformCheckState } from './resolve.ts';

import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { findPlatformRefusal } from './resolve.ts';

// A package of the lockfile whose index document did not load, so neither its yank nor its platform state is known.
export type UncheckedPackage = {
  name: PackageName;
  error: BellError;
};

// A locked version of unsafeDependencies of the root whose document the registry checks.
export type UnsafeLockedVersion = {
  name: PackageName;
  version: Version;
  state: PlatformCheckState;
};

// A locked version of a name the root does not waive that the platform has not accepted.
export type UnacceptedLockedVersion = {
  name: PackageName;
  version: Version;
  state: UnacceptedPlatformCheckState;
};

export type LockedVersionReport = {
  yanked: YankedVersion[];
  unchecked: UncheckedPackage[];
  unsafe: UnsafeLockedVersion[];
  // The locked packages whose document the registry does not check yet, so no version of them was held back.
  notCheckedByPlatform: PackageName[];
  unaccepted: UnacceptedLockedVersion[];
};

export type LockfileYankReport = Pick<LockedVersionReport, 'yanked' | 'unchecked'>;

export type LockedPlatformReport = Pick<LockedVersionReport, 'unsafe' | 'notCheckedByPlatform'>;

// The documents hold the answer of each registry package of the lockfile, by its name. A locked version its document
// does not list counts as not yanked and carries no platform state.
export const buildLockedVersionReport = (params: {
  lockfile: Lockfile;
  documents: Map<PackageName, BellResult<IndexDocument>>;
  // Of the root manifest, whose keys alone waive the platform rule.
  unsafeDependencies: Manifest['unsafeDependencies'];
}): LockedVersionReport =>
{
  const report: LockedVersionReport = {
    yanked: [],
    unchecked: [],
    unsafe: [],
    notCheckedByPlatform: [],
    unaccepted: [],
  };

  for (const locked of listLockedRegistryVersions(params.lockfile))
  {
    const document = params.documents.get(locked.name);

    if (document === undefined)
    {
      throw new Error(
        `The documents of the locked version report hold no answer for the locked package ${locked.name}.`,
      );
    }

    if (!document.success)
    {
      report.unchecked.push({ name: locked.name, error: document.error });
      continue;
    }

    if (!document.value.isCheckedByPlatform)
    {
      report.notCheckedByPlatform.push(locked.name);
    }

    const indexVersion = document.value.versions.find((candidate) =>
    {
      return candidate.version === locked.version;
    });

    if (indexVersion === undefined)
    {
      continue;
    }

    if (indexVersion.yank !== null)
    {
      report.yanked.push({ name: locked.name, version: locked.version, yank: indexVersion.yank });
    }

    if (!document.value.isCheckedByPlatform)
    {
      continue;
    }

    const refusal = findPlatformRefusal(document.value, indexVersion);

    if (findPackageEntry(params.unsafeDependencies, locked.name) !== null)
    {
      report.unsafe.push({
        name: locked.name,
        version: locked.version,
        state: refusal === null ? 'accepted' : refusal.state,
      });
      continue;
    }

    if (refusal !== null)
    {
      report.unaccepted.push({ name: locked.name, version: locked.version, state: refusal.state });
    }
  }

  return report;
};
