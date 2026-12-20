import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { MergedPullRequest } from './changelog.ts';

import { mergeLogArguments, parseMergeLog } from './changelog.ts';

const cliFolder = join(import.meta.dirname, '..');
const changelogPath = join(cliFolder, 'CHANGELOG.md');

export const loadChangelog = async (): Promise<string> =>
{
  return await readFile(changelogPath, 'utf8');
};

export const saveChangelog = async (changelog: string): Promise<void> =>
{
  await writeFile(changelogPath, changelog);
};

// The newest first.
export const loadMergedPullRequests = (): MergedPullRequest[] =>
{
  return parseMergeLog(execFileSync('git', mergeLogArguments, { cwd: cliFolder, encoding: 'utf8' }));
};
