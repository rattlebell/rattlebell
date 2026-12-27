import type { Integrity } from '@rattlebell/contract/versions';

import { computeIntegrity } from '@rattlebell/archive/integrity';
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

const getLiveCaseNames = (recipe: Pick<Recipe, 'imageCases' | 'runnerCases'>): string[] =>
{
  return [...recipe.imageCases, ...recipe.runnerCases];
};

const hashRecipeContent = (content: Omit<Recipe, 'recipe'> & { toolStarts: ToolStart[]; }): Integrity =>
{
  return computeIntegrity(new TextEncoder().encode(JSON.stringify(content)));
};

// A recorded name that is live no more moves to the retired ones, so the value from before the case never comes back.
export const buildRecipe = (params: {
  recorded: Recipe;
  toolStarts: ToolStart[];
  imageCaseNames: string[];
  runnerCaseNames: string[];
}): Recipe =>
{
  const liveNames = [...params.imageCaseNames, ...params.runnerCaseNames];
  const revivedNames = params.recorded.retiredCases.filter((name) => liveNames.includes(name));

  if (revivedNames.length > 0)
  {
    throw new Error(`A retired name of a case names no new one, so give it another: ${revivedNames.join(', ')}.`);
  }

  const droppedNames = getLiveCaseNames(params.recorded).filter((name) => !liveNames.includes(name));
  const names = {
    imageCases: params.imageCaseNames.toSorted(compareCodeUnits),
    runnerCases: params.runnerCaseNames.toSorted(compareCodeUnits),
    retiredCases: [...params.recorded.retiredCases, ...droppedNames].toSorted(compareCodeUnits),
  };

  return { recipe: hashRecipeContent({ ...names, toolStarts: params.toolStarts }), ...names };
};

// The names a hand edit of recipe.json lost: a live one of the base must be live or retired in the head, and a retired
// one still retired.
export const findDroppedCaseNames = (base: Recipe, head: Recipe): string[] =>
{
  const headNames = [...getLiveCaseNames(head), ...head.retiredCases];

  return [
    ...getLiveCaseNames(base).filter((name) => !headNames.includes(name)),
    ...base.retiredCases.filter((name) => !head.retiredCases.includes(name)),
  ];
};
