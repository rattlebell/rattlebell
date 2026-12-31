import type { DependencyCombination, ProgramSet } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellErrorCode, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, Scope } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { Range, Version } from '@rattlebell/contract/versions';
import type {
  CandidateContext,
  CandidateRefusal,
  HeldBackVersions,
  RefusedVersion,
  ReleaseAgeWait,
  YoungFix,
  YoungVersion,
  YoungVersionRule,
  YoungVersions,
} from '@rattlebell/resolver/version-refusals';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import {
  findOwnEntry,
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  listPackageNames,
} from '@rattlebell/contract/names';
import { findCountingCheck, listCountingCombinations } from '@rattlebell/contract/package-document';
import {
  anyVersionRange,
  buildExactRange,
  findNewestVersion,
  isPrerelease,
  sortVersionsNewestFirst,
} from '@rattlebell/contract/versions';
import { formatShortList } from '@rattlebell/resolver/format-limited-list';
import { findFirstToComeOfAge, formatHeldBackVersions, judgeRange } from '@rattlebell/resolver/range-judgment';
import { VERSION_TRY_MAX_COUNT } from '@rattlebell/resolver/search';
import {
  findCombinedVersionRefusal,
  findListedVersion,
  formatReleaseAgeWaitFix,
  formatVersionRefusal,
  formatYankNote,
  getLastReleaseAgeEnd,
  listPublishedVersions,
  projectlessRoot,
} from '@rattlebell/resolver/version-refusals';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { LoadDocument, PassedOverVersion, PublishedVersionSearchResolved, WaitingFix } from './resolve.ts';

import { formatNumber } from '../lib/format-number.ts';
import { formatPackageArgument } from '../lib/package-arguments.ts';
import { loadDocuments } from './load-documents.ts';
import { searchPublishedVersions } from './resolve.ts';

// One version of a package with the exact versions below it, as an install into an empty project would take them.
export type ResolvedPackage = {
  name: PackageName;
  owner: Scope;
  version: PackageVersion;
  // Every package below it, by name.
  dependencies: LockedRegistryVersion[];
  // null where the registry lists none for this very combination.
  programSet: ProgramSet | null;
  // The compiler of the check that counts.
  provedWith: CompilerIdentity;
  // Newer versions it did not take, newest first.
  passedOver: PassedOverVersion[];
  // Its own version and those below it that skip the minimum release age because they close an advisory, by name.
  youngFixes: YoungFix[];
  // Its own version and those below it that are younger than the default minimum release age, by name. Without the young
  // fixes, so only --allow-young takes one.
  youngVersions: YoungVersion[];
  // The versions that would close an advisory of the ones it took, once waiting is enough, by name.
  waitingFixes: WaitingFix[];
};

export type PublishedPackageRequest = {
  name: PackageName;
  // null takes the newest one an install would take.
  version: Version | null;
  // The sentence that names the way to another version; null where a call without a version takes the newest one.
  otherVersionFix: string | null;
  loadDocument: LoadDocument;
  // Of no project: its root is projectlessRoot, and it names no compiler and no lockfile.
  context: CandidateContext;
};

const versionRefusalCodes = [
  'version-unsatisfied',
  'version-yanked',
  'version-not-accepted',
  'release-age-unmet',
  'resolution-conflict',
  'resolution-gave-up',
] as const satisfies BellErrorCode[];

type VersionRefusalError = BellError & {
  code: (typeof versionRefusalCodes)[number];
};

// Whether the error speaks of the versions, so that another version can still be taken; one of the registry does not.
export const isVersionRefusalError = (error: BellError): boolean =>
{
  return versionRefusalCodes.some((code) => code === error.code);
};

export const formatResolvedPackage = (resolved: ResolvedPackage): string =>
{
  return formatPackageVersionDisplayName(resolved.name, resolved.version.version);
};

const getRequestedRange = (version: Version | null): Range =>
{
  return version === null ? anyVersionRange : buildExactRange(version);
};

export const isSameCombination = (
  combination: DependencyCombination,
  dependencies: LockedRegistryVersion[],
): boolean =>
{
  return listPackageNames(combination).length === dependencies.length
    && dependencies.every((dependency) => findOwnEntry(combination, dependency.name) === dependency.version);
};

