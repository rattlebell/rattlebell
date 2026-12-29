import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ManifestDependencyLists, ProjectManifest, WaivingListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type {
  PackageDocument,
  PackageVersion,
  VersionAdvisory,
  VersionCheckJudgment,
  VersionDeprecation,
  YankedVersion,
} from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';
import type { MissingCombination, VersionGraph } from '@rattlebell/resolver/search';
import type {
  AcceptanceRefusal,
  CombinationRefusal,
  RefusedVersion,
  ReleaseAgeWait,
  UnavailableVersionRefusal,
  VersionRefusalNotAccepted,
} from '@rattlebell/resolver/version-refusals';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import {
  findOwnEntry,
  formatPackageDisplayName,
  formatPackageDisplayNames,
  listPackageEntries,
  listPackageNames,
} from '@rattlebell/contract/names';
import { findPublishedDeprecation, listCountingCombinations } from '@rattlebell/contract/package-document';
import { isVersionSatisfying } from '@rattlebell/contract/versions';
import { findContradictedCombinations } from '@rattlebell/resolver/search';
import {
  buildCandidateContext,
  findAcceptanceRefusal,
  findCombinedVersionRefusal,
  findListedVersion,
  findUnavailableVersionRefusal,
  findWaivingList,
  formatRefusedVersion,
  getHelpingList,
  isCombinationRefusal,
  isVersionWaived,
} from '@rattlebell/resolver/version-refusals';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';

import { formatAddCommand, formatAdvisoryFixCommand, formatUpdateCommand } from '../lib/dependency-lists.ts';
import { collectNamesAbove } from '../lib/locked-packages.ts';
import { listTakingCommands } from './release-age-exclusion.ts';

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
  document: PackageDocument;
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

// A locked version beside one advisory that reaches it.
export type AffectedVersion = {
  name: PackageName;
  version: Version;
  advisory: VersionAdvisory;
};

export type AdvisoryReport = {
  // One entry per advisory, in the order of the lockfile, then of the document.
  affected: AffectedVersion[];
  // The packages whose document says nothing of advisories, so one that reaches them would not show.
  unserved: PackageName[];
  // The command that moves the affected packages, null where there are none.
  fixCommand: string | null;
};

export type LockedVersionReport = {
  yanks: {
    yanked: YankedVersion[];
    unchecked: UncheckedPackage[];
  };
  deprecated: DeprecatedVersion[];
  advisories: AdvisoryReport;
  platform: {
    // The entries of every waiving list; the field keeps its name, because scripts read it from the --json result.
    unsafe: WaivedLockedVersion[];
  };
};

type LockedVersionFactYanked = YankedVersion & {
  kind: 'yanked';
};

type LockedVersionFactUnavailable = UnavailableVersionRefusal & {
  name: PackageName;
  version: Version;
};

type LockedVersionFactNotAccepted = RefusedVersion<AcceptanceRefusal | MissingCombination> & {
  kind: 'not-accepted';
  name: PackageName;
};

type LockedVersionFactWaived = WaivedLockedVersion & {
  kind: 'waived';
};

// When the version that fixes an advisory installs, and how to take it before.
export type FixedReleaseAge = {
  wait: ReleaseAgeWait;
  // Empty for a package the project does not list itself, which no bell add takes.
  takingCommands: string[];
};

type LockedVersionFactAdvisory = AffectedVersion & {
  kind: 'advisory';
  // null unless the minimum release age alone holds the fixed version back.
  fixedReleaseAge: FixedReleaseAge | null;
};

type LockedVersionFact =
  | LockedVersionFactAdvisory
  | LockedVersionFactYanked
  | LockedVersionFactUnavailable
  | LockedVersionFactNotAccepted
  | LockedVersionFactWaived;

// One fact about one locked version, so a version that is yanked and waived gives two.
export type LockedVersionFinding = LockedVersionFact & {
  // In the order to run them.
  fixCommands: string[];
};

export type LockedVersionFindings = {
  findings: LockedVersionFinding[];
  unchecked: UncheckedPackage[];
};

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
      document: locked.document.value,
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

const listYankedVersions = (judged: JudgedLockedVersion[]): YankedVersion[] =>
{
  return judged.flatMap(({ name, version, listed }): YankedVersion[] =>
  {
    return listed === null || listed.yank === null ? [] : [{ name: name, version: version, yank: listed.yank }];
  });
};

