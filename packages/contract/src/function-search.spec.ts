import { describe, expect, it } from 'vitest';

import {
  foldIdentifier,
  functionSearchTextSchema,
  functionTypeTextSchema,
  listIdentifiers,
  toFunctionSearchText,
  toFunctionSearchWords,
  toFunctionTypeText,
} from './function-search.ts';
import {
  FUNCTION_SEARCH_TEXT_MAX_LENGTH,
  FUNCTION_SEARCH_WORD_MAX_COUNT,
  FUNCTION_TYPE_TEXT_MAX_LENGTH,
} from './limits.ts';

describe('listIdentifiers', () =>
{
  it.each([
    ['a.len()==b', ['a', 'len', 'b']],
    ['result.Transcript ≡ 1 + 2', ['result', 'Transcript', '1', '2']],
    ['_ __ _x', ['_x']],
    ['ｌｅｎ(xs)', ['len', 'xs']],
    ['&[]', []],
  ])('lists the names of %j as they are written', (text, identifiers) =>
  {
    expect(listIdentifiers(text)).toEqual(identifiers);
  });
});

describe('foldIdentifier', () =>
{
  it.each([
    ['IsSorted', 'issorted'],
    ['is_sorted', 'is_sorted'],
    ['ΟΔΟΣ', 'οδοσ'],
  ])('folds %j to %j', (identifier, folded) =>
  {
    expect(foldIdentifier(identifier)).toBe(folded);
  });
});

describe('toFunctionSearchWords', () =>
{
  it('names each word once, in the order of the text', () =>
  {
    expect(toFunctionSearchWords('Sorted result, sorted(RESULT) ≡ len')).toEqual(['sorted', 'result', 'len']);
  });
});

describe('toFunctionSearchText', () =>
{
  it.each([
    [' Is_Sorted   result ', 'is_sorted result'],
    ['ensures sorted { is_sorted(result) }', 'ensures sorted is_sorted result'],
    ['&[_]', ''],
  ])('maps %j to %j, which maps to itself', (text, searchText) =>
  {
    expect(toFunctionSearchText(text)).toBe(searchText);
    expect(toFunctionSearchText(searchText)).toBe(searchText);
  });
});

describe('toFunctionTypeText', () =>
{
  it.each([
    ["&'a mut [core::option::Option<T>]", '&mut [option<t>]'],
    ['& str', '&str'],
    ['Result < Vec<u8> , Error >', 'result<vec<u8>,error>'],
    ["Cursor<'a>", 'cursor'],
    ["Cursor<'a, T>", 'cursor<t>'],
    ['&mut', '&mut '],
    ['&Mutex<T>', '&mutex<t>'],
    ['&mut Mutex<T>', '&mut mutex<t>'],
    ['*const u8', '*const u8'],
    ['Box<dyn  Fn(u8) -> bool>', 'box<dyn fn(u8)->bool>'],
    ['impl Iterator', 'impl iterator'],
    ['::std::vec::Vec<u8>', 'vec<u8>'],
  ])('maps %j to %j, which maps to itself', (text, typeText) =>
  {
    expect(toFunctionTypeText(text)).toBe(typeText);
    expect(toFunctionTypeText(typeText)).toBe(typeText);
  });
});

describe('functionSearchTextSchema', () =>
{
  it('parses a typed text into the text of the search', () =>
  {
    expect(functionSearchTextSchema.parse(' Is_Sorted(result) ')).toBe('is_sorted result');
  });

  it('takes the longest text and the most words', () =>
  {
    const longestText = 'a'.repeat(FUNCTION_SEARCH_TEXT_MAX_LENGTH);
    const mostWords = Array.from({ length: FUNCTION_SEARCH_WORD_MAX_COUNT }, (_, index) => `a${index}`).join(' ');

    expect(functionSearchTextSchema.parse(longestText)).toBe(longestText);
    expect(functionSearchTextSchema.parse(mostWords)).toBe(mostWords);
  });

  it('counts a word that stands twice once', () =>
  {
    const text = Array.from({ length: FUNCTION_SEARCH_WORD_MAX_COUNT + 1 }, () => 'a').join(' ');

    expect(functionSearchTextSchema.parse(text)).toBe('a');
  });

  it.each([
    ['no word', ''],
    ['signs alone', '&[_]'],
    ['one character too many', 'a'.repeat(FUNCTION_SEARCH_TEXT_MAX_LENGTH + 1)],
    [
      'one word too many',
      Array.from({ length: FUNCTION_SEARCH_WORD_MAX_COUNT + 1 }, (_, index) => `a${index}`).join(' '),
    ],
  ])('refuses %s', (_, text) =>
  {
    expect(functionSearchTextSchema.safeParse(text).success).toBe(false);
  });
});

describe('functionTypeTextSchema', () =>
{
  it.each([
    ['Option<usize>', 'option<usize>'],
    ['&[_]', '&['],
    ['Result<Vec<_>, _>', 'result<vec<'],
    ['&mut _', '&mut '],
    ['&mut', '&mut '],
  ])('parses %j into %j, which it parses into itself', (text, typeText) =>
  {
    expect(functionTypeTextSchema.parse(text)).toBe(typeText);
    expect(functionTypeTextSchema.parse(typeText)).toBe(typeText);
  });

  it('takes the longest text', () =>
  {
    const longestText = 'a'.repeat(FUNCTION_TYPE_TEXT_MAX_LENGTH);

    expect(functionTypeTextSchema.parse(longestText)).toBe(longestText);
  });

  it.each([
    ['no type', ''],
    ['the placeholder alone', '_'],
    ['one character too many', 'a'.repeat(FUNCTION_TYPE_TEXT_MAX_LENGTH + 1)],
  ])('refuses %s', (_, text) =>
  {
    expect(functionTypeTextSchema.safeParse(text).success).toBe(false);
  });
});
