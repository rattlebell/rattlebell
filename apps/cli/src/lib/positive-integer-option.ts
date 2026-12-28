import type { CommandCatalogue, CommandName, CommandOptions, CommandOptionValue } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { buildPositiveIntegerTextSchema } from '@rattlebell/contract/integer-text';

import { buildInvalidArgumentsError } from '../command.ts';

// The options of a command that take a value, such as timeout of check.
type ValueOptionName<TName extends CommandName> = Extract<
  {
    [TOption in keyof CommandCatalogue[TName]['options']]: CommandCatalogue[TName]['options'][TOption] extends
      CommandOptionValue ? TOption : never;
  }[keyof CommandCatalogue[TName]['options']],
  string
>;

// Null for an option the arguments leave out.
export const parsePositiveIntegerOption = <TName extends CommandName>(params: {
  commandName: TName;
  optionName: ValueOptionName<TName>;
  text: string | null;
  maximum: number;
}): BellResult<number | null> =>
{
  if (params.text === null)
  {
    return { success: true, value: null };
  }

  // Read as CommandOptions, since TypeScript cannot index the options of a generic command by a generic name.
  const options: CommandOptions = commandCatalogue[params.commandName].options;
  const option = options[params.optionName];

  if (option?.type !== 'string')
  {
    throw new Error(`${params.optionName} of ${params.commandName} is no option that takes a value.`);
  }

  const parsed = buildPositiveIntegerTextSchema(params.maximum).safeParse(params.text);

  if (!parsed.success)
  {
    return {
      success: false,
      error: buildInvalidArgumentsError(
        { name: params.commandName, description: commandCatalogue[params.commandName] },
        `--${params.optionName} takes a whole number of ${option.valueName} from 1 to ${params.maximum}, but got: ${params.text}.`,
      ),
    };
  }

  return { success: true, value: parsed.data };
};
