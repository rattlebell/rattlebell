import type { JoinPath, ToolPath } from './tool-places.ts';

import { RELEASE_PROOF_KIT_FOLDER_PATH } from '@rattlebell/archive/compiler-archive-rules';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { z } from 'zod';

import { joinToolPath } from './tool-places.ts';

// Where the proof kit of a release stands and what lies in it.

export const getProofKitPath = <TPath extends string>(
  toolchainFolderPath: TPath,
  joinPath: JoinPath<TPath>,
): TPath =>
{
  return joinPath(toolchainFolderPath, RELEASE_PROOF_KIT_FOLDER_PATH);
};

// Holds how each part of the kit was made, as a list of the steps with their arguments. Only bell reads it, so the path is
// one of this machine.
export const getRecipePath = (proofKitPath: string, joinPath: JoinPath<string>): string =>
{
  return joinPath(proofKitPath, 'recipe.json');
};

const getKitSourcePath = (proofKitPath: ToolPath, relativePath: string): ToolPath =>
{
  return joinToolPath(proofKitPath, `source/${relativePath}`);
};

// The first two name a step, and only a reader that looks for one step needs them.
const recipeSchema = z.array(z.object({
  mnemonic: z.string().optional(),
  label: z.string().optional(),
  args: z.array(z.string()),
}));

type RecipeStep = z.infer<typeof recipeSchema>[number];

// None for a text of another form, and for null, the text of a kit without a recipe.
const parseRecipeSteps = (recipeText: string | null): RecipeStep[] =>
{
  return recipeText === null ? [] : recipeSchema.safeParse(parseJsonText(recipeText)).data ?? [];
};

// No part of the path starts with a dot, so none leads out of the folder of the kit.
const kitModuleExpression = /^(Rattle[A-Za-z0-9]*)=([\w+][\w+.-]*(?:\/[\w+][\w+.-]*)*)$/u;

// The modules of the logic a source may use: by its name, the folder of each, absolute.
export const parseKitModuleFolders = (recipeText: string | null, proofKitPath: ToolPath): Record<string, ToolPath> =>
{
  const modules = parseRecipeSteps(recipeText).flatMap((step) => step.args).flatMap((argument): [string, ToolPath][] =>
  {
    const [, name, relativePath] = kitModuleExpression.exec(argument) ?? [];

    return name === undefined || relativePath === undefined
      ? []
      : [[name, getKitSourcePath(proofKitPath, relativePath)]];
  });

  return Object.fromEntries(modules);
};

const LOGIC_STEP_MNEMONIC = 'RattleLogic';
const LOGIC_STEP_LABEL = '//bazel:checked_logic';
const LOGIC_OPTION = '--logic';

const logicSourcePattern = /^([^=]+)=(.+)$/u;

type LogicSource = {
  name: string;
  folderPath: ToolPath;
};

// The logic every contract is stated in, already checked, in the form a step of the compiler takes it.
export type CheckedLogic = {
  hashesPath: ToolPath;
  checkedLogicPath: ToolPath;
  // In the order the kit was made with.
  sources: LogicSource[];
};

const parseLogicSources = (stepArguments: string[], proofKitPath: ToolPath): LogicSource[] =>
{
  return stepArguments.flatMap((argument, argumentIndex) =>
  {
    const [, name, relativePath] = stepArguments[argumentIndex - 1] === LOGIC_OPTION
      ? logicSourcePattern.exec(argument) ?? []
      : [];

    return name === undefined || relativePath === undefined
      ? []
      : [{ name: name, folderPath: getKitSourcePath(proofKitPath, relativePath) }];
  });
};

// null for a recipe that does not say what the logic of the kit is.
export const parseCheckedLogic = (recipeText: string | null, proofKitPath: ToolPath): CheckedLogic | null =>
{
  const logicStep = parseRecipeSteps(recipeText).find((step) =>
  {
    return step.mnemonic === LOGIC_STEP_MNEMONIC && step.label === LOGIC_STEP_LABEL;
  });
  const sources = parseLogicSources(logicStep?.args ?? [], proofKitPath);

  return sources.length === 0
    ? null
    : {
      hashesPath: joinToolPath(proofKitPath, 'logic.hashes'),
      checkedLogicPath: joinToolPath(proofKitPath, 'prebuilt/checked_logic'),
      sources: sources,
    };
};
