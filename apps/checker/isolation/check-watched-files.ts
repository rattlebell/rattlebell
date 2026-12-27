import type { Recipe } from './recipe.ts';

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import { formatWorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

import { recipeSchema } from './recipe.ts';
import { findAddedLines, findWatchFaults, RECIPE_PATH, STILL_VALID_PATH } from './watched-files.ts';

const rootFolderPath = join(import.meta.dirname, '../../..');

const runGit = (gitArguments: string[]): string =>
{
  return execFileSync('git', gitArguments, { cwd: rootFolderPath, encoding: 'utf8' });
};

// null where the commit holds no such file, for which git show ends with the same status as for any other fault.
const loadCommittedText = (commit: string, path: string): string | null =>
{
  if (runGit(['ls-tree', '--name-only', commit, '--', path]) === '')
  {
    return null;
  }

  return runGit(['show', `${commit}:${path}`]);
};

const loadCommittedRecipe = (commit: string): Recipe | null =>
{
  const text = loadCommittedText(commit, RECIPE_PATH);

  return text === null ? null : recipeSchema.parse(JSON.parse(text));
};

const base = process.argv[2];

if (base === undefined || process.argv.length !== 3)
{
  throw new Error('Run it as node apps/checker/isolation/check-watched-files.ts <base>.');
}

const baseCommit = runGit(['merge-base', base, 'HEAD']).trim();
const headRecipe = loadCommittedRecipe('HEAD');

if (headRecipe === null)
{
  throw new Error(`HEAD holds no ${RECIPE_PATH}.`);
}

// Without the renames, a file that moved away shows under its old path too.
const changedPaths = runGit(['diff', '--name-only', '--no-renames', '-z', baseCommit, 'HEAD'])
  .split('\0')
  .filter((path) => path !== '');
const faults = findWatchFaults({
  changedPaths: changedPaths,
  addedLines: findAddedLines(
    loadCommittedText(baseCommit, STILL_VALID_PATH) ?? '',
    loadCommittedText('HEAD', STILL_VALID_PATH) ?? '',
  ),
  baseRecipe: loadCommittedRecipe(baseCommit),
  headRecipe: headRecipe,
});

for (const fault of faults)
{
  console.log(formatWorkflowAnnotation('error', fault));
}

if (faults.length > 0)
{
  process.exitCode = 1;
}
else
{
  console.log(`The watched files of the checker hold for ${changedPaths.length} changed paths since ${baseCommit}.`);
}
