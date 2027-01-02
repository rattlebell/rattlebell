import type { Recipe, ToolStart } from './recipe.ts';

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { describe, expect, it } from 'vitest';

import { imageCases } from './image-cases.ts';
import { checkerWorkFolderPath } from './image-commands.ts';
import { buildRecipe, findDroppedCaseNames, recipeSchema } from './recipe.ts';
import { runnerCases } from './runner-cases.ts';
import { recordToolStarts } from './tool-starts.ts';

const loadRecordedRecipe = async (): Promise<Recipe> =>
{
  return recipeSchema.parse(JSON.parse(await readFile(join(import.meta.dirname, '..', 'recipe.json'), 'utf8')));
};

const specToolStart: ToolStart = {
  command: ['/usr/bin/python3', '<toolchain>/cargo-rattle', 'prove', '--offline'],
  folderPath: '<work>/proof/project',
  env: { PATH: '<path>' },
  files: [],
};

const specRecipe: Recipe = {
  recipe: computeIntegrity(new TextEncoder().encode('a recipe')),
  imageCases: ['image-case'],
  runnerCases: ['runner-case-one', 'runner-case-two'],
  retiredCases: ['retired-case'],
};

const buildSpecRecipe = (
  changes: { workFolderPath?: string; toolStarts?: ToolStart[]; runnerCaseNames?: string[]; recorded?: Recipe; } = {},
): Recipe =>
{
  return buildRecipe({
    recorded: changes.recorded ?? specRecipe,
    workFolderPath: changes.workFolderPath ?? checkerWorkFolderPath,
    toolStarts: changes.toolStarts ?? [specToolStart],
    imageCaseNames: specRecipe.imageCases,
    runnerCaseNames: changes.runnerCaseNames ?? specRecipe.runnerCases,
  });
};

describe('recipe.json', () =>
{
  it('holds the recipe of what the checker hands the tool and of the names of its cases', async () =>
  {
    const recipe = buildRecipe({
      recorded: await loadRecordedRecipe(),
      workFolderPath: checkerWorkFolderPath,
      toolStarts: await recordToolStarts(),
      imageCaseNames: Object.keys(imageCases),
      runnerCaseNames: Object.keys(runnerCases),
    });

    await expect(`${JSON.stringify(recipe, null, 2)}\n`).toMatchFileSnapshot('../recipe.json');
  });
});

describe('buildRecipe', () =>
{
  it('answers the same value for the same content, whatever the order of the names and the value before', () =>
  {
    const recipe = buildSpecRecipe();

    expect(buildSpecRecipe({ recorded: recipe, runnerCaseNames: specRecipe.runnerCases.toReversed() })).toEqual(recipe);
  });

  it('changes the value when the folder that <work> stands for changes', () =>
  {
    const recipe = buildSpecRecipe({ workFolderPath: '/home/checker/other' });

    expect(recipe.recipe).not.toBe(buildSpecRecipe().recipe);
  });

  it('changes the value for one argument less', () =>
  {
    const toolStart = { ...specToolStart, command: specToolStart.command.slice(0, -1) };

    expect(buildSpecRecipe({ toolStarts: [toolStart] }).recipe).not.toBe(buildSpecRecipe().recipe);
  });

  it('changes the value for one case more', () =>
  {
    const recipe = buildSpecRecipe({ runnerCaseNames: [...specRecipe.runnerCases, 'runner-case-three'] });

    expect(recipe.recipe).not.toBe(buildSpecRecipe().recipe);
    expect(recipe.retiredCases).toEqual(['retired-case']);
  });

  it('retires a case that went away, and changes the value for it', () =>
  {
    const recipe = buildSpecRecipe({ runnerCaseNames: ['runner-case-one'] });

    expect(recipe).toMatchObject({
      runnerCases: ['runner-case-one'],
      retiredCases: ['retired-case', 'runner-case-two'],
    });
    expect(recipe.recipe).not.toBe(buildSpecRecipe().recipe);
  });

  it.each([
    { title: 'a retired name that is live again', recorded: specRecipe, name: 'retired-case' },
    {
      title: 'a runner case with the name of an image case',
      recorded: { ...specRecipe, imageCases: [] },
      name: 'image-case',
    },
    {
      title: 'a name that changed its map',
      recorded: { ...specRecipe, imageCases: ['image-case', 'moved-case'] },
      name: 'moved-case',
    },
  ])('throws for $title', (testCase) =>
  {
    const runnerCaseNames = [...specRecipe.runnerCases, testCase.name];

    expect(() => buildSpecRecipe({ recorded: testCase.recorded, runnerCaseNames: runnerCaseNames })).toThrow(
      `A case takes a name no other case has or had, so give it another: ${testCase.name}.`,
    );
  });
});

describe('findDroppedCaseNames', () =>
{
  it.each([
    { title: 'a live name that is lost', changes: { runnerCases: ['runner-case-one'] }, names: ['runner-case-two'] },
    {
      title: 'no live name that is retired',
      changes: { runnerCases: ['runner-case-one'], retiredCases: ['retired-case', 'runner-case-two'] },
      names: [],
    },
    {
      title: 'a live name that changed its map',
      changes: { imageCases: [], runnerCases: ['image-case', 'runner-case-one', 'runner-case-two'] },
      names: ['image-case'],
    },
    { title: 'a retired name that is lost', changes: { retiredCases: [] }, names: ['retired-case'] },
    {
      title: 'a retired name that is live again',
      changes: { imageCases: ['image-case', 'retired-case'], retiredCases: [] },
      names: ['retired-case'],
    },
  ])('answers $title', (testCase) =>
  {
    expect(findDroppedCaseNames(specRecipe, { ...specRecipe, ...testCase.changes })).toEqual(testCase.names);
  });
});
