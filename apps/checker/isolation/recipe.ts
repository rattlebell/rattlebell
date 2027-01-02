import type { Integrity } from '@rattlebell/contract/versions';

import { computeJsonIntegrity } from '@rattlebell/archive/integrity';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { integritySchema } from '@rattlebell/contract/versions';
import { z } from 'zod';

// One start of the proof tool as the checker makes it. Placeholders stand in it for the folders of the run and the
// PATH. The variables stand by their name and the files by their path, each in code unit order.
export type ToolStart = {
  command: string[];
  folderPath: string;
  env: Record<string, string>;
  files: ToolStartFile[];
};

export type ToolStartFile = {
  path: string;
  integrity: Integrity;
};

const caseNamesSchema = z.array(z.string());

// The file recipe.json. The names stand beside the value they went into, since a dropped case shows only against the
// names recorded before.
export const recipeSchema = z.strictObject({
  recipe: integritySchema,
  imageCases: caseNamesSchema,
  runnerCases: caseNamesSchema,
  retiredCases: caseNamesSchema,
});

export type Recipe = z.infer<typeof recipeSchema>;

// A case takes a name no other case has or had, and a recorded name that is live no more moves to the retired ones, so
// the value from before a case never comes back.
export const buildRecipe = (params: {
  recorded: Recipe;
  workFolderPath: string;
  toolStarts: ToolStart[];
  imageCaseNames: string[];
  runnerCaseNames: string[];
}): Recipe =>
{
  const liveNames = [...params.imageCaseNames, ...params.runnerCaseNames];
  const namesClosedToImageCases = [
    ...params.runnerCaseNames,
    ...params.recorded.runnerCases,
    ...params.recorded.retiredCases,
  ];
  const namesClosedToRunnerCases = [...params.recorded.imageCases, ...params.recorded.retiredCases];
  const takenNames = [
    ...params.imageCaseNames.filter((name) => namesClosedToImageCases.includes(name)),
    ...params.runnerCaseNames.filter((name) => namesClosedToRunnerCases.includes(name)),
  ];

  if (takenNames.length > 0)
  {
    const listedNames = [...new Set(takenNames)].join(', ');

    throw new Error(`A case takes a name no other case has or had, so give it another: ${listedNames}.`);
  }

  const recordedNames = [...params.recorded.imageCases, ...params.recorded.runnerCases];
  const droppedNames = recordedNames.filter((name) => !liveNames.includes(name));
  const names = {
    imageCases: params.imageCaseNames.toSorted(compareCodeUnits),
    runnerCases: params.runnerCaseNames.toSorted(compareCodeUnits),
    retiredCases: [...params.recorded.retiredCases, ...droppedNames].toSorted(compareCodeUnits),
  };

  // The tool starts use <work> in place of each temporary folder. The path it stands for in the image matters too.
  const recipe = computeJsonIntegrity({
    ...names,
    workFolderPath: params.workFolderPath,
    toolStarts: params.toolStarts,
  });

  return { recipe: recipe, ...names };
};

// The names a hand edit of recipe.json lost: a live one of the base must be live in the same map of the head or retired
// there, and a retired one still retired.
export const findDroppedCaseNames = (base: Recipe, head: Recipe): string[] =>
{
  const headImageNames = [...head.imageCases, ...head.retiredCases];
  const headRunnerNames = [...head.runnerCases, ...head.retiredCases];

  return [
    ...base.imageCases.filter((name) => !headImageNames.includes(name)),
    ...base.runnerCases.filter((name) => !headRunnerNames.includes(name)),
    ...base.retiredCases.filter((name) => !head.retiredCases.includes(name)),
  ];
};
