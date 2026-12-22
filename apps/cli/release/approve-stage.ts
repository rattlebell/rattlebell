import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { loadManifestVersion } from '@rattlebell/release/manifest-version';

import { readProcessEnvironment } from '../src/lib/process-environment.ts';
import { fetchNpmLatestVersion, NPM_DIST_TAGS_URL } from '../src/update-notice/notice.ts';
import { getDistTag } from './npm-release-tag.ts';

const NPM_REQUEST_TIMEOUT_MS = 10_000;
const NPM_POLL_INTERVAL_MS = 5_000;
const NPM_POLL_ATTEMPTS = 60;

const cliFolder = join(import.meta.dirname, '..');

const isLatestOnNpm = async (version: string): Promise<boolean> =>
{
  const latestVersion = await fetchNpmLatestVersion({
    distTagsUrl: NPM_DIST_TAGS_URL,
    env: readProcessEnvironment(),
    signal: AbortSignal.timeout(NPM_REQUEST_TIMEOUT_MS),
  });

  return latestVersion === version;
};

const waitForLatestOnNpm = async (version: string): Promise<void> =>
{
  for (let attempt = 0; attempt < NPM_POLL_ATTEMPTS; attempt += 1)
  {
    if (await isLatestOnNpm(version))
    {
      return;
    }

    await sleep(NPM_POLL_INTERVAL_MS);
  }

  throw new Error(`npm does not serve ${version} as latest. Once it does, run this script again.`);
};

// The command shares the terminal, so pnpm can ask for the stage and the one-time password.
const runInTerminal = (command: string, commandArguments: string[]): void =>
{
  const run = spawnSync(command, commandArguments, { cwd: cliFolder, stdio: 'inherit' });

  if (run.error !== undefined)
  {
    throw run.error;
  }

  if (run.status !== 0)
  {
    throw new Error(`${[command, ...commandArguments].join(' ')} ended with the status ${run.status}.`);
  }
};

const version = await loadManifestVersion(join(cliFolder, 'package.json'));

if (!await isLatestOnNpm(version))
{
  runInTerminal('pnpm', ['stage', 'approve']);
}

// The tap takes no prerelease.
if (getDistTag(version) === 'latest')
{
  await waitForLatestOnNpm(version);
  runInTerminal('gh', ['workflow', 'run', 'update-formula.yml', '--repo', 'rattlebell/homebrew-rattlebell']);
}
