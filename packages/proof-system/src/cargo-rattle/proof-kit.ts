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

const recipeSchema = z.array(z.object({
  mnemonic: z.string(),
  label: z.string(),
  args: z.array(z.string()),
}));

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
      : [{ name: name, folderPath: `${proofKitPath}/source/${relativePath}` }];
  });
};

// Fails with the cause for which the kit names no logic; recipeText is null for a kit without a recipe.
export const parseCheckedLogic = (recipeText: string | null, proofKitPath: string): Result<CheckedLogic, string> =>
{
  const recipe = recipeSchema.safeParse(recipeText === null ? undefined : parseJsonText(recipeText));
  const logicStep = recipe.data?.find((step) =>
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
