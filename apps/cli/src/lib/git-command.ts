import type { ChildProcessTimeout, GatheredChildProcess } from '@rattlebell/child-process/child-process';

import { buildChildProcessEnv, gatherChildProcess } from '@rattlebell/child-process/child-process';

// Git answers from the disk alone; one that hangs, such as on a network share, must not hold the command.
const gitTimeout: ChildProcessTimeout = { afterMs: 30_000, graceMs: 1000 };

export type GitPlace = {
  folderPath: string;
  env: Record<string, string>;
};

export type GitCommand = {
  name: 'rev-parse' | 'cat-file' | 'ls-tree' | 'check-ignore';
  arguments: string[];
  inputText?: string;
};

// Git reads these before the folder it runs in. A hook of git sets GIT_DIR alone, and then takes the folder for the top
// of the repository.
const repositoryVariableNames = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR'];

const removeRepositoryVariables = (env: Record<string, string>): Record<string, string> =>
{
  return Object.fromEntries(Object.entries(env).filter(([name]) => !repositoryVariableNames.includes(name)));
};

export const runGitCommand = (place: GitPlace, command: GitCommand): Promise<GatheredChildProcess> =>
{
  return gatherChildProcess({
    // The configuration of a repository can name a program that git starts when it reads the index.
    command: ['git', '-c', 'core.fsmonitor=false', command.name, ...command.arguments],
    folderPath: place.folderPath,
    env: {
      ...removeRepositoryVariables(buildChildProcessEnv(place.env)),
      // The untranslated messages.
      LC_ALL: 'C',
      // A partial clone would download a missing object into the repository.
      GIT_NO_LAZY_FETCH: '1',
      GIT_OPTIONAL_LOCKS: '0',
    },
    timeout: gitTimeout,
    ...(command.inputText === undefined ? {} : { inputText: command.inputText }),
  });
};
