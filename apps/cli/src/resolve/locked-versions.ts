import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ManifestDependencyLists, WaivingListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type {
  PackageDocument,
  PackageVersion,
  VersionCheckJudgment,
  VersionDeprecation,
  YankedVersion,
} from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';
import type { MissingCombination, VersionGraph } from '@rattlebell/resolver/search';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { formatPackageDisplayName, formatPackageDisplayNames, listPackageNames } from '@rattlebell/contract/names';
import { listCountingCombinations } from '@rattlebell/contract/package-document';
import { findContradictedCombinations } from '@rattlebell/resolver/search';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type {
  AcceptanceRefusal,
  CombinationRefusal,
  RefusedVersion,
  UnavailableVersionRefusal,
  VersionRefusalNotAccepted,
} from './version-refusals.ts';

import {
  findAcceptanceRefusal,
  findListedVersion,
  findUnavailableVersionRefusal,
  findWaivingList,
  formatRefusedVersion,
  getHelpingList,
  isCombinationRefusal,
  isVersionWaived,
} from './version-refusals.ts';

export type AnsweredLockedVersion = LockedRegistryVersion & {
  document: BellResult<PackageDocument>;
};

// A locked package whose document did not load, so neither its yank nor its platform state is known.
export type UncheckedPackage = {
  name: PackageName;
  error: BellError;
};

// What the registry says of a locked version for one compiler, whatever a root waives.
type JudgedLockedVersion = {
  name: PackageName;
  version: Version;
  // null for a version the document of its package does not list, which has no state to judge.
  listed: PackageVersion | null;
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
  state: VersionCheckJudgment['state'];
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

export type DeprecatedVersion = {
  name: PackageName;
  version: Version;
  deprecation: VersionDeprecation;
};

export type LockedVersionReport = {
  yanked: YankedVersion[];
  deprecated: DeprecatedVersion[];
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
  version: PackageVersion;
  lockedGraph: VersionGraph;
  compiler: CompilerIdentity | null;
}): AcceptanceRefusal | MissingCombination | null =>
{
  const acceptanceRefusal = findAcceptanceRefusal(params.version, params.compiler);

  if (acceptanceRefusal !== null)
  {
    return acceptanceRefusal;
  }

  const combinations = listCountingCombinations(params.version, params.compiler);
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
  compiler: CompilerIdentity | null;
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

    const listed = findListedVersion(locked.document.value, locked.version);

    versions.judged.push({
      name: locked.name,
      version: locked.version,
      listed: listed,
      unavailableRefusal: findUnavailableVersionRefusal(listed),
      graphRefusal: listed === null ? null : findLockedGraphRefusal({
        name: locked.name,
        version: listed,
        lockedGraph: lockedGraph,
        compiler: params.compiler,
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

// Every locked version the platform rule holds back for the compiler, whatever a root waives, and every one the registry
// no longer offers, proved or not, since no install takes it anew.
export const listUnprovedLockedVersions = (params: {
  locked: AnsweredLockedVersion[];
  compiler: CompilerIdentity;
}): UnprovedLockedVersions =>
{
  const versions = judgeLockedVersions(params);

  return { unproved: listUnproved(versions.judged), unchecked: versions.unchecked };
};

// The unproved versions no entry of the root lifts. A version its document does not list has no state to judge, so an
// entry of either kind lets it pass.
const listBindingRefusals = (params: {
  root: ManifestDependencyLists;
  compiler: CompilerIdentity | null;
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
      locked.listed === null
      || isVersionWaived({
        root: params.root,
        compiler: params.compiler,
        name: locked.name,
        version: locked.listed,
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

// A package whose document did not load is left out, since nothing says whether its version is deprecated.
export const listDeprecatedVersions = (locked: AnsweredLockedVersion[]): DeprecatedVersion[] =>
{
  return locked.flatMap((answered): DeprecatedVersion[] =>
  {
    const listed = answered.document.success ? findListedVersion(answered.document.value, answered.version) : null;
    const deprecation = listed?.deprecation ?? null;

    return deprecation === null
      ? []
      : [{ name: answered.name, version: answered.version, deprecation: deprecation }];
  });
};

// For a name the root does not waive, the first document that did not load fails the report before any refused version.
export const buildLockedVersionReport = (params: {
  locked: AnsweredLockedVersion[];
  // The root manifest, whose entries alone waive the platform rule.
  root: ManifestDependencyLists;
  // The one the lockfile holds, whose answer counts first; null for a project without a pin.
  compiler: CompilerIdentity | null;
}): BellResult<LockedVersionReport> =>
{
  const versions = judgeLockedVersions({ locked: params.locked, compiler: params.compiler });
  const unanswered = versions.unchecked.find((unchecked) => findWaivingList(params.root, unchecked.name) === null);

  if (unanswered !== undefined)
  {
    return { success: false, error: unanswered.error };
  }

  const refused = listBindingRefusals({ root: params.root, compiler: params.compiler, judged: versions.judged });

  if (refused.length > 0)
  {
    return { success: false, error: buildUnacceptedLockError(refused) };
  }

  const report: LockedVersionReport = {
    yanked: [],
    deprecated: listDeprecatedVersions(params.locked),
    unchecked: versions.unchecked,
    unsafe: [],
  };

  for (const locked of versions.judged)
  {
    if (locked.listed === null)
    {
      continue;
    }

    if (locked.listed.yank !== null)
    {
      report.yanked.push({ name: locked.name, version: locked.version, yank: locked.listed.yank });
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