// null for a name in no waiving list, for a version its document does not list, which has no state to waive, and for a
// version held back that its entry does not lift.
const findWaivedLockedVersion = (params: {
  root: ManifestDependencyLists;
  compiler: CompilerIdentity | null;
  judged: JudgedLockedVersion;
}): WaivedLockedVersion | null =>
{
  // The refusal of the graph alone, since an unpublished version keeps its checks and still has a platform state.
  const { name, version, listed, graphRefusal } = params.judged;
  const waivingList = findWaivingList(params.root, name);

  if (listed === null || waivingList === null)
  {
    return null;
  }

  if (
    graphRefusal !== null
    && !isVersionWaived({ root: params.root, compiler: params.compiler, name: name, version: listed })
  )
  {
    return null;
  }

  const platformRefusal = getStateRefusal(params.judged);

  return {
    name: name,
    version: version,
    list: waivingList,
    state: platformRefusal?.state ?? 'accepted',
    platformRefusal: platformRefusal,
    combinationRefusal: graphRefusal !== null && isCombinationRefusal(graphRefusal) ? graphRefusal : null,
  };
};

// null for a package whose document did not load, or does not list the version: nothing says then what holds for it.
const findAnsweredVersion = (locked: AnsweredLockedVersion): PackageVersion | null =>
{
  return locked.document.success ? findListedVersion(locked.document.value, locked.version) : null;
};

export const listDeprecatedVersions = (locked: AnsweredLockedVersion[]): DeprecatedVersion[] =>
{
  return locked.flatMap((answered): DeprecatedVersion[] =>
  {
    const listed = findAnsweredVersion(answered);
    const deprecation = listed === null ? null : findPublishedDeprecation(listed);

    return deprecation === null
      ? []
      : [{ name: answered.name, version: answered.version, deprecation: deprecation }];
  });
};

// An unpublished version counts, since the project still builds with it.
const listReachingAdvisories = (
  locked: Pick<JudgedLockedVersion, 'name' | 'version' | 'listed'>,
): AffectedVersion[] =>
{
  return (locked.listed?.advisories ?? []).map((advisory): AffectedVersion =>
  {
    return { name: locked.name, version: locked.version, advisory: advisory };
  });
};

// The registry is the value of --registry the command of the fix needs, null for none.
export const buildAdvisoryReport = (locked: AnsweredLockedVersion[], registry: string | null): AdvisoryReport =>
{
  const versions = locked.map((answered) =>
  {
    return { name: answered.name, version: answered.version, listed: findAnsweredVersion(answered) };
  });

  const affected = versions.flatMap(listReachingAdvisories);

  return {
    affected: affected,
    unserved: versions.filter(({ listed }) => listed !== null && listed.advisories === undefined)
      .map(({ name }) => name),
    fixCommand: affected.length === 0 ? null : formatAdvisoryFixCommand(registry),
  };
};

// The packages whose missing document ends an install: the root waives the platform rule for none of them.
export const listUnansweredPackages = (params: {
  // The root manifest, whose entries alone waive the platform rule.
  root: ManifestDependencyLists;
  locked: AnsweredLockedVersion[];
}): UncheckedPackage[] =>
{
  return params.locked.flatMap((locked): UncheckedPackage[] =>
  {
    return locked.document.success || findWaivingList(params.root, locked.name) !== null
      ? []
      : [{ name: locked.name, error: locked.document.error }];
  });
};

// The first unanswered package fails the report before any refused version.
export const buildLockedVersionReport = (params: {
  locked: AnsweredLockedVersion[];
  // The root manifest, whose entries alone waive the platform rule.
  root: ManifestDependencyLists;
  // The one the lockfile holds, whose answer counts first; null for a project without a pin.
  compiler: CompilerIdentity | null;
  // The value of --registry a fix command needs, null for none.
  registry: string | null;
}): BellResult<LockedVersionReport> =>
{
  const [unanswered] = listUnansweredPackages({ root: params.root, locked: params.locked });

  if (unanswered !== undefined)
  {
    return { success: false, error: unanswered.error };
  }

  const versions = judgeLockedVersions({ locked: params.locked, compiler: params.compiler });
  const refused = listBindingRefusals({ root: params.root, compiler: params.compiler, judged: versions.judged });

  if (refused.length > 0)
  {
    return { success: false, error: buildUnacceptedLockError(refused) };
  }

  const unsafe = versions.judged.flatMap((locked): WaivedLockedVersion[] =>
  {
    const waived = findWaivedLockedVersion({ root: params.root, compiler: params.compiler, judged: locked });

    return waived === null ? [] : [waived];
  });

  return {
    success: true,
    value: {
      yanks: { yanked: listYankedVersions(versions.judged), unchecked: versions.unchecked },
      deprecated: listDeprecatedVersions(params.locked),
      advisories: buildAdvisoryReport(params.locked, params.registry),
      platform: { unsafe: unsafe },
    },
  };
};

