import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';

import { isHeadOnMain } from '@rattlebell/release/main-branch';
import { loadManifestVersion } from '@rattlebell/release/manifest-version';
import { releaseTagToVersion } from '@rattlebell/release/release-tag';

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

const tag = process.argv[2];

if (tag === undefined || process.argv.length !== 3)
{
  throw new Error('Run it as node apps/cli/release/check-tag.ts <tag>.');
}

const validation = validateNpmReleaseTag({
  tag: tag,
  manifestVersion: await loadManifestVersion(join(import.meta.dirname, '..', 'package.json')),
  isOnMain: isHeadOnMain(),
  registryStatus: await fetchRegistryStatus(releaseTagToVersion(tag, CLI_RELEASE_TAG_PREFIX)),
});

if (validation.isReleasable)
{
  const outputPath = process.env['GITHUB_OUTPUT'];

  if (outputPath === undefined)
  {
    throw new Error('GITHUB_OUTPUT names no file for the step output.');
  }

  await appendFile(outputPath, `dist-tag=${validation.distTag}\n`);
}
else
{
  for (const failure of validation.failures)
  {
    console.log(`::error::${formatNpmReleaseTagFailure(failure)}`);
  }

  process.exitCode = 1;
}
