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
  SearchConflictCauses,
  SearchRejection,
} from '@rattlebell/resolver/search';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { collectResults } from '@rattlebell/contract/errors';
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
  listPackageNames,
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
import { buildUnresolvableReason, listVersionsSatisfyingAll, searchDependencies } from '@rattlebell/resolver/search';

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

export type VersionRefusalNotAccepted = {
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

// The version stands in no graph the platform accepted the holder in; the holder can be the version itself.
export type VersionRefusalCombinationMissing = MissingCombination & {
  kind: 'combination-missing';
};

// Why the platform lets a version into no graph.
export type AcceptanceRefusal = VersionRefusalNotAccepted | VersionRefusalCombinationsUnlisted;

// Why a published version that satisfies the ranges is no candidate.
export type CandidateRefusal = AcceptanceRefusal | VersionRefusalYanked | VersionRefusalTooYoung;

// What holds back a version whose platform state is accepted.
export type CombinationRefusal = VersionRefusalCombinationsUnlisted | VersionRefusalCombinationMissing;

// Every reason that holds a version back, of a resolution or of a lockfile.
export type VersionRefusal =
  | CandidateRefusal
  | VersionRefusalCombinationMissing
  | VersionRefusalNotListed
  | VersionRefusalUnpublished;

export type RefusedVersion<TRefusal extends VersionRefusal> = {
  version: Version;
  reason: TRefusal;
};

type PassedOverVersion = RefusedVersion<CandidateRefusal | VersionRefusalCombinationMissing>;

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

type CombinationConflictCause = Extract<SearchConflictCause, { kind: 'combination-missing'; }>;

type RangeConflictCause = Exclude<SearchConflictCause, CombinationConflictCause>;

// Why a version the platform accepted a package with stands in no new graph.
type DisputedVersionRefusal = CandidateRefusal | VersionRefusalNotListed | VersionRefusalUnpublished;

type DisputedVersion = {
  version: Version;
  // null when it is a candidate.
  refusal: DisputedVersionRefusal | null;
  excludingRequirements: RangeRequirement[];
};

// A dependency the graph holds at another version than the platform accepted, with the accepted versions.
type DisputedDependency = {
  name: PackageName;
  versions: DisputedVersion[];
};

type BlockedPackage = {
  cause: CombinationConflictCause;
  disputed: DisputedDependency[];
};

type SearchContext = {
  root: Manifest;
  now: Date;
  locked: Lockfile | null;
  released: Set<PackageName>;
  fixed: FixedGraph;
  loadDocument: LoadDocument;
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

export const isCombinationRefusal = (refusal: VersionRefusal): refusal is CombinationRefusal =>
{
  return refusal.kind === 'combinations-unlisted' || refusal.kind === 'combination-missing';
};

// Picks the fields of the refusal alone, because the --json output prints it, while a cause of the search holds more.
export const buildCombinationMissingRefusal = (missing: MissingCombination): VersionRefusalCombinationMissing =>
{
  return { kind: 'combination-missing', holder: missing.holder, acceptedWith: missing.acceptedWith };
};

// The text of a state that holds a version back, as every line and error of bell names it.
export const formatUnacceptedPlatformState = (state: UnacceptedVersionPlatformState): string =>
{
  return unacceptedPlatformStateTexts[state];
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

export const formatCombinationRefusal = (refusal: CombinationRefusal): string =>
{
  switch (refusal.kind)
  {
    case 'combinations-unlisted':
      return 'accepted at the platform, but its registry does not list with which dependencies';
    case 'combination-missing':
      return `the platform ${formatMissingCombination(refusal)}`;
  }
};

export const formatVersionRefusal = (refusal: VersionRefusal): string =>
{
  switch (refusal.kind)
  {
    case 'yanked':
      return '(yanked)';
    case 'too-young':
      return `(younger than the minimum release age until ${refusal.comesOfAgeAt})`;
    case 'not-accepted':
      return `(${formatUnacceptedPlatformState(refusal.state)})`;
    case 'not-listed':
      return '(not listed by its registry)';
    case 'unpublished':
      return '(unpublished)';
    case 'combinations-unlisted':
    case 'combination-missing':
      return `(${formatCombinationRefusal(refusal)})`;
  }
};

const formatRefusedVersion = (refused: RefusedVersion<VersionRefusal>): string =>
{
  return `${refused.version} ${formatVersionRefusal(refused.reason)}`;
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

// Why a published version that satisfies the ranges is no candidate, null when it is one. The lockfile lifts the yank of
// its own version alone, so every other condition of the rule of the contract still holds for it. A version with an
// acceptance refusal is refused unless the root waives its name; the waiver keeps it among the candidates, where its
// platform tier orders it.
const findCandidateRefusal = (params: {
  context: SearchContext;
  name: PackageName;
  document: IndexDocument;
  version: IndexVersion;
  lockedVersion: Version | null;
}): CandidateRefusal | null =>
{
  const judged = params.version.version === params.lockedVersion ? { ...params.version, yank: null } : params.version;

  if (!isVersionResolvable(judged))
  {
    return { kind: 'yanked' };
  }

  const acceptanceRefusal = isUnsafeDependency(params.context.root, params.name)
    ? null
    : findAcceptanceRefusal(params.document, params.version);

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
  lockedVersion: Version | null;
}): IndexVersion[] =>
{
  return listPublishedVersions(params.document).filter((version) =>
  {
    return findCandidateRefusal({
      context: params.context,
      name: params.name,
      document: params.document,
      version: version,
      lockedVersion: params.lockedVersion,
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
  const lockedVersion = findLockedRegistryPackage(params.context.locked, params.name)?.version ?? null;
  const findVersionRefusal = (version: IndexVersion): CandidateRefusal | null =>
  {
    return findCandidateRefusal({
      context: params.context,
      name: params.name,
      document: params.document,
      version: version,
      lockedVersion: lockedVersion,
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
  const lockedPackage = findLockedRegistryPackage(context.locked, name);
  const integrityError = findIntegrityMismatchError({ name: name, document: document, lockedPackage: lockedPackage });

  if (integrityError !== null)
  {
    return { success: false, error: integrityError };
  }

  const lockedVersion = lockedPackage?.version ?? null;
  const candidates = orderCandidates({
    document: document,
    candidates: listCandidateVersions({
      context: context,
      name: name,
      document: document,
      lockedVersion: lockedVersion,
    }),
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

const buildRangeCauseError = async (context: SearchContext, cause: RangeConflictCause): Promise<BellError> =>
{
  switch (cause.kind)
  {
    case 'name-taken':
      return buildNameTakenError(context.fixed, cause.requirement);
    case 'version-missing':
    {
      // The search read this document before it named the conflict, so the loader of the run answers from its memo.
      const loaded = await context.loadDocument(cause.name);

      if (!loaded.success)
      {
        return loaded.error;
      }

      return buildUnresolvableError({
        context: context,
        name: cause.name,
        document: loaded.value,
        requirements: cause.requirements,
      });
    }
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
  const indexed = params.document.versions.find((candidate) => candidate.version === params.version);

  if (indexed === undefined)
  {
    return { kind: 'not-listed' };
  }

  if (indexed.state === 'unpublished')
  {
    return { kind: 'unpublished' };
  }

  return findCandidateRefusal({
    context: params.context,
    name: params.name,
    document: params.document,
    version: indexed,
    lockedVersion: findLockedRegistryPackage(params.context.locked, params.name)?.version ?? null,
  });
};

const loadDisputedDependency = async (params: {
  context: SearchContext;
  cause: CombinationConflictCause;
  name: PackageName;
}): Promise<BellResult<DisputedDependency>> =>
{
  // The search decided the name before it named the conflict, so the loader of the run answers from its memo.
  const loaded = await params.context.loadDocument(params.name);

  if (!loaded.success)
  {
    return loaded;
  }

  const document = loaded.value;
  const accepted = params.cause.acceptedWith.flatMap((combination) =>
  {
    const version = findPackageEntry(combination, params.name);

    return version === null ? [] : [version];
  });
  const versions = [...new Set(accepted)].map((version): DisputedVersion =>
  {
    return {
      version: version,
      refusal: findDisputedVersionRefusal({
        context: params.context,
        name: params.name,
        document: document,
        version: version,
      }),
      excludingRequirements: params.cause.standingRequirements.filter((requirement) =>
      {
        return requirement.name === params.name && !isVersionSatisfying(version, requirement.range);
      }),
    };
  });

  return { success: true, value: { name: params.name, versions: versions } };
};

const loadBlockedPackage = async (
  context: SearchContext,
  cause: CombinationConflictCause,
): Promise<BellResult<BlockedPackage>> =>
{
  const names = [...new Set(cause.acceptedWith.flatMap(listPackageNames))];
  const disputed = collectResults(
    await Promise.all(names.map((name) =>
    {
      return loadDisputedDependency({ context: context, cause: cause, name: name });
    })),
  );

  return disputed.success ? { success: true, value: { cause: cause, disputed: disputed.value } } : disputed;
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
  const requirements = [...new Set(excluded.flatMap((disputed) => disputed.excludingRequirements))];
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
  const acceptedText = `The platform ${formatMissingCombination(blocked.cause)}`;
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

const isBlockedPackageExplained = (blocked: BlockedPackage): boolean =>
{
  return blocked.disputed.some((dependency) =>
  {
    return dependency.versions.some((disputed) =>
    {
      return disputed.refusal !== null || disputed.excludingRequirements.length > 0;
    });
  });
};

// A user who waived the dependency expects its entry to be enough.
const listWaivedDependencyTexts = (root: Manifest, blocked: BlockedPackage): string[] =>
{
  const packageText = formatPackageDisplayName(blocked.cause.holder.name);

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

// The change of a range that lets an accepted version of a dependency in. null when no range alone keeps one out; a
// range of the package itself is no way out, since the fix names another version of the package already.
const findAcceptedRangeFix = (blocked: BlockedPackage): string | null =>
{
  for (const dependency of blocked.disputed)
  {
    for (const disputed of dependency.versions)
    {
      const requirement = disputed.excludingRequirements.find((excluding) =>
      {
        return excluding.overriddenRange !== null || excluding.requester.name !== blocked.cause.holder.name;
      });

      if (disputed.refusal === null && requirement !== undefined)
      {
        return formatRangeFix({
          requirement: requirement,
          reachableVersion: `the accepted version ${disputed.version}`,
          versionListHint: `bell info ${formatPackageDisplayName(dependency.name)} lists its versions`,
        });
      }
    }
  }

  return null;
};

// The code is version-not-accepted and not resolution-conflict: nothing accepted what the graph would hold, so the user
// decides, while the text of resolution-conflict promises an override, which lets in no version here.
const buildCombinationConflictError = async (params: {
  context: SearchContext;
  // One per package, in the order the search met them.
  causes: [CombinationConflictCause, ...CombinationConflictCause[]];
  // The first conflict of ranges the search met beside them.
  rangeCause: RangeConflictCause | null;
}): Promise<BellError> =>
{
  const [firstCause, ...furtherCauses] = params.causes;
  const first = await loadBlockedPackage(params.context, firstCause);

  if (!first.success)
  {
    return first.error;
  }

  const further = collectResults(
    await Promise.all(furtherCauses.map((cause) => loadBlockedPackage(params.context, cause))),
  );

  if (!further.success)
  {
    return further.error;
  }

  const blockedPackages = [first.value, ...further.value];
  const namedPackages = blockedPackages.slice(0, BLOCKED_PACKAGE_MAX_COUNT);
  const messageTexts = [
    formatBlockedPackages(blockedPackages),
    ...namedPackages.flatMap((blocked) => listWaivedDependencyTexts(params.context.root, blocked)),
  ];

  if (params.rangeCause !== null && !namedPackages.every(isBlockedPackageExplained))
  {
    const rangeError = await buildRangeCauseError(params.context, params.rangeCause);

    messageTexts.push(rangeError.message);
  }

  const holder = firstCause.holder;
  const commandRange = findWaiverCommandRange(
    firstCause.standingRequirements.filter((requirement) => requirement.name === holder.name),
  );
  const fixTexts = ['Stop and ask your user which of these ways to take.'];
  const rangeFix = findAcceptedRangeFix(first.value);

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
const listCombinationCauses = (causes: SearchConflictCauses): CombinationConflictCause[] =>
{
  const firstCauses = new Map<PackageName, CombinationConflictCause>();

  for (const cause of causes)
  {
    if (cause.kind === 'combination-missing' && !firstCauses.has(cause.holder.name))
    {
      firstCauses.set(cause.holder.name, cause);
    }
  }

  return [...firstCauses.values()];
};

const buildConflictError = async (context: SearchContext, causes: SearchConflictCauses): Promise<BellError> =>
{
  const [firstCombinationCause, ...furtherCombinationCauses] = listCombinationCauses(causes);
  const rangeCause = causes.find((cause) => cause.kind !== 'combination-missing') ?? null;

  if (firstCombinationCause !== undefined)
  {
    return await buildCombinationConflictError({
      context: context,
      causes: [firstCombinationCause, ...furtherCombinationCauses],
      rangeCause: rangeCause,
    });
  }

  if (rangeCause === null)
  {
    throw new Error('The search named a conflict without a cause.');
  }

  return await buildRangeCauseError(context, rangeCause);
};

// By version, why the search gave a version up for the graphs the platform accepted; one that fell by ranges alone
// stands not in it. A holder the final graph still holds explains the version best, since the user finds it there.
const listCombinationRefusals = (params: {
  name: PackageName;
  decisions: Map<PackageName, Decision>;
  rejections: SearchRejection[];
}): Map<Version, VersionRefusalCombinationMissing> =>
{
  const refusals = new Map<Version, VersionRefusalCombinationMissing>();

  for (const rejection of params.rejections)
  {
    const missing = rejection.causes.filter((cause) => cause.kind === 'combination-missing');
    const chosen = missing.find((cause) =>
    {
      const isRejected = cause.holder.name === params.name && cause.holder.version === rejection.version;

      return isRejected || params.decisions.get(cause.holder.name)?.version.version === cause.holder.version;
    }) ?? missing[0];

    if (chosen !== undefined)
    {
      refusals.set(rejection.version, buildCombinationMissingRefusal(chosen));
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
  combinationRefusals: Map<Version, VersionRefusalCombinationMissing>;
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
    lockedVersion: locked.version,
  });

  return refusal === null ? null : { version: locked.version, reason: refusal };
};

// The newer versions of the final ranges that the search gave up for the graphs the platform accepted, that a refusal
// kept out of the candidates, or that the platform tier of a waived name ranked below the version it took. The last two
// are judged without the lock, as a new resolution judges them, so a version that the lock or a conflict of ranges
// alone kept out stands not in it. Then the locked version a refusal moved the decision off.
const listPassedOverVersions = (params: {
  context: SearchContext;
  name: PackageName;
  decision: Decision;
  requirements: RangeRequirement[];
  combinationRefusals: Map<Version, VersionRefusalCombinationMissing>;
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
      context: params.context,
      name: params.name,
      document: document,
      version: version,
      lockedVersion: null,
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
  };
  const outcome = await searchDependencies({
    fixedNames: new Set([params.root.name, ...fixed.value.paths.keys()]),
    // Only the overrides of the root manifest count; a path dependency's own overrides are never read.
    overrides: params.root.overrides,
    requirements: fixed.value.requirements,
    // The newest version of a released name is decided before the locks of other names can bound it.
    decidedFirst: params.released,
    loadCandidates: (name) => loadCandidates(context, name),
  });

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
      return { success: false, error: await buildConflictError(context, outcome.causes) };
  }
};
