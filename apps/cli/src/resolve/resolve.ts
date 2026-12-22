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
import type { Range, Version } from '@rattlebell/contract/versions';
import type {
  DeclaredRequirement,
  RangeRequirement,
  Requester,
  SearchConflictCause,
} from '@rattlebell/resolver/search';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { getVersionPlatformState, isVersionResolvable } from '@rattlebell/contract/index-document';
import { getDirectDependencies, isUnsafeDependency } from '@rattlebell/contract/manifest';
import {
  formatPackageDisplayName,
  getPackageScope,
  listSortedPackageEntries,
  listSortedPackageNames,
} from '@rattlebell/contract/names';
import {
  compareVersions,
  findNewestSatisfyingVersion,
  findNewestVersion,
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

// Why a published version that satisfies the ranges is no candidate, or why the resolution passed it over.
export type CandidateRefusal = VersionRefusalYanked | VersionRefusalTooYoung | VersionRefusalNotAccepted;

// Every reason that holds a version back, of a resolution or of a lockfile.
export type VersionRefusal = CandidateRefusal | VersionRefusalNotListed | VersionRefusalUnpublished;

export type RefusedVersion<TRefusal extends VersionRefusal> = {
  version: Version;
  reason: TRefusal;
};

type PassedOverVersion = RefusedVersion<CandidateRefusal>;

// A decided name with the versions of its final ranges that a candidate refusal kept from the version it took: the newer
// ones, and the locked one it moved off.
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
  // bell binds a version by its ranges alone.
  loadCombinations: null;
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

// The text of a state that holds a version back, as every line and error of bell names it.
export const formatUnacceptedPlatformState = (state: UnacceptedVersionPlatformState): string =>
{
  return unacceptedPlatformStateTexts[state];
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
  }
};

export const formatRefusedVersions = (versions: RefusedVersion<VersionRefusal>[]): string =>
{
  return versions
    .map((refused) => `${refused.version} ${formatVersionRefusal(refused.reason)}`)
    .join(', ');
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
// its own version alone, so every other condition of the rule of the contract still holds for it. A version the platform
// has not accepted is refused unless the root waives its name; the waiver keeps it among the candidates, where its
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

  const platformRefusal = findPlatformRefusal(params.document, params.version);

  if (platformRefusal !== null && !isUnsafeDependency(params.context.root, params.name))
  {
    return platformRefusal;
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

// Each refusal of the platform among the versions, judged by the rule of the candidates.
const listUnacceptedVersions = (
  versions: IndexVersion[],
  findRefusal: (version: IndexVersion) => CandidateRefusal | null,
): RefusedVersion<VersionRefusalNotAccepted>[] =>
{
  return versions.flatMap((version): RefusedVersion<VersionRefusalNotAccepted>[] =>
  {
    const refusal = findRefusal(version);

    return refusal?.kind === 'not-accepted' ? [{ version: version.version, reason: refusal }] : [];
  });
};

const formatUnacceptedVersions = (unaccepted: RefusedVersion<VersionRefusalNotAccepted>[]): string =>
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
  unaccepted: RefusedVersion<VersionRefusalNotAccepted>[];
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
// for the user and the fix tells an agent to ask. commandRange is the range the waiver entry declares, null for the
// caret range bell add settles.
const buildNotAcceptedError = (params: {
  name: PackageName;
  requirements: RangeRequirement[];
  unaccepted: RefusedVersion<VersionRefusalNotAccepted>[];
  commandRange: Range | null;
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);
  const waiverArgument = params.commandRange === null ? packageText : `${packageText}@${params.commandRange}`;

  return {
    code: 'version-not-accepted',
    message: `Every published version of ${packageText} that satisfies ${
      formatRequirementsClause(params.requirements)
    } and is not yanked is held back: ${
      formatUnacceptedVersions(params.unaccepted)
    }. To build with ${packageText} anyway, add it to unsafeDependencies: bell add ${
      quoteShellArgument(waiverArgument)
    } --unsafe.`,
    fix:
      `Stop and ask your user how to go on. Do not add ${packageText} to unsafeDependencies yourself: only your user decides to build with a package the platform has not accepted.`,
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
// each is yanked, else version-not-accepted when the platform has accepted none that is not yanked; null when a version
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

  return {
    success: true,
    value: candidates.map((version) => ({ document: document, version: version, loadCombinations: null })),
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

const buildConflictError = async (context: SearchContext, cause: SearchConflictCause): Promise<BellError> =>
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
    case 'combination-missing':
      throw new Error(
        `The search bound ${cause.holder.name} by its combinations, but bell binds no version by them yet.`,
      );
  }
};

// The locked version of the final ranges that a candidate refusal moved the decision off, judged with its lock as the
// search judged it, so a waived name, whose platform state is no candidate refusal, lists none. A locked version above
// the decision stands among the newer versions already.
const findPassedOverLockedVersion = (params: {
  context: SearchContext;
  name: PackageName;
  decision: Decision;
  satisfying: IndexVersion[];
}): PassedOverVersion | null =>
{
  const lockedVersion = findLockedRegistryPackage(params.context.locked, params.name)?.version ?? null;
  const locked = params.satisfying.find((version) => version.version === lockedVersion);

  if (locked === undefined || compareVersions(locked.version, params.decision.version.version) >= 0)
  {
    return null;
  }

  const refusal = findCandidateRefusal({
    context: params.context,
    name: params.name,
    document: params.decision.document,
    version: locked,
    lockedVersion: locked.version,
  });

  return refusal === null ? null : { version: locked.version, reason: refusal };
};

// The newer versions of the final ranges that a refusal kept out of the candidates, or that the platform tier of a
// waived name ranked below the version it took, judged without the lock, as a new resolution judges them, so a
// version the lock or a conflict kept out and that carries no refusal stands not in it; then the locked version a
// refusal moved the decision off.
const listPassedOverVersions = (params: {
  context: SearchContext;
  name: PackageName;
  decision: Decision;
  requirements: RangeRequirement[];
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
  });
  const passedOverNewer = newerVersions.flatMap((version): PassedOverVersion[] =>
  {
    const candidateRefusal = findCandidateRefusal({
      context: params.context,
      name: params.name,
      document: document,
      version: version,
      lockedVersion: null,
    });

    if (candidateRefusal !== null)
    {
      return [{ version: version.version, reason: candidateRefusal }];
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

// Takes no version the platform has not accepted, none of a package its registry does not check among them, unless the
// root waives the name in unsafeDependencies.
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
          }),
        },
      };
    case 'aborted':
      return { success: false, error: outcome.error };
    case 'conflict':
      return { success: false, error: await buildConflictError(context, outcome.causes[0]) };
  }
};
