import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { integritySchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { Recipe } from './recipe.ts';

import { findAddedLines, findWatchFaults, watchedPaths, watchExemptions } from './watched-files.ts';

const rootFolderPath = join(import.meta.dirname, '../../..');

const USER_PATH = 'apps/checker/src/checker/user.ts';

const recordedRecipe: Recipe = {
  recipe: integritySchema.parse(`sha256-${'A'.repeat(43)}=`),
  imageCases: ['drops-every-group'],
  runnerCases: ['takes-no-link'],
  retiredCases: ['takes-no-folder'],
};

const changedRecipe: Recipe = { ...recordedRecipe, recipe: integritySchema.parse(`sha256-${'B'.repeat(43)}=`) };

const findSpecFaults = (params: Partial<Parameters<typeof findWatchFaults>[0]>): string[] =>
{
  return findWatchFaults({
    changedPaths: [],
    addedLines: [],
    baseRecipe: recordedRecipe,
    headRecipe: recordedRecipe,
    ...params,
  });
};

describe('findWatchFaults', () =>
{
  it.each([
    USER_PATH,
    'apps/checker/Dockerfile',
    'apps/checker/isolation/watched-files.ts',
    'apps/checker/src/a-new-file.ts',
    'apps/checker/src/a-new-file.fixtures.ts',
    'apps/checker/src/artifact-entry/handed-artifacts.ts',
    'apps/checker/src/artifact-entry/load-handed-entries.ts',
    'apps/checker/src/artifact-entry/plan-check-entry.ts',
    'apps/checker/src/check/prove-check.ts',
    'apps/checker/src/check/prover-input.ts',
    'apps/checker/src/check/taken-entries.ts',
    'apps/checker/isolation/recipe.spec.ts',
    'packages/child-process/src/child-process.ts',
    'packages/child-process/src/interrupt.ts',
    'packages/proof-system/src/cargo-rattle/take-crates.py',
  ])('asks for a reason where %s changed and the recipe did not', (path) =>
  {
    expect(findSpecFaults({ changedPaths: [path] })).toEqual([
      expect.stringContaining(`the line "${path}: <why the results from before stay valid>"`),
    ]);
  });

  it.each([
    'README.md',
    'apps/checker/Dockerfile.md',
    'apps/checker/build.ts',
    'apps/checker/isolation/still-valid.md',
    'apps/checker/src/a-new-file.spec.ts',
    'apps/checker/src/checker/a-new-file.spec.ts',
    'apps/checker/src/run-platform-check.ts',
    'packages/child-process/src/child-process.spec.ts',
  ])('asks for nothing where %s changed', (path) =>
  {
    expect(findSpecFaults({ changedPaths: [path] })).toEqual([]);
  });

  it('takes an added line that names the file with a reason', () =>
  {
    const faults = findSpecFaults({
      changedPaths: [USER_PATH],
      addedLines: ['', `${USER_PATH}: a comment alone changed`],
    });

    expect(faults).toEqual([]);
  });

  it.each([
    { name: 'without a reason', line: `${USER_PATH}: ` },
    { name: 'of another file', line: 'apps/checker/src/checker/log.ts: a comment alone changed' },
    { name: 'of another form', line: `- ${USER_PATH}: a comment alone changed` },
  ])('takes no line $name', ({ line }) =>
  {
    expect(findSpecFaults({ changedPaths: [USER_PATH], addedLines: [line] })).toHaveLength(1);
  });

  it('asks for a line of each file on its own', () =>
  {
    const faults = findSpecFaults({
      changedPaths: ['apps/checker/Dockerfile', USER_PATH],
      addedLines: ['apps/checker/Dockerfile: a comment alone changed'],
    });

    expect(faults).toEqual([expect.stringContaining(USER_PATH)]);
  });

  it.each([
    { name: 'its value changed', baseRecipe: recordedRecipe },
    { name: 'the base holds none', baseRecipe: null },
  ])('asks for no line where $name', ({ baseRecipe }) =>
  {
    const faults = findSpecFaults({ changedPaths: [USER_PATH], baseRecipe: baseRecipe, headRecipe: changedRecipe });

    expect(faults).toEqual([]);
  });

  it('names a case the recipe lost, a changed value or not', () =>
  {
    const faults = findSpecFaults({ headRecipe: { ...changedRecipe, runnerCases: [], retiredCases: [] } });

    expect(faults).toEqual([
      expect.stringContaining('lost the case takes-no-link'),
      expect.stringContaining('lost the case takes-no-folder'),
    ]);
  });
});

describe('findAddedLines', () =>
{
  it('answers a new line and one that stands once more, and none that moved', () =>
  {
    expect(findAddedLines('first\nsecond\nthird', 'third\nfirst\nfourth\nfirst\nsecond')).toEqual(['first', 'fourth']);
  });
});

describe('the lists of the watch', () =>
{
  it.each([...watchedPaths, ...watchExemptions.flatMap((exemption) => exemption.paths)])(
    'name %s, which stands in the tree',
    (path) =>
    {
      expect(existsSync(join(rootFolderPath, path))).toBe(true);
    },
  );
});
