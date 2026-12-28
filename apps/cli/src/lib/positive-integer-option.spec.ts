import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import { getSpecError } from '../testing/bell-result.ts';
import { parsePositiveIntegerOption } from './positive-integer-option.ts';

const parseTimeout = (text: string | null): BellResult<number | null> =>
{
  return parsePositiveIntegerOption({
    commandName: 'check',
    optionName: 'timeout',
    text: text,
    unit: 'seconds',
    maximum: 90,
  });
};

describe('parsePositiveIntegerOption', () =>
{
  it.each([
    [null, null],
    ['1', 1],
    ['90', 90],
  ])('answers the text %j as %j', (text, value) =>
  {
    expect(parseTimeout(text)).toEqual({ success: true, value: value });
  });

  it.each(['0', '-1', '1.5', '007', '9e1', ' 9', '91', 'soon', ''])(
    'refuses the text "%s" with the option, its bounds, and the usage of the command',
    (text) =>
    {
      const error = getSpecError(parseTimeout(text));

      expect(error.code).toBe('invalid-request');
      expect(error.message).toBe(`--timeout takes a whole number of seconds from 1 to 90, but got: ${text}.`);
      expect(error.fix).toContain('bell check [--timeout <seconds>]');
    },
  );
});
