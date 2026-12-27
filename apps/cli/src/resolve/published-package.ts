import type { DependencyCombination, ProgramSet } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, Scope } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { Range, Version } from '@rattlebell/contract/versions';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { collectResults } from '@rattlebell/contract/errors';
import {
  findPackageEntry,
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  listPackageNames,
} from '@rattlebell/contract/names';
import { findCountingCheck, listCountingCombinations } from '@rattlebell/contract/package-document';
import {
  buildExactRange,
  findNewestVersion,
  isVersionSatisfying,
  rangeSchema,
  sortVersionsNewestFirst,
} from '@rattlebell/contract/versions';
import { VERSION_TRY_MAX_COUNT } from '@rattlebell/resolver/search';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { LoadDocument, PassedOverVersion, VersionSearch } from './resolve.ts';
import type {
  CandidateContext,
  CandidateRefusal,
  HeldBackVersions,
  RefusedVersion,
  ReleaseAgeWait,
} from './version-refusals.ts';

import { formatNumber } from '../lib/format-number.ts';
import { toOneLine } from './foreign-text.ts';
import { searchPublishedVersions } from './resolve.ts';
import {
  findCandidateRefusal,
  findCombinedVersionRefusal,
  findListedVersion,
  formatLimitedList,
  formatRefusedVersion,
  formatReleaseAgeEnd,
  formatVersionRefusal,
  judgeHeldBackVersions,
  listPublishedVersions,
  projectlessRoot,
} from './version-refusals.ts';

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
};

type PublishedPackageRequest = {
  name: PackageName;
  // null takes the newest one an install would take.
  version: Version | null;
  loadDocument: LoadDocument;
  now: Date;
};

const LISTED_VERSION_MAX_COUNT = 5;

// As for every range, a prerelease satisfies it only by its own name.
const anyVersionRange = rangeSchema.parse('*');

const getRequestedRange = (version: Version | null): Range =>
{
  return version === null ? anyVersionRange : buildExactRange(version);
};

const isSameCombination = (combination: DependencyCombination, dependencies: LockedRegistryVersion[]): boolean =>
{
  return listPackageNames(combination).length === dependencies.length
    && dependencies.every((dependency) => findPackageEntry(combination, dependency.name) === dependency.version);
};

const buildResolvedPackage = (
  name: PackageName,
  search: Extract<VersionSearch, { kind: 'resolved'; }>,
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
  };
};

const formatVersionList = (texts: string[]): string =>
{
  return formatLimitedList({ texts: texts, limit: LISTED_VERSION_MAX_COUNT, separator: ', ' });
};

const formatInfoCommand = (name: PackageName): string =>
{
  return `\`bell info ${formatPackageDisplayName(name)}\``;
};

// The way out where the person named the version that is not taken.
const formatOtherVersionFix = (name: PackageName): string =>
{
  return `Name another version, or none to take the newest one that fits; ${formatInfoCommand(name)} lists them.`;
};

const buildNamedVersionMissingError = (params: {
  name: PackageName;
  version: Version;
  document: PackageDocument;
}): BellError =>
{
  const isUnpublished = findListedVersion(params.document, params.version) !== null;

  return {
    code: 'version-unsatisfied',
    message: isUnpublished
      ? `${formatPackageVersionDisplayName(params.name, params.version)} was unpublished, so bell takes it no more.`
      : `The registry lists no version ${params.version} of ${formatPackageDisplayName(params.name)}.`,
    fix: formatOtherVersionFix(params.name),
  };
};

const buildNoReleaseError = (name: PackageName, published: PackageVersion[]): BellError =>
{
  const packageText = formatPackageDisplayName(name);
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
    fix: `Name the version to take, such as ${packageText}@${newestPrerelease.version}.`,
  };
};

const formatYank = (version: PackageVersion): string =>
{
  return version.yank === null ? '' : ` ("${toOneLine(version.yank.message)}")`;
};