const buildResolvedPackage = (
  name: PackageName,
  search: PublishedVersionSearchResolved,
): ResolvedPackage =>
{
  const taken = search.decisions.get(name);

  if (taken === undefined)
  {
    throw new Error(`The search for ${name} decided no version of it.`);
  }

  const check = findCountingCheck(taken.version, null);

  if (check?.state !== 'accepted')
  {
    throw new Error(`The search took ${name} ${taken.version.version}, which the platform has not accepted.`);
  }

  const dependencies = [...search.decisions]
    .filter(([decidedName]) => decidedName !== name)
    .toSorted((left, right) => compareCodeUnits(left[0], right[0]))
    .map(([dependencyName, { version }]): LockedRegistryVersion =>
    {
      return { name: dependencyName, version: version.version, integrity: version.integrity };
    });

  return {
    name: name,
    owner: taken.document.owner,
    version: taken.version,
    dependencies: dependencies,
    programSet: check.programSets?.find((set) => isSameCombination(set.dependencies, dependencies)) ?? null,
    provedWith: check.compiler,
    passedOver: search.passedOver.find((passed) => passed.name === name)?.passedOver ?? [],
    youngFixes: search.youngFixes,
    youngVersions: search.youngVersions,
    waitingFixes: search.waitingFixes,
  };
};

const formatInfoCommand = (name: PackageName): string =>
{
  return `\`bell info ${formatPackageDisplayName(name)}\``;
};

// The way out where the person named the version that is not taken.
const formatOtherVersionFix = (request: Pick<PublishedPackageRequest, 'name' | 'otherVersionFix'>): string =>
{
  return request.otherVersionFix
    ?? `Name another version, or none to take the newest one that fits; ${formatInfoCommand(request.name)} lists them.`;
};

const buildNamedVersionMissingError = (params: {
  name: PackageName;
  version: Version;
  otherVersionFix: string | null;
  document: PackageDocument;
}): VersionRefusalError =>
{
  const isUnpublished = findListedVersion(params.document, params.version) !== null;

  return {
    code: 'version-unsatisfied',
    message: isUnpublished
      ? `${formatPackageVersionDisplayName(params.name, params.version)} was unpublished, so bell takes it no more.`
      : `The registry lists no version ${params.version} of ${formatPackageDisplayName(params.name)}.`,
    fix: formatOtherVersionFix(params),
  };
};

const buildNoReleaseError = (
  request: Pick<PublishedPackageRequest, 'name' | 'otherVersionFix'>,
  published: PackageVersion[],
): VersionRefusalError =>
{
  const packageText = formatPackageDisplayName(request.name);
  const newestPrerelease = findNewestVersion(published);

  if (newestPrerelease === null)
  {
    return {
      code: 'version-unsatisfied',
      message: `${packageText} has no published version.`,
      fix: `Take another package, or ask the owner of ${packageText} to publish a version.`,
    };
  }

  return {
    code: 'version-unsatisfied',
    message:
      `Every published version of ${packageText} is a prerelease, and bell takes a prerelease only where its version is named.`,
    fix: request.otherVersionFix
      ?? `Name the version to take, such as ${formatPackageArgument(request.name, newestPrerelease.version)}.`,
  };
};

// When a call takes one of the versions with the packages below it, which can come of age later. It weighs the newest
// version and the first that is old enough itself, and no other, since each costs a search. Where no graph stands but
// for the age, no such time is known, and the end is the one of that first version alone.
const loadReleaseAgeEnd = async (params: {
  request: PublishedPackageRequest;
  versions: RefusedVersion<CandidateRefusal>[];
  // Of the graph with the newest version.
  youngVersions: YoungVersions | null;
}): Promise<ReleaseAgeWait> =>
{
  const firstOldEnough = findFirstToComeOfAge(params.versions);

  if (firstOldEnough === null)
  {
    throw new Error(`The minimum release age holds back no version of ${params.request.name}.`);
  }

  if (params.youngVersions === null)
  {
    return firstOldEnough.reason;
  }

  const newestVersionEnd = getLastReleaseAgeEnd(params.youngVersions);
  const firstOldEnoughSearch = await searchPublishedVersions({
    context: params.request.context,
    name: params.request.name,
    range: buildExactRange(firstOldEnough.version),
    loadDocument: params.request.loadDocument,
  });

  if (firstOldEnoughSearch.kind !== 'conflict' || firstOldEnoughSearch.youngVersions === null)
  {
    return newestVersionEnd;
  }

  const firstOldEnoughEnd = getLastReleaseAgeEnd(firstOldEnoughSearch.youngVersions);

  return firstOldEnoughEnd.remainingMs < newestVersionEnd.remainingMs ? firstOldEnoughEnd : newestVersionEnd;
};

