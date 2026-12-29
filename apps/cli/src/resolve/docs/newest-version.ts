import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';

import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { findNewestResolvableVersion } from '@rattlebell/contract/package-document';
import { findNewestVersion } from '@rattlebell/contract/versions';
import { listPublishedVersions } from '@rattlebell/resolver/version-refusals';

import { formatPackageArgument } from '../../lib/package-arguments.ts';

const buildNoNewestVersionError = (document: PackageDocument): BellError =>
{
  const packageText = formatPackageDisplayName(document.name);
  const newestYanked = findNewestVersion(listPublishedVersions(document));

  return {
    code: 'version-unsatisfied',
    message: `${packageText} has no version that is neither yanked nor unpublished, so none counts as its newest one.`,
    fix: newestYanked === null
      ? `Name another package; \`bell info ${packageText}\` shows what became of the versions of this one.`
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
