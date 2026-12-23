import type { BellError } from '@rattlebell/contract/errors';
import type { IndexDocument, IndexVersion } from '@rattlebell/contract/index-document';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { DependencyCombination } from '@rattlebell/contract/platform-checks';
import type { Range, Version } from '@rattlebell/contract/versions';
import type {
  DeclaredRequirement,
  MissingCombination,
  RangeRequirement,
  Requester,
  SearchConflictCause,
  SearchConflictCauseCombinationMissing,
  SearchConflictCauses,
  SearchRangeConflictCause,
  VersionGraph,
} from '@rattlebell/resolver/search';

import { listAcceptedCombinations } from '@rattlebell/contract/index-document';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import {
  findPackageEntry,
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  listPackageEntries,
  listSortedPackageEntries,
} from '@rattlebell/contract/names';
import {
  findNewestSatisfyingVersion,
  findNewestVersion,
  isVersionSatisfying,
  sortVersionsNewestFirst,
} from '@rattlebell/contract/versions';
import {
  buildUnresolvableReason,
  listContradictedVersions,
  listVersionsSatisfyingAll,
  VERSION_TRY_MAX_COUNT,
} from '@rattlebell/resolver/search';

import type { LockedRegistryPackage } from '../lib/locked-packages.ts';
import type {
  AcceptanceRefusal,
  CandidateContext,
  CandidateRefusal,
  RefusedVersion,
  UnavailableVersionRefusal,
  VersionRefusalTooYoung,
} from './version-refusals.ts';

import { quoteShellArgument } from '../lib/shell-arguments.ts';
import { getProjectToolchain } from '../toolchain/host.ts';
import {
  findCandidateRefusal,
  findUnavailableVersionRefusal,
  findWaivingList,
  formatLimitedList,
  formatMissingCombination,
  formatRefusedVersion,
  formatRefusedVersions,
  getHelpingList,
  listCandidateVersions,
  listPublishedVersions,
  listReleaseAgeExclusions,
} from './version-refusals.ts';

// What the errors of a conflict read of the resolution that met it.
export type ConflictContext = CandidateContext & {
  // The path dependencies, by crate name.
  fixedPaths: Map<PackageName, { requester: Requester; }>;
  // The documents the search read; an accepted combination can name a package it never got to.
  searchedDocuments: Map<PackageName, IndexDocument>;
};

// How much of a conflict of combinations a text names, so it stays readable whatever the registry lists.
const BLOCKED_PACKAGE_MAX_COUNT = 3;
const LISTED_VERSION_MAX_COUNT = 5;

// How many packages the error of a search that gave up names; those of the most conflicts stand first.
const CONFLICTING_PACKAGE_MAX_COUNT = 10;

const versionTryMaxCountText = new Intl.NumberFormat('en-US').format(VERSION_TRY_MAX_COUNT);

// Why a version the platform accepted a package with stands in no new graph.
type DisputedVersionRefusal = CandidateRefusal | UnavailableVersionRefusal;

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

// An accepted combination cut to the versions something keeps out, never empty. When nothing keeps one out by itself, it
// holds the versions another package in the way disputes, else those the search contradicted.
type CombinationCut = CombinedVersion[];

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

// A version of an accepted graph that a range keeps out.
type AcceptedVersion = {
  name: PackageName;
  version: Version;
};

type RangeChangeOverride = {
  kind: 'override';
  accepted: AcceptedVersion;
};

// The range that the project or one of its path dependencies declares.
type RangeChangeDeclared = {
  kind: 'declared';
  requirement: DeclaredRequirement;
  accepted: AcceptedVersion;
};

// Another version of a package of the registry, whose ranges keep out each of these.
export type RangeChangeRegistry = {
  kind: 'registry';
  requester: Requester;
  accepted: AcceptedVersion[];
};

export type ProjectRangeChange = RangeChangeOverride | RangeChangeDeclared;

export type RangeChange = ProjectRangeChange | RangeChangeRegistry;

// How a user takes a version that is held back, and the sentence that keeps an agent from taking it.
type HeldBackWaiver = {
  commandText: string;
  warningText: string;
};

type RangePlaceOverride = {
  kind: 'override';
};

type RangePlace = RangePlaceOverride | Requester;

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

const getRangePlace = (requirement: RangeRequirement): RangePlace =>
{
  return requirement.overriddenRange === null ? requirement.requester : { kind: 'override' };
};

