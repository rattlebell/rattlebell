import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type {
  IndexDocument,
  IndexVersion,
  VersionPlatformState,
  YankedVersion,
} from '@rattlebell/contract/index-document';
import type { Manifest, ManifestDependencyLists, WaivingListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { ToolchainIdentity } from '@rattlebell/contract/toolchains';
import type { Version } from '@rattlebell/contract/versions';
import type { MissingCombination, VersionGraph } from '@rattlebell/resolver/search';

import { listAcceptedCombinations } from '@rattlebell/contract/index-document';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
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
  findIndexVersion,
  findUnavailableVersionRefusal,
  findWaivingList,
  formatRefusedVersion,
  getHelpingList,
  isCombinationRefusal,
  isIndexVersionWaived,
} from './version-refusals.ts';

export type AnsweredLockedVersion = LockedRegistryVersion & {
  document: BellResult<IndexDocument>;
};

// A locked package whose index document did not load, so neither its yank nor its platform state is known.
export type UncheckedPackage = {
  name: PackageName;
  error: BellError;
};

// What the index says of a locked version for one toolchain, whatever a root waives.
type JudgedLockedVersion = {
  name: PackageName;
  version: Version;
  document: IndexDocument;
  // null for a version the document does not list, which has no state to judge.
  indexVersion: IndexVersion | null;
  unavailableRefusal: UnavailableVersionRefusal | null;
  // Why the platform keeps the version out of the locked graph. An unpublished version keeps its checks, so it can
  // hold this beside the refusal above, and each caller says which of the two it reads.
  graphRefusal: AcceptanceRefusal | MissingCombination | null;
};

type JudgedLockedVersions = {
  judged: JudgedLockedVersion[];
  unchecked: UncheckedPackage[];
};

