import type { Version } from '@rattlebell/contract/versions';

import { versionSchema } from '@rattlebell/contract/versions';

import { hasChangelogSection } from './changelog.ts';

export type DistTag = 'latest' | 'next';

export type ReleaseTagFailureVersionMismatch = {
  reason: 'version-mismatch';
  tag: string;
  version: string;
  manifestVersion: string;
};

export type ReleaseTagFailureNotOnMain = {
  reason: 'not-on-main';
  tag: string;
};

export type ReleaseTagFailureVersionNotAsPrinted = {
  reason: 'version-not-as-printed';
  version: string;
};

export type ReleaseTagFailureAlreadyPublished = {
  reason: 'already-published';
  version: string;
};

export type ReleaseTagFailureRegistryStatus = {
  reason: 'registry-status';
  version: string;
  status: number;
};

export type ReleaseTagFailureRegistryNoAnswer = {
  reason: 'registry-no-answer';
  version: string;
};

export type ReleaseTagFailureChangelogSectionMissing = {
  reason: 'changelog-section-missing';
  version: string;
};

export type ReleaseTagFailure =
  | ReleaseTagFailureVersionMismatch
  | ReleaseTagFailureNotOnMain
  | ReleaseTagFailureVersionNotAsPrinted
  | ReleaseTagFailureAlreadyPublished
  | ReleaseTagFailureRegistryStatus
  | ReleaseTagFailureRegistryNoAnswer
  | ReleaseTagFailureChangelogSectionMissing;

export type ReleaseTagValidationReleasable = {
  isReleasable: true;
  distTag: DistTag;
};

export type ReleaseTagValidationRefused = {
  isReleasable: false;
  failures: ReleaseTagFailure[];
};

export type ReleaseTagValidation = ReleaseTagValidationReleasable | ReleaseTagValidationRefused;

const HTTP_STATUS_OK = 200;
const HTTP_STATUS_NOT_FOUND = 404;

export const releaseTagToVersion = (tag: string): string =>
{
  return tag.replace(/^cli-v/u, '');
};

// npm publishes a version as semver prints it, without a leading v and without build metadata, and a read of the
// registry matches only that form, so any other spelling fails before the read could miss it.
const parseVersionAsPrinted = (version: string): Version | null =>
{
  const parsed = versionSchema.safeParse(version);

  return parsed.success ? parsed.data : null;
};

const findRegistryFailure = (version: string, registryStatus: number | null): ReleaseTagFailure | null =>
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

const findReleaseTagFailures = (params: {
  tag: string;
  version: string;
  parsedVersion: Version | null;
  manifestVersion: string;
  isOnMain: boolean;
  registryStatus: number | null;
  changelog: string;
}): ReleaseTagFailure[] =>
{
  const failures: ReleaseTagFailure[] = [];

  if (params.version !== params.manifestVersion)
  {
    failures.push({
      reason: 'version-mismatch',
      tag: params.tag,
      version: params.version,
      manifestVersion: params.manifestVersion,
    });
  }

  if (!params.isOnMain)
  {
    failures.push({ reason: 'not-on-main', tag: params.tag });
  }

  if (params.parsedVersion === null)
  {
    failures.push({ reason: 'version-not-as-printed', version: params.version });
  }

  const registryFailure = findRegistryFailure(params.version, params.registryStatus);

  if (registryFailure !== null)
  {
    failures.push(registryFailure);
  }

  if (!hasChangelogSection(params.changelog, params.version))
  {
    failures.push({ reason: 'changelog-section-missing', version: params.version });
  }

  return failures;
};

// registryStatus is the HTTP status of a read of rattlebell@<version> from the registry, null when it gave no answer,
// and changelog the text of apps/cli/CHANGELOG.md.
export const validateReleaseTag = (params: {
  tag: string;
  manifestVersion: string;
  isOnMain: boolean;
  registryStatus: number | null;
  changelog: string;
}): ReleaseTagValidation =>
{
  const version = releaseTagToVersion(params.tag);
  const parsedVersion = parseVersionAsPrinted(version);
  const failures = findReleaseTagFailures({
    tag: params.tag,
    version: version,
    parsedVersion: parsedVersion,
    manifestVersion: params.manifestVersion,
    isOnMain: params.isOnMain,
    registryStatus: params.registryStatus,
    changelog: params.changelog,
  });

  if (failures.length > 0)
  {
    return { isReleasable: false, failures: failures };
  }

  if (parsedVersion === null)
  {
    throw new Error(`The version ${version} passed the validation unparsed.`);
  }

  // npm installs latest when no version is named, so a prerelease never takes it. A version as semver prints it,
  // without build metadata, holds a hyphen only before its prerelease part.
  const distTag: DistTag = parsedVersion.includes('-') ? 'next' : 'latest';

  return { isReleasable: true, distTag: distTag };
};

export const formatReleaseTagFailure = (failure: ReleaseTagFailure): string =>
{
  switch (failure.reason)
  {
    case 'version-mismatch':
      return `The tag ${failure.tag} names the version ${failure.version}, but apps/cli/package.json holds ${failure.manifestVersion}.`;
    case 'not-on-main':
      return `The commit of the tag ${failure.tag} is not part of main.`;
    case 'version-not-as-printed':
      return `The version ${failure.version} is no semantic version as npm publishes it: no leading v, no build metadata.`;
    case 'already-published':
      return `npm already holds rattlebell@${failure.version}.`;
    case 'registry-status':
      return `The read of rattlebell@${failure.version} from the registry gave the status ${failure.status}.`;
    case 'registry-no-answer':
      return `The read of rattlebell@${failure.version} from the registry gave no answer.`;
    case 'changelog-section-missing':
      return `apps/cli/CHANGELOG.md holds no section of the version ${failure.version}.`;
  }
};
