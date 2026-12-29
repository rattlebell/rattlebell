import { describe, expect, it } from 'vitest';

import { parseCheckedLogic, parseKitModuleFolders } from './proof-kit.ts';
import { toolPathSchema } from './tool-places.ts';

const proofKitPath = toolPathSchema.parse('/toolchain/prove');

describe('parseKitModuleFolders', () =>
{
  it('finds each module of the logic in the arguments of the steps, each below the kit', () =>
  {
    const recipe = [
      { label: '//library/core:core', args: ['interface', '--crate-name', 'core'] },
      { args: ['RattleGenerated=logic/generated/src', 'Alloc.antt=library/alloc/proofs/Alloc.antt'] },
      { args: ['RattleGenerated=logic/generated/src', 'RattleCallTable=external/+call_table+call_table/src'] },
    ];

    expect(parseKitModuleFolders(JSON.stringify(recipe), proofKitPath)).toEqual({
      RattleGenerated: '/toolchain/prove/source/logic/generated/src',
      RattleCallTable: '/toolchain/prove/source/external/+call_table+call_table/src',
    });
  });

  it.each([
    'RattleSep=../logic/src',
    'RattleSep=logic/../../src',
    'RattleSep=/logic/src',
    'RattleSep=logic//src',
    'RattleSep=',
    'Rattle/../Sep=logic/src',
    '../RattleSep=logic/src',
  ])('leaves out %s', (argument) =>
  {
    expect(parseKitModuleFolders(JSON.stringify([{ args: [argument] }]), proofKitPath)).toEqual({});
  });

  it.each([null, '', '{}', '[{"args":"RattleSep=logic/sep/src"}]'])('finds none in the text %j', (text) =>
  {
    expect(parseKitModuleFolders(text, proofKitPath)).toEqual({});
  });
});

const logicStep = {
  label: '//bazel:checked_logic',
  mnemonic: 'RattleLogic',
  args: ['logic', '--threads', '12', '--logic', 'std=antt/lib/src', '--logic', 'RattleTrees=logic/trees/src'],
  writes: ['bazel/checked_logic'],
};

describe('parseCheckedLogic', () =>
{
  it('answers the logic of the one step that checks it, each source below the kit', () =>
  {
    const recipeText = JSON.stringify([
      { ...logicStep, label: '//bazel:linux_logic', args: ['--logic', 'linux=other/src'] },
      { ...logicStep, mnemonic: 'RattleHashes', args: ['--logic', 'hashes=other/src'] },
      logicStep,
    ]);

    expect(parseCheckedLogic(recipeText, proofKitPath)).toEqual({
      hashesPath: '/toolchain/prove/logic.hashes',
      checkedLogicPath: '/toolchain/prove/prebuilt/checked_logic',
      sources: [
        { name: 'std', folderPath: '/toolchain/prove/source/antt/lib/src' },
        { name: 'RattleTrees', folderPath: '/toolchain/prove/source/logic/trees/src' },
      ],
    });
  });

  it.each([
    { title: 'the kit has no recipe', recipeText: null },
    { title: 'the recipe is no JSON', recipeText: 'the recipe' },
    { title: 'the recipe has another form', recipeText: '{"steps":[]}' },
    { title: 'the recipe lacks the step', recipeText: '[]' },
    { title: 'the step names no logic', recipeText: JSON.stringify([{ ...logicStep, args: ['logic'] }]) },
  ])('finds no logic where $title', (testCase) =>
  {
    expect(parseCheckedLogic(testCase.recipeText, proofKitPath)).toBeNull();
  });
});