const buildFixCommands = (params: {
  root: ManifestDependencyLists;
  fact: LockedVersionFact;
  registry: string | null;
}): string[] =>
{
  if (params.fact.kind === 'advisory')
  {
    return [formatAdvisoryFixCommand(params.registry)];
  }

  const updateCommand = formatUpdateCommand([params.fact.name], params.registry);

  // An entry of failedProofDependencies holds one exact version, which no update moves, so the add first takes the
  // package to dependencies, under a range.
  if (findWaivingList(params.root, params.fact.name) === 'failedProofDependencies')
  {
    const addCommand = formatAddCommand({
      options: {},
      registry: params.registry,
      packages: [{ name: params.fact.name, range: null }],
      list: 'dependencies',
    });

    // The add resolves with the locked version in place. It takes another one for a version that is refused, unpublished,
    // or not listed, but keeps a yanked one, which stays allowed while it is locked. Only an update moves off that.
    return params.fact.kind === 'yanked' ? [addCommand, updateCommand] : [addCommand];
  }

  if (params.fact.kind === 'waived')
  {
    // With the range of the entry, so the package takes no new major version on its way to dependencies.
    return [
      formatAddCommand({
        options: {},
        registry: params.registry,
        packages: [{
          name: params.fact.name,
          range: findOwnEntry(params.root.unsafeDependencies, params.fact.name),
        }],
        list: 'dependencies',
      }),
    ];
  }

  return [updateCommand];
};

// null also for a name no answer stands for, such as that of a path dependency.
const findAnsweredVersionByName = (locked: AnsweredLockedVersion[], name: PackageName): PackageVersion | null =>
{
  const answered = locked.find((candidate) => candidate.name === name);

  return answered === undefined ? null : findAnsweredVersion(answered);
};

// Whether the ranges on the package are known to admit the version. false also where a locked package depends on it and
// nobody read its range: that of a path dependency, or of a package whose document did not load.
const isVersionInKnownRanges = (params: {
  root: ProjectManifest;
  packages: LockfileFormat2['packages'];
  locked: AnsweredLockedVersion[];
  name: PackageName;
  version: Version;
}): boolean =>
{
  const override = findOwnEntry(params.root.overrides, params.name);

  if (override !== null)
  {
    return isVersionSatisfying(params.version, override);
  }

  const declared = findOwnEntry(getDirectDependencies(params.root), params.name);

  if (declared !== null && (typeof declared !== 'string' || !isVersionSatisfying(params.version, declared)))
  {
    return false;
  }

  return listPackageEntries(params.packages).every(([dependentName, entry]) =>
  {
    if (!entry.dependencies.includes(params.name))
    {
      return true;
    }

    const listed = findAnsweredVersionByName(params.locked, dependentName);
    const range = listed === null ? null : findOwnEntry(listed.dependencies, params.name);

    return range !== null && isVersionSatisfying(params.version, range);
  });
};

// Whether the platform is known to accept every package above with the version in place of the locked one, or the root
// waives that. The version itself does not count, since what stands below it can still move.
const isVersionInKnownCombinations = (params: {
  root: ProjectManifest;
  packages: LockfileFormat2['packages'];
  locked: AnsweredLockedVersion[];
  compiler: CompilerIdentity | null;
  name: PackageName;
  version: Version;
}): boolean =>
{
  const graph = buildLockedGraph(params.locked);
  const namesAbove = [...collectNamesAbove(params.packages, params.name)].filter((name) => name !== params.name);

  graph.set(params.name, { version: { version: params.version } });

  return namesAbove.every((name) =>
  {
    const listed = findAnsweredVersionByName(params.locked, name);

    if (listed === null)
    {
      return false;
    }

    const refusal = findLockedGraphRefusal({
      name: name,
      version: listed,
      lockedGraph: graph,
      compiler: params.compiler,
    });

    return refusal === null
      || isVersionWaived({ root: params.root, compiler: params.compiler, name: name, version: listed });
  });
};

