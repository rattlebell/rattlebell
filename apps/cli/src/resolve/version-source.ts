import type { DependencyCombination } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';

import { sortCompilersNewestFirst } from '@rattlebell/contract/compilers';
import { collectResults } from '@rattlebell/contract/errors';
import {
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  listPackageNames,
  listSortedPackageEntries,
} from '@rattlebell/contract/names';
import { findNewestResolvableVersion } from '@rattlebell/contract/package-document';
import { findNewestVersion } from '@rattlebell/contract/versions';
import {
  findListedVersion,
  findUnavailableVersionRefusal,
  formatVersionList,
  listPublishedVersions,
} from '@rattlebell/resolver/version-refusals';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { LoadDocument } from './resolve.ts';

import { formatPackageArgument } from '../lib/package-arguments.ts';
import { buildNamedVersionMissingError, formatInfoCommand } from './published-package.ts';

const buildNoNewestVersionError = (document: PackageDocument): BellError =>
{
  const packageText = formatPackageDisplayName(document.name);
  const newestYanked = findNewestVersion(listPublishedVersions(document));

  return {
    code: 'version-unsatisfied',
    message: `${packageText} has no version that is neither yanked nor unpublished, so none counts as its newest one.`,
    fix: newestYanked === null
      ? `Name another package; ${formatInfoCommand(document.name)} shows what became of the versions of this one.`
      : `Name the version to read, such as ${
        formatPackageArgument(document.name, newestYanked.version)
      }, which is yanked.`,
  };
};

// The newest version a person can read: one the platform accepted, else the one bell info calls the newest.
export const findNewestReadableVersion = (document: PackageDocument): BellResult<PackageVersion> =>
{
  const acceptedVersions = document.versions.filter((version) =>
  {
    return version.checks.some((check) => check.state === 'accepted');
  });
  const newest = findNewestResolvableVersion(acceptedVersions) ?? findNewestResolvableVersion(document.versions);

  return newest === null
    ? { success: false, error: buildNoNewestVersionError(document) }
    : { success: true, value: newest };
};

export type VersionSource = {
  root: LockedRegistryVersion;
  // Every package below the root, in the versions a check accepted it with.
  dependencies: LockedRegistryVersion[];
  // The compiler of that check; null where no check accepted the version.
  provedWith: CompilerIdentity | null;
};

type VersionRequest = {
  name: PackageName;
  version: Version;
  loadDocument: LoadDocument;
};

const formatVersionChoiceFix = (name: PackageName): string =>
{
  return `Name another version; ${formatInfoCommand(name)} lists them with their checks.`;
};

// Of a version no check accepted, and of one whose check did, but whose combinations the registry does not hold.
const buildCombinationUnknownError = (request: VersionRequest): BellError =>
{
  return {
    code: 'version-not-accepted',
    message: `The registry names no versions of the packages below ${
      formatPackageVersionDisplayName(request.name, request.version)
    } that the platform accepted it with, so nothing says which ones it compiles with.`,
    fix: formatVersionChoiceFix(request.name),
  };
};

const buildCombinationsGoneError = (request: VersionRequest, goneTexts: string[]): BellError =>
{
  return {
    code: 'resolution-conflict',
    message: `The platform accepted ${
      formatPackageVersionDisplayName(request.name, request.version)
    } only together with exact versions of the packages below it, and each of these sets has one the registry no longer holds: ${
      formatVersionList([...new Set(goneTexts)])
    }.`,
    fix: formatVersionChoiceFix(request.name),
  };
};

type VersionsBelow = {
  held: LockedRegistryVersion[];
  // What an error calls each one the registry no longer holds.
  goneTexts: string[];
};

const loadVersionsBelow = async (
  combination: DependencyCombination,
  loadDocument: LoadDocument,
): Promise<BellResult<VersionsBelow>> =>
{
  const entries = listSortedPackageEntries(combination);
  const loaded = collectResults(
    await Promise.all(entries.map(async ([name, version]): Promise<BellResult<VersionsBelow>> =>
    {
      const document = await loadDocument(name);

      if (!document.success)
      {
        return document;
      }

      const listed = findListedVersion(document.value, version);

      return listed === null || findUnavailableVersionRefusal(listed) !== null
        ? { success: true, value: { held: [], goneTexts: [formatPackageVersionDisplayName(name, version)] } }
        : {
          success: true,
          value: { held: [{ name: name, version: version, integrity: listed.integrity }], goneTexts: [] },
        };
    })),
  );

  return loaded.success
    ? {
      success: true,
      value: {
        held: loaded.value.flatMap((below) => below.held),
        goneTexts: loaded.value.flatMap((below) => below.goneTexts),
      },
    }
    : loaded;
};

// The version as it was proved, not as an install would take it: whether one of the versions is yanked or young, or a
// newer compiler refused it, does not count for a reader.
export const loadVersionSource = async (params: VersionRequest): Promise<BellResult<VersionSource>> =>
{
  const document = await params.loadDocument(params.name);

  if (!document.success)
  {
    return document;
  }

  const listed = findListedVersion(document.value, params.version);

  if (listed === null || findUnavailableVersionRefusal(listed) !== null)
  {
    return {
      success: false,
      error: buildNamedVersionMissingError({
        name: params.name,
        version: params.version,
        otherVersionFix: null,
        document: document.value,
      }),
    };
  }

  const root: LockedRegistryVersion = { name: params.name, version: params.version, integrity: listed.integrity };
  const acceptedChecks = sortCompilersNewestFirst(listed.checks.filter((check) => check.state === 'accepted'));

  // Its combinations say nothing here, and an old check can lack them.
  if (listPackageNames(listed.dependencies).length === 0)
  {
    return {
      success: true,
      value: { root: root, dependencies: [], provedWith: acceptedChecks[0]?.compiler ?? null },
    };
  }

  const goneTexts: string[] = [];

  for (const check of acceptedChecks)
  {
    for (const combination of check.acceptedCombinations)
    {
      const below = await loadVersionsBelow(combination, params.loadDocument);

      if (!below.success)
      {
        return below;
      }

      if (below.value.goneTexts.length === 0)
      {
        return {
          success: true,
          value: { root: root, dependencies: below.value.held, provedWith: check.compiler },
        };
      }

      goneTexts.push(...below.value.goneTexts);
    }
  }

  return {
    success: false,
    error: goneTexts.length === 0
      ? buildCombinationUnknownError(params)
      : buildCombinationsGoneError(params, goneTexts),
  };
};
