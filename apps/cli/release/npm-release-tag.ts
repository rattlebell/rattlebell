import type { Version } from '@rattlebell/contract/versions';
import type { ReleaseTagFailure } from '@rattlebell/release/release-tag';

import { compareVersions } from '@rattlebell/contract/versions';
import { formatReleaseTagFailure, validateReleaseTag } from '@rattlebell/release/release-tag';

import { findChangelogSection } from './changelog.ts';

export const CLI_RELEASE_TAG_PREFIX = 'cli-v';

// A string, since a manifest may hold a placeholder in place of the version.
export const buildCliReleaseTag = (version: string): string =>
{
  return `${CLI_RELEASE_TAG_PREFIX}${version}`;
};

const CLI_MANIFEST_PATH = 'apps/cli/package.json';

export type DistTag = 'latest' | 'next';

export type NpmReleaseTagFailureAlreadyPublished = {
  reason: 'already-published';
  version: string;
};

export type NpmReleaseTagFailureRegistryStatus = {
  reason: 'registry-status';
  version: string;
  status: number;
};

export type NpmReleaseTagFailureRegistryNoAnswer = {
  reason: 'registry-no-answer';
  version: string;
};

export type NpmReleaseTagFailureChangelogSectionMissing = {
  reason: 'changelog-section-missing';
  version: string;
};

export type NpmReleaseTagFailure =
  | ReleaseTagFailure
  | NpmReleaseTagFailureAlreadyPublished
  | { reason: 'latest-unknown'; }
  | { reason: 'latest-not-older'; version: string; latest: string; }
  | NpmReleaseTagFailureRegistryStatus
  | NpmReleaseTagFailureRegistryNoAnswer
  | NpmReleaseTagFailureChangelogSectionMissing;

type NpmReleaseTagValidationReleasable = {
  isReleasable: true;
  version: Version;
  distTag: DistTag;
};

type NpmReleaseTagValidationRefused = {
  isReleasable: false;
  failures: NpmReleaseTagFailure[];
};

export type NpmReleaseTagValidation = NpmReleaseTagValidationReleasable | NpmReleaseTagValidationRefused;

const HTTP_STATUS_OK = 200;
const HTTP_STATUS_NOT_FOUND = 404;

const findRegistryFailure = (version: string, registryStatus: number | null): NpmReleaseTagFailure | null =>
{
  if (registryStatus === null)
  {
    return { reason: 'registry-no-answer', version: version };
  }

  if (registryStatus === HTTP_STATUS_NOT_FOUND)
  {
    return null;
  }

  if (registryStatus === HTTP_STATUS_OK)
  {
    return { reason: 'already-published', version: version };
  }

  return { reason: 'registry-status', version: version, status: registryStatus };
};

const findNpmReleaseFailures = (params: {
  version: string;
  registryStatus: number | null;
  changelog: string;
}): NpmReleaseTagFailure[] =>
{
  const failures: NpmReleaseTagFailure[] = [];
  const registryFailure = findRegistryFailure(params.version, params.registryStatus);

  if (registryFailure !== null)
  {
    failures.push(registryFailure);
  }

  if (findChangelogSection(params.changelog, params.version) === null)
  {
    failures.push({ reason: 'changelog-section-missing', version: params.version });
  }

  return failures;
};

// npm installs latest when no version is named, so a prerelease never takes it. A version as semver prints it, without
// build metadata, holds a hyphen only before its prerelease part.
const getDistTag = (version: string): DistTag =>
{
  return version.includes('-') ? 'next' : 'latest';
};

// registryStatus is the HTTP status of a read of rattlebell@<version> from the registry, null when it gave no answer,
// and changelog the text of apps/cli/CHANGELOG.md.
export const validateNpmReleaseTag = (params: {
  tag: string;
  manifestVersion: string;
  isOnMain: boolean;
  registryStatus: number | null;
  latest: Version | null;
  changelog: string;
}): NpmReleaseTagValidation =>
{
  const validation = validateReleaseTag({
    tag: params.tag,
    prefix: CLI_RELEASE_TAG_PREFIX,
    manifestVersion: params.manifestVersion,
    manifestPath: CLI_MANIFEST_PATH,
    isOnMain: params.isOnMain,
  });
  const npmReleaseFailures = findNpmReleaseFailures({
    version: validation.version,
    registryStatus: params.registryStatus,
    changelog: params.changelog,
  });

  if (!validation.isReleasable)
  {
    return { isReleasable: false, failures: [...validation.failures, ...npmReleaseFailures] };
  }

  const distTag = getDistTag(validation.version);

  if (distTag === 'latest' && params.registryStatus === HTTP_STATUS_NOT_FOUND)
  {
    if (params.latest === null)
    {
      npmReleaseFailures.push({ reason: 'latest-unknown' });
    }
    else if (compareVersions(validation.version, params.latest) <= 0)
    {
      npmReleaseFailures.push({ reason: 'latest-not-older', version: validation.version, latest: params.latest });
    }
  }

  if (npmReleaseFailures.length > 0)
  {
    return { isReleasable: false, failures: npmReleaseFailures };
  }

  return { isReleasable: true, version: validation.version, distTag: distTag };
};

export const formatNpmReleaseTagFailure = (failure: NpmReleaseTagFailure): string =>
{
  switch (failure.reason)
  {
    case 'version-mismatch':
    case 'not-on-main':
    case 'version-not-as-printed':
      return formatReleaseTagFailure(failure);
    case 'already-published':
      return `npm already holds rattlebell@${failure.version}.`;
    case 'latest-unknown':
      return 'Could not read the latest version of rattlebell from npm. Try again when the registry answers.';
    case 'latest-not-older':
      return `Cannot publish ${failure.version} as latest. npm already points to ${failure.latest}.`;
    case 'registry-status':
      return `The read of rattlebell@${failure.version} from the registry gave the status ${failure.status}.`;
    case 'registry-no-answer':
      return `The read of rattlebell@${failure.version} from the registry gave no answer.`;
    case 'changelog-section-missing':
      return `apps/cli/CHANGELOG.md holds no section of the version ${failure.version}.`;
  }
};
