import type { DependencyCombination } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ManifestDependencyLists, WaivingListName } from '@rattlebell/contract/manifest';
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
  SearchRoot,
  UnavailableVersionRefusal,
  VersionRefusalNotAccepted,
  YoungFix,
} from '@rattlebell/resolver/version-refusals';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import {
  findOwnEntry,
  formatPackageDisplayName,
  formatPackageDisplayNames,
  listPackageNames,
} from '@rattlebell/contract/names';
import { findPublishedDeprecation, listCountingCombinations } from '@rattlebell/contract/package-document';
import { findContradictedCombinations, listAgreeingCombinations } from '@rattlebell/resolver/search';
import {
  buildCandidateContext,
  findAcceptanceRefusal,
  findListedVersion,
  findUnavailableVersionRefusal,
  findWaivingList,
  findYoungFix,
  formatRefusedVersion,
  getHelpingList,
  isCombinationRefusal,
  isVersionWaived,
} from '@rattlebell/resolver/version-refusals';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';

import { formatAddCommand, formatAdvisoryFixCommand, formatUpdateCommand } from '../lib/dependency-lists.ts';

export type AnsweredLockedVersion = LockedRegistryVersion & {
  document: BellResult<PackageDocument>;
};

// A package a command has no answer for, and why, such as one whose document did not load, so neither its yank nor its
// platform state is known, or one the compiler did not read.
export type UnansweredPackage = {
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
  // The combination the locked graph agrees with, which names every package below the version; null when none does.
  acceptedCombination: DependencyCombination | null;
};

type JudgedLockedVersions = {
  judged: JudgedLockedVersion[];
  unchecked: UnansweredPackage[];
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
  unchecked: UnansweredPackage[];
};

export type ProvedLockedVersions = {
  proved: PackageName[];
  unchecked: UnansweredPackage[];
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
    unchecked: UnansweredPackage[];
  };
  deprecated: DeprecatedVersion[];
  advisories: AdvisoryReport;
  // In the order of the lockfile.
  youngFixes: YoungFix[];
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

type LockedVersionFactAdvisory = AffectedVersion & {
  kind: 'advisory';
};

type LockedVersionFactBesideAdvisory =
  | LockedVersionFactYanked
  | LockedVersionFactUnavailable
  | LockedVersionFactNotAccepted
  | LockedVersionFactWaived;

type LockedVersionFact = LockedVersionFactAdvisory | LockedVersionFactBesideAdvisory;

type FindingFix = {
  // In the order to run them.
  fixCommands: string[];
};

export type LockedVersionFindingAdvisory = LockedVersionFactAdvisory & FindingFix;

// Of every other kind.
export type LockedVersionFindingBesideAdvisory = LockedVersionFactBesideAdvisory & FindingFix;

// One fact about one locked version, so a version that is yanked and waived gives two.
export type LockedVersionFinding = LockedVersionFindingAdvisory | LockedVersionFindingBesideAdvisory;