// Behind "yanked" or "held back", for the one version a person named: its message or its reason alone.
const formatNamedVersionReason = (heldBack: HeldBackVersions): string =>
{
  switch (heldBack.kind)
  {
    case 'yanked':
      return heldBack.versions.map(formatYankNote).join('');
    case 'not-accepted':
    case 'too-young':
      return `: ${formatShortList(heldBack.versions.map((refused) => formatVersionRefusal(refused.reason)))}`;
  }
};

// Without a graph that stands but for the age, the call that lifts it would fail as well, so the error offers none.
const findHelpingYoungRule = (young: YoungVersionRule, youngVersions: YoungVersions | null): YoungVersionRule =>
{
  return young.kind === 'offer' && youngVersions === null ? { kind: 'wait' } : young;
};

const loadHeldBackError = async (params: {
  request: PublishedPackageRequest;
  heldBack: HeldBackVersions;
  hasPrereleases: boolean;
  youngVersions: YoungVersions | null;
}): Promise<VersionRefusalError> =>
{
  const packageText = formatPackageDisplayName(params.request.name);
  const versionsText = params.request.version === null
    ? `Every published version of ${packageText}${params.hasPrereleases ? ' but its prereleases' : ''}`
    : formatPackageVersionDisplayName(params.request.name, params.request.version);
  const isVersionNamed = params.request.version !== null;
  const namedVersionFix = isVersionNamed ? formatOtherVersionFix(params.request) : null;
  const reasonText = isVersionNamed
    ? formatNamedVersionReason(params.heldBack)
    : `: ${formatHeldBackVersions(params.heldBack)}`;

  switch (params.heldBack.kind)
  {
    case 'yanked':
      return {
        code: 'version-yanked',
        message:
          `${versionsText} is yanked${reasonText}. A publisher yanks a version that should not be used, so bell does not take it.`,
        fix: namedVersionFix
          ?? `Run the command again once there is a version that is not yanked; ${
            formatInfoCommand(params.request.name)
          } lists them.`,
      };
    case 'not-accepted':
      return {
        code: 'version-not-accepted',
        message: `${versionsText} is held back${reasonText}. bell takes only a version the platform proved.`,
        fix: namedVersionFix
          ?? `Run the command again once the platform proved a version; ${
            formatInfoCommand(params.request.name)
          } shows the check of each.`,
      };
    case 'too-young':
    {
      const waitFix = formatReleaseAgeWaitFix(
        await loadReleaseAgeEnd({ ...params, versions: params.heldBack.versions }),
        findHelpingYoungRule(params.request.context.young, params.youngVersions),
      );

      return {
        code: 'release-age-unmet',
        message:
          `${versionsText} is held back${reasonText}. bell takes no version younger than the minimum release age of ${projectlessRoot.minimumReleaseAgeHours} hours, which only the fix of a security advisory skips.`,
        fix: namedVersionFix === null ? waitFix : `${waitFix} ${namedVersionFix}`,
      };
    }
  }
};

// The versions of the combinations that are held back, by name and newest first, each with its reason.
const listHeldBackBelow = (params: {
  context: CandidateContext;
  combinations: DependencyCombination[];
  documents: PackageDocument[];
}): string[] =>
{
  return params.documents.flatMap((document) =>
  {
    const combinedVersions = params.combinations.flatMap((combination) =>
    {
      const version = findOwnEntry(combination, document.name);

      return version === null ? [] : [version];
    });
    const versions = sortVersionsNewestFirst([...new Set(combinedVersions)].map((version) => ({ version: version })));

    return versions.flatMap(({ version }) =>
    {
      const refusal = findCombinedVersionRefusal({
        context: params.context,
        document: document,
        version: version,
      });

      return refusal === null
        ? []
        : [`${formatPackageVersionDisplayName(document.name, version)} (${formatVersionRefusal(refusal)})`];
    });
  });
};

const formatCombinationsFix = (
  request: PublishedPackageRequest,
  youngVersions: YoungVersions | null,
): string =>
{
  const waitFix = youngVersions === null
    ? null
    : formatReleaseAgeWaitFix(getLastReleaseAgeEnd(youngVersions), request.context.young);

  if (request.version === null)
  {
    return waitFix
      ?? `Run the command again later: a new version of ${
        formatPackageDisplayName(request.name)
      }, or a new check of this one, can bring a set that fits.`;
  }

  const otherVersionFix = formatOtherVersionFix(request);

  return waitFix === null ? otherVersionFix : `${waitFix} ${otherVersionFix}`;
};

