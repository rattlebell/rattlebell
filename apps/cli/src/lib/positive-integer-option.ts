import type { CommandName } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { buildPositiveIntegerTextSchema } from '@rattlebell/contract/integer-text';

import { buildInvalidArgumentsError } from '../command.ts';

// Null for an option the arguments leave out.
export const parsePositiveIntegerOption = (params: {
  commandName: CommandName;
  optionName: string;
  text: string | null;
  // What the number counts, in the plural, such as seconds.
  unit: string;
  maximum: number;
}): BellResult<number | null> =>
{
  if (params.text === null)
  {
    return { success: true, value: null };
  }

  const parsed = buildPositiveIntegerTextSchema(params.maximum).safeParse(params.text);

  if (!parsed.success)
  {
    return {
      success: false,
      error: buildInvalidArgumentsError(
        { name: params.commandName, description: commandCatalogue[params.commandName] },
        `--${params.optionName} takes a whole number of ${params.unit} from 1 to ${params.maximum}, but got: ${params.text}.`,
      ),
    };
  }

  return { success: true, value: parsed.data };
};
