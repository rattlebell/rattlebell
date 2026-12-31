import type { Version } from '@rattlebell/contract/versions';
import type { ReleaseTagCheckReport } from '@rattlebell/release/check-tag-script';

import { join } from 'node:path';

import { isPrerelease, versionSchema } from '@rattlebell/contract/versions';
import { readScriptArguments } from '@rattlebell/release/check-script';
import { reportReleaseTagCheck } from '@rattlebell/release/check-tag-script';
import { isHeadOnMain } from '@rattlebell/release/main-branch';
import { loadManifestVersion } from '@rattlebell/release/manifest-version';
import { releaseTagToVersion } from '@rattlebell/release/release-tag';

import { NPM_DIST_TAGS_URL } from '../src/update-notice/notice.ts';
import { npmDistTagsSchema } from '../src/update-notice/rules.ts';
import { loadChangelog } from './checkout.ts';
import { CLI_RELEASE_TAG_PREFIX, formatNpmReleaseTagFailure, validateNpmReleaseTag } from './npm-release-tag.ts';

// null when the registry gave no answer.
const fetchRegistryStatus = async (version: string): Promise<number | null> =>
{
  try
  {
    const response = await fetch(`https://registry.npmjs.org/rattlebell/${encodeURIComponent(version)}`, {
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();

    return response.status;
  }
  catch
  {
    return null;
  }
};

const fetchLatest = async (): Promise<Version | null> =>
{
  try
  {
    const response = await fetch(NPM_DIST_TAGS_URL, { signal: AbortSignal.timeout(10_000) });

    if (!response.ok)
    {
      await response.body?.cancel();

      return null;
    }

    return npmDistTagsSchema.parse(await response.json()).latest;
  }
  catch
  {
    return null;
  }
};

const [tag] = readScriptArguments('apps/cli/release/check-tag.ts', ['tag']);
const version = releaseTagToVersion(tag, CLI_RELEASE_TAG_PREFIX);
const registryStatus = await fetchRegistryStatus(version);
// The validation refuses a tag that names no version, whatever latest is.
const parsedVersion = versionSchema.safeParse(version);
const isNewRelease = registryStatus === 404 && parsedVersion.success && !isPrerelease(parsedVersion.data);
const latest = isNewRelease ? await fetchLatest() : null;

const validation = validateNpmReleaseTag({
  tag: tag,
  manifestVersion: await loadManifestVersion(join(import.meta.dirname, '..', 'package.json')),
  isOnMain: isHeadOnMain(),
  registryStatus: registryStatus,
  latest: latest,
  changelog: await loadChangelog(),
});

const report: ReleaseTagCheckReport = validation.isReleasable
  ? {
    isReleasable: true,
    stepOutputs: { 'version': validation.version, 'dist-tag': validation.distTag, 'previous-latest': latest ?? '' },
  }
  : { isReleasable: false, failureLines: validation.failures.map(formatNpmReleaseTagFailure) };

await reportReleaseTagCheck(report);
