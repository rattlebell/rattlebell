import { describe, expect, it } from 'vitest';

import { keywordSchema } from './keywords.ts';
import { PACKAGE_SEARCH_TEXT_MAX_LENGTH, PACKAGE_SEARCH_WORD_MAX_COUNT } from './limits.ts';
import { packageNameSchema, scopeSchema } from './names.ts';
import {
  isMatchingSearch,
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
  it('offers likes in the place of stars', () =>
  {
    expect(packageSorts).toEqual(['likes', 'score', 'newest', 'weekly-downloads']);
  });

  it('leads to each ranking of the registry', () =>
  {
    expect(packageSorts.map(toPackageRanking)).toEqual(packageRankings);
  });
});

describe('packageSortSchema', () =>
{
  it.each(['likes', 'bells', 'stars'])('takes %s for the ranking by stars', (sort) =>
  {
    expect(toPackageRanking(packageSortSchema.parse(sort))).toBe('stars');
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

describe('isMatchingSearch', () =>
{
  const listing = {
    name: packageNameSchema.parse('acme__file_path'),
    owner: scopeSchema.parse('acme'),
    keywords: [keywordSchema.parse('machine-learning'), keywordSchema.parse('c++')],
    description: 'Joins Folders without surprises, for my-json too.',
  };

  it.each([
    ['the start of the name', 'acme__fi'],
    ['the name as it is shown', '@acme/file-path'],
    ['the scope alone', '@acme/'],
    ['a word in the name', 'pat'],
    ['words of the name joined, without the scope', 'file-pa'],
    ['the start of a keyword', 'machine-lea'],
    ['a keyword with signs', 'C++'],
    ['the start of the owner', 'ac'],
    ['the start of a word of the description, in another case', 'FOLD'],
    ['a word of the description in the form of a crate name', 'my_js'],
    ['words that match in different places', 'path machine acme joins'],
  ])('matches %s', (_, text) =>
  {
    expect(isMatchingSearch(listing, packageSearchTextSchema.parse(text))).toBe(true);
  });

  it.each([
    ['the middle of a word of the name', 'ath'],
    ['a word inside a keyword', 'learning'],
    ['the middle of a word of the description', 'olders'],
    ['another scope', '@globex/'],
    ['one word of two', 'path parser'],
    ['a word longer than the one it would match', 'paths'],
    ['an underscore alone', '-'],
  ])('does not match %s', (_, text) =>
  {
    expect(isMatchingSearch(listing, packageSearchTextSchema.parse(text))).toBe(false);
  });

  it('matches a flat name without keywords and description', () =>
  {
    const flatListing = { ...listing, name: packageNameSchema.parse('json'), keywords: [], description: '' };

    expect(isMatchingSearch(flatListing, packageSearchTextSchema.parse('js'))).toBe(true);
    expect(isMatchingSearch(flatListing, packageSearchTextSchema.parse('path'))).toBe(false);
  });
});
