import type { CommandCatalogue, CommandName, CommandOptions, CommandOptionValue } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { buildPositiveIntegerTextSchema } from '@rattlebell/contract/integer-text';

import { refuseArguments } from '../command.ts';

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
    return refuseArguments(
      params.commandName,
      `--${params.optionName} takes a whole number of ${option.valueName} from 1 to ${params.maximum}, but got: ${params.text}.`,
    );
  }

  return { success: true, value: parsed.data };
};

export const parseShardOption = (params: {
  commandName: 'test' | 'mutate';
  text: string | null;
  maximum: number;
}): BellResult<{ index: number; count: number; } | null> =>
{
  const { text, maximum } = params;

  if (text === null)
  {
    return { success: true, value: null };
  }

  const number = buildPositiveIntegerTextSchema(maximum);
  const [indexText, countText, extra] = text.split('/');
  const index = number.safeParse(indexText);
  const count = number.safeParse(countText);

  if (extra !== undefined || !index.success || !count.success || index.data > count.data)
  {
    return refuseArguments(
      params.commandName,
      `--shard takes an index and a count, such as 1/3, with 1 <= index <= count <= ${maximum}. Got: ${text}.`,
    );
  }

  return { success: true, value: { index: index.data, count: count.data } };
};
