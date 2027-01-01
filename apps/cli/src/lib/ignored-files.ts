import { hasSucceeded } from '@rattlebell/child-process/child-process';

import { runGitCommand } from './git-command.ts';

// Those of the paths, relative to the folder, that Git ignores and does not track, in their order. None also where Git
// cannot say, such as without a repository, since the answer serves a hint alone.
export const listIgnoredFiles = async (params: {
  folderPath: string;
  paths: string[];
  env: Record<string, string>;
}): Promise<string[]> =>
{
  // Git ends with 1 where it ignores none.
  const run = await runGitCommand(params, {
    name: 'check-ignore',
    arguments: ['--stdin', '-z'],
    // Behind ./ a name that starts with a colon is no pathspec. Git answers each path as it got it.
    inputText: params.paths.map((path) => `./${path}\0`).join(''),
  });

  if (!hasSucceeded(run.outcome))
  {
    return [];
  }

  const ignored = new Set(run.outputText.split('\0'));

  return params.paths.filter((path) => ignored.has(`./${path}`));
};
