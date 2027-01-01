import { z } from 'zod';

import type { PackageName } from './names.ts';
import type { PackageListing } from './routes/packages.ts';

import { formatChoices } from './format-choices.ts';
import { PACKAGE_SEARCH_TEXT_MAX_LENGTH, PACKAGE_SEARCH_WORD_MAX_COUNT } from './limits.ts';
import { toPackageNamePrefix } from './names.ts';
import { buildNormalTextSchema } from './normal-text.ts';

// As the registry knows them, in the order the website shows them.
export const packageRankings = ['stars', 'score', 'newest', 'weekly-downloads'] as const;

export type PackageRanking = (typeof packageRankings)[number];

// The rankings as bell search offers them behind --sort. A reader knows the stars of the registry as likes.
export const packageSorts = packageRankings.map((ranking) => ranking === 'stars' ? 'likes' : ranking);
export const packageSortChoices = formatChoices(packageSorts);

// Also takes stars and bells, the older names of likes, because scripts and links to the website carry them.
export const packageSortSchema = z.enum([...packageSorts, 'bells', 'stars']);

export type PackageSort = z.infer<typeof packageSortSchema>;

export const toPackageRanking = (sort: PackageSort): PackageRanking =>
{
  return sort === 'likes' || sort === 'bells' ? 'stars' : sort;
};

const whitespaceRunExpression = /\s+/u;
const leadingAtSignsExpression = /^@+/u;
const nameWordExpression = /[^_]+/gu;

// The words of a text in which a package is searched, each in the form of a crate name, so my-json and my_json are one
// word. The registry maps the terms it searches the same way. A mapped word maps to itself, since a text passes here in
// the client and in the registry.
export const toPackageSearchWords = (text: string): string[] =>
{
  return text
    .normalize('NFKC')
    // Some letters have a composed form with their mark in lower case alone.
    .toLowerCase()
    .normalize('NFKC')
    // toLowerCase makes a capital sigma that ends a word the final one, which starts no longer word.
    .replaceAll('ς', 'σ')
    .split(whitespaceRunExpression)
    .map((word) => toPackageNamePrefix(word.replace(leadingAtSignsExpression, '@')))
    .filter((word) => word !== '');
};

// A client sends the text in this form, so every spelling of one search is one URL.
export const toPackageSearchText = (text: string): string =>
{
  return toPackageSearchWords(text).join(' ');
};

// A text as a reader typed it, parsed into the form of toPackageSearchText.
export const packageSearchTextSchema = buildNormalTextSchema({
  maxLength: PACKAGE_SEARCH_TEXT_MAX_LENGTH,
  toNormalForm: toPackageSearchText,
})
  .refine(
    (text) => toPackageSearchWords(text).length <= PACKAGE_SEARCH_WORD_MAX_COUNT,
    `more than ${PACKAGE_SEARCH_WORD_MAX_COUNT} words`,
  )
  .brand<'PackageSearchText'>();

export type PackageSearchText = z.infer<typeof packageSearchTextSchema>;

// The name from the start of each of its words on: acme__file_path, file_path, and path for acme__file_path. So a word
// of a query that holds an underscore can start at any of them.
const listNameEndings = (name: PackageName): string[] =>
{
  return [...name.matchAll(nameWordExpression)].map((word) => name.slice(word.index));
};

// Whether every word of the query starts a word of the name, a keyword, the owner, or a word of the description.
export const isMatchingSearch = (
  listing: Pick<PackageListing, 'name' | 'owner' | 'keywords' | 'description'>,
  query: PackageSearchText,
): boolean =>
{
  const terms = [
    ...listNameEndings(listing.name),
    ...[...listing.keywords, listing.owner, listing.description].flatMap(toPackageSearchWords),
  ];

  return toPackageSearchWords(query).every((word) => terms.some((term) => term.startsWith(word)));
};
