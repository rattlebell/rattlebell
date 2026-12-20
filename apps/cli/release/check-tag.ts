import { spawnSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';

import { loadCliVersion } from '../src/cli-version.ts';
import { loadChangelog } from './checkout.ts';
import { formatReleaseTagFailure, releaseTagToVersion, validateReleaseTag } from './tag.ts';

const isHeadOnMain = (): boolean =>
{
  const mergeBase = spawnSync('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/main'], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  if (mergeBase.status === 0)
  {
    return true;
  }

  if (mergeBase.status === 1)
  {
    return false;
  }

  throw new Error(`git merge-base --is-ancestor HEAD origin/main ended with the status ${mergeBase.status}.`);
};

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

const validation = validateReleaseTag({
  tag: tag,
  manifestVersion: await loadCliVersion(),
  isOnMain: isHeadOnMain(),
  registryStatus: await fetchRegistryStatus(releaseTagToVersion(tag)),
  changelog: await loadChangelog(),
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
    console.log(`::error::${formatReleaseTagFailure(failure)}`);
  }

  process.exitCode = 1;
}
