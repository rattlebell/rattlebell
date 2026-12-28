import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { formatNoticeTextFix, parseOptionRequest } from './option-request.ts';

const schema = z.object({
  name: z.string().min(2, 'is too short'),
  message: z.string().max(5, 'is longer than 5 characters'),
  severity: z.string(),
}).refine((request) => request.message !== request.severity, 'says one thing twice');

const argumentError: BellError = { code: 'invalid-request', message: 'No package.', fix: 'Name one.' };

const CALL_FIX = 'Run it as `bell yank <name>@<version> --message <message>`, for instance `bell yank a@1.0.0`.';

const parseSpecRequest = (params: {
  message: string | null;
  severity: string | null;
  name?: BellResult<string>;
}): BellResult<z.output<typeof schema>> =>
{
  const name = params.name ?? { success: true, value: 'acme' };

  return parseOptionRequest({
    commandName: 'yank',
    example: 'bell yank a@1.0.0',
    requiredOptions: [
      { name: 'message', text: params.message, purpose: 'says why' },
      { name: 'severity', text: params.severity, purpose: 'says how bad it is' },
    ],
    fields: name.success
      ? { success: true, value: { name: name.value, message: params.message, severity: params.severity } }
      : name,
    schema: schema,
    optionFixes: { message: 'Write less.' },
  });
};

describe('parseOptionRequest', () =>
{
  it('answers the parsed request', () =>
  {
    expect(parseSpecRequest({ message: 'Old.', severity: 'low' })).toEqual({
      success: true,
      value: { name: 'acme', message: 'Old.', severity: 'low' },
    });
  });

  it.each([
    { message: null, severity: null, fault: 'needs the option --message, which says why' },
    { message: 'Old.', severity: null, fault: 'needs the option --severity, which says how bad it is' },
  ])('names the first required option left out before a fault of the argument: $fault', (example) =>
  {
    const texts = { message: example.message, severity: example.severity };

    expect(parseSpecRequest({ ...texts, name: { success: false, error: argumentError } })).toEqual({
      success: false,
      error: { code: 'invalid-request', message: `bell yank ${example.fault}.`, fix: CALL_FIX },
    });
  });

  it('answers a fault of the argument before one of the schema', () =>
  {
    const name: BellResult<string> = { success: false, error: argumentError };

    expect(parseSpecRequest({ message: 'Too long.', severity: 'low', name: name })).toEqual(name);
  });

  it('words a refused option with its fix', () =>
  {
    expect(parseSpecRequest({ message: 'Too long.', severity: 'low' })).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message: 'The option --message is longer than 5 characters.',
        fix: 'Write less.',
      },
    });
  });

  it('words a refusal without a field as one of the whole call', () =>
  {
    expect(parseSpecRequest({ message: 'low', severity: 'low' })).toEqual({
      success: false,
      error: { code: 'invalid-request', message: 'bell yank says one thing twice.', fix: CALL_FIX },
    });
  });

  it('throws for a refused field without a fix, which was parsed before', () =>
  {
    expect(() => parseSpecRequest({ message: 'Old.', severity: 'low', name: { success: true, value: 'a' } })).toThrow(
      'The route refused a parsed field of the request',
    );
  });
});

describe('formatNoticeTextFix', () =>
{
  it('names the text and the limit of the contract', () =>
  {
    expect(formatNoticeTextFix('summary')).toBe(
      'Write the summary as one line of visible text with at most 300 characters, then run the command again.',
    );
  });
});
