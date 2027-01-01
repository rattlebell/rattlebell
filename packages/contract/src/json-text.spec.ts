import { describe, expect, it } from 'vitest';

import { getJsonByteCount, isJsonObject, listFittingEntries, parseJsonText } from './json-text.ts';

describe('parseJsonText', () =>
{
  it('gives the value of a JSON text, null among them', () =>
  {
    expect(parseJsonText('{"name":"rattle_json"}')).toEqual({ name: 'rattle_json' });
    expect(parseJsonText('null')).toBeNull();
  });

  it('gives undefined for a text that is no JSON', () =>
  {
    expect(parseJsonText('{"name":')).toBeUndefined();
    expect(parseJsonText('')).toBeUndefined();
  });
});

describe('isJsonObject', () =>
{
  it('takes an object, and neither an array nor null', () =>
  {
    expect([{}, { name: 'json' }, [], null, 'text', undefined].map(isJsonObject)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe('getJsonByteCount', () =>
{
  it('counts the bytes of UTF-8, without white space between the values', () =>
  {
    expect(getJsonByteCount({ text: 'a ≤ b' })).toBe('{"text":"a ≤ b"}'.length + 2);
  });
});

describe('listFittingEntries', () =>
{
  it.each([
    { name: 'every entry that fits', maxBytes: 100, expected: ['ab', 'cd', 'ef'] },
    { name: 'every entry up to the bound, each with its comma', maxBytes: 15, expected: ['ab', 'cd', 'ef'] },
    { name: 'the first ones, where the next passes the bound', maxBytes: 14, expected: ['ab', 'cd'] },
    { name: 'none, where the first passes it', maxBytes: 4, expected: [] },
  ])('lists $name', ({ maxBytes, expected }) =>
  {
    expect(listFittingEntries(['ab', 'cd', 'ef'], maxBytes)).toEqual(expected);
  });
});
