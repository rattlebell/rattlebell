import { execFileSync } from 'node:child_process';
import { realpath } from 'node:fs/promises';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';

import { readProcessEnvironment } from '../lib/process-environment.ts';
import { createTemporaryFolder } from './temporary-folder.ts';

// Git takes its repository from a variable such as GIT_DIR before the folder it runs in, so a spec passes on none of the
// git variables of its own process, and sets the identity of no person and no configuration of the machine.
export const specGitEnvironment: Record<string, string> = {
  ...Object.fromEntries(Object.entries(readProcessEnvironment()).filter(([name]) => !name.startsWith('GIT_'))),
  // Git knows this name on Windows too, and refuses the one Node.js has for the null device there.
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'spec',
  GIT_AUTHOR_EMAIL: 'spec@example.invalid',
  GIT_COMMITTER_NAME: 'spec',
  GIT_COMMITTER_EMAIL: 'spec@example.invalid',
};

export const runSpecGit = (folderPath: string, gitArguments: string[]): string =>
{
  return execFileSync('git', gitArguments, { cwd: folderPath, encoding: 'utf8', env: specGitEnvironment }).trimEnd();
};

// An empty repository on the branch main, whose folder goes with the test.
export const createSpecRepository = async (): Promise<string> =>
{
  const folderPath = await realpath(await createTemporaryFolder());

  // The empty template brings no hook.
  runSpecGit(folderPath, ['init', '--quiet', '--template=']);
  runSpecGit(folderPath, ['symbolic-ref', 'HEAD', 'refs/heads/main']);

  return folderPath;
};

// Commits every file of the working tree, these among them, and answers the full id.
export const createSpecCommit = async (
  repositoryPath: string,
  files: Record<string, string>,
): Promise<string> =>
{
  await writeFolderFiles(repositoryPath, files);
  runSpecGit(repositoryPath, ['add', '--all']);
  runSpecGit(repositoryPath, ['commit', '--quiet', '--message', 'chore: commit of a spec']);

  return runSpecGit(repositoryPath, ['rev-parse', 'HEAD']);
};