// A locked version of a name the root waives, with its state.
export type WaivedLockedVersion = {
  name: PackageName;
  version: Version;
  // The list of the root that holds the entry.
  list: WaivingListName;
  // Follows from platformRefusal, and stays because scripts read it from the --json result.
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

type RefusedLockedVersion = RefusedVersion<LockedVersionRefusal> & {
  name: PackageName;
};

export type UnprovedLockedVersions = {
  unproved: RefusedLockedVersion[];
  unchecked: UncheckedPackage[];
};

export type LockedVersionReport = {
  yanked: YankedVersion[];
  unchecked: UncheckedPackage[];
  // The entries of every waiving list; the field keeps its name, because scripts read it from the --json result.
  unsafe: WaivedLockedVersion[];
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
  const listsText = [...new Set(refused.map((locked) => getHelpingList([locked])))].join(' or ');
  const movesText =
    `which moves ${namesText}${eachText} to the newest version of its range the platform accepted for this project or names the command that adds it to ${listsText}`;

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

const judgeLockedVersions = (params: {
  locked: AnsweredLockedVersion[];
  toolchain: ToolchainIdentity | null;
}): JudgedLockedVersions =>
{
  const versions: JudgedLockedVersions = { judged: [], unchecked: [] };
  const lockedGraph = buildLockedGraph(params.locked);

  for (const locked of params.locked)
  {
    if (!locked.document.success)
    {
      versions.unchecked.push({ name: locked.name, error: locked.document.error });
      continue;
    }

    const document = locked.document.value;
    const indexVersion = findIndexVersion(document, locked.version);

    versions.judged.push({
      name: locked.name,
      version: locked.version,
      document: document,
      indexVersion: indexVersion,
      unavailableRefusal: findUnavailableVersionRefusal(indexVersion),
      graphRefusal: indexVersion === null ? null : findLockedGraphRefusal({
        name: locked.name,
        document: document,
        version: indexVersion,
        lockedGraph: lockedGraph,
        toolchain: params.toolchain,
      }),
    });
  }

  return versions;
};

const getStateRefusal = (judged: JudgedLockedVersion): VersionRefusalNotAccepted | null =>
{
  return judged.graphRefusal?.kind === 'not-accepted' ? judged.graphRefusal : null;
};

const listUnproved = (judged: JudgedLockedVersion[]): RefusedLockedVersion[] =>
{
  return judged.flatMap((locked): RefusedLockedVersion[] =>
  {
    const refusal = locked.unavailableRefusal ?? locked.graphRefusal;

    return refusal === null ? [] : [{ name: locked.name, version: locked.version, reason: refusal }];
  });
};

// Every locked version the platform rule holds back for the toolchain, whatever a root waives, and every one the registry
// no longer offers, proved or not, since no install takes it anew.
export const listUnprovedLockedVersions = (params: {
  locked: AnsweredLockedVersion[];
  toolchain: ToolchainIdentity | null;
}): UnprovedLockedVersions =>
{
  const versions = judgeLockedVersions(params);

  return { unproved: listUnproved(versions.judged), unchecked: versions.unchecked };
};

// The unproved versions no entry of the root lifts. A version its document does not list has no state to judge, so an
// entry of either kind lets it pass.
const listBindingRefusals = (params: {
  root: Pick<Manifest, 'rattle'> & ManifestDependencyLists;
  judged: JudgedLockedVersion[];
}): RefusedLockedVersion[] =>
{
  return params.judged.flatMap((locked): RefusedLockedVersion[] =>
  {
    const unproved = listUnproved([locked]);

    if (findWaivingList(params.root, locked.name) === null)
    {
      return unproved;
    }

    if (
      locked.indexVersion === null
      || isIndexVersionWaived({
        root: params.root,
        name: locked.name,
        document: locked.document,
        version: locked.indexVersion,
      })
    )
    {
      return [];
    }

    // An unpublished version keeps its checks, and the state is what its entry does not lift.
    const stateRefusal = getStateRefusal(locked);

    return stateRefusal === null
      ? unproved
      : [{ name: locked.name, version: locked.version, reason: stateRefusal }];
  });
};

// For a name the root does not waive, the first document that did not load fails the report before any refused version.
export const buildLockedVersionReport = (params: {
  locked: AnsweredLockedVersion[];
  // The root manifest, whose pin says which answer of the platform counts, and whose entries alone waive the platform
  // rule.
  root: Pick<Manifest, 'rattle'> & ManifestDependencyLists;
}): BellResult<LockedVersionReport> =>
{
  const versions = judgeLockedVersions({ locked: params.locked, toolchain: getProjectToolchain(params.root) });
  const unanswered = versions.unchecked.find((unchecked) => findWaivingList(params.root, unchecked.name) === null);

  if (unanswered !== undefined)
  {
    return { success: false, error: unanswered.error };
  }

  const refused = listBindingRefusals({ root: params.root, judged: versions.judged });

  if (refused.length > 0)
  {
    return { success: false, error: buildUnacceptedLockError(refused) };
  }

  const report: LockedVersionReport = { yanked: [], unchecked: versions.unchecked, unsafe: [] };

  for (const locked of versions.judged)
  {
    if (locked.indexVersion === null)
    {
      continue;
    }

    if (locked.indexVersion.yank !== null)
    {
      report.yanked.push({ name: locked.name, version: locked.version, yank: locked.indexVersion.yank });
    }

    const waivingList = findWaivingList(params.root, locked.name);

    if (waivingList === null)
    {
      continue;
    }

    // The refusal of the graph alone, since an unpublished version keeps its checks and still has a platform state.
    const refusal = locked.graphRefusal;
    const platformRefusal = getStateRefusal(locked);

    report.unsafe.push({
      name: locked.name,
      version: locked.version,
      list: waivingList,
      state: platformRefusal?.state ?? 'accepted',
      platformRefusal: platformRefusal,
      combinationRefusal: refusal !== null && isCombinationRefusal(refusal) ? refusal : null,
    });
  }

  return { success: true, value: report };
};
