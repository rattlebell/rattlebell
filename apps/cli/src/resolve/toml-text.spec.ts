import { describe, expect, it } from 'vitest';

import { parseTomlText } from './toml-text.ts';

describe('parseTomlText', () =>
{
  it('answers the value of a TOML text', () =>
  {
    expect(parseTomlText('[package]\nname = "lib"\nkeywords = ["a", "b"]\n')).toEqual({
      kind: 'toml',
      value: { package: { name: 'lib', keywords: ['a', 'b'] } },
    });
  });

  it('answers an empty table for an empty text', () =>
  {
    expect(parseTomlText('')).toEqual({ kind: 'toml', value: {} });
  });

  it('answers the place of a syntax error on one line and quotes no line of the text', () =>
  {
    const outcome = parseTomlText('[package]\nname = secret_value\n');

    expect(outcome.kind === 'not-toml' && outcome.syntaxError).toMatch(/^[^\n]+ at line 2, column \d+$/u);
    expect(JSON.stringify(outcome)).not.toContain('secret_value');
  });

  it('refuses arrays nested deeper than the parser follows', () =>
  {
    const depth = 100_000;

    expect(parseTomlText(`deep = ${'['.repeat(depth)}${']'.repeat(depth)}`).kind).toBe('not-toml');
  });
});
