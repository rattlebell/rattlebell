import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type {
  IndexDocument,
  IndexVersion,
  VersionPlatformState,
  YankedVersion,
} from '@rattlebell/contract/index-document';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { getVersionPlatformState, listAcceptedCombinations } from '@rattlebell/contract/index-document';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { isUnsafeDependency } from '@rattlebell/contract/manifest';
import {
  formatPackageDisplayNames,
  formatPackageVersionDisplayName,
  listPackageNames,
} from '@rattlebell/contract/names';
import { findContradictedCombinations } from '@rattlebell/resolver/search';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type {
  AcceptanceRefusal,
  CombinationRefusal,
  RefusedVersion,
  VersionRefusalCombinationMissing,
  VersionRefusalNotListed,
  VersionRefusalUnpublished,
} from './resolve.ts';

import {
  buildCombinationMissingRefusal,
  findAcceptanceRefusal,
  formatVersionRefusal,
  isCombinationRefusal,
} from './resolve.ts';

export type AnsweredLockedVersion = LockedRegistryVersion & {
  document: BellResult<IndexDocument>;
};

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
  // Why the version still needs its entry although its state is accepted, null when the state tells it all.
  combinationRefusal: CombinationRefusal | null;
};

type LockedVersionRefusal =
  | AcceptanceRefusal
  | VersionRefusalCombinationMissing
  | VersionRefusalNotListed
  | VersionRefusalUnpublished;

// The locked versions by name, as the rule of agreement reads a graph.
type LockedGraph = Map<PackageName, {
  version: {
    // null for a name that no entry of the lockfile takes from the registry.
    version: Version | null;
  };
}>;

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

const findLockedGraphRefusal = (params: {
  name: PackageName;
  document: IndexDocument;
  version: IndexVersion;
  lockedGraph: LockedGraph;
}): AcceptanceRefusal | VersionRefusalCombinationMissing | null =>
{
  const acceptanceRefusal = findAcceptanceRefusal(params.document, params.version);

  if (acceptanceRefusal !== null)
  {
    return acceptanceRefusal;
  }

  const combinations = listAcceptedCombinations(params.version);
  const graph: LockedGraph = new Map(params.lockedGraph);

  // A combination holds every package below the version. The rule of agreement skips a name the graph lacks, so without
  // an entry here a lockfile edited by hand could drop a package, or take it from a path, and pass.
  for (const name of combinations.flatMap(listPackageNames))
  {
    if (!graph.has(name))
    {
      graph.set(name, { version: { version: null } });
    }
  }

  const acceptedWith = findContradictedCombinations(combinations, graph);

  if (acceptedWith === null)
  {
    return null;
  }

  return buildCombinationMissingRefusal({
    holder: { name: params.name, version: params.version.version },
    acceptedWith: acceptedWith,
  });
};

// For a name the root does not waive, the first document that did not load fails the report before any refused version.
export const buildLockedVersionReport = (params: {
  locked: AnsweredLockedVersion[];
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
  const lockedGraph: LockedGraph = new Map(params.locked.map((locked) =>
  {
    return [locked.name, { version: { version: locked.version } }];
  }));

  for (const locked of params.locked)
  {
    const waived = isUnsafeDependency(params.root, locked.name);

    if (!locked.document.success)
    {
      if (!waived)
      {
        return locked.document;
      }

      report.unchecked.push({ name: locked.name, error: locked.document.error });
      continue;
    }

    const indexVersion = locked.document.value.versions.find((candidate) =>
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

    const refusal = findLockedGraphRefusal({
      name: locked.name,
      document: locked.document.value,
      version: indexVersion,
      lockedGraph: lockedGraph,
    });

    if (waived)
    {
      report.unsafe.push({
        name: locked.name,
        version: locked.version,
        state: getVersionPlatformState(locked.document.value, indexVersion),
        combinationRefusal: refusal !== null && isCombinationRefusal(refusal) ? refusal : null,
      });
      continue;
    }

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