const formatReplacementFix = (name: PackageName, rangesText: string): string =>
{
  return `Depend on another version of ${
    formatPackageDisplayName(name)
  }, whose ${rangesText}, or ask its maintainers to publish one.`;
};

// What the user changes where the range on the package lives; each error names the version the new range has to reach,
// such as "a published version", and where to list the versions.
const formatRangeFix = (params: {
  name: PackageName;
  place: RangePlace;
  reachableVersion: string;
  versionListHint: string;
}): string =>
{
  const packageText = formatPackageDisplayName(params.name);

  switch (params.place.kind)
  {
    case 'override':
      return `Change the override of ${packageText} in ${MANIFEST_FILE_NAME} to a range that ${params.reachableVersion} satisfies; ${params.versionListHint}.`;
    case 'root':
      return `Change the range of ${packageText} in ${MANIFEST_FILE_NAME} to one that ${params.reachableVersion} satisfies; ${params.versionListHint}.`;
    case 'path':
      return `Change the range of ${packageText} in the ${MANIFEST_FILE_NAME} of the path dependency ${
        formatPackageDisplayName(params.place.name)
      } to one that ${params.reachableVersion} satisfies; ${params.versionListHint}.`;
    case 'registry':
      return formatReplacementFix(
        params.place.name,
        `range on ${packageText} ${params.reachableVersion} satisfies`,
      );
  }
};

