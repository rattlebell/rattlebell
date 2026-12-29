import type { OfferedFunction } from '@rattlebell/contract/contracts-document';

import { describe, expect, it } from 'vitest';

import { buildSpecFunction } from './contracts.fixtures.ts';
import {
  buildGenericPositions,
  formatGenerics,
  matchGenerics,
  toPositionalText,
  toPositionalWord,
} from './generic-names.ts';

type Generic = OfferedFunction['generics'][number];

// `T` is a type, and `N: usize` a const.
const buildGenerics = (...texts: string[]): Generic[] =>
{
  return buildSpecFunction('acme__shapes::f', {
    generics: texts.map((text) =>
    {
      const [name = '', type] = text.split(': ');

      return type === undefined ? { kind: 'type', name: name } : { kind: 'const', name: name, type: type };
    }),
  }).generics;
};

const positions = buildGenericPositions(buildGenerics('T', 'WIDTH: usize'));

describe('toPositionalText', () =>
{
  it.each([
    ['acme::Grid<T, WIDTH>::row', 'acme::Grid<#0, #1>::row'],
    ['T: core::cmp::Ord', '#0: core::cmp::Ord'],
    ['fn f(a: [T; WIDTH]) -> T::Item', 'fn f(a: [#0; #1]) -> #0::Item'],
    ['Tree<TT, T_, _T, T1, É>', 'Tree<TT, T_, _T, T1, É>'],
    // Another thing of the same name.
    ['acme::T, ::T, <U as X>:: T, self.T', 'acme::T, ::T, <U as X>:: T, self.T'],
    ["&'T T, 'T', b'T', \"T \\\" T\"", "&'T #0, 'T', b'T', \"T \\\" T\""],
    ['a: T /* T */, // T\nb: T', 'a: #0 /* T */, // T\nb: #0'],
    ['fn f(a: u8 /* x /* y */ T */)', 'fn f(a: u8 /* x /* y */ T */)'],
    [String.raw`[T; f(r"\", T)]`, String.raw`[#0; f(r"\", #0)]`],
    ['acme:: /* T */ T, self. // T\n T, T', 'acme:: /* T */ T, self. // T\n T, #0'],
  ])('writes the parameters of the code %j by position', (text, positional) =>
  {
    expect(toPositionalText(text, positions).replaceAll('\0', '#')).toBe(positional);
  });
});

describe('toPositionalWord', () =>
{
  it.each([
    ['T', '#0'],
    ['T.now', '#0.now'],
    ['T,WIDTH;T', '#0,#1;#0'],
    // What a bound gives.
    ['T-Ord.cmp', '#0-Ord.cmp'],
    ['x,T-IntoIter', 'x,#0-IntoIter'],
    ['types.T-Ord', 'types.T-Ord'],
    // Names of AnTT, each another one than T.
    ["T'", "T'"],
    ['T₁', 'T₁'],
    ['size-of-T', 'size-of-T'],
    ['T→T', 'T→T'],
    ['.T', '.T'],
    ['types.T', 'types.T'],
  ])('writes the parameters of the word %j by position', (word, positional) =>
  {
    expect(toPositionalWord(word, positions).replaceAll('\0', '#')).toBe(positional);
  });
});

describe('matchGenerics', () =>
{
  it('names each parameter that another name stands for, and spells both by position', () =>
  {
    const matched = matchGenerics(buildGenerics('T', 'N: usize', 'U'), buildGenerics('T', 'M: usize', 'V'));

    expect(matched.renames).toEqual([{ before: 'N', after: 'M' }, { before: 'U', after: 'V' }]);
    expect(toPositionalText('[U; N]', matched.before)).toBe(toPositionalText('[V; M]', matched.after));
  });

  it.each([
    { before: ['T'], after: ['U', 'V'] },
    { before: ['T'], after: ['N: usize'] },
    { before: ['N: usize'], after: ['M: u8'] },
    { before: ['T'], after: ['T'] },
  ])('compares what uses $before and $after as it stands', ({ before, after }) =>
  {
    const matched = matchGenerics(buildGenerics(...before), buildGenerics(...after));

    expect(matched.renames).toEqual([]);
    expect(toPositionalText('T U N M', matched.before)).toBe('T U N M');
    expect(toPositionalText('T U N M', matched.after)).toBe('T U N M');
  });
});

describe('formatGenerics', () =>
{
  it('writes them as the source does', () =>
  {
    expect(formatGenerics(buildGenerics('T', 'N: usize'))).toBe('<T, const N: usize>');
    expect(formatGenerics([])).toBe('');
  });
});
