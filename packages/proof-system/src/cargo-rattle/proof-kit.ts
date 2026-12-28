import type { Result } from '@rattlebell/contract/errors';

import { RELEASE_PROOF_KIT_FOLDER_PATH } from '@rattlebell/archive/compiler-archive-rules';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { z } from 'zod';

// Where the proof kit of a release stands and what lies in it.

export const getProofKitPath = (toolchainFolderPath: string): string =>
{
  return `${toolchainFolderPath}/${RELEASE_PROOF_KIT_FOLDER_PATH}`;
};

// Holds how each part of the kit was made, as a list of the steps with their arguments.
export const getRecipePath = (proofKitPath: string): string =>
{
  return `${proofKitPath}/recipe.json`;
};

const getKitSourcePath = (proofKitPath: string, relativePath: string): string =>
{
  return `${proofKitPath}/source/${relativePath}`;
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
export const parseKitModuleFolders = (recipeText: string | null, proofKitPath: string): Record<string, string> =>
{
  const modules = parseRecipeSteps(recipeText).flatMap((step) => step.args).flatMap((argument): [string, string][] =>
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
  // Absolute.
  folderPath: string;
};

// The logic every contract is stated in, already checked, in the form a step of the compiler takes it.
export type CheckedLogic = {
  hashesPath: string;
  checkedLogicPath: string;
  // In the order the kit was made with.
  sources: LogicSource[];
};

const parseLogicSources = (stepArguments: string[], proofKitPath: string): LogicSource[] =>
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

// Fails with the cause for which the kit names no logic.
export const parseCheckedLogic = (recipeText: string | null, proofKitPath: string): Result<CheckedLogic, string> =>
{
  const logicStep = parseRecipeSteps(recipeText).find((step) =>
  {
    return step.mnemonic === LOGIC_STEP_MNEMONIC && step.label === LOGIC_STEP_LABEL;
  });
  const sources = parseLogicSources(logicStep?.args ?? [], proofKitPath);

  if (sources.length === 0)
  {
    return { success: false, error: `its proof kit does not say in ${getRecipePath(proofKitPath)} what its logic is` };
  }

  return {
    success: true,
    value: {
      hashesPath: `${proofKitPath}/logic.hashes`,
      checkedLogicPath: `${proofKitPath}/prebuilt/checked_logic`,
      sources: sources,
    },
  };
};