const buildCombinationsError = (params: {
  request: PublishedPackageRequest;
  version: PackageVersion;
  // As listHeldBackBelow answers them.
  heldBackTexts: string[];
  youngVersions: YoungVersions | null;
}): VersionRefusalError =>
{
  const messageTexts = [
    `The platform proved ${
      formatPackageVersionDisplayName(params.request.name, params.version.version)
    } only together with exact versions of the packages below it, and none of these sets fits now.`,
  ];

  if (params.request.version === null)
  {
    messageTexts.unshift(`bell can take no version of ${formatPackageDisplayName(params.request.name)}.`);
  }

  if (params.heldBackTexts.length > 0)
  {
    messageTexts.push(`Held back: ${formatShortList(params.heldBackTexts)}.`);
  }

  return {
    code: 'resolution-conflict',
    message: messageTexts.join(' '),
    fix: formatCombinationsFix(params.request, params.youngVersions),
  };
};

// For a version that could be taken itself, but with none of the versions below it that the platform proved it with.
const loadCombinationsError = async (params: {
  request: PublishedPackageRequest;
  version: PackageVersion;
  youngVersions: YoungVersions | null;
}): Promise<BellError> =>
{
  const combinations = listCountingCombinations(params.version, null);
  const combinedNames = [...new Set(combinations.flatMap(listPackageNames))].toSorted(compareCodeUnits);
  const documents = await loadDocuments(params.request.loadDocument, combinedNames);

  if (!documents.success)
  {
    return documents.error;
  }

  const heldBackTexts = listHeldBackBelow({
    context: params.request.context,
    combinations: combinations,
    documents: documents.value,
  });

  return buildCombinationsError({ ...params, heldBackTexts: heldBackTexts });
};

const loadNotTakenError = async (
  request: PublishedPackageRequest,
  youngVersions: YoungVersions | null,
): Promise<BellError> =>
{
  const document = await request.loadDocument(request.name);

  if (!document.success)
  {
    return document.error;
  }

  const published = listPublishedVersions(document.value);
  const range = getRequestedRange(request.version);
  const judgment = judgeRange({ context: request.context, document: document.value, range: range });

  switch (judgment.kind)
  {
    case 'unsatisfied':
      return request.version === null
        ? buildNoReleaseError(request, published)
        : buildNamedVersionMissingError({
          name: request.name,
          version: request.version,
          otherVersionFix: request.otherVersionFix,
          document: document.value,
        });
    case 'held-back':
      return await loadHeldBackError({
        request: request,
        heldBack: judgment.heldBack,
        hasPrereleases: published.some((version) => isPrerelease(version.version)),
        youngVersions: youngVersions,
      });
    case 'taken':
      return await loadCombinationsError({
        request: request,
        version: judgment.version,
        youngVersions: youngVersions,
      });
  }
};

const buildSearchGaveUpError = (request: PublishedPackageRequest): VersionRefusalError =>
{
  const packageText = formatPackageDisplayName(request.name);

  return {
    code: 'resolution-gave-up',
    message: `The search for versions below ${packageText} that fit together gave up after ${
      formatNumber(VERSION_TRY_MAX_COUNT)
    } versions. It found none, and it did not prove that there are none.`,
    fix: request.otherVersionFix
      ?? `Name another version of ${packageText}; ${formatInfoCommand(request.name)} lists them.`,
  };
};

// Reads no project: the package alone decides, with the rules a project without settings has.
export const resolvePublishedPackage = async (
  params: PublishedPackageRequest,
): Promise<BellResult<ResolvedPackage>> =>
{
  const search = await searchPublishedVersions({
    context: params.context,
    name: params.name,
    range: getRequestedRange(params.version),
    loadDocument: params.loadDocument,
  });

  switch (search.kind)
  {
    case 'resolved':
      return { success: true, value: buildResolvedPackage(params.name, search) };
    case 'aborted':
      return { success: false, error: search.error };
    case 'gave-up':
      return { success: false, error: buildSearchGaveUpError(params) };
    case 'conflict':
      return { success: false, error: await loadNotTakenError(params, search.youngVersions) };
  }
};
