import { z } from 'zod';

import { formatChoices } from './format-choices.ts';
import { PACKAGE_SEARCH_TEXT_MAX_LENGTH, PACKAGE_SEARCH_WORD_MAX_COUNT } from './limits.ts';
import { toPackageNamePrefix } from './names.ts';

// In the order the website shows them.
export const packageRankings = ['stars', 'score', 'newest', 'weekly-downloads'] as const;
export const packageRankingChoices = formatChoices(packageRankings);

const whitespaceRunExpression = /\s+/u;
const leadingAtSignsExpression = /^@+/u;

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
export const packageSearchTextSchema = z.string()
  // Before the transform too, since a compatibility character grows to as many as 18 in it.
  .max(PACKAGE_SEARCH_TEXT_MAX_LENGTH)
  .transform((text) => toPackageSearchText(text))
  .pipe(
    z.string().min(1).max(PACKAGE_SEARCH_TEXT_MAX_LENGTH).refine(
      (text) => toPackageSearchWords(text).length <= PACKAGE_SEARCH_WORD_MAX_COUNT,
      `more than ${PACKAGE_SEARCH_WORD_MAX_COUNT} words`,
    ),
  )
  .brand<'PackageSearchText'>();

export type PackageSearchText = z.infer<typeof packageSearchTextSchema>;
