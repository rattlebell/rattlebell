import { describe, expect, it } from 'vitest';

import { buildNormalTextSchema } from './normal-text.ts';

describe('buildNormalTextSchema', () =>
{
  const textSchema = buildNormalTextSchema({
    maxLength: 20,
    toNormalForm: (text) => text.normalize('NFKC').trim(),
  });

  it.each([
    ['  json ', 'json'],
    ['a'.repeat(20), 'a'.repeat(20)],
    // One such character is 18 in its compatible form.
    ['\ufdfa', '\ufdfa'.normalize('NFKC')],
  ])('parses %j into %j', (text, normalText) =>
  {
    expect(textSchema.parse(text)).toBe(normalText);
  });

  it.each([
    ['a text without a character', '', 'holds nothing to compare'],
    ['a text whose normal form has none', '   ', 'holds nothing to compare'],
    ['one character too many', 'a'.repeat(21), 'holds more than 20 characters'],
    ['one character too many before the transform alone', `${'a'.repeat(20)} `, 'holds more than 20 characters'],
    ['a text that grows past the longest', '\ufdfa'.repeat(2), 'holds more than 20 characters'],
  ])('refuses %s', (_, text, message) =>
  {
    expect(textSchema.safeParse(text).error?.issues.map((issue) => issue.message)).toEqual([message]);
  });
});
