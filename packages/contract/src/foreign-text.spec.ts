import { describe, expect, it } from 'vitest';

import { foreignLineSchema, foreignTextSchema } from './foreign-text.ts';

describe.each([
  { name: 'foreignTextSchema', schema: foreignTextSchema },
  { name: 'foreignLineSchema', schema: foreignLineSchema },
])('$name', (testCase) =>
{
  it.each([
    { kind: 'symbols of a contract', text: 'a ≤ result.0 → ∀ n, n ∈ ℕ' },
    // The zero-width non-joiner of a Persian word, and the joiner and the variation selector of an emoji.
    { kind: 'joiners and an emoji selector', text: 'می\u200Cشود 👨\u200D💻 ⚠\uFE0F' },
    { kind: 'nothing', text: '' },
  ])('keeps a text of $kind as it is', (kept) =>
  {
    expect(testCase.schema.parse(kept.text)).toBe(kept.text);
  });

  it.each([
    { kind: 'an escape sequence', text: 'a\u001B[2Jb', cleaned: 'a\uFFFD[2Jb' },
    { kind: 'a lone carriage return', text: 'a\rb', cleaned: 'a\uFFFDb' },
    { kind: 'a line separator', text: 'a\u2028b', cleaned: 'a\uFFFDb' },
    { kind: 'a bidirectional override', text: 'a\u202Eb', cleaned: 'a\uFFFDb' },
    { kind: 'a zero-width space', text: 'a\u200Bb', cleaned: 'a\uFFFDb' },
    { kind: 'a Hangul filler', text: 'a\u3164b', cleaned: 'a\uFFFDb' },
    { kind: 'a lone surrogate', text: 'a\uD800b', cleaned: 'a\uFFFDb' },
  ])('puts U+FFFD in the place of $kind', (cleanedCase) =>
  {
    expect(testCase.schema.parse(cleanedCase.text)).toBe(cleanedCase.cleaned);
  });

  it('changes nothing in a text it cleaned before', () =>
  {
    const cleaned = testCase.schema.parse('a\r\r\n\tb\u202E\uD800');

    expect(testCase.schema.parse(cleaned)).toBe(cleaned);
  });
});

it('keeps the lines and the tabs of a text, each line with the one break', () =>
{
  expect(foreignTextSchema.parse('fn a(\r\n\tb: u8,\n)')).toBe('fn a(\n\tb: u8,\n)');
});

it('puts a line on one line', () =>
{
  expect(foreignLineSchema.parse('acme\r\nInstalled\n1\tpackage')).toBe('acme Installed 1 package');
});
