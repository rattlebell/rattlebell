import { describe, expect, it } from 'vitest';

import { PACKAGE_SEARCH_TEXT_MAX_LENGTH, PACKAGE_SEARCH_WORD_MAX_COUNT } from './limits.ts';
import {
  packageRankings,
  packageSearchTextSchema,
  packageSorts,
  packageSortSchema,
  toPackageRanking,
  toPackageSearchText,
  toPackageSearchWords,
} from './package-search.ts';

describe('packageSorts', () =>
{
  it('offers bells in the place of stars', () =>
  {
    expect(packageSorts).toEqual(['bells', 'score', 'newest', 'weekly-downloads']);
  });

  it('leads to each ranking of the registry', () =>
  {
    expect(packageSorts.map(toPackageRanking)).toEqual(packageRankings);
  });
});

describe('packageSortSchema', () =>
{
  it('takes stars, the older name of bells, for the same ranking', () =>
  {
    expect(toPackageRanking(packageSortSchema.parse('stars'))).toBe('stars');
  });

  it('refuses a name that is no ranking', () =>
  {
    expect(packageSortSchema.safeParse('name').success).toBe(false);
  });
});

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
  it.each([
    ['my-json fast', 'my_json fast'],
    [' My_Json   FAST ', 'my_json fast'],
    ['ｍｙ-ｊｓｏｎ fast', 'my_json fast'],
    ['@@', ''],
    ['@@json', 'json'],
    ['json @@', 'json'],
    ['@@rattlebell/json', 'rattlebell__json'],
    // Every sigma is the one inside a word, so a word starts each longer one.
    ['ΟΔΟΣ', 'οδοσ'],
    ['οδος', 'οδοσ'],
    ['ΟΔΟΣΑ', 'οδοσα'],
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
    expect(packageSearchTextSchema.parse(' @Acme/JSON  fast ')).toBe('acme__json fast');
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
