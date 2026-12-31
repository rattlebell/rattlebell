import type { CommandCatalogue, CommandName, CommandOptions, CommandOptionValue } from '@rattlebell/contract/commands';

import { commandCatalogue } from '@rattlebell/contract/commands';

// The options of a command that take a value, such as timeout of check.
export type ValueOptionName<TName extends CommandName> = Extract<
  {
    [TOption in keyof CommandCatalogue[TName]['options']]: CommandCatalogue[TName]['options'][TOption] extends
      CommandOptionValue ? TOption : never;
  }[keyof CommandCatalogue[TName]['options']],
  string
>;

export const getValueOption = <TName extends CommandName>(
  commandName: TName,
  optionName: ValueOptionName<TName>,
): CommandOptionValue =>
{
  // Read as CommandOptions, since TypeScript cannot index the options of a generic command by a generic name.
  const options: CommandOptions = commandCatalogue[commandName].options;
  const option = options[optionName];

  if (option?.type !== 'string')
  {
    throw new Error(`${optionName} of ${commandName} is no option that takes a value.`);
  }

  return option;
};
