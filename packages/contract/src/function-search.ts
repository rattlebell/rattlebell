import type { z } from 'zod';

import { formatChoices } from './format-choices.ts';
import {
  FUNCTION_SEARCH_TEXT_MAX_LENGTH,
  FUNCTION_SEARCH_WORD_MAX_COUNT,
  FUNCTION_TYPE_TEXT_MAX_LENGTH,
} from './limits.ts';
import { buildNormalTextSchema } from './normal-text.ts';
import { toPackageSearchWords } from './package-search.ts';

// How a text of Rattle becomes what the search of functions compares. The registry maps what it searches the same way.

// Where the words have to stand: anywhere in the function, or all of them in one clause of its contract. The keyword and
// the name of a clause are words of it.
export const functionSearchScopes = ['function', 'clause'] as const;
export const functionSearchScopeChoices = formatChoices(functionSearchScopes);

export type FunctionSearchScope = (typeof functionSearchScopes)[number];

const identifierExpression = /[\p{L}\p{N}\p{M}_]+/gu;
// A run of underscores alone is no name.
const namedExpression = /[\p{L}\p{N}]/u;

const lifetimeExpression = /'[\p{L}_][\p{L}\p{N}_]*\s*,?\s*/gu;
const pathPrefixExpression = /(?<![\p{L}\p{N}\p{M}_])(?:[\p{L}\p{N}\p{M}_]*\s*::\s*)+/gu;
const symbolExpression = /\s*([^\p{L}\p{N}\p{M}_\s])\s*/gu;
// The words that stand before a type: mut and const behind a sign, dyn and impl anywhere.
const typePrefixWordExpression =
  /((?<=[&*])(?:mut|const)|(?<![\p{L}\p{N}\p{M}_])(?:dyn|impl))(?![\p{L}\p{N}\p{M}_]) ?/gu;
// The placeholder of Rattle for any type, and whatever stands behind it.
const placeholderTailExpression = /(?<![\p{L}\p{N}\p{M}_])_(?![\p{L}\p{N}\p{M}_])[^]*$/u;

// The names a text holds, as they are written: a, len, and b of a.len()==b.
export const listIdentifiers = (text: string): string[] =>
{
  return Array.from(text.normalize('NFKC').matchAll(identifierExpression), (match) => match[0])
    .filter((run) => namedExpression.test(run));
};

// Of a name, which holds no blank, no @, and no -, toPackageSearchWords changes the case and the form alone.
export const foldIdentifier = (identifier: string): string =>
{
  return toPackageSearchWords(identifier).join('');
};

// A word asked for matches the start of a name or of a part of one, so sorted finds is_sorted.
export const toFunctionSearchWords = (text: string): string[] =>
{
  return [...new Set(listIdentifiers(text).map((identifier) => foldIdentifier(identifier)))];
};

// A client sends the text in this form, so every spelling of one search is one URL.
export const toFunctionSearchText = (text: string): string =>
{
  return toFunctionSearchWords(text).join(' ');
};

// A type in the one form in which types are compared: no path before a name, no lifetime, no blank a reader could leave
// out, and no upper case. &'a mut [core::option::Option<T>] becomes &mut [option<t>]. One blank always follows a word that
// stands before a type, also at the end, so the start &mut never matches &mutex<t>.
export const toFunctionTypeText = (text: string): string =>
{
  return text
    .normalize('NFKC')
    .replaceAll(/\s+/gu, ' ')
    .replaceAll(/\p{C}/gu, '')
    .replaceAll(lifetimeExpression, '')
    .replaceAll(pathPrefixExpression, '')
    .replaceAll(symbolExpression, '$1')
    .replaceAll('<>', '')
    .replaceAll(identifierExpression, (identifier) => foldIdentifier(identifier))
    .trim()
    .replaceAll(typePrefixWordExpression, '$1 ');
};

// A type a reader asks for. It matches from any token of a type on, so usize finds option<usize>, and nothing counts from
// the first placeholder on, so &[_] finds every slice taken by reference. What is left takes the one form again, so the
// registry reads the text a client sends as the client did.
const toAskedTypeText = (text: string): string =>
{
  return toFunctionTypeText(toFunctionTypeText(text).replace(placeholderTailExpression, ''));
};

export const functionSearchTextSchema = buildNormalTextSchema({
  maxLength: FUNCTION_SEARCH_TEXT_MAX_LENGTH,
  toNormalForm: toFunctionSearchText,
})
  .refine(
    (text) => toFunctionSearchWords(text).length <= FUNCTION_SEARCH_WORD_MAX_COUNT,
    `more than ${FUNCTION_SEARCH_WORD_MAX_COUNT} words`,
  )
  .brand<'FunctionSearchText'>();

export type FunctionSearchText = z.infer<typeof functionSearchTextSchema>;

export const functionTypeTextSchema = buildNormalTextSchema({
  maxLength: FUNCTION_TYPE_TEXT_MAX_LENGTH,
  toNormalForm: toAskedTypeText,
}).brand<'FunctionTypeText'>();

export type FunctionTypeText = z.infer<typeof functionTypeTextSchema>;
