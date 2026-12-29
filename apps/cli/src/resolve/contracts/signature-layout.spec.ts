import { describe, expect, it } from 'vitest';

import { formatSignatureTokens } from './signature-layout.ts';

describe('formatSignatureTokens', () =>
{
  it.each([
    ['pub fn f(a: u8, b: u8) -> u8', 'pub fn f(\n  a: u8,\n  b: u8,\n) -> u8'],
    ['fn f(a: u8)', 'fn f( a : u8, )'],
    ['fn f<T, U>(a: (T, U))', 'fn f<T, U,>(a: (T, U,))'],
    ['fn f<T>(a: T) where T: Copy', 'fn f<T>(a: T)\nwhere\n    T: Copy,'],
    ['fn f() -> [u8; 2]', 'fn f()->[u8;2]'],
    ['fn f(g: impl Fn(u8) -> u8)', 'fn f(g: impl Fn(u8)->u8,)'],
  ])('gives %j and %j one text', (left, right) =>
  {
    expect(formatSignatureTokens(left)).toBe(formatSignatureTokens(right));
  });

  it.each([
    // A tuple of one is another type than its part.
    ['fn f(a: (u8,))', 'fn f(a: (u8))'],
    ['fn f() -> (u8,)', 'fn f() -> (u8)'],
    ['fn f(a: u8)', 'fn f(b: u8)'],
    ['fn f(a: u8)', 'fn f(a: u 8)'],
    ['fn f(a: &u8)', 'fn f(a: u8)'],
  ])('tells %j from %j', (left, right) =>
  {
    expect(formatSignatureTokens(left)).not.toBe(formatSignatureTokens(right));
  });
});
