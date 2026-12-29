import { toOneLine } from '@rattlebell/contract/foreign-text';
import { parse, TomlError } from 'smol-toml';

type TomlTextOutcomeToml = {
  kind: 'toml';
  value: unknown;
};

type TomlTextOutcomeNotToml = {
  kind: 'not-toml';
  // With the line and the column of the fault.
  syntaxError: string;
};

type TomlTextOutcome = TomlTextOutcomeToml | TomlTextOutcomeNotToml;

// Throws every error of the parser other than a TomlError.
export const parseTomlText = (text: string): TomlTextOutcome =>
{
  try
  {
    return { kind: 'toml', value: parse(text) };
  }
  catch (error)
  {
    if (error instanceof TomlError)
    {
      // Behind its first line, the message quotes the lines around the fault, which may be the ones of somebody else.
      const [problem = ''] = error.message.split('\n');

      return {
        kind: 'not-toml',
        syntaxError: `${toOneLine(problem)} at line ${error.line}, column ${error.column}`,
      };
    }

    throw error;
  }
};
