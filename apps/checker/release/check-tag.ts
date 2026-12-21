import { join } from 'node:path';

import { isHeadOnMain } from '@rattlebell/release/main-branch';
import { loadManifestVersion } from '@rattlebell/release/manifest-version';
import { formatReleaseTagFailure, validateReleaseTag } from '@rattlebell/release/release-tag';

const tag = process.argv[2];

if (tag === undefined || process.argv.length !== 3)
{
  throw new Error('Run it as node apps/checker/release/check-tag.ts <tag>.');
}

const validation = validateReleaseTag({
  tag: tag,
  prefix: 'checker-v',
  manifestVersion: await loadManifestVersion(join(import.meta.dirname, '..', 'package.json')),
  manifestPath: 'apps/checker/package.json',
  isOnMain: isHeadOnMain(),
});

if (validation.isReleasable)
{
  console.log(validation.version);
}
else
{
  for (const failure of validation.failures)
  {
    console.log(`::error::${formatReleaseTagFailure(failure)}`);
  }

  process.exitCode = 1;
}