const formatUnsatisfiedRequirement = (requirement: RangeRequirement): string =>
{
  if (requirement.overriddenRange === null)
  {
    return `${requirement.range}, which ${formatRequester(requirement.requester)} requires`;
  }

  return `${requirement.range}, the override of ${MANIFEST_FILE_NAME} in place of ${requirement.overriddenRange} from ${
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

export const buildRootNameConflictError = (params: {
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
    fix: `Remove the dependency on ${packageText}, or rename the project in ${MANIFEST_FILE_NAME}.`,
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
    : `${params.rangeRequirement.overriddenRange}, which the override ${params.rangeRequirement.range} of ${MANIFEST_FILE_NAME} replaces`;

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
      `The registry names the integrity ${params.indexed.integrity} for ${packageText} ${params.lockedPackage.version}, but ${LOCKFILE_FILE_NAME} holds ${params.lockedPackage.integrity}. A published version never changes, so the registry or the lockfile was tampered with.`,
    fix:
      `Install nothing. Check the history of ${LOCKFILE_FILE_NAME} for an unreviewed change to ${packageText}; when the lockfile is unchanged, report the mismatch to the maintainers of rattlebell.`,
  };
};

export const findIntegrityMismatchError = (params: {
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

// tooYoung holds the refusals of the versions the minimum release age alone holds back, unaccepted those the platform
// holds back; every other version of the requirements is yanked.
const buildReleaseAgeError = (params: {
  context: CandidateContext;
  name: PackageName;
  requirements: RangeRequirement[];
  tooYoung: VersionRefusalTooYoung[];
  unaccepted: RefusedVersion<AcceptanceRefusal>[];
}): BellError =>
{
  const packageText = formatPackageDisplayName(params.name);
  const hours = params.context.root.minimumReleaseAgeHours;
  const firstComesOfAgeMs = Math.min(...params.tooYoung.map((refusal) => Date.parse(refusal.comesOfAgeAt)));
  const comesOfAgeAt = new Date(firstComesOfAgeMs).toISOString();
  const exclusionText = listReleaseAgeExclusions(params.name).map((exclusion) => `"${exclusion}"`).join(' or ');
  const requirementsText = formatRequirements(params.requirements);
  const ageText = `younger than ${hours} hours, the minimum release age of ${MANIFEST_FILE_NAME}`;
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
      `Run the command again after ${comesOfAgeAt}, or admit ${packageText} now: add ${exclusionText} to minimumReleaseAgeExclude in ${MANIFEST_FILE_NAME}.`,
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
      name: requirement.name,
      place: getRangePlace(requirement),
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

// Only the user decides to build with a package the platform has not accepted for the project, so a command that waives
// it is a hint for the user, and the warning beside it tells an agent to ask. commandRange is the range the waiver
// entry declares, null for the caret range bell add settles.
const formatUnsafeCommand = (name: PackageName, commandRange: Range | null): string =>
{
  const packageText = formatPackageDisplayName(name);
  const waiverArgument = commandRange === null ? packageText : `${packageText}@${commandRange}`;

  return `To build with ${packageText} anyway, add it to unsafeDependencies: bell add ${
    quoteShellArgument(waiverArgument)
  } --unsafe.`;
};

// Stands in place of the command: a waiver nobody knows to help is no hint for the user.
const formatWaiverSearchGivenUp = (name: PackageName): string =>
{
  return `The search for a graph without the accepted combinations gave up after ${versionTryMaxCountText} versions, so nobody knows whether an entry of ${
    formatPackageDisplayName(name)
  } in unsafeDependencies helps.`;
};

// "for this project" holds for every refusal: another Rattle or other dependencies can have the platform's acceptance.
const formatUnsafeWarning = (name: PackageName): string =>
{
  return `Do not add ${
    formatPackageDisplayName(name)
  } to unsafeDependencies yourself: only your user decides to build with a package the platform has not accepted for this project.`;
};

const formatFailedProofCommand = (name: PackageName, refusedVersion: Version): string =>
{
  const packageText = formatPackageDisplayName(name);

  return `To build with ${packageText} anyway, add it to failedProofDependencies: bell add ${
    quoteShellArgument(`${packageText}@${refusedVersion}`)
  } --allow-failed-proof. --unsafe never takes a version the platform refused.`;
};

const formatFailedProofWarning = (name: PackageName): string =>
{
  return `Do not add ${
    formatPackageDisplayName(name)
  } to failedProofDependencies yourself: only your user decides to build with a package whose proof failed.`;
};

const buildHeldBackWaiver = (params: {
  name: PackageName;
  // Published versions of the range, never empty.
  unaccepted: RefusedVersion<AcceptanceRefusal>[];
  commandRange: Range | null;
}): HeldBackWaiver =>
{
  switch (getHelpingList(params.unaccepted))
  {
    case 'unsafeDependencies':
      return {
        commandText: formatUnsafeCommand(params.name, params.commandRange),
        warningText: formatUnsafeWarning(params.name),
      };
    case 'failedProofDependencies':
    {
      const newestRefused = findNewestVersion(params.unaccepted);

      if (newestRefused === null)
      {
        throw new Error(`No version of ${params.name} is held back, so no waiver helps.`);
      }

      return {
        commandText: formatFailedProofCommand(params.name, newestRefused.version),
        warningText: formatFailedProofWarning(params.name),
      };
    }
  }
};

const buildNotAcceptedError = (params: {
  name: PackageName;
  requirements: RangeRequirement[];
  unaccepted: RefusedVersion<AcceptanceRefusal>[];
  commandRange: Range | null;
}): BellError =>
{
  const waiver = buildHeldBackWaiver(params);

  return {
    code: 'version-not-accepted',
    message: `Every published version of ${formatPackageDisplayName(params.name)} that satisfies ${
      formatRequirementsClause(params.requirements)
    } and is not yanked is held back: ${formatUnacceptedVersions(params.unaccepted)}. ${waiver.commandText}`,
    fix: `Stop and ask your user how to go on. ${waiver.warningText}`,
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
      } to ${MANIFEST_FILE_NAME}.`,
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
  context: CandidateContext;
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
          name: reason.requirement.name,
          place: getRangePlace(reason.requirement),
          reachableVersion: 'a published version',
          versionListHint: `bell info ${packageText} lists its versions`,
        }),
      };
    case 'refused':
      return reason.refusal;
    case 'conflict':
      return buildRangeConflictError({ name: params.name, published: published, requirements: params.requirements });
    case 'unrefused':
    {
      const matchingRefusals = reason.matching.map((version) => findVersionRefusal(version));

      if (matchingRefusals.every((refusal) => refusal !== null))
      {
        return buildReleaseAgeError({
          context: params.context,
          name: params.name,
          requirements: params.requirements,
          tooYoung: matchingRefusals.flatMap((refusal) => refusal.kind === 'too-young' ? [refusal] : []),
          unaccepted: listUnacceptedVersions(reason.matching, findVersionRefusal),
        });
      }

      return buildRangeConflictError({ name: params.name, published: published, requirements: params.requirements });
    }
  }
};

