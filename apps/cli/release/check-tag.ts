import { spawnSync } from 'node:child_process';
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { formatReleaseTagFailure, releaseTagToVersion, validateReleaseTag } from './tag.ts';

const loadManifestVersion = async (): Promise<string> =>
{
  const manifestPath = join(import.meta.dirname, '..', 'package.json');
  const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));

  if (
    typeof manifest !== 'object' || manifest === null || !('version' in manifest)
    || typeof manifest.version !== 'string'
  )
  {
    throw new Error(`${manifestPath} holds no version as a string.`);
  }

  return manifest.version;
};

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
  manifestVersion: await loadManifestVersion(),
  isOnMain: isHeadOnMain(),
  registryStatus: await fetchRegistryStatus(releaseTagToVersion(tag)),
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
