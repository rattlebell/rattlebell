import type { Version } from '@rattlebell/contract/versions';

import { versionSchema } from '@rattlebell/contract/versions';

export type ReleaseTagFailureVersionMismatch = {
  reason: 'version-mismatch';
  tag: string;
  version: string;
  manifestVersion: string;
  // The package.json as the failure names it, relative to the root of the repository.
  manifestPath: string;
};

export type ReleaseTagFailureNotOnMain = {
  reason: 'not-on-main';
  tag: string;
};

export type ReleaseTagFailureVersionNotAsPrinted = {
  reason: 'version-not-as-printed';
  version: string;
};

export type ReleaseTagFailure =
  | ReleaseTagFailureVersionMismatch
  | ReleaseTagFailureNotOnMain
  | ReleaseTagFailureVersionNotAsPrinted;

type ReleaseTagValidationReleasable = {
  isReleasable: true;
  version: Version;
};

// version is the text the tag names after its prefix, so a caller can still read the version a refused tag names.
type ReleaseTagValidationRefused = {
  isReleasable: false;
  version: string;
  failures: ReleaseTagFailure[];
};

export type ReleaseTagValidation = ReleaseTagValidationReleasable | ReleaseTagValidationRefused;

export const releaseTagToVersion = (tag: string, prefix: string): string =>
{
  return tag.startsWith(prefix) ? tag.slice(prefix.length) : tag;
};

// A registry publishes a version as semver prints it, without a leading v and without build metadata, and a read of
// it matches only that form, so any other spelling fails before the read could miss it.
const parseVersionAsPrinted = (version: string): Version | null =>
{
  const parsed = versionSchema.safeParse(version);

  return parsed.success ? parsed.data : null;
};

const findReleaseTagFailures = (params: {
  tag: string;
  version: string;
  parsedVersion: Version | null;
  manifestVersion: string;
  manifestPath: string;
  isOnMain: boolean;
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
      manifestPath: params.manifestPath,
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

  return failures;
};

// A tag <prefix><version> releases the version its package.json holds, from a commit on main.
export const validateReleaseTag = (params: {
  tag: string;
  prefix: string;
  manifestVersion: string;
  manifestPath: string;
  isOnMain: boolean;
}): ReleaseTagValidation =>
{
  const version = releaseTagToVersion(params.tag, params.prefix);
  const parsedVersion = parseVersionAsPrinted(version);
  const failures = findReleaseTagFailures({
    tag: params.tag,
    version: version,
    parsedVersion: parsedVersion,
    manifestVersion: params.manifestVersion,
    manifestPath: params.manifestPath,
    isOnMain: params.isOnMain,
  });

  if (failures.length > 0)
  {
    return { isReleasable: false, version: version, failures: failures };
  }

  if (parsedVersion === null)
  {
    throw new Error(`The version ${version} passed the validation unparsed.`);
  }

  return { isReleasable: true, version: parsedVersion };
};

export const formatReleaseTagFailure = (failure: ReleaseTagFailure): string =>
{
  switch (failure.reason)
  {
    case 'version-mismatch':
      return `The tag ${failure.tag} names the version ${failure.version}, but ${failure.manifestPath} holds ${failure.manifestVersion}.`;
    case 'not-on-main':
      return `The commit of the tag ${failure.tag} is not part of main.`;
    case 'version-not-as-printed':
      return `The version ${failure.version} is no semantic version as a release takes it: no leading v, no build metadata.`;
  }
};