// The first of them that is old enough.
const findFirstReleaseAgeEnd = (reasons: CandidateRefusal[]): ReleaseAgeWait | null =>
{
  return reasons.reduce<ReleaseAgeWait | null>(
    (first, reason) =>
    {
      return reason.kind === 'too-young' && (first === null || reason.remainingMs < first.remainingMs)
        ? reason
        : first;
    },
    null,
  );
};

// Behind "yanked": the message alone for the one version a person named, else each version with its own.
const formatYanks = (versions: PackageVersion[], isVersionNamed: boolean): string =>
{
  if (isVersionNamed)
  {
    return versions.map(formatYank).join('');
  }

  const texts = sortVersionsNewestFirst(versions).map((version) => `${version.version}${formatYank(version)}`);

  return `: ${formatVersionList(texts)}`;
};

// Behind "held back": the reason alone for the one version a person named, else each version with its own.
const formatRefusals = (versions: RefusedVersion<CandidateRefusal>[], isVersionNamed: boolean): string =>
{
  const texts = sortVersionsNewestFirst(versions).map((refused) =>
  {
    return isVersionNamed ? formatVersionRefusal(refused.reason) : formatRefusedVersion(refused);
  });

  return `: ${formatVersionList(texts)}`;
};

const buildHeldBackError = (params: {
  name: PackageName;
  version: Version | null;
  heldBack: HeldBackVersions;
  hasPrereleases: boolean;
}): BellError =>
{
  const versionsText = params.version === null
    ? `Every published version of ${formatPackageDisplayName(params.name)}${
      params.hasPrereleases ? ' but its prereleases' : ''
    }`
    : formatPackageVersionDisplayName(params.name, params.version);
  const isVersionNamed = params.version !== null;
  const otherVersionFix = isVersionNamed ? formatOtherVersionFix(params.name) : null;

  switch (params.heldBack.kind)
  {
    case 'yanked':
      return {
        code: 'version-yanked',
        message: `${versionsText} is yanked${
          formatYanks(params.heldBack.versions, isVersionNamed)
        }. A publisher yanks a version that should not be used, so bell does not take it.`,
        fix: otherVersionFix
          ?? `Run the command again once there is a version that is not yanked; ${
            formatInfoCommand(params.name)
          } lists them.`,
      };
    case 'not-accepted':
      return {
        code: 'version-not-accepted',
        message: `${versionsText} is held back${
          formatRefusals(params.heldBack.versions, isVersionNamed)
        }. bell takes only a version the platform proved.`,
        fix: otherVersionFix
          ?? `Run the command again once the platform proved a version; ${
            formatInfoCommand(params.name)
          } shows the check of each.`,
      };
    case 'too-young':
    {
      const firstEnd = findFirstReleaseAgeEnd(params.heldBack.versions.map((refused) => refused.reason));

      if (firstEnd === null)
      {
        throw new Error(`The minimum release age holds back no version of ${params.name}.`);
      }

      const endText = formatReleaseAgeEnd(firstEnd);

      return {
        code: 'release-age-unmet',
        message: `${versionsText} is held back${
          formatRefusals(params.heldBack.versions, isVersionNamed)
        }. bell takes no version younger than ${projectlessRoot.minimumReleaseAgeHours} hours.`,
        fix: otherVersionFix === null
          ? `Run the command again after ${endText}.`
          : `Run the command again after ${endText}, to take this version. ${otherVersionFix}`,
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
      const version = findPackageEntry(combination, document.name);

      return version === null ? [] : [version];
    });
    const versions = sortVersionsNewestFirst([...new Set(combinedVersions)].map((version) => ({ version: version })));

    return versions.flatMap(({ version }) =>
    {
      const refusal = findCombinedVersionRefusal({
        context: params.context,
        name: document.name,
        document: document,
        version: version,
      });

      return refusal === null
        ? []
        : [`${formatPackageVersionDisplayName(document.name, version)} (${formatVersionRefusal(refusal)})`];
    });
  });
};