// null also for a fixed version something else holds back or keeps out, since the end of the wait would not let it in,
// and for one another advisory reaches, which no command here may recommend.
const findFixedReleaseAge = (params: {
  root: ProjectManifest;
  packages: LockfileFormat2['packages'];
  locked: AnsweredLockedVersion[];
  compiler: CompilerIdentity | null;
  now: Date;
  registry: string | null;
  document: PackageDocument;
  affected: AffectedVersion;
}): FixedReleaseAge | null =>
{
  if (params.affected.advisory.fixed === null)
  {
    return null;
  }

  const refusal = findCombinedVersionRefusal({
    context: buildCandidateContext({ root: params.root, compiler: params.compiler, now: params.now }),
    name: params.affected.name,
    document: params.document,
    version: params.affected.advisory.fixed,
  });

  if (refusal?.kind !== 'too-young' || refusal.acceptanceRefusal !== null)
  {
    return null;
  }

  const furtherAdvisories = findListedVersion(params.document, params.affected.advisory.fixed)?.advisories ?? [];
  const fixedInGraph = {
    root: params.root,
    packages: params.packages,
    locked: params.locked,
    compiler: params.compiler,
    name: params.affected.name,
    version: params.affected.advisory.fixed,
  };

  if (
    furtherAdvisories.length > 0
    || !isVersionInKnownRanges(fixedInGraph)
    || !isVersionInKnownCombinations(fixedInGraph)
  )
  {
    return null;
  }

  const takingCommands = listTakingCommands({
    manifest: params.root,
    versions: [{ name: params.affected.name, version: params.affected.advisory.fixed }],
    options: { 'allow-young': true },
    registry: params.registry,
  });

  return {
    wait: { comesOfAgeAt: refusal.comesOfAgeAt, remainingMs: refusal.remainingMs },
    takingCommands: takingCommands ?? [],
  };
};

const listLockedVersionFacts = (params: {
  root: ProjectManifest;
  packages: LockfileFormat2['packages'];
  locked: AnsweredLockedVersion[];
  compiler: CompilerIdentity | null;
  now: Date;
  registry: string | null;
  judged: JudgedLockedVersion;
}): LockedVersionFact[] =>
{
  const { name, version, unavailableRefusal, graphRefusal } = params.judged;
  const advisoryFacts = listReachingAdvisories(params.judged).map((affected): LockedVersionFactAdvisory =>
  {
    return {
      kind: 'advisory',
      ...affected,
      fixedReleaseAge: findFixedReleaseAge({
        root: params.root,
        packages: params.packages,
        locked: params.locked,
        compiler: params.compiler,
        now: params.now,
        registry: params.registry,
        document: params.judged.document,
        affected: affected,
      }),
    };
  });
  const yankedFacts = listYankedVersions([params.judged]).map((yanked): LockedVersionFactYanked =>
  {
    return { kind: 'yanked', ...yanked };
  });
  const facts: LockedVersionFact[] = [...advisoryFacts, ...yankedFacts];

  if (unavailableRefusal !== null)
  {
    facts.push({ ...unavailableRefusal, name: name, version: version });
  }

  const waived = findWaivedLockedVersion(params);

  if (waived !== null)
  {
    facts.push({ kind: 'waived', ...waived });
  }
  else if (graphRefusal !== null)
  {
    facts.push({ kind: 'not-accepted', name: name, version: version, reason: graphRefusal });
  }

  return facts;
};

// Everything known to be bad of the locked versions, in the order of the lockfile. Unlike the report of an install, it
// stops at nothing, so it also answers for a lockfile an install refuses.
export const listLockedVersionFindings = (params: {
  // Of the lockfile, those from a path among them.
  packages: LockfileFormat2['packages'];
  // Each of them from the registry, with its document.
  locked: AnsweredLockedVersion[];
  root: ProjectManifest;
  // The one the lockfile holds, whose answer counts first; null for a project without a pin.
  compiler: CompilerIdentity | null;
  now: Date;
  // The value of --registry a fix command needs, null for none.
  registry: string | null;
}): LockedVersionFindings =>
{
  const versions = judgeLockedVersions({ locked: params.locked, compiler: params.compiler });
  const facts = versions.judged.flatMap((judged) =>
  {
    return listLockedVersionFacts({
      root: params.root,
      packages: params.packages,
      locked: params.locked,
      compiler: params.compiler,
      now: params.now,
      registry: params.registry,
      judged: judged,
    });
  });

  return {
    findings: facts.map((fact): LockedVersionFinding =>
    {
      return {
        ...fact,
        fixCommands: buildFixCommands({ root: params.root, fact: fact, registry: params.registry }),
      };
    }),
    unchecked: versions.unchecked,
  };
};
