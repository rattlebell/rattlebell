import type { ReleaseTagFailure } from '@rattlebell/release/release-tag';

import { formatReleaseTagFailure, validateReleaseTag } from '@rattlebell/release/release-tag';

export const CLI_RELEASE_TAG_PREFIX = 'cli-v';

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

export type NpmReleaseTagFailure =
  | ReleaseTagFailure
  | NpmReleaseTagFailureAlreadyPublished
  | NpmReleaseTagFailureRegistryStatus
  | NpmReleaseTagFailureRegistryNoAnswer;

type NpmReleaseTagValidationReleasable = {
  isReleasable: true;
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

// registryStatus is the HTTP status of a read of rattlebell@<version> from the registry, null when it gave no answer.
export const validateNpmReleaseTag = (params: {
  tag: string;
  manifestVersion: string;
  isOnMain: boolean;
  registryStatus: number | null;
}): NpmReleaseTagValidation =>
{
  const validation = validateReleaseTag({
    tag: params.tag,
    prefix: CLI_RELEASE_TAG_PREFIX,
    manifestVersion: params.manifestVersion,
    manifestPath: CLI_MANIFEST_PATH,
    isOnMain: params.isOnMain,
  });
  const registryFailure = findRegistryFailure(validation.version, params.registryStatus);

  if (!validation.isReleasable)
  {
    const failures = registryFailure === null ? validation.failures : [...validation.failures, registryFailure];

    return { isReleasable: false, failures: failures };
  }

  if (registryFailure !== null)
  {
    return { isReleasable: false, failures: [registryFailure] };
  }

  // npm installs latest when no version is named, so a prerelease never takes it. A version as semver prints it,
  // without build metadata, holds a hyphen only before its prerelease part.
  const distTag: DistTag = validation.version.includes('-') ? 'next' : 'latest';

  return { isReleasable: true, distTag: distTag };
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
    case 'registry-status':
      return `The read of rattlebell@${failure.version} from the registry gave the status ${failure.status}.`;
    case 'registry-no-answer':
      return `The read of rattlebell@${failure.version} from the registry gave no answer.`;
  }
};
