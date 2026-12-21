import { spawnSync } from 'node:child_process';

// Reads the checkout of the current working directory, against the main branch as last fetched.
export const isHeadOnMain = (): boolean =>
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
