import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type {
  IndexDocument,
  IndexVersion,
  VersionPlatformState,
  YankedVersion,
} from '@rattlebell/contract/index-document';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { ToolchainIdentity } from '@rattlebell/contract/toolchains';
import type { Version } from '@rattlebell/contract/versions';
import type { MissingCombination, VersionGraph } from '@rattlebell/resolver/search';

import { listAcceptedCombinations } from '@rattlebell/contract/index-document';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { isUnsafeDependency } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, formatPackageDisplayNames, listPackageNames } from '@rattlebell/contract/names';
import { findContradictedCombinations } from '@rattlebell/resolver/search';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type {
  AcceptanceRefusal,
  CombinationRefusal,
  RefusedVersion,
  UnavailableVersionRefusal,
  VersionRefusalNotAccepted,
} from './version-refusals.ts';

import { getProjectToolchain } from '../toolchain/host.ts';
import {
  findAcceptanceRefusal,
  findUnavailableVersionRefusal,
  formatRefusedVersion,
  isCombinationRefusal,
} from './version-refusals.ts';

export type AnsweredLockedVersion = LockedRegistryVersion & {
  document: BellResult<IndexDocument>;
};

// A locked package whose index document did not load, so neither its yank nor its platform state is known.
export type UncheckedPackage = {
  name: PackageName;
  error: BellError;
};

// A locked version of unsafeDependencies of the root, with its state.
export type UnsafeLockedVersion = {
  name: PackageName;
  version: Version;
  state: VersionPlatformState;
  // Why the state holds the version back, null when it is accepted.
  platformRefusal: VersionRefusalNotAccepted | null;
  // Why the version still needs its entry although its state is accepted, null when the state tells it all.
  combinationRefusal: CombinationRefusal | null;
};

type LockedVersionRefusal =
  | AcceptanceRefusal
  | MissingCombination
  | UnavailableVersionRefusal;

export type RefusedLockedVersion = RefusedVersion<LockedVersionRefusal> & {
  name: PackageName;
};

type UnprovedLockedVersions = {
  unproved: RefusedLockedVersion[];
  unchecked: UncheckedPackage[];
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
    .map((locked) => `${formatPackageDisplayName(locked.name)} ${formatRefusedVersion(locked)}`)
    .join(', ');
  const namesText = formatPackageDisplayNames(refused.map((locked) => locked.name));
  const eachText = refused.length === 1 ? '' : ' each';
  const movesText =
    `which moves ${namesText}${eachText} to the newest version of its range the platform accepted for this project or names the command that adds it to unsafeDependencies`;

  return {
    code: 'version-not-accepted',
    message:
      `${LOCKFILE_FILE_NAME} locks versions that are held back: ${versionsText}. A frozen install resolves nothing, so it cannot move them.`,
    fix: `Run \`bell install --no-frozen-lockfile\`, ${movesText}, and commit ${LOCKFILE_FILE_NAME}.`,
  };
};

const buildLockedGraph = (locked: AnsweredLockedVersion[]): VersionGraph =>
{
  return new Map(locked.map((answered) => [answered.name, { version: { version: answered.version } }]));
};

const findLockedIndexVersion = (document: IndexDocument, version: Version): IndexVersion | null =>
{
  return document.versions.find((candidate) => candidate.version === version) ?? null;
};

const findLockedGraphRefusal = (params: {
  name: PackageName;
  document: IndexDocument;
  version: IndexVersion;
  lockedGraph: VersionGraph;
  toolchain: ToolchainIdentity | null;
}): AcceptanceRefusal | MissingCombination | null =>
{
  const acceptanceRefusal = findAcceptanceRefusal(params);

  if (acceptanceRefusal !== null)
  {
    return acceptanceRefusal;
  }

  const combinations = listAcceptedCombinations(params.version, params.toolchain);
  const graph: VersionGraph = new Map(params.lockedGraph);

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

  return {
    kind: 'combination-missing',
    holder: { name: params.name, version: params.version.version },
    acceptedWith: acceptedWith,
  };
};

