import type { CommandName } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';

import { buildPositiveIntegerTextSchema } from '@rattlebell/contract/integer-text';

import type { ValueOptionName } from './value-option.ts';

import { refuseArguments } from '../command.ts';
import { getValueOption } from './value-option.ts';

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

  const option = getValueOption(params.commandName, params.optionName);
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
