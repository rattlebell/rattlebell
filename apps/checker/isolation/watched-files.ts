import type { Recipe } from './recipe.ts';

import { findDroppedCaseNames } from './recipe.ts';

export type WatchExemption = {
  // What holds the files instead of the watch.
  reason: string;
  paths: string[];
};

export const RECIPE_PATH = 'apps/checker/recipe.json';
export const STILL_VALID_PATH = 'apps/checker/isolation/still-valid.md';

// What decides which rights a proof has and what the checker takes from it, from the root of the repository. One that
// ends in a slash stands for all below it, so a new file there is watched until an exemption names it.
export const watchedPaths: string[] = [
  'apps/checker/Dockerfile',
  'apps/checker/isolation/',
  'apps/checker/src/',
  'packages/child-process/src/child-process.ts',
];

// Each file by its exact path, never by a pattern, which would exempt a file nobody has looked at.
export const watchExemptions: WatchExemption[] = [
  {
    reason: 'The cases of the runner hold its order, and the case of the image that runs it holds its drop.',
    paths: ['apps/checker/src/run-platform-check.ts'],
  },
  {
    reason: 'They neither drop rights nor take anything from checker, so the specs of src hold what they do.',
    paths: [
      'apps/checker/src/aws-platform-check-storage.ts',
      'apps/checker/src/check/deadline.ts',
      'apps/checker/src/check/result-document.ts',
      'apps/checker/src/check/versions.ts',
      'apps/checker/src/checker/environment.ts',
      'apps/checker/src/checker/log.ts',
      'apps/checker/src/error-cause.ts',
      'apps/checker/src/load-proving-toolchain.ts',
      'apps/checker/src/platform-check-storage.ts',
      'apps/checker/src/proving-toolchain.ts',
      'apps/checker/src/stdout-log.ts',
    ],
  },
  {
    reason: 'The image holds no spec, so none changes what a proof ran in.',
    paths: [
      'apps/checker/src/aws-platform-check-storage.spec.ts',
      'apps/checker/src/check/deadline.spec.ts',
      'apps/checker/src/check/result-document.spec.ts',
      'apps/checker/src/check/versions.spec.ts',
      'apps/checker/src/checker/environment.spec.ts',
      'apps/checker/src/checker/log.spec.ts',
      'apps/checker/src/checker/user.spec.ts',
      'apps/checker/src/error-cause.spec.ts',
      'apps/checker/src/passwd-entry.spec.ts',
      'apps/checker/src/prove-package.spec.ts',
      'apps/checker/src/proved-program.spec.ts',
      'apps/checker/src/prover-job.spec.ts',
      'apps/checker/src/proving-toolchain.spec.ts',
      'apps/checker/src/run-platform-check.spec.ts',
      'apps/checker/src/toolchain-folder.spec.ts',
    ],
  },
  {
    reason: 'It holds the reasons, which the check of the watched files reads.',
    paths: [STILL_VALID_PATH],
  },
];

const exemptPaths = watchExemptions.flatMap((exemption) => exemption.paths);

const isWatched = (path: string): boolean =>
{
  return !exemptPaths.includes(path)
    && watchedPaths.some((watched) => watched.endsWith('/') ? path.startsWith(watched) : path === watched);
};

const countLine = (lines: string[], line: string): number =>
{
  return lines.filter((candidate) => candidate === line).length;
};

// The lines the head holds more often than the base, so a line that only moved is not among them.
export const findAddedLines = (baseText: string, headText: string): string[] =>
{
  const baseLines = baseText.split('\n');
  const headLines = headText.split('\n');

  return [...new Set(headLines)].filter((line) => countLine(headLines, line) > countLine(baseLines, line));
};

const isReasonFor = (line: string, path: string): boolean =>
{
  const prefix = `${path}: `;

  return line.startsWith(prefix) && line.slice(prefix.length).trim() !== '';
};

const isRecipeChanged = (baseRecipe: Recipe | null, headRecipe: Recipe): boolean =>
{
  return baseRecipe === null || baseRecipe.recipe !== headRecipe.recipe;
};

export const findWatchFaults = (params: {
  changedPaths: string[];
  // Those still-valid.md gained.
  addedLines: string[];
  // null where the base holds no recipe yet.
  baseRecipe: Recipe | null;
  headRecipe: Recipe;
}): string[] =>
{
  const droppedNames = params.baseRecipe === null ? [] : findDroppedCaseNames(params.baseRecipe, params.headRecipe);
  const droppedNameFaults = droppedNames.map((name) =>
  {
    return `${RECIPE_PATH} lost the case ${name}. The name of a case that goes away moves to its retiredCases, where it stays.`;
  });

  if (isRecipeChanged(params.baseRecipe, params.headRecipe))
  {
    return droppedNameFaults;
  }

  const unexplainedPaths = params.changedPaths.filter((path) =>
  {
    return isWatched(path) && !params.addedLines.some((line) => isReasonFor(line, path));
  });

  return [
    ...droppedNameFaults,
    ...unexplainedPaths.map((path) =>
    {
      return `${path} changed and the recipe of the checker did not. Add a case for what changed, or the line "${path}: <why the results from before stay valid>" to ${STILL_VALID_PATH}.`;
    }),
  ];
};
