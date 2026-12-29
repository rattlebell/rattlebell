import type { ReleaseTagCheckReport } from '@rattlebell/release/check-tag-script';

import { join } from 'node:path';

import { readScriptArguments } from '@rattlebell/release/check-script';
import { reportReleaseTagCheck } from '@rattlebell/release/check-tag-script';
import { isHeadOnMain } from '@rattlebell/release/main-branch';
import { loadManifestVersion } from '@rattlebell/release/manifest-version';
import { releaseTagToVersion } from '@rattlebell/release/release-tag';

import { loadChangelog } from './checkout.ts';
import { CLI_RELEASE_TAG_PREFIX, formatNpmReleaseTagFailure, validateNpmReleaseTag } from './npm-release-tag.ts';

// null when the registry gave no answer.
const fetchRegistryStatus = async (version: string): Promise<number | null> =>
{
  try
  {
    const response = await fetch(`https://registry.npmjs.org/rattlebell/${encodeURIComponent(version)}`);
    await response.body?.cancel();

    return response.status;
  }
  catch
  {
    return null;
  }
};

const [tag] = readScriptArguments('apps/cli/release/check-tag.ts', ['tag']);

const validation = validateNpmReleaseTag({
  tag: tag,
  manifestVersion: await loadManifestVersion(join(import.meta.dirname, '..', 'package.json')),
  isOnMain: isHeadOnMain(),
  registryStatus: await fetchRegistryStatus(releaseTagToVersion(tag, CLI_RELEASE_TAG_PREFIX)),
  changelog: await loadChangelog(),
});

const report: ReleaseTagCheckReport = validation.isReleasable
  ? { isReleasable: true, stepOutputs: { 'version': validation.version, 'dist-tag': validation.distTag } }
  : { isReleasable: false, failureLines: validation.failures.map(formatNpmReleaseTagFailure) };

await reportReleaseTagCheck(report);