const findLockedVersionRefusal = (params: {
  locked: LockedRegistryVersion;
  document: IndexDocument;
  lockedGraph: VersionGraph;
  toolchain: ToolchainIdentity | null;
}): LockedVersionRefusal | null =>
{
  const indexVersion = findLockedIndexVersion(params.document, params.locked.version);
  const unavailableRefusal = findUnavailableVersionRefusal(indexVersion);

  if (unavailableRefusal !== null || indexVersion === null)
  {
    return unavailableRefusal;
  }

  return findLockedGraphRefusal({
    name: params.locked.name,
    document: params.document,
    version: indexVersion,
    lockedGraph: params.lockedGraph,
    toolchain: params.toolchain,
  });
};

// Every locked version the platform rule holds back for the toolchain, whatever a root waives.
export const listUnprovedLockedVersions = (params: {
  locked: AnsweredLockedVersion[];
  toolchain: ToolchainIdentity | null;
}): UnprovedLockedVersions =>
{
  const listed: UnprovedLockedVersions = { unproved: [], unchecked: [] };
  const lockedGraph = buildLockedGraph(params.locked);

  for (const locked of params.locked)
  {
    if (!locked.document.success)
    {
      listed.unchecked.push({ name: locked.name, error: locked.document.error });
      continue;
    }

    const refusal = findLockedVersionRefusal({
      locked: locked,
      document: locked.document.value,
      lockedGraph: lockedGraph,
      toolchain: params.toolchain,
    });

    if (refusal !== null)
    {
      listed.unproved.push({ name: locked.name, version: locked.version, reason: refusal });
    }
  }

  return listed;
};

// For a name the root does not waive, the first document that did not load fails the report before any refused version.
export const buildLockedVersionReport = (params: {
  locked: AnsweredLockedVersion[];
  // The root manifest, whose pin says which answer of the platform counts, and whose unsafeDependencies alone waive the
  // platform rule.
  root: Pick<Manifest, 'rattle' | 'unsafeDependencies'>;
}): BellResult<LockedVersionReport> =>
{
  const toolchain = getProjectToolchain(params.root);
  const listed = listUnprovedLockedVersions({ locked: params.locked, toolchain: toolchain });
  const unanswered = listed.unchecked.find((unchecked) => !isUnsafeDependency(params.root, unchecked.name));

  if (unanswered !== undefined)
  {
    return { success: false, error: unanswered.error };
  }

  const refused = listed.unproved.filter((unproved) => !isUnsafeDependency(params.root, unproved.name));

  if (refused.length > 0)
  {
    return { success: false, error: buildUnacceptedLockError(refused) };
  }

  const report: LockedVersionReport = { yanked: [], unchecked: listed.unchecked, unsafe: [] };
  const lockedGraph = buildLockedGraph(params.locked);

  for (const locked of params.locked)
  {
    const document = locked.document.success ? locked.document.value : null;
    const indexVersion = document === null ? null : findLockedIndexVersion(document, locked.version);

    if (document === null || indexVersion === null)
    {
      continue;
    }

    if (indexVersion.yank !== null)
    {
      report.yanked.push({ name: locked.name, version: locked.version, yank: indexVersion.yank });
    }

    if (!isUnsafeDependency(params.root, locked.name))
    {
      continue;
    }

    // Not the refusal listed above, since an unpublished version keeps its checks and still has a platform state.
    const refusal = findLockedGraphRefusal({
      name: locked.name,
      document: document,
      version: indexVersion,
      lockedGraph: lockedGraph,
      toolchain: toolchain,
    });
    const platformRefusal = refusal?.kind === 'not-accepted' ? refusal : null;

    report.unsafe.push({
      name: locked.name,
      version: locked.version,
      state: platformRefusal?.state ?? 'accepted',
      platformRefusal: platformRefusal,
      combinationRefusal: refusal !== null && isCombinationRefusal(refusal) ? refusal : null,
    });
  }

  return { success: true, value: report };
};
