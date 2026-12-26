import { describe, expect, it } from 'vitest';

import { PACKAGE_SEARCH_TEXT_MAX_LENGTH, PACKAGE_SEARCH_WORD_MAX_COUNT } from './limits.ts';
import { packageSearchTextSchema, toPackageSearchText, toPackageSearchWords } from './package-search.ts';

describe('toPackageSearchWords', () =>
{
  it.each([
    ['json', ['json']],
    ['  JSON \t Parser\n', ['json', 'parser']],
    ['my-json', ['my_json']],
    ['@rattlebell/json', ['rattlebell__json']],
    ['json @rattlebell/', ['json', 'rattlebell__']],
    ['ＪＳＯＮ\u00a0fast', ['json', 'fast']],
    ['日本語', ['日本語']],
    ['json @ -', ['json', '_']],
    ['   ', []],
  ])('maps %j to %j', (text, words) =>
  {
    expect(toPackageSearchWords(text)).toEqual(words);
  });
});

describe('toPackageSearchText', () =>
{
  it('gives every spelling of one search the same text, which is its own form', () =>
  {
    const texts = ['my-json fast', ' My_Json   FAST ', 'ｍｙ-ｊｓｏｎ fast'].map((text) => toPackageSearchText(text));

    expect(texts).toEqual(['my_json fast', 'my_json fast', 'my_json fast']);
    expect(toPackageSearchText('my_json fast')).toBe('my_json fast');
  });

  it.each([
    ['@@', ''],
    ['@@json', 'json'],
    ['json @@', 'json'],
    ['@@rattlebell/json', 'rattlebell__json'],
    // Only the small j has a composed form with the caron.
    ['J\u030c', '\u01f0'],
  ])('maps %j to %j, which maps to itself', (text, searchText) =>
  {
    expect(toPackageSearchText(text)).toBe(searchText);
    expect(toPackageSearchText(searchText)).toBe(searchText);
  });
});

describe('packageSearchTextSchema', () =>
{
  it('parses a typed text into the text of the search', () =>
  {
    expect(packageSearchTextSchema.parse(' @Rattlebell/JSON  fast ')).toBe('rattlebell__json fast');
  });

  it('takes the longest text and the most words', () =>
  {
    const longestText = 'a'.repeat(PACKAGE_SEARCH_TEXT_MAX_LENGTH);
    const mostWords = Array.from({ length: PACKAGE_SEARCH_WORD_MAX_COUNT }, () => 'a').join(' ');

    expect(packageSearchTextSchema.parse(longestText)).toBe(longestText);
    expect(packageSearchTextSchema.parse(mostWords)).toBe(mostWords);
  });

  it.each([
    ['no word', ''],
    ['blanks alone', '   '],
    ['one character too many', 'a'.repeat(PACKAGE_SEARCH_TEXT_MAX_LENGTH + 1)],
    ['one word too many', Array.from({ length: PACKAGE_SEARCH_WORD_MAX_COUNT + 1 }, () => 'a').join(' ')],
    // Each of these characters is 18 in its compatible form.
    ['a text that grows past the longest', '\ufdfa'.repeat(PACKAGE_SEARCH_TEXT_MAX_LENGTH / 5)],
  ])('refuses %s', (_, text) =>
  {
    expect(packageSearchTextSchema.safeParse(text).success).toBe(false);
  });
});
