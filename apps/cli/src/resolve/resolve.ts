import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type {
  IndexDocument,
  IndexVersion,
  UnacceptedVersionPlatformState,
  VersionPlatformState,
} from '@rattlebell/contract/index-document';
import type { LockedPackage, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { DependencyCombination } from '@rattlebell/contract/platform-checks';
import type { Range, Version } from '@rattlebell/contract/versions';
import type {
  DeclaredRequirement,
  MissingCombination,
  RangeRequirement,
  Requester,
  SearchCandidate,
  SearchConflictCause,
  SearchConflictCauseCombinationMissing,
  SearchConflictCauses,
  SearchOutcome,
  SearchRangeConflictCause,
  SearchRejection,
  VersionGraph,
} from '@rattlebell/resolver/search';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import {
  getVersionPlatformState,
  isVersionResolvable,
  listAcceptedCombinations,
} from '@rattlebell/contract/index-document';
import { getDirectDependencies, isUnsafeDependency } from '@rattlebell/contract/manifest';
import {
  findPackageEntry,
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  getPackageScope,
  listPackageEntries,
  listSortedPackageEntries,
  listSortedPackageNames,
} from '@rattlebell/contract/names';
import {
  compareVersions,
  findNewestSatisfyingVersion,
  findNewestVersion,
  isVersionSatisfying,
  sortVersionsNewestFirst,
} from '@rattlebell/contract/versions';
import {
  buildUnresolvableReason,
  listContradictedVersions,
  listVersionsSatisfyingAll,
  searchDependencies,
} from '@rattlebell/resolver/search';

import { quoteShellArgument } from '../lib/shell-arguments.ts';

export type LoadDocument = (name: PackageName) => Promise<BellResult<IndexDocument>>;

type VersionRefusalYanked = {
  kind: 'yanked';
};

type VersionRefusalTooYoung = {
  kind: 'too-young';
  // An ISO time.
  comesOfAgeAt: string;
};

type VersionRefusalNotAccepted = {
  kind: 'not-accepted';
  state: UnacceptedVersionPlatformState;
};

// The index document of the package holds no entry for the version.
export type VersionRefusalNotListed = {
  kind: 'not-listed';
};

export type VersionRefusalUnpublished = {
  kind: 'unpublished';
};

// The platform accepted the version, which declares dependencies, and no accepted check lists with which ones.
type VersionRefusalCombinationsUnlisted = {
  kind: 'combinations-unlisted';
};

// Why the platform lets a version into no graph.
export type AcceptanceRefusal = VersionRefusalNotAccepted | VersionRefusalCombinationsUnlisted;

// Why a published version that satisfies the ranges is no candidate.
export type CandidateRefusal = AcceptanceRefusal | VersionRefusalYanked | VersionRefusalTooYoung;

// What holds back a version whose platform state is accepted. The holder of a missing combination can be the version
// itself or another package of the graph.
export type CombinationRefusal = VersionRefusalCombinationsUnlisted | MissingCombination;

// Every reason that holds a version back, of a resolution or of a lockfile.
export type VersionRefusal =
  | CandidateRefusal
  | MissingCombination
  | VersionRefusalNotListed
  | VersionRefusalUnpublished;

export type RefusedVersion<TRefusal extends VersionRefusal> = {
  version: Version;
  reason: TRefusal;
};

type PassedOverVersion = RefusedVersion<CandidateRefusal | MissingCombination>;

// A decided name with the versions of its final ranges that a refusal kept from the version it took: the newer ones,
// and the locked one it moved off.
export type PassedOverPackage = {
  name: PackageName;
  version: Version;
  // Newest first.
  passedOver: PassedOverVersion[];
};

export type Resolution = {
  lockfile: Lockfile;
  // By name; a name that passed over no version stands not in it.
  passedOver: PassedOverPackage[];
};

// A path dependency of the root, or of another path dependency.
export type LocalPackage = {
  manifest: Manifest;
  // Its folder relative to the folder of the project, as the lockfile holds it.
  path: string;
};

const MILLISECONDS_PER_HOUR = 3_600_000;

// How much of a conflict of combinations a text names, so it stays readable whatever the registry lists.
const BLOCKED_PACKAGE_MAX_COUNT = 3;
const COMBINATION_MAX_COUNT = 5;
const COMBINED_DEPENDENCY_MAX_COUNT = 3;
const LISTED_VERSION_MAX_COUNT = 5;

type FixedPathPackage = {
  local: LocalPackage;
  // The first package of the walk that depends on it by path.
  requester: Requester;
};

// The root and the path dependencies it reaches: the packages that hold no choice of version.
type FixedGraph = {
  paths: Map<PackageName, FixedPathPackage>;
  requirements: DeclaredRequirement[];
};

// A candidate of the search, and once it is decided the version of its name.
type Decision = {
  document: IndexDocument;
  version: IndexVersion;
  // null for a name the root waives, which its ranges alone bind.
  loadCombinations: SearchCandidate['loadCombinations'];
};

// Why a version the platform accepted a package with stands in no new graph.
type DisputedVersionRefusal = CandidateRefusal | VersionRefusalNotListed | VersionRefusalUnpublished;

type DisputedVersion = {
  version: Version;
  // null when it is a candidate, or when the search never read the document of its package.
  refusal: DisputedVersionRefusal | null;
  excludingRequirements: RangeRequirement[];
};

// One version of an accepted combination.
type CombinedVersion = DisputedVersion & {
  name: PackageName;
};

// An accepted combination cut to the versions something keeps out. When nothing keeps one out by itself, the
// combination is not explained, and the cut holds the versions another package in the way disputes, else those the
// search contradicted.
type CombinationCut = {
  versions: CombinedVersion[];
  isExplained: boolean;
};

// A dependency with the versions of it in the cuts.
type DisputedDependency = {
  name: PackageName;
  versions: DisputedVersion[];
};

// A version no accepted graph took in, with its accepted combinations in full, not as the cuts of the search.
type BlockedHolder = {
  cause: SearchConflictCauseCombinationMissing;
  acceptedCombinations: DependencyCombination[];
};

type BlockedPackage = {
  // Its combinations as the cuts, each cut once.
  missing: MissingCombination;
  disputed: DisputedDependency[];
  // Whether something keeps out a version of each of its combinations.
  isExplained: boolean;
};

type SearchContext = {
  root: Manifest;
  now: Date;
  locked: Lockfile | null;
  released: Set<PackageName>;
  fixed: FixedGraph;
  loadDocument: LoadDocument;
  // The documents the search read; an accepted combination can name a package it never got to.
  searchedDocuments: Map<PackageName, IndexDocument>;
};

type LockedRegistryPackage = Extract<LockedPackage, { source: 'registry'; }>;

// not-checked shares the rank of no answer: every version of one document has it or none does, so it never orders two
// versions of different states.
const platformTierRanks = {
  'pending': 1,
  'undecided': 1,
  'not-checked': 1,
  'refused': 2,
} as const satisfies Record<UnacceptedVersionPlatformState, number>;

const unacceptedPlatformStateTexts: Record<UnacceptedVersionPlatformState, string> = {
  'pending': 'pending at the platform',
  'refused': 'refused at the platform',
  'undecided': 'undecided at the platform',
  'not-checked': 'not checked by its registry',
};

const formatRequester = (requester: Requester): string =>
{
  switch (requester.kind)
  {
    case 'root':
      return `the project ${formatPackageDisplayName(requester.name)}`;
    case 'path':
      return `the path dependency ${formatPackageDisplayName(requester.name)}`;
    case 'registry':
      return `${formatPackageDisplayName(requester.name)} ${requester.version}`;
  }
};

const formatRequirements = (requirements: RangeRequirement[]): string =>
{
  return requirements
    .map((requirement) =>
    {
      const overridingText = requirement.overriddenRange === null
        ? ''
        : ` (overriding ${requirement.overriddenRange})`;

      return `${requirement.range}${overridingText} from ${formatRequester(requirement.requester)}`;
    })
    .join(', ');
};

const formatKeepingOut = (requirements: RangeRequirement[]): string =>
{
  return `${formatRequirements(requirements)} ${requirements.length === 1 ? 'keeps' : 'keep'} out`;
};

// Where the range of the requirement lives and what the user changes there; each error names the version the new range
// has to reach, such as "a published version", and where to list the versions.
const formatRangeFix = (params: {
  requirement: RangeRequirement;
  reachableVersion: string;
  versionListHint: string;
}): string =>
{
  const packageText = formatPackageDisplayName(params.requirement.name);

  if (params.requirement.overriddenRange !== null)
  {
    return `Change the override of ${packageText} in rattlebell.json to a range that ${params.reachableVersion} satisfies; ${params.versionListHint}.`;
  }

  switch (params.requirement.requester.kind)
  {
    case 'root':
      return `Change the range of ${packageText} in rattlebell.json to one that ${params.reachableVersion} satisfies; ${params.versionListHint}.`;
    case 'path':
      return `Change the range of ${packageText} in the rattlebell.json of the path dependency ${
        formatPackageDisplayName(params.requirement.requester.name)
      } to one that ${params.reachableVersion} satisfies; ${params.versionListHint}.`;
    case 'registry':
      return `Depend on another version of ${
        formatPackageDisplayName(params.requirement.requester.name)
      }, whose range on ${packageText} ${params.reachableVersion} satisfies, or ask its maintainers to publish one.`;
  }
};

const formatUnsatisfiedRequirement = (requirement: RangeRequirement): string =>
{
  if (requirement.overriddenRange === null)
  {
    return `${requirement.range}, which ${formatRequester(requirement.requester)} requires`;
  }

  return `${requirement.range}, the override of rattlebell.json in place of ${requirement.overriddenRange} from ${
    formatRequester(requirement.requester)
  }`;
};

// The ranges a version has to satisfy, as the object of "satisfies" in a sentence that goes on after it.
const formatRequirementsClause = (requirements: RangeRequirement[]): string =>
{
  const [onlyRequirement] = requirements;

  if (requirements.length === 1 && onlyRequirement !== undefined)
  {
    return `${formatUnsatisfiedRequirement(onlyRequirement)},`;
  }

  return `every range on it (${formatRequirements(requirements)})`;
};

// The declared range whose newest published version is the newest of all, so the entry resolves when its release age
// admits that version.
const buildOverrideEntryText = (params: {
  name: PackageName;
  published: IndexVersion[];
  requirements: RangeRequirement[];
}): string =>
{
  const versions = params.published.map((published) => published.version);
  const choices = params.requirements.flatMap((requirement) =>
  {
    const newest = findNewestSatisfyingVersion(versions, requirement.range);

    return newest === null ? [] : [{ range: requirement.range, version: newest }];
  });
  const chosen = findNewestVersion(choices);

  if (chosen === null)
  {
    throw new Error(`No range on ${params.name} in a range conflict has a published version.`);
  }

  return `"overrides": { "${params.name}": "${chosen.range}" }`;
};

const buildRootNameConflictError = (params: {
  name: PackageName;
  requester: Requester;
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);

  return {
    code: 'resolution-conflict',
    message: `${
      formatRequester(params.requester)
    } depends on ${packageText}, the name of this project, but one build holds each crate name once.`,
    fix: `Remove the dependency on ${packageText}, or rename the project in rattlebell.json.`,
  };
};

const buildSourceConflictError = (params: {
  name: PackageName;
  pathRequester: Requester;
  rangeRequirement: RangeRequirement;
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);
  const rangeText = params.rangeRequirement.overriddenRange === null
    ? params.rangeRequirement.range
    : `${params.rangeRequirement.overriddenRange}, which the override ${params.rangeRequirement.range} of rattlebell.json replaces`;

  return {
    code: 'resolution-conflict',
    message: `${packageText} is a path dependency of ${
      formatRequester(params.pathRequester)
    } and a registry dependency (${rangeText}) of ${
      formatRequester(params.rangeRequirement.requester)
    }, but one build holds each crate name once.`,
    fix:
      `Take ${packageText} from one source only: by path everywhere, or from the registry everywhere. When a package of the registry asks for it, rename the local package or drop the path dependency.`,
  };
};

const buildIntegrityMismatchError = (params: {
  name: PackageName;
  lockedPackage: LockedRegistryPackage;
  indexed: IndexVersion;
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);

  return {
    code: 'integrity-mismatch',
    message:
      `The registry names the integrity ${params.indexed.integrity} for ${packageText} ${params.lockedPackage.version}, but rattlebell.lock holds ${params.lockedPackage.integrity}. A published version never changes, so the registry or the lockfile was tampered with.`,
    fix:
      `Install nothing. Check the history of rattlebell.lock for an unreviewed change to ${packageText}; when the lockfile is unchanged, report the mismatch to the maintainers of rattlebell.`,
  };
};

const buildFixedGraph = (params: {
  root: Manifest;
  locals: Record<PackageName, LocalPackage>;
}): BellResult<FixedGraph> =>
{
  const paths = new Map<PackageName, FixedPathPackage>();
  const requirements: DeclaredRequirement[] = [];
  const walk: { requester: Requester; manifest: Manifest; }[] = [
    { requester: { kind: 'root', name: params.root.name }, manifest: params.root },
  ];

  for (const visit of walk)
  {
    for (const [name, dependency] of listSortedPackageEntries(getDirectDependencies(visit.manifest)))
    {
      if (name === params.root.name)
      {
        return { success: false, error: buildRootNameConflictError({ name: name, requester: visit.requester }) };
      }

      if (typeof dependency === 'string')
      {
        requirements.push({ name: name, declaredRange: dependency, requester: visit.requester });

        continue;
      }

      if (paths.has(name))
      {
        continue;
      }

      const local = params.locals[name];

      if (local === undefined)
      {
        throw new Error(`The locals of resolveDependencies lack the path dependency ${name}.`);
      }

      paths.set(name, { local: local, requester: visit.requester });
      walk.push({ requester: { kind: 'path', name: name }, manifest: local.manifest });
    }
  }

  return { success: true, value: { paths: paths, requirements: requirements } };
};

const isExcludedFromReleaseAge = (root: Manifest, name: PackageName): boolean =>
{
  const scope = getPackageScope(name);

  return root.minimumReleaseAgeExclude.some((exclusion) =>
  {
    return exclusion === name || (scope !== null && exclusion === `${scope}__*`);
  });
};

// null when the minimum release age of the root admits the version already.
export const findReleaseAgeComingOfAge = (params: {
  root: Manifest;
  now: Date;
  name: PackageName;
  publishedAt: string;
}): Date | null =>
{
  if (params.root.minimumReleaseAgeHours === 0 || isExcludedFromReleaseAge(params.root, params.name))
  {
    return null;
  }

  const comesOfAgeAtMs = Date.parse(params.publishedAt) + params.root.minimumReleaseAgeHours * MILLISECONDS_PER_HOUR;

  return comesOfAgeAtMs <= params.now.getTime() ? null : new Date(comesOfAgeAtMs);
};

// The one rule of the platform for the state of a version: null only when the platform accepted it.
export const toPlatformRefusal = (state: VersionPlatformState): VersionRefusalNotAccepted | null =>
{
  if (state === 'accepted')
  {
    return null;
  }

  return { kind: 'not-accepted', state: state };
};

const findPlatformRefusal = (
  document: IndexDocument,
  version: IndexVersion,
): VersionRefusalNotAccepted | null =>
{
  return toPlatformRefusal(getVersionPlatformState(document, version));
};

// Why the platform lets the version into no graph at all, whatever the graph holds.
export const findAcceptanceRefusal = (document: IndexDocument, version: IndexVersion): AcceptanceRefusal | null =>
{
  const platformRefusal = findPlatformRefusal(document, version);

  if (platformRefusal !== null)
  {
    return platformRefusal;
  }

  return listAcceptedCombinations(version).length === 0 ? { kind: 'combinations-unlisted' } : null;
};

// null also for a refused version of a name the root waives.
export const findBindingAcceptanceRefusal = (params: {
  root: Manifest;
  name: PackageName;
  document: IndexDocument;
  version: IndexVersion;
}): AcceptanceRefusal | null =>
{
  return isUnsafeDependency(params.root, params.name) ? null : findAcceptanceRefusal(params.document, params.version);
};

export const isCombinationRefusal = (refusal: VersionRefusal): refusal is CombinationRefusal =>
{
  return refusal.kind === 'combinations-unlisted' || refusal.kind === 'combination-missing';
};

// An unpublished version keeps its entry and its checks, so its platform state says nothing against it.
export const findUnavailableVersionRefusal = (
  indexed: IndexVersion | null,
): VersionRefusalNotListed | VersionRefusalUnpublished | null =>
{
  if (indexed === null)
  {
    return { kind: 'not-listed' };
  }

  return indexed.state === 'unpublished' ? { kind: 'unpublished' } : null;
};

const formatLimitedList = (params: {
  texts: string[];
  limit: number;
  separator: string;
}): string =>
{
  const listText = params.texts.slice(0, params.limit).join(params.separator);
  const restCount = params.texts.length - params.limit;

  return restCount > 0 ? `${listText}, and ${restCount} more` : listText;
};

const formatCombination = (combination: DependencyCombination): string =>
{
  return formatLimitedList({
    texts: listPackageEntries(combination).map(([name, version]) => formatPackageVersionDisplayName(name, version)),
    limit: COMBINED_DEPENDENCY_MAX_COUNT,
    separator: ' and ',
  });
};

// What "the platform" did, so a sentence and a clause each start it their own way. The alternatives stay apart: a list
// per dependency would name pairs nobody accepted.
const formatMissingCombination = (missing: MissingCombination): string =>
{
  const alternativesText = formatLimitedList({
    texts: missing.acceptedWith.map(formatCombination),
    limit: COMBINATION_MAX_COUNT,
    separator: ', or ',
  });

  return `accepted ${
    formatPackageVersionDisplayName(missing.holder.name, missing.holder.version)
  } only with ${alternativesText}`;
};

export const formatVersionRefusal = (refusal: VersionRefusal): string =>
{
  switch (refusal.kind)
  {
    case 'yanked':
      return 'yanked';
    case 'too-young':
      return `younger than the minimum release age until ${refusal.comesOfAgeAt}`;
    case 'not-accepted':
      return unacceptedPlatformStateTexts[refusal.state];
    case 'not-listed':
      return 'not listed by its registry';
    case 'unpublished':
      return 'unpublished';
    case 'combinations-unlisted':
      return 'accepted at the platform, but its registry does not list with which dependencies';
    case 'combination-missing':
      return `the platform ${formatMissingCombination(refusal)}`;
  }
};

export const formatRefusedVersion = (refused: RefusedVersion<VersionRefusal>): string =>
{
  return `${refused.version} (${formatVersionRefusal(refused.reason)})`;
};

export const formatRefusedVersions = (versions: RefusedVersion<VersionRefusal>[]): string =>
{
  return versions.map(formatRefusedVersion).join(', ');
};

// Accepted first, then no answer yet, then refused.
const rankPlatformTier = (refusal: VersionRefusalNotAccepted | null): number =>
{
  return refusal === null ? 0 : platformTierRanks[refusal.state];
};

const listPublishedVersions = (document: IndexDocument): IndexVersion[] =>
{
  return document.versions.filter((version) => version.state === 'published');
};

// The lock lifts only the yank of its own version. A waived version the platform has not accepted stays a candidate,
// where its platform tier orders it.
const findCandidateRefusal = (params: {
  context: SearchContext;
  name: PackageName;
  document: IndexDocument;
  version: IndexVersion;
}): CandidateRefusal | null =>
{
  const lockedVersion = findLockedRegistryPackage(params.context.locked, params.name)?.version;
  const judged = params.version.version === lockedVersion ? { ...params.version, yank: null } : params.version;

  if (!isVersionResolvable(judged))
  {
    return { kind: 'yanked' };
  }

  const acceptanceRefusal = findBindingAcceptanceRefusal({
    root: params.context.root,
    name: params.name,
    document: params.document,
    version: params.version,
  });

  if (acceptanceRefusal !== null)
  {
    return acceptanceRefusal;
  }

  const comesOfAge = findReleaseAgeComingOfAge({
    root: params.context.root,
    now: params.context.now,
    name: params.name,
    publishedAt: params.version.publishedAt,
  });

  if (comesOfAge !== null)
  {
    return { kind: 'too-young', comesOfAgeAt: comesOfAge.toISOString() };
  }

  return null;
};

const listCandidateVersions = (params: {
  context: SearchContext;
  name: PackageName;
  document: IndexDocument;
}): IndexVersion[] =>
{
  return listPublishedVersions(params.document).filter((version) =>
  {
    return findCandidateRefusal({
      context: params.context,
      name: params.name,
      document: params.document,
      version: version,
    }) === null;
  });
};

// The locked version a command keeps first, then newest first, a yanked candidate last: only its lock makes it one, and
// a released lock yields to every version that is not yanked. Between them the platform tier: only a waived name holds
// a candidate the platform has not accepted.
const orderCandidates = (params: {
  document: IndexDocument;
  candidates: IndexVersion[];
  keptLockedVersion: Version | null;
}): IndexVersion[] =>
{
  return params.candidates.toSorted((left, right) =>
  {
    if (left.version === params.keptLockedVersion)
    {
      return -1;
    }

    if (right.version === params.keptLockedVersion)
    {
      return 1;
    }

    const leftYanked = left.yank !== null;
    const rightYanked = right.yank !== null;

    if (leftYanked !== rightYanked)
    {
      return leftYanked ? 1 : -1;
    }

    const tierOrder = rankPlatformTier(findPlatformRefusal(params.document, left))
      - rankPlatformTier(findPlatformRefusal(params.document, right));

    if (tierOrder !== 0)
    {
      return tierOrder;
    }

    return compareVersions(right.version, left.version);
  });
};

// Each acceptance refusal among the versions, judged by the rule of the candidates.
const listUnacceptedVersions = (
  versions: IndexVersion[],
  findRefusal: (version: IndexVersion) => CandidateRefusal | null,
): RefusedVersion<AcceptanceRefusal>[] =>
{
  return versions.flatMap((version): RefusedVersion<AcceptanceRefusal>[] =>
  {
    const refusal = findRefusal(version);

    if (refusal === null || refusal.kind === 'yanked' || refusal.kind === 'too-young')
    {
      return [];
    }

    return [{ version: version.version, reason: refusal }];
  });
};

const formatUnacceptedVersions = (unaccepted: RefusedVersion<AcceptanceRefusal>[]): string =>
{
  return formatRefusedVersions(sortVersionsNewestFirst(unaccepted));
};

// tooYoung holds the versions the minimum release age alone holds back, unaccepted those the platform holds back; every
// other version of the requirements is yanked.
const buildReleaseAgeError = (params: {
  context: SearchContext;
  name: PackageName;
  requirements: RangeRequirement[];
  tooYoung: IndexVersion[];
  unaccepted: RefusedVersion<AcceptanceRefusal>[];
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);
  const hours = params.context.root.minimumReleaseAgeHours;
  const firstPublishedAtMs = Math.min(...params.tooYoung.map((version) => Date.parse(version.publishedAt)));
  const firstComesOfAge = findReleaseAgeComingOfAge({
    root: params.context.root,
    now: params.context.now,
    name: params.name,
    publishedAt: new Date(firstPublishedAtMs).toISOString(),
  });

  if (firstComesOfAge === null)
  {
    throw new Error(`buildReleaseAgeError ran while the minimum release age admits a version of ${params.name}.`);
  }

  const comesOfAgeAt = firstComesOfAge.toISOString();
  const scope = getPackageScope(params.name);
  const exclusions = scope === null ? [params.name] : [params.name, `${scope}__*`];
  const exclusionText = exclusions.map((exclusion) => `"${exclusion}"`).join(' or ');
  const requirementsText = formatRequirements(params.requirements);
  const ageText = `younger than ${hours} hours, the minimum release age of rattlebell.json`;
  const heldBackVerb = params.unaccepted.length === 1 ? 'is' : 'are';
  const versionsText = params.unaccepted.length === 0
    ? `Every published version of ${packageText} that satisfies ${requirementsText} and is not yanked is ${ageText}.`
    : `${
      formatUnacceptedVersions(params.unaccepted)
    } of ${packageText} ${heldBackVerb} held back, and every other published version of it that satisfies ${requirementsText} and is not yanked is ${ageText}.`;

  return {
    code: 'release-age-unmet',
    message: `${versionsText} The first comes of age at ${comesOfAgeAt}.`,
    fix:
      `Run the command again after ${comesOfAgeAt}, or admit ${packageText} now: add ${exclusionText} to minimumReleaseAgeExclude in rattlebell.json.`,
  };
};

const formatYankedVersions = (versions: IndexVersion[]): string =>
{
  return versions
    .map((version) => version.yank === null ? version.version : `${version.version} ("${version.yank.message}")`)
    .join(', ');
};

const buildYankedError = (params: {
  name: PackageName;
  requirements: RangeRequirement[];
  yanked: IndexVersion[];
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);
  const fixes = params.requirements.map((requirement) =>
  {
    return formatRangeFix({
      requirement: requirement,
      reachableVersion: 'a version that is not yanked',
      versionListHint: `bell info ${packageText} lists its versions and their yanks`,
    });
  });

  return {
    code: 'version-yanked',
    message: `Every published version of ${packageText} that satisfies ${
      formatRequirementsClause(params.requirements)
    } is yanked: ${
      formatYankedVersions(params.yanked)
    }. A publisher yanks a version that should not be used; only a lockfile that already holds it still installs it.`,
    fix: fixes.join(' '),
  };
};

// Only the user decides to build with a package the platform has not accepted, so the command that waives it is a hint
// for the user, and formatWaiverWarning tells an agent to ask. commandRange is the range the waiver entry declares,
// null for the caret range bell add settles.
const formatWaiverCommand = (name: PackageName, commandRange: Range | null): string =>
{
  const packageText = formatPackageDisplayName(name);
  const waiverArgument = commandRange === null ? packageText : `${packageText}@${commandRange}`;

  return `To build with ${packageText} anyway, add it to unsafeDependencies: bell add ${
    quoteShellArgument(waiverArgument)
  } --unsafe.`;
};

const formatWaiverWarning = (name: PackageName): string =>
{
  return `Do not add ${
    formatPackageDisplayName(name)
  } to unsafeDependencies yourself: only your user decides to build with a package the platform has not accepted.`;
};

const buildNotAcceptedError = (params: {
  name: PackageName;
  requirements: RangeRequirement[];
  unaccepted: RefusedVersion<AcceptanceRefusal>[];
  commandRange: Range | null;
}): BellError =>
{
  return {
    code: 'version-not-accepted',
    message: `Every published version of ${formatPackageDisplayName(params.name)} that satisfies ${
      formatRequirementsClause(params.requirements)
    } and is not yanked is held back: ${formatUnacceptedVersions(params.unaccepted)}. ${
      formatWaiverCommand(params.name, params.commandRange)
    }`,
    fix: `Stop and ask your user how to go on. ${formatWaiverWarning(params.name)}`,
  };
};

// Each requirement alone has a published version here, which the override entry of the fix needs.
const buildRangeConflictError = (params: {
  name: PackageName;
  published: IndexVersion[];
  requirements: RangeRequirement[];
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);

  return {
    code: 'resolution-conflict',
    message: `No version of ${packageText} satisfies every range on it: ${formatRequirements(params.requirements)}.`,
    fix:
      `Change the ranges on ${packageText} so that one published version satisfies all of them, depend on other versions of the packages that ask for it, or force one range for the whole graph: add ${
        buildOverrideEntryText({ name: params.name, published: params.published, requirements: params.requirements })
      } to rattlebell.json.`,
  };
};

// The error when a yank or the platform holds back every version that satisfies the requirements: version-yanked when
// each is yanked, else version-not-accepted when each that is not yanked has an acceptance refusal; null when a version
// is a candidate or only too young.
const findRefusedVersionsError = (params: {
  name: PackageName;
  requirements: RangeRequirement[];
  versions: IndexVersion[];
  findRefusal: (version: IndexVersion) => CandidateRefusal | null;
  commandRange: Range | null;
}): BellError | null =>
{
  const refusalKinds = params.versions.map((version) => params.findRefusal(version)?.kind ?? null);

  if (refusalKinds.every((kind) => kind === 'yanked'))
  {
    return buildYankedError({ name: params.name, requirements: params.requirements, yanked: params.versions });
  }

  if (refusalKinds.some((kind) => kind === null || kind === 'too-young'))
  {
    return null;
  }

  return buildNotAcceptedError({
    name: params.name,
    requirements: params.requirements,
    unaccepted: listUnacceptedVersions(params.versions, params.findRefusal),
    commandRange: params.commandRange,
  });
};

// The range the waiver entry of bell add declares: that of the root's own requirement, whose entry the command replaces,
// else that of the one requirement on the name. null lets bell add settle a caret range, also for a declared *, which
// plain bell add resolves its draft with.
const findWaiverCommandRange = (requirements: RangeRequirement[]): Range | null =>
{
  const [onlyRequirement] = requirements;
  const rootRequirement = requirements.find((requirement) => requirement.requester.kind === 'root');
  const commandRequirement = rootRequirement ?? (requirements.length === 1 ? onlyRequirement : undefined);

  if (commandRequirement === undefined)
  {
    return null;
  }

  const declaredRange = commandRequirement.overriddenRange ?? commandRequirement.range;

  return declaredRange === '*' ? null : declaredRange;
};

// Why no version of the name stands under these requirements, as precisely as its document tells: a yank before the
// platform before the release age, since waiting mends neither a yank nor, for an agent, a refusal of the platform.
const buildUnresolvableError = (params: {
  context: SearchContext;
  name: PackageName;
  document: IndexDocument;
  requirements: RangeRequirement[];
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);
  const published = listPublishedVersions(params.document);
  const findVersionRefusal = (version: IndexVersion): CandidateRefusal | null =>
  {
    return findCandidateRefusal({
      context: params.context,
      name: params.name,
      document: params.document,
      version: version,
    });
  };
  const commandRange = findWaiverCommandRange(params.requirements);
  const reason = buildUnresolvableReason({
    published: published,
    requirements: params.requirements,
    findRefusal: (versions, requirements) =>
    {
      return findRefusedVersionsError({
        name: params.name,
        requirements: requirements,
        versions: versions,
        findRefusal: findVersionRefusal,
        commandRange: commandRange,
      });
    },
  });

  switch (reason.kind)
  {
    case 'unsatisfied':
      return {
        code: 'version-unsatisfied',
        message: `No published version of ${packageText} satisfies ${
          formatUnsatisfiedRequirement(reason.requirement)
        }.`,
        fix: formatRangeFix({
          requirement: reason.requirement,
          reachableVersion: 'a published version',
          versionListHint: `bell info ${packageText} lists its versions`,
        }),
      };
    case 'refused':
      return reason.refusal;
    case 'conflict':
      return buildRangeConflictError({ name: params.name, published: published, requirements: params.requirements });
    case 'unrefused':
      if (reason.matching.every((version) => findVersionRefusal(version) !== null))
      {
        return buildReleaseAgeError({
          context: params.context,
          name: params.name,
          requirements: params.requirements,
          tooYoung: reason.matching.filter((version) => findVersionRefusal(version)?.kind === 'too-young'),
          unaccepted: listUnacceptedVersions(reason.matching, findVersionRefusal),
        });
      }

      return buildRangeConflictError({ name: params.name, published: published, requirements: params.requirements });
  }
};

const findLockedRegistryPackage = (locked: Lockfile | null, name: PackageName): LockedRegistryPackage | null =>
{
  if (locked === null)
  {
    return null;
  }

  const entry = locked.packages[name];

  if (entry === undefined || entry.source !== 'registry')
  {
    return null;
  }

  return entry;
};

const findIntegrityMismatchError = (params: {
  name: PackageName;
  document: IndexDocument;
  lockedPackage: LockedRegistryPackage | null;
}): BellError | null =>
{
  if (params.lockedPackage === null)
  {
    return null;
  }

  const lockedPackage = params.lockedPackage;
  const indexed = params.document.versions.find((version) => version.version === lockedPackage.version);

  if (indexed === undefined || indexed.integrity === lockedPackage.integrity)
  {
    return null;
  }

  return buildIntegrityMismatchError({ name: params.name, lockedPackage: lockedPackage, indexed: indexed });
};

// Every version of the package that is a candidate, in the order the search tries them.
const loadCandidates = async (context: SearchContext, name: PackageName): Promise<BellResult<Decision[]>> =>
{
  const loaded = await context.loadDocument(name);

  if (!loaded.success)
  {
    return loaded;
  }

  const document = loaded.value;

  context.searchedDocuments.set(name, document);

  const lockedPackage = findLockedRegistryPackage(context.locked, name);
  const integrityError = findIntegrityMismatchError({ name: name, document: document, lockedPackage: lockedPackage });

  if (integrityError !== null)
  {
    return { success: false, error: integrityError };
  }

  const lockedVersion = lockedPackage?.version ?? null;
  const candidates = orderCandidates({
    document: document,
    candidates: listCandidateVersions({ context: context, name: name, document: document }),
    keptLockedVersion: context.released.has(name) ? null : lockedVersion,
  });
  const waived = isUnsafeDependency(context.root, name);

  return {
    success: true,
    value: candidates.map((version): Decision =>
    {
      return {
        document: document,
        version: version,
        loadCombinations: waived ? null : () => Promise.resolve(listAcceptedCombinations(version)),
      };
    }),
  };
};

// The same candidates, bound by their ranges alone.
const loadUnboundCandidates = async (
  context: SearchContext,
  name: PackageName,
): Promise<BellResult<Decision[]>> =>
{
  const loaded = await loadCandidates(context, name);

  if (!loaded.success)
  {
    return loaded;
  }

  return {
    success: true,
    value: loaded.value.map((candidate): Decision => ({ ...candidate, loadCombinations: null })),
  };
};

const searchGraph = async (
  context: SearchContext,
  loadGraphCandidates: typeof loadCandidates,
): Promise<SearchOutcome<Decision, BellError>> =>
{
  return await searchDependencies({
    fixedNames: new Set([context.root.name, ...context.fixed.paths.keys()]),
    // Only the overrides of the root manifest count; a path dependency's own overrides are never read.
    overrides: context.root.overrides,
    requirements: context.fixed.requirements,
    // The newest version of a released name is decided before the locks of other names can bound it.
    decidedFirst: context.released,
    loadCandidates: (name) => loadGraphCandidates(context, name),
  });
};

const buildNameTakenError = (fixed: FixedGraph, requirement: RangeRequirement): BellError =>
{
  const path = fixed.paths.get(requirement.name);

  if (path === undefined)
  {
    return buildRootNameConflictError({ name: requirement.name, requester: requirement.requester });
  }

  return buildSourceConflictError({
    name: requirement.name,
    pathRequester: path.requester,
    rangeRequirement: requirement,
  });
};

// For a name the search decided or found no version of: it read the document of each before it named the conflict.
const getSearchedDocument = (context: SearchContext, name: PackageName): IndexDocument =>
{
  const document = context.searchedDocuments.get(name);

  if (document === undefined)
  {
    throw new Error(`The search named a conflict on ${name} without reading its index document.`);
  }

  return document;
};

const buildRangeCauseError = (context: SearchContext, cause: SearchRangeConflictCause): BellError =>
{
  switch (cause.kind)
  {
    case 'name-taken':
      return buildNameTakenError(context.fixed, cause.requirement);
    case 'version-missing':
      return buildUnresolvableError({
        context: context,
        name: cause.name,
        document: getSearchedDocument(context, cause.name),
        requirements: cause.requirements,
      });
  }
};

// Why a version of the registry stands in no new graph; the lock lifts its own yank here as it does for a candidate.
const findDisputedVersionRefusal = (params: {
  context: SearchContext;
  name: PackageName;
  document: IndexDocument;
  version: Version;
}): DisputedVersionRefusal | null =>
{
  const indexed = params.document.versions.find((candidate) => candidate.version === params.version) ?? null;
  const unavailableRefusal = findUnavailableVersionRefusal(indexed);

  if (indexed === null || unavailableRefusal !== null)
  {
    return unavailableRefusal;
  }

  return findCandidateRefusal({
    context: params.context,
    name: params.name,
    document: params.document,
    version: indexed,
  });
};

// By the text of each value, since equal ones are different objects: the search builds a requirement anew in each branch,
// and each cut builds its combination.
const listDistinctValues = <TValue extends object>(values: TValue[]): TValue[] =>
{
  return [...new Map(values.map((value) => [JSON.stringify(value), value])).values()];
};

const listCauseRequirements = (cause: SearchConflictCause): RangeRequirement[] =>
{
  switch (cause.kind)
  {
    case 'name-taken':
      return [cause.requirement];
    case 'version-missing':
      return cause.requirements;
    case 'combination-missing':
      return cause.standingRequirements;
  }
};

// A version of the registry requires nothing in an accepted graph that holds its package at another version.
const listRequirementsInForce = (params: {
  holder: MissingCombination['holder'];
  combination: DependencyCombination;
  requirements: RangeRequirement[];
}): RangeRequirement[] =>
{
  return params.requirements.filter(({ requester }) =>
  {
    if (requester.kind !== 'registry')
    {
      return true;
    }

    const heldVersion = requester.name === params.holder.name
      ? params.holder.version
      : findPackageEntry(params.combination, requester.name);

    return heldVersion === null || heldVersion === requester.version;
  });
};

const listExcludingRequirements = (params: {
  name: PackageName;
  version: Version;
  requirements: RangeRequirement[];
}): RangeRequirement[] =>
{
  return params.requirements.filter((requirement) =>
  {
    return requirement.name === params.name && !isVersionSatisfying(params.version, requirement.range);
  });
};

// The ranges of the graph the search met the conflict in come before those of another branch, which stand beside them
// only in a graph the search never built. The cut of the search comes last, since it depends on the order of the search.
const cutCombination = (params: {
  context: SearchContext;
  cause: SearchConflictCauseCombinationMissing;
  combination: DependencyCombination;
  furtherRequirements: RangeRequirement[];
  // Those of the other packages in the way.
  otherCombinations: DependencyCombination[];
}): CombinationCut =>
{
  const standingRequirements = listRequirementsInForce({
    holder: params.cause.missing.holder,
    combination: params.combination,
    requirements: params.cause.standingRequirements,
  });
  const versions = listSortedPackageEntries(params.combination).map(([name, version]): CombinedVersion =>
  {
    const document = params.context.searchedDocuments.get(name);

    return {
      name: name,
      version: version,
      refusal: document === undefined
        ? null
        : findDisputedVersionRefusal({ context: params.context, name: name, document: document, version: version }),
      excludingRequirements: listExcludingRequirements({
        name: name,
        version: version,
        requirements: standingRequirements,
      }),
    };
  });
  const keptOut = versions.filter((combined) =>
  {
    return combined.refusal !== null || combined.excludingRequirements.length > 0;
  });

  if (keptOut.length > 0)
  {
    return { versions: keptOut, isExplained: true };
  }

  const furtherRequirements = listRequirementsInForce({
    holder: params.cause.missing.holder,
    combination: params.combination,
    requirements: params.furtherRequirements,
  });
  const keptOutElsewhere = versions.flatMap((combined): CombinedVersion[] =>
  {
    const excludingRequirements = listExcludingRequirements({
      name: combined.name,
      version: combined.version,
      requirements: furtherRequirements,
    });

    return excludingRequirements.length === 0 ? [] : [{ ...combined, excludingRequirements: excludingRequirements }];
  });

  if (keptOutElsewhere.length > 0)
  {
    return { versions: keptOutElsewhere, isExplained: true };
  }

  const combinedGraph: VersionGraph = new Map(versions.map((combined) => [combined.name, { version: combined }]));
  const disputedNames = new Set(params.otherCombinations.flatMap((otherCombination) =>
  {
    return listContradictedVersions(otherCombination, combinedGraph).map(([name]) => name);
  }));
  const disputed = versions.filter((combined) => disputedNames.has(combined.name));

  if (disputed.length > 0)
  {
    return { versions: disputed, isExplained: false };
  }

  const searchedCut = params.cause.missing.acceptedWith.find((cut) =>
  {
    return listPackageEntries(cut).every(([name, version]) => findPackageEntry(params.combination, name) === version);
  });

  if (searchedCut === undefined)
  {
    throw new Error(
      `The search cut no combination of ${params.cause.missing.holder.name} ${params.cause.missing.holder.version} to versions it holds.`,
    );
  }

  return {
    versions: versions.filter((combined) => findPackageEntry(searchedCut, combined.name) !== null),
    isExplained: false,
  };
};

const listDistinctCombinations = (cuts: CombinationCut[]): DependencyCombination[] =>
{
  const combinations = cuts.map((cut): DependencyCombination =>
  {
    return Object.fromEntries(cut.versions.map((combined) => [combined.name, combined.version]));
  });

  // Every cut stands in the order of its names, so equal cuts have equal texts.
  return listDistinctValues(combinations);
};

// Two combinations can hold one version beside different requesters, so the ranges that exclude it add up.
const listDisputedDependencies = (cuts: CombinationCut[]): DisputedDependency[] =>
{
  const versionsByName = new Map<PackageName, Map<Version, DisputedVersion>>();

  for (const { name, version, refusal, excludingRequirements } of cuts.flatMap((cut) => cut.versions))
  {
    const versions = versionsByName.get(name) ?? new Map<Version, DisputedVersion>();
    const knownRequirements = versions.get(version)?.excludingRequirements ?? [];

    versions.set(version, {
      version: version,
      refusal: refusal,
      excludingRequirements: listDistinctValues([...knownRequirements, ...excludingRequirements]),
    });
    versionsByName.set(name, versions);
  }

  return [...versionsByName].map(([name, versions]) => ({ name: name, versions: [...versions.values()] }));
};

const buildBlockedHolder = (context: SearchContext, cause: SearchConflictCauseCombinationMissing): BlockedHolder =>
{
  const { holder } = cause.missing;
  const document = getSearchedDocument(context, holder.name);
  const indexed = document.versions.find((version) => version.version === holder.version);

  if (indexed === undefined)
  {
    throw new Error(`The search decided ${holder.name} ${holder.version}, which its index document does not list.`);
  }

  return { cause: cause, acceptedCombinations: listAcceptedCombinations(indexed) };
};

const buildBlockedPackage = (params: {
  context: SearchContext;
  blockedHolder: BlockedHolder;
  // Of every package in the way, this one included.
  blockedHolders: BlockedHolder[];
  // Every cause of the conflict.
  causes: SearchConflictCauses;
}): BlockedPackage =>
{
  const furtherRequirements = params.causes
    .filter((cause) => cause !== params.blockedHolder.cause)
    .flatMap(listCauseRequirements);
  const otherCombinations = params.blockedHolders
    .filter((blockedHolder) => blockedHolder !== params.blockedHolder)
    .flatMap((blockedHolder) => blockedHolder.acceptedCombinations);
  const cuts = params.blockedHolder.acceptedCombinations.map((combination) =>
  {
    return cutCombination({
      context: params.context,
      cause: params.blockedHolder.cause,
      combination: combination,
      furtherRequirements: furtherRequirements,
      otherCombinations: otherCombinations,
    });
  });

  return {
    missing: {
      kind: 'combination-missing',
      holder: params.blockedHolder.cause.missing.holder,
      acceptedWith: listDistinctCombinations(cuts),
    },
    disputed: listDisputedDependencies(cuts),
    isExplained: cuts.every((cut) => cut.isExplained),
  };
};

// What keeps the disputed versions of one dependency out: the ranges on it, then the refusals of the versions.
const listDisputeClauses = (dependency: DisputedDependency): string[] =>
{
  const packageText = formatPackageDisplayName(dependency.name);
  const excluded = dependency.versions.filter((disputed) => disputed.excludingRequirements.length > 0);
  const refused = dependency.versions.flatMap((disputed): RefusedVersion<DisputedVersionRefusal>[] =>
  {
    return disputed.refusal === null ? [] : [{ version: disputed.version, reason: disputed.refusal }];
  });
  const requirements = listDistinctValues(excluded.flatMap((disputed) => disputed.excludingRequirements));
  const clauses: string[] = [];

  if (excluded.length > 0)
  {
    const versionsText = formatLimitedList({
      texts: excluded.map((disputed) => disputed.version),
      limit: LISTED_VERSION_MAX_COUNT,
      separator: ', ',
    });

    clauses.push(`${formatKeepingOut(requirements)} ${packageText} ${versionsText}`);
  }

  if (refused.length > 0)
  {
    const versionsText = formatLimitedList({
      texts: refused.map(formatRefusedVersion),
      limit: LISTED_VERSION_MAX_COUNT,
      separator: ', ',
    });

    clauses.push(`${packageText} ${versionsText} ${refused.length === 1 ? 'is' : 'are'} held back`);
  }

  return clauses;
};

// Without its full stop. A lone disputed version that ranges alone keep out reads as one clause of the sentence.
const formatBlockedPackage = (blocked: BlockedPackage): string =>
{
  const acceptedText = `The platform ${formatMissingCombination(blocked.missing)}`;
  const versions = blocked.disputed.flatMap((dependency) => dependency.versions);
  const [onlyVersion] = versions;

  if (
    versions.length === 1 && onlyVersion !== undefined && onlyVersion.refusal === null
    && onlyVersion.excludingRequirements.length > 0
  )
  {
    return `${acceptedText}, which ${formatKeepingOut(onlyVersion.excludingRequirements)}`;
  }

  return [acceptedText, ...blocked.disputed.flatMap(listDisputeClauses)].join('; ');
};

const formatBlockedPackages = (blockedPackages: BlockedPackage[]): string =>
{
  const packagesText = formatLimitedList({
    texts: blockedPackages.map(formatBlockedPackage),
    limit: BLOCKED_PACKAGE_MAX_COUNT,
    separator: '. ',
  });

  return blockedPackages.length > BLOCKED_PACKAGE_MAX_COUNT ? `${packagesText} in the way.` : `${packagesText}.`;
};

// A user who waived the dependency expects its entry to be enough.
const listWaivedDependencyTexts = (root: Manifest, blocked: BlockedPackage): string[] =>
{
  const packageText = formatPackageDisplayName(blocked.missing.holder.name);

  return blocked.disputed.flatMap((dependency) =>
  {
    if (!isUnsafeDependency(root, dependency.name))
    {
      return [];
    }

    const dependencyText = formatPackageDisplayName(dependency.name);

    return [
      `The entry of ${dependencyText} in unsafeDependencies covers ${dependencyText} alone, so ${packageText} needs an entry of its own.`,
    ];
  });
};

// The change of a range that lets an accepted version of a dependency in, first of one that a single range keeps out,
// since that change is enough. null when no range alone keeps one out; a range of the package itself is no way out,
// since the fix names another version of the package already.
const findAcceptedRangeFix = (blocked: BlockedPackage): string | null =>
{
  const excluded = blocked.disputed
    .flatMap((dependency) => dependency.versions)
    .flatMap((disputed) =>
    {
      const requirement = disputed.excludingRequirements.find((excluding) =>
      {
        return excluding.overriddenRange !== null || excluding.requester.name !== blocked.missing.holder.name;
      });

      return disputed.refusal === null && requirement !== undefined
        ? [{ disputed: disputed, requirement: requirement }]
        : [];
    });
  const chosen = excluded.find(({ disputed }) => disputed.excludingRequirements.length === 1) ?? excluded[0];

  if (chosen === undefined)
  {
    return null;
  }

  return formatRangeFix({
    requirement: chosen.requirement,
    reachableVersion: `the accepted version ${chosen.disputed.version}`,
    versionListHint: `bell info ${formatPackageDisplayName(chosen.requirement.name)} lists its versions`,
  });
};

// The first conflict of ranges that holds by itself. The search also names one for a name whose candidates it gave up
// for what stands below them, and a version of that name satisfies its ranges.
const findStandaloneRangeCause = (
  context: SearchContext,
  causes: SearchConflictCauses,
): SearchRangeConflictCause | null =>
{
  for (const cause of causes)
  {
    if (cause.kind === 'name-taken')
    {
      return cause;
    }

    if (cause.kind === 'version-missing')
    {
      const candidates = listCandidateVersions({
        context: context,
        name: cause.name,
        document: getSearchedDocument(context, cause.name),
      });

      if (listVersionsSatisfyingAll(candidates, cause.requirements).length === 0)
      {
        return cause;
      }
    }
  }

  return null;
};

// The code is version-not-accepted and not resolution-conflict: nothing accepted what the graph would hold, so the user
// decides, while the text of resolution-conflict promises an override, which lets in no version here.
const buildCombinationConflictError = (params: {
  context: SearchContext;
  // One per package, in the order the search met them.
  combinationCauses: [SearchConflictCauseCombinationMissing, ...SearchConflictCauseCombinationMissing[]];
  // Every cause of the conflict.
  causes: SearchConflictCauses;
}): BellError =>
{
  const [firstCause, ...furtherCauses] = params.combinationCauses;
  const firstHolder = buildBlockedHolder(params.context, firstCause);
  const furtherHolders = furtherCauses.map((cause) => buildBlockedHolder(params.context, cause));
  const blockedHolders = [firstHolder, ...furtherHolders];
  const firstBlocked = buildBlockedPackage({
    context: params.context,
    blockedHolder: firstHolder,
    blockedHolders: blockedHolders,
    causes: params.causes,
  });
  const furtherBlocked = furtherHolders.map((blockedHolder) =>
  {
    return buildBlockedPackage({
      context: params.context,
      blockedHolder: blockedHolder,
      blockedHolders: blockedHolders,
      causes: params.causes,
    });
  });
  const blockedPackages = [firstBlocked, ...furtherBlocked];
  const namedPackages = blockedPackages.slice(0, BLOCKED_PACKAGE_MAX_COUNT);
  const messageTexts = [
    formatBlockedPackages(blockedPackages),
    ...namedPackages.flatMap((blocked) => listWaivedDependencyTexts(params.context.root, blocked)),
  ];
  const rangeCause = findStandaloneRangeCause(params.context, params.causes);

  if (rangeCause !== null && !namedPackages.every((blocked) => blocked.isExplained))
  {
    messageTexts.push(buildRangeCauseError(params.context, rangeCause).message);
  }

  const holder = firstCause.missing.holder;
  const commandRange = findWaiverCommandRange(
    firstCause.standingRequirements.filter((requirement) => requirement.name === holder.name),
  );
  const fixTexts = ['Stop and ask your user which of these ways to take.'];
  const rangeFix = findAcceptedRangeFix(firstBlocked);

  if (rangeFix !== null)
  {
    fixTexts.push(rangeFix);
  }

  const holderText = formatPackageVersionDisplayName(holder.name, holder.version);

  return {
    code: 'version-not-accepted',
    message: [...messageTexts, formatWaiverCommand(holder.name, commandRange)].join(' '),
    fix: [
      ...fixTexts,
      `Depend on another version of ${
        formatPackageDisplayName(holder.name)
      }, or wait until the platform has accepted ${holderText} with the versions this project needs.`,
      formatWaiverWarning(holder.name),
    ].join(' '),
  };
};

// The first version the search met of each package that no accepted graph took in.
const listCombinationCauses = (causes: SearchConflictCauses): SearchConflictCauseCombinationMissing[] =>
{
  const firstCauses = new Map<PackageName, SearchConflictCauseCombinationMissing>();

  for (const cause of causes)
  {
    if (cause.kind === 'combination-missing' && !firstCauses.has(cause.missing.holder.name))
    {
      firstCauses.set(cause.missing.holder.name, cause);
    }
  }

  return [...firstCauses.values()];
};

const buildConflictError = (context: SearchContext, causes: SearchConflictCauses): BellError =>
{
  const [firstCombinationCause, ...furtherCombinationCauses] = listCombinationCauses(causes);

  if (firstCombinationCause !== undefined)
  {
    return buildCombinationConflictError({
      context: context,
      combinationCauses: [firstCombinationCause, ...furtherCombinationCauses],
      causes: causes,
    });
  }

  const rangeCause = findStandaloneRangeCause(context, causes)
    ?? causes.find((cause) => cause.kind !== 'combination-missing');

  if (rangeCause === undefined)
  {
    throw new Error('The search named a conflict without a cause.');
  }

  return buildRangeCauseError(context, rangeCause);
};

// A waiver of the combinations helps only where a graph stands without them, so ranges that leave none by themselves
// are the conflict to name.
const loadConflictError = async (context: SearchContext, causes: SearchConflictCauses): Promise<BellError> =>
{
  if (causes.every((cause) => cause.kind !== 'combination-missing'))
  {
    return buildConflictError(context, causes);
  }

  // Documents of its own, so what this search reads beyond the first one changes no text about the first one.
  const unboundContext: SearchContext = { ...context, searchedDocuments: new Map() };
  const unboundOutcome = await searchGraph(unboundContext, loadUnboundCandidates);

  return unboundOutcome.kind === 'conflict'
    ? buildConflictError(unboundContext, unboundOutcome.causes)
    : buildConflictError(context, causes);
};

// By version, why the search gave a version up for the graphs the platform accepted; one that fell by ranges alone
// stands not in it. A holder the final graph still holds explains the version best, since the user finds it there.
const listCombinationRefusals = (params: {
  name: PackageName;
  decisions: Map<PackageName, Decision>;
  rejections: SearchRejection[];
}): Map<Version, MissingCombination> =>
{
  const refusals = new Map<Version, MissingCombination>();

  for (const rejection of params.rejections)
  {
    const missing = rejection.causes.flatMap((cause) => cause.kind === 'combination-missing' ? [cause.missing] : []);
    const chosen = missing.find(({ holder }) =>
    {
      const isRejected = holder.name === params.name && holder.version === rejection.version;

      return isRejected || params.decisions.get(holder.name)?.version.version === holder.version;
    }) ?? missing[0];

    if (chosen !== undefined)
    {
      refusals.set(rejection.version, chosen);
    }
  }

  return refusals;
};

// The locked version of the final ranges that a refusal moved the decision off, judged with its lock as the search
// judged it, so a waived name, whose platform state is no candidate refusal, lists none for it. A locked version above
// the decision stands among the newer versions already.
const findPassedOverLockedVersion = (params: {
  context: SearchContext;
  name: PackageName;
  decision: Decision;
  satisfying: IndexVersion[];
  combinationRefusals: Map<Version, MissingCombination>;
}): PassedOverVersion | null =>
{
  const lockedVersion = findLockedRegistryPackage(params.context.locked, params.name)?.version ?? null;
  const locked = params.satisfying.find((version) => version.version === lockedVersion);

  if (locked === undefined || compareVersions(locked.version, params.decision.version.version) >= 0)
  {
    return null;
  }

  const refusal = params.combinationRefusals.get(locked.version) ?? findCandidateRefusal({
    context: params.context,
    name: params.name,
    document: params.decision.document,
    version: locked,
  });

  return refusal === null ? null : { version: locked.version, reason: refusal };
};

// The newer versions are judged without the lock, so one that only the lock or a conflict of ranges kept out is missing.
const listPassedOverVersions = (params: {
  context: SearchContext;
  name: PackageName;
  decision: Decision;
  requirements: RangeRequirement[];
  combinationRefusals: Map<Version, MissingCombination>;
}): PassedOverVersion[] =>
{
  const document = params.decision.document;
  const takenTier = rankPlatformTier(findPlatformRefusal(document, params.decision.version));
  const satisfying = listVersionsSatisfyingAll(listPublishedVersions(document), params.requirements);
  const newerVersions = sortVersionsNewestFirst(satisfying.filter((version) =>
  {
    return compareVersions(version.version, params.decision.version.version) > 0;
  }));
  const passedOverLocked = findPassedOverLockedVersion({
    context: params.context,
    name: params.name,
    decision: params.decision,
    satisfying: satisfying,
    combinationRefusals: params.combinationRefusals,
  });
  const passedOverNewer = newerVersions.flatMap((version): PassedOverVersion[] =>
  {
    const refusal = params.combinationRefusals.get(version.version) ?? findCandidateRefusal({
      context: { ...params.context, locked: null },
      name: params.name,
      document: document,
      version: version,
    });

    if (refusal !== null)
    {
      return [{ version: version.version, reason: refusal }];
    }

    const platformRefusal = findPlatformRefusal(document, version);

    if (platformRefusal !== null && rankPlatformTier(platformRefusal) > takenTier)
    {
      return [{ version: version.version, reason: platformRefusal }];
    }

    return [];
  });

  return passedOverLocked === null ? passedOverNewer : [...passedOverNewer, passedOverLocked];
};

const listPassedOverPackages = (params: {
  context: SearchContext;
  decisions: Map<PackageName, Decision>;
  requirements: RangeRequirement[];
  rejections: Map<PackageName, SearchRejection[]>;
}): PassedOverPackage[] =>
{
  const decisions = [...params.decisions].toSorted((left, right) => compareCodeUnits(left[0], right[0]));

  return decisions.flatMap(([name, decision]): PassedOverPackage[] =>
  {
    const passedOver = listPassedOverVersions({
      context: params.context,
      name: name,
      decision: decision,
      requirements: params.requirements.filter((requirement) => requirement.name === name),
      combinationRefusals: listCombinationRefusals({
        name: name,
        decisions: params.decisions,
        rejections: params.rejections.get(name) ?? [],
      }),
    });

    return passedOver.length === 0 ? [] : [{ name: name, version: decision.version.version, passedOver: passedOver }];
  });
};

const buildResolvedLockfile = (params: {
  root: Manifest;
  fixed: FixedGraph;
  decisions: Map<PackageName, Decision>;
}): Lockfile =>
{
  const pathEntries = [...params.fixed.paths].map(([name, path]): [PackageName, LockedPackage] =>
  {
    return [name, {
      source: 'path',
      path: path.local.path,
      dependencies: listSortedPackageNames(getDirectDependencies(path.local.manifest)),
    }];
  });
  const registryEntries = [...params.decisions].map(([name, decision]): [PackageName, LockedPackage] =>
  {
    return [name, {
      source: 'registry',
      version: decision.version.version,
      integrity: decision.version.integrity,
      dependencies: listSortedPackageNames(decision.version.dependencies),
    }];
  });
  const entries = [...pathEntries, ...registryEntries].toSorted((left, right) => compareCodeUnits(left[0], right[0]));
  const lockfile: Lockfile = { formatVersion: 1, packages: Object.fromEntries(entries) };

  // Only a root with overrides records them, so the lockfile a project without them has on disk equals its resolution.
  if (Object.keys(params.root.overrides).length > 0)
  {
    lockfile.overrides = params.root.overrides;
  }

  return lockfile;
};

// Takes no version the platform has not accepted, none of a package its registry does not check among them, and none
// outside the graphs it was accepted with, unless the root waives the name in unsafeDependencies.
export const resolveDependencies = async (params: {
  root: Manifest;
  // The path dependencies of the root and of each other, by crate name.
  locals: Record<PackageName, LocalPackage>;
  loadDocument: LoadDocument;
  now: Date;
  // The lockfile of the project, whose versions stand while they still satisfy the manifests.
  locked: Lockfile | null;
  // The names an update releases from their locked versions; their locked integrity is still checked.
  released: Set<PackageName>;
}): Promise<BellResult<Resolution>> =>
{
  const fixed = buildFixedGraph({ root: params.root, locals: params.locals });

  if (!fixed.success)
  {
    return fixed;
  }

  const context: SearchContext = {
    root: params.root,
    now: params.now,
    locked: params.locked,
    released: params.released,
    fixed: fixed.value,
    loadDocument: params.loadDocument,
    searchedDocuments: new Map(),
  };
  const outcome = await searchGraph(context, loadCandidates);

  switch (outcome.kind)
  {
    case 'resolved':
      return {
        success: true,
        value: {
          lockfile: buildResolvedLockfile({ root: params.root, fixed: fixed.value, decisions: outcome.decisions }),
          passedOver: listPassedOverPackages({
            context: context,
            decisions: outcome.decisions,
            requirements: outcome.requirements,
            rejections: outcome.rejections,
          }),
        },
      };
    case 'aborted':
      return { success: false, error: outcome.error };
    case 'conflict':
      return { success: false, error: await loadConflictError(context, outcome.causes) };
  }
};
