import { describe, expect, it } from 'vitest';

import { compareCodeUnits } from './code-unit-order.ts';

describe('compareCodeUnits', () =>
{
  it('answers 0 for equal strings', () =>
  {
    expect(compareCodeUnits('file_path', 'file_path')).toBe(0);
  });

  it('orders a prefix before the longer string', () =>
  {
    expect(compareCodeUnits('file', 'file_path')).toBe(-1);
    expect(compareCodeUnits('file_path', 'file')).toBe(1);
  });

  it('orders by code unit, upper case before lower case and _ between them', () =>
  {
    expect(['b', 'a', '_', 'B', 'A'].toSorted(compareCodeUnits)).toEqual(['A', 'B', '_', 'a', 'b']);
  });

  it('orders an astral character by its surrogates, before a character of the upper private use area', () =>
  {
    const astral = String.fromCodePoint(0x1F600);
    const privateUse = String.fromCodePoint(0xF8FF);

    expect([privateUse, astral].toSorted(compareCodeUnits)).toEqual([astral, privateUse]);
  });
});
