import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { IndexDocument, VersionPlatformState, YankedVersion } from '@rattlebell/contract/index-document';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { getVersionPlatformState } from '@rattlebell/contract/index-document';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { isUnsafeDependency } from '@rattlebell/contract/manifest';
import { formatPackageDisplayNames, formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type {
  RefusedVersion,
  VersionRefusalNotAccepted,
  VersionRefusalNotListed,
  VersionRefusalUnpublished,
} from './resolve.ts';

import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { formatVersionRefusal, toPlatformRefusal } from './resolve.ts';

// A package of unsafeDependencies of the root whose index document did not load, so neither its yank nor its platform
// state is known.
export type UncheckedPackage = {
  name: PackageName;
  error: BellError;
};

// A locked version of unsafeDependencies of the root, with its state.
export type UnsafeLockedVersion = {
  name: PackageName;
  version: Version;
  state: VersionPlatformState;
};

type LockedVersionRefusal = VersionRefusalNotAccepted | VersionRefusalNotListed | VersionRefusalUnpublished;

type RefusedLockedVersion = RefusedVersion<LockedVersionRefusal> & {
  name: PackageName;
};

export type LockedVersionReport = {
  yanked: YankedVersion[];
  unchecked: UncheckedPackage[];
  unsafe: UnsafeLockedVersion[];
};

export type LockfileYankReport = Pick<LockedVersionReport, 'yanked' | 'unchecked'>;

export type LockedPlatformReport = Pick<LockedVersionReport, 'unsafe'>;

const buildUnacceptedLockError = (refused: RefusedLockedVersion[]): BellError =>
{
  const versionsText = refused
    .map((locked) =>
    {
      return `${formatPackageVersionDisplayName(locked.name, locked.version)} ${formatVersionRefusal(locked.reason)}`;
    })
    .join(', ');
  const namesText = formatPackageDisplayNames(refused.map((locked) => locked.name));
  const eachText = refused.length === 1 ? '' : ' each';
  const movesText =
    `which moves ${namesText}${eachText} to the newest version of its range the platform accepted or names the command that adds it to unsafeDependencies`;

  return {
    code: 'version-not-accepted',
    message:
      `${LOCKFILE_FILE_NAME} locks versions that are held back: ${versionsText}. A frozen install resolves nothing, so it cannot move them.`,
    fix: `Run \`bell install --no-frozen-lockfile\`, ${movesText}, and commit ${LOCKFILE_FILE_NAME}.`,
  };
};

// The documents hold the answer of each registry package of the lockfile, by its name. For a name the root does not
// waive, the first document that did not load fails the report before any version the platform has not accepted.
export const buildLockedVersionReport = (params: {
  lockfile: Lockfile;
  documents: Map<PackageName, BellResult<IndexDocument>>;
  // The root manifest, whose unsafeDependencies alone waive the platform rule.
  root: Pick<Manifest, 'unsafeDependencies'>;
}): BellResult<LockedVersionReport> =>
{
  const report: LockedVersionReport = {
    yanked: [],
    unchecked: [],
    unsafe: [],
  };
  const refused: RefusedLockedVersion[] = [];

  for (const locked of listLockedRegistryVersions(params.lockfile))
  {
    const document = params.documents.get(locked.name);

    if (document === undefined)
    {
      throw new Error(
        `The documents of the locked version report hold no answer for the locked package ${locked.name}.`,
      );
    }

    const waived = isUnsafeDependency(params.root, locked.name);

    if (!document.success)
    {
      if (!waived)
      {
        return document;
      }

      report.unchecked.push({ name: locked.name, error: document.error });
      continue;
    }

    const indexVersion = document.value.versions.find((candidate) =>
    {
      return candidate.version === locked.version;
    });

    if (indexVersion === undefined)
    {
      if (!waived)
      {
        refused.push({ name: locked.name, version: locked.version, reason: { kind: 'not-listed' } });
      }

      continue;
    }

    // An unpublished version keeps its entry and its checks, so its platform state says nothing against it.
    if (indexVersion.state === 'unpublished' && !waived)
    {
      refused.push({ name: locked.name, version: locked.version, reason: { kind: 'unpublished' } });
      continue;
    }

    if (indexVersion.yank !== null)
    {
      report.yanked.push({ name: locked.name, version: locked.version, yank: indexVersion.yank });
    }

    const state = getVersionPlatformState(document.value, indexVersion);

    if (waived)
    {
      report.unsafe.push({ name: locked.name, version: locked.version, state: state });
      continue;
    }

    const refusal = toPlatformRefusal(state);

    if (refusal !== null)
    {
      refused.push({ name: locked.name, version: locked.version, reason: refusal });
    }
  }

  if (refused.length > 0)
  {
    return { success: false, error: buildUnacceptedLockError(refused) };
  }

  return { success: true, value: report };
};
