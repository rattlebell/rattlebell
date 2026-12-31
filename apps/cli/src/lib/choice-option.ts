import type { CommandCatalogue, CommandName } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';

import { formatChoices } from '@rattlebell/contract/format-choices';

import type { ValueOptionName } from './value-option.ts';

import { refuseArguments } from '../command.ts';
import { getValueOption } from './value-option.ts';

// The choices of an option in the catalogue; never for an option without a closed set of them.
type OptionChoice<TName extends CommandName, TOption extends ValueOptionName<TName>> =
  CommandCatalogue[TName]['options'][TOption] extends { choices: readonly (infer TChoice)[]; } ? TChoice : never;

// Null for an option the arguments leave out.
export const parseChoiceOption = <TName extends CommandName, TOption extends ValueOptionName<TName>>(params: {
  commandName: TName;
  optionName: TOption;
  text: string | null;
}): BellResult<OptionChoice<TName, TOption> | null> =>
{
  if (params.text === null)
  {
    return { success: true, value: null };
  }

  const { choices } = getValueOption(params.commandName, params.optionName);

  if (choices === undefined)
  {
    throw new Error(`${params.optionName} of ${params.commandName} has no choices.`);
  }

  if (!choices.includes(params.text))
  {
    return refuseArguments(
      params.commandName,
      `--${params.optionName} takes ${formatChoices(choices)}, but got: ${params.text}.`,
    );
  }

  // The text is one of the choices, whose literals the lookup by a generic name widened to string.
  return { success: true, value: params.text as OptionChoice<TName, TOption> };
};