// For a version that could be taken itself, but with none of the versions below it that the platform proved it with.
const loadCombinationsError = async (params: {
  request: PublishedPackageRequest;
  context: CandidateContext;
  version: PackageVersion;
}): Promise<BellError> =>
{
  const { name } = params.request;
  const combinations = listCountingCombinations(params.version, null);
  const combinedNames = [...new Set(combinations.flatMap(listPackageNames))].toSorted(compareCodeUnits);
  const documents = collectResults(
    await Promise.all(combinedNames.map((combinedName) => params.request.loadDocument(combinedName))),
  );

  if (!documents.success)
  {
    return documents.error;
  }

  const heldBack = listHeldBackBelow({
    context: params.context,
    combinations: combinations,
    documents: documents.value,
  });
  const messageTexts = [
    `The platform proved ${
      formatPackageVersionDisplayName(name, params.version.version)
    } only together with exact versions of the packages below it, and none of these sets fits now.`,
  ];

  if (params.request.version === null)
  {
    messageTexts.unshift(`bell can take no version of ${formatPackageDisplayName(name)}.`);
  }

  if (heldBack.length > 0)
  {
    messageTexts.push(`Held back: ${formatVersionList(heldBack)}.`);
  }

  return {
    code: 'resolution-conflict',
    message: messageTexts.join(' '),
    fix: params.request.version === null
      ? `Run the command again later: a new version of ${
        formatPackageDisplayName(name)
      }, or a new check of this one, can bring a set that fits.`
      : formatOtherVersionFix(name),
  };
};

const loadNotTakenError = async (request: PublishedPackageRequest): Promise<BellError> =>
{
  const document = await request.loadDocument(request.name);

  if (!document.success)
  {
    return document.error;
  }

  const published = listPublishedVersions(document.value);
  const range = getRequestedRange(request.version);
  const versions = published.filter((version) => isVersionSatisfying(version.version, range));

  if (versions.length === 0)
  {
    return request.version === null
      ? buildNoReleaseError(request.name, published)
      : buildNamedVersionMissingError({
        name: request.name,
        version: request.version,
        document: document.value,
      });
  }

  const context: CandidateContext = { root: projectlessRoot, compiler: null, now: request.now, locked: null };
  const findRefusal = (version: PackageVersion): CandidateRefusal | null =>
  {
    return findCandidateRefusal({ context: context, name: request.name, version: version });
  };
  const heldBack = judgeHeldBackVersions(versions, findRefusal);

  if (heldBack !== null)
  {
    return buildHeldBackError({
      name: request.name,
      version: request.version,
      heldBack: heldBack,
      hasPrereleases: versions.length < published.length,
    });
  }

  const newestCandidate = findNewestVersion(versions.filter((version) => findRefusal(version) === null));

  if (newestCandidate === null)
  {
    throw new Error(`No version of ${request.name} is a candidate, and nothing holds them back.`);
  }

  return await loadCombinationsError({ request: request, context: context, version: newestCandidate });
};

const buildSearchGaveUpError = (name: PackageName): BellError =>
{
  const packageText = formatPackageDisplayName(name);

  return {
    code: 'resolution-gave-up',
    message: `The search for versions below ${packageText} that fit together gave up after ${
      formatNumber(VERSION_TRY_MAX_COUNT)
    } versions. It found none, and it did not prove that there are none.`,
    fix: `Name another version of ${packageText}; ${formatInfoCommand(name)} lists them.`,
  };
};

// Reads no project: the package alone decides, with the rules a project without settings has.
export const resolvePublishedPackage = async (
  params: PublishedPackageRequest,
): Promise<BellResult<ResolvedPackage>> =>
{
  const search = await searchPublishedVersions({
    name: params.name,
    range: getRequestedRange(params.version),
    loadDocument: params.loadDocument,
    now: params.now,
  });

  switch (search.kind)
  {
    case 'resolved':
      return { success: true, value: buildResolvedPackage(params.name, search) };
    case 'aborted':
      return { success: false, error: search.error };
    case 'gave-up':
      return { success: false, error: buildSearchGaveUpError(params.name) };
    case 'conflict':
      return { success: false, error: await loadNotTakenError(params) };
  }
};