export type LockedVersionFindings = {
  findings: LockedVersionFinding[];
  unchecked: UnansweredPackage[];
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

export const buildLockedGraph = (locked: LockedRegistryVersion[]): VersionGraph =>
{
  return new Map(locked.map(({ name, version }) => [name, { version: { version: version } }]));
};

const judgeLockedGraph = (params: {
  name: PackageName;
  version: PackageVersion;
  lockedGraph: VersionGraph;
  compiler: CompilerIdentity | null;
}): Pick<JudgedLockedVersion, 'acceptedCombination' | 'graphRefusal'> =>
{
  const acceptanceRefusal = findAcceptanceRefusal(params.version, params.compiler);

  if (acceptanceRefusal !== null)
  {
    return { graphRefusal: acceptanceRefusal, acceptedCombination: null };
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

  if (acceptedWith !== null)
  {
    return {
      graphRefusal: {
        kind: 'combination-missing',
        holder: { name: params.name, version: params.version.version },
        acceptedWith: acceptedWith,
      },
      acceptedCombination: null,
    };
  }

  return { graphRefusal: null, acceptedCombination: listAgreeingCombinations(combinations, graph)[0] ?? null };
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
    const graphJudgment = listed === null
      ? { graphRefusal: null, acceptedCombination: null }
      : judgeLockedGraph({
        name: locked.name,
        version: listed,
        lockedGraph: lockedGraph,
        compiler: params.compiler,
      });

    versions.judged.push({
      name: locked.name,
      version: locked.version,
      listed: listed,
      unavailableRefusal: findUnavailableVersionRefusal(listed),
      graphRefusal: graphJudgment.graphRefusal,
      acceptedCombination: graphJudgment.acceptedCombination,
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

// Every locked version the platform accepted for the compiler in this locked graph, whatever a root waives. An
// unpublished one keeps its checks. Without a compiler none counts, since a check speaks for one compiler alone.
export const listProvedLockedVersions = (params: {
  locked: AnsweredLockedVersion[];
  compiler: CompilerIdentity | null;
}): ProvedLockedVersions =>
{
  const versions = judgeLockedVersions(params);
  const lockedIntegrities = new Map(params.locked.map((locked) => [locked.name, locked.integrity]));
  const judgedByName = new Map(versions.judged.map((judged) => [judged.name, judged]));
  // The lock can pin the archive of another registry, which this one never checked. A version counts only where each
  // package it holds is locked with the archive its own document lists, so a package whose document did not load fails.
  const isArchiveChecked = (name: PackageName): boolean =>
  {
    const judged = judgedByName.get(name);

    return judged !== undefined
      && judged.listed !== null
      && judged.listed.integrity === lockedIntegrities.get(name);
  };
  const accepted = versions.judged.filter((judged) =>
  {
    return params.compiler !== null
      && judged.acceptedCombination !== null
      && isArchiveChecked(judged.name)
      && listPackageNames(judged.acceptedCombination).every(isArchiveChecked);
  });

  return { proved: accepted.map((judged) => judged.name), unchecked: versions.unchecked };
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

// The locked versions that skip the minimum release age, judged as the lockfile holds them, so an install from it names
// the same ones as the install that wrote it.
export const listLockedYoungFixes = (params: {
  // Those of the lockfile.
  locked: AnsweredLockedVersion[];
  root: SearchRoot;
  lockfile: LockfileFormat2;
  now: Date;
}): YoungFix[] =>
{
  const context = buildCandidateContext({
    root: params.root,
    compiler: params.lockfile.toolchain?.compiler ?? null,
    now: params.now,
    locked: params.lockfile,
  });

  return params.locked.flatMap(({ document, version }) =>
  {
    const listed = document.success ? findListedVersion(document.value, version) : null;

    return document.success && listed !== null
      ? findYoungFix({ context: context, document: document.value, version: listed }) ?? []
      : [];
  });
};

// The packages whose missing document ends an install: the root waives the platform rule for none of them.
export const listUnansweredPackages = (params: {
  // The root manifest, whose entries alone waive the platform rule.
  root: ManifestDependencyLists;
  locked: AnsweredLockedVersion[];
}): UnansweredPackage[] =>
{
  return params.locked.flatMap((locked): UnansweredPackage[] =>
  {
    return locked.document.success || findWaivingList(params.root, locked.name) !== null
      ? []
      : [{ name: locked.name, error: locked.document.error }];
  });
};

// The first unanswered package fails the report before any refused version.
export const buildLockedVersionReport = (params: {
  // Those of the lockfile.
  locked: AnsweredLockedVersion[];
  // The root manifest, whose entries alone waive the platform rule.
  root: SearchRoot;
  lockfile: LockfileFormat2;
  now: Date;
  // The value of --registry a fix command needs, null for none.
  registry: string | null;
}): BellResult<LockedVersionReport> =>
{
  const [unanswered] = listUnansweredPackages({ root: params.root, locked: params.locked });

  if (unanswered !== undefined)
  {
    return { success: false, error: unanswered.error };
  }

  // Its answer counts first; null for a project without a pin.
  const compiler = params.lockfile.toolchain?.compiler ?? null;
  const versions = judgeLockedVersions({ locked: params.locked, compiler: compiler });
  const refused = listBindingRefusals({ root: params.root, compiler: compiler, judged: versions.judged });

  if (refused.length > 0)
  {
    return { success: false, error: buildUnacceptedLockError(refused) };
  }

  const unsafe = versions.judged.flatMap((locked): WaivedLockedVersion[] =>
  {
    const waived = findWaivedLockedVersion({ root: params.root, compiler: compiler, judged: locked });

    return waived === null ? [] : [waived];
  });

  return {
    success: true,
    value: {
      yanks: { yanked: listYankedVersions(versions.judged), unchecked: versions.unchecked },
      deprecated: listDeprecatedVersions(params.locked),
      advisories: buildAdvisoryReport(params.locked, params.registry),
      youngFixes: listLockedYoungFixes(params),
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

  const updateCommand = formatUpdateCommand({ options: {}, registry: params.registry, names: [params.fact.name] });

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

const listLockedVersionFacts = (params: {
  root: ManifestDependencyLists;
  compiler: CompilerIdentity | null;
  judged: JudgedLockedVersion;
}): LockedVersionFact[] =>
{
  const { name, version, unavailableRefusal, graphRefusal } = params.judged;
  const advisoryFacts = listReachingAdvisories(params.judged).map((affected): LockedVersionFactAdvisory =>
  {
    return { kind: 'advisory', ...affected };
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
  locked: AnsweredLockedVersion[];
  root: ManifestDependencyLists;
  // The one the lockfile holds, whose answer counts first; null for a project without a pin.
  compiler: CompilerIdentity | null;
  // The value of --registry a fix command needs, null for none.
  registry: string | null;
}): LockedVersionFindings =>
{
  const versions = judgeLockedVersions({ locked: params.locked, compiler: params.compiler });
  const facts = versions.judged.flatMap((judged) =>
  {
    return listLockedVersionFacts({ root: params.root, compiler: params.compiler, judged: judged });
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
