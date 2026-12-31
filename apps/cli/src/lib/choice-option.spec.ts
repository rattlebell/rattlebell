import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { FunctionSearchScope } from '@rattlebell/contract/function-search';

import { getSpecError } from '../testing/bell-result.ts';
import { parseChoiceOption } from './choice-option.ts';

const parseWithin = (text: string | null): BellResult<FunctionSearchScope | null> =>
{
  return parseChoiceOption({ commandName: 'functions', optionName: 'within', text: text });
};

describe('parseChoiceOption', () =>
{
  it.each([null, 'function', 'clause'])('answers %j as it stands', (text) =>
  {
    expect(parseWithin(text)).toEqual({ success: true, value: text });
  });

  it.each(['package', 'Clause', ' clause', ''])(
    'refuses the text "%s" with the choices and the usage of the command',
    (text) =>
    {
      const error = getSpecError(parseWithin(text));

      expect(error.code).toBe('invalid-request');
      expect(error.message).toBe(`--within takes function or clause, but got: ${text}.`);
      expect(error.fix).toContain('bell functions [<word>...]');
    },
  );

  it('throws on an option without choices', () =>
  {
    expect(() => parseChoiceOption({ commandName: 'functions', optionName: 'takes', text: 'u32' })).toThrow(
      'takes of functions has no choices.',
    );
  });
});