const buildNameTakenError = (
  fixedPaths: ConflictContext['fixedPaths'],
  requirement: RangeRequirement,
): BellError =>
{
  const path = fixedPaths.get(requirement.name);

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
const getSearchedDocument = (context: ConflictContext, name: PackageName): IndexDocument =>
{
  const document = context.searchedDocuments.get(name);

  if (document === undefined)
  {
    throw new Error(`The search named a conflict on ${name} without reading its index document.`);
  }

  return document;
};

const buildRangeCauseError = (context: ConflictContext, cause: SearchRangeConflictCause): BellError =>
{
  switch (cause.kind)
  {
    case 'name-taken':
      return buildNameTakenError(context.fixedPaths, cause.requirement);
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
  context: CandidateContext;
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

const isKeptOut = (disputed: DisputedVersion): boolean =>
{
  return disputed.refusal !== null || disputed.excludingRequirements.length > 0;
};

// The ranges of the graph the search met the conflict in come before those of another branch, which stand beside them
// only in a graph the search never built. The cut of the search comes last, since it depends on the order of the search.
const cutCombination = (params: {
  context: ConflictContext;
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
  const keptOut = versions.filter(isKeptOut);

  if (keptOut.length > 0)
  {
    return keptOut;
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
    return keptOutElsewhere;
  }

  const combinedGraph: VersionGraph = new Map(versions.map((combined) => [combined.name, { version: combined }]));
  const disputedNames = new Set(params.otherCombinations.flatMap((otherCombination) =>
  {
    return listContradictedVersions(otherCombination, combinedGraph).map(([name]) => name);
  }));
  const disputed = versions.filter((combined) => disputedNames.has(combined.name));

  if (disputed.length > 0)
  {
    return disputed;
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

  return versions.filter((combined) => findPackageEntry(searchedCut, combined.name) !== null);
};

const listDistinctCombinations = (cuts: CombinationCut[]): DependencyCombination[] =>
{
  const combinations = cuts.map((cut): DependencyCombination =>
  {
    return Object.fromEntries(cut.map((combined) => [combined.name, combined.version]));
  });

  // Every cut stands in the order of its names, so equal cuts have equal texts.
  return [...new Map(combinations.map((combination) => [JSON.stringify(combination), combination])).values()];
};

// Two combinations can hold one version beside different requesters, so the ranges that exclude it add up.
const listDisputedDependencies = (cuts: CombinationCut[]): DisputedDependency[] =>
{
  const versionsByName = new Map<PackageName, Map<Version, DisputedVersion>>();

  for (const { name, version, refusal, excludingRequirements } of cuts.flat())
  {
    const versions = versionsByName.get(name) ?? new Map<Version, DisputedVersion>();
    const knownRequirements = versions.get(version)?.excludingRequirements ?? [];

    versions.set(version, {
      version: version,
      refusal: refusal,
      excludingRequirements: [...new Set([...knownRequirements, ...excludingRequirements])],
    });
    versionsByName.set(name, versions);
  }

  return [...versionsByName].map(([name, versions]) => ({ name: name, versions: [...versions.values()] }));
};

export const listHolderCombinations = (
  context: ConflictContext,
  holder: MissingCombination['holder'],
): DependencyCombination[] =>
{
  const document = getSearchedDocument(context, holder.name);
  const indexed = document.versions.find((version) => version.version === holder.version);

  if (indexed === undefined)
  {
    throw new Error(`The search decided ${holder.name} ${holder.version}, which its index document does not list.`);
  }

  return listAcceptedCombinations(indexed, getProjectToolchain(context.root));
};

const buildBlockedHolder = (context: ConflictContext, cause: SearchConflictCauseCombinationMissing): BlockedHolder =>
{
  return { cause: cause, acceptedCombinations: listHolderCombinations(context, cause.missing.holder) };
};

const buildBlockedPackage = (params: {
  context: ConflictContext;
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
    isExplained: cuts.flat().every(isKeptOut),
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
    const waivingList = findWaivingList(root, dependency.name);

    if (waivingList === null)
    {
      return [];
    }

    const dependencyText = formatPackageDisplayName(dependency.name);

    return [
      `The entry of ${dependencyText} in ${waivingList} covers ${dependencyText} alone, so ${packageText} needs an entry of its own.`,
    ];
  });
};

const formatAcceptedRangeFix = (accepted: AcceptedVersion, place: RangePlace): string =>
{
  return formatRangeFix({
    name: accepted.name,
    place: place,
    reachableVersion: `the accepted version ${accepted.version}`,
    versionListHint: `bell info ${formatPackageDisplayName(accepted.name)} lists its versions`,
  });
};

const formatRegistryChange = (change: RangeChangeRegistry): string =>
{
  const [onlyAccepted] = change.accepted;

  if (change.accepted.length === 1 && onlyAccepted !== undefined)
  {
    return formatAcceptedRangeFix(onlyAccepted, change.requester);
  }

  const versionsText = change.accepted
    .map((accepted) => formatPackageVersionDisplayName(accepted.name, accepted.version))
    .join(' and ');

  return formatReplacementFix(change.requester.name, `ranges the accepted versions ${versionsText} satisfy`);
};

const formatRangeChange = (change: RangeChange): string =>
{
  switch (change.kind)
  {
    case 'override':
      return formatAcceptedRangeFix(change.accepted, { kind: 'override' });
    case 'declared':
      return formatAcceptedRangeFix(change.accepted, change.requirement.requester);
    case 'registry':
      return formatRegistryChange(change);
  }
};

const formatRangeChanges = (changes: RangeChange[]): string =>
{
  const changesText = changes.map(formatRangeChange).join(' ');

  return changes.length === 1 ? changesText : `Make these ${changes.length} changes together: ${changesText}`;
};

// The first conflict of ranges that holds by itself. The search also names one for a name whose candidates it gave up
// for what stands below them, and a version of that name satisfies its ranges.
const findStandaloneRangeCause = (
  context: ConflictContext,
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
export const buildCombinationConflictError = (params: {
  context: ConflictContext;
  // One per package, in the order the search met them.
  combinationCauses: [SearchConflictCauseCombinationMissing, ...SearchConflictCauseCombinationMissing[]];
  // Every cause of the conflict.
  causes: SearchConflictCauses;
  // The changes that together let an accepted graph stand; empty when the search found none.
  rangeChanges: RangeChange[];
  // Whether the search without the combinations reached its bound, so a waiver of the package may not help.
  hasWaiverSearchGivenUp: boolean;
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
  const waiverText = params.hasWaiverSearchGivenUp
    ? formatWaiverSearchGivenUp(holder.name)
    : formatUnsafeCommand(holder.name, commandRange);
  const fixTexts = ['Stop and ask your user which of these ways to take.'];

  if (params.rangeChanges.length > 0)
  {
    fixTexts.push(formatRangeChanges(params.rangeChanges));
  }

  const holderText = formatPackageVersionDisplayName(holder.name, holder.version);

  return {
    code: 'version-not-accepted',
    message: [...messageTexts, waiverText].join(' '),
    fix: [
      ...fixTexts,
      `Depend on another version of ${
        formatPackageDisplayName(holder.name)
      }, or wait until the platform has accepted ${holderText} with the versions this project needs.`,
      formatUnsafeWarning(holder.name),
    ].join(' '),
  };
};

// The first version the search met of each package that no accepted graph took in.
export const listCombinationCauses = (causes: SearchConflictCauses): SearchConflictCauseCombinationMissing[] =>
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

// The error of a conflict no accepted combination takes part in.
export const buildRangeOnlyConflictError = (context: ConflictContext, causes: SearchConflictCauses): BellError =>
{
  const rangeCause = findStandaloneRangeCause(context, causes)
    ?? causes.find((cause) => cause.kind !== 'combination-missing');

  if (rangeCause === undefined)
  {
    throw new Error('The search named a conflict without a cause of ranges.');
  }

  return buildRangeCauseError(context, rangeCause);
};

export const buildResolutionGaveUpError = (conflictingNames: PackageName[]): BellError =>
{
  const messageTexts = [
    `The search for versions that fit together gave up after ${versionTryMaxCountText} versions. It found no set of them, and it did not prove that there is none.`,
  ];

  if (conflictingNames.length > 0)
  {
    const packagesText = formatLimitedList({
      texts: conflictingNames.map(formatPackageDisplayName),
      limit: CONFLICTING_PACKAGE_MAX_COUNT,
      separator: ', ',
    });

    messageTexts.push(
      `The ranges and accepted combinations of these packages contradicted each other: ${packagesText}.`,
    );
  }

  return {
    code: 'resolution-gave-up',
    message: messageTexts.join(' '),
    fix:
      `Narrow the range on one of the packages in ${MANIFEST_FILE_NAME}, so that fewer versions fit, or force one range for the whole graph with an entry of overrides in ${MANIFEST_FILE_NAME}; bell info <name> lists the versions of a package.`,
  };
};
