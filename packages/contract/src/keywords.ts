import { z } from 'zod';

import { KEYWORD_MAX_LENGTH, PACKAGE_INDEXED_KEYWORD_MAX_COUNT } from './limits.ts';

// A letter or a digit of any script first, then letters, combining marks, digits, and - _ . + #.
const keywordExpression = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}_.+#-]*$/u;
const whitespaceRunExpression = /\s+/gu;

const toKeywordNormalForm = (text: string): string =>
{
  return text.normalize('NFKC').toLowerCase().trim().replace(whitespaceRunExpression, '-');
};

const isKeywordText = (text: string): boolean =>
{
  return keywordExpression.test(text) && [...text].length <= KEYWORD_MAX_LENGTH;
};

// A keyword in the normal form under which the registry indexes and searches it.
export const keywordSchema = z.string()
  .refine((text) => isKeywordText(text) && toKeywordNormalForm(text) === text, 'not a keyword in its normal form')
  .brand<'Keyword'>();

export type Keyword = z.infer<typeof keywordSchema>;

// NFKC, lower case, trimmed, each run of whitespace one hyphen; null for a text with no normal form.
export const toKeyword = (text: string): Keyword | null =>
{
  const parsed = keywordSchema.safeParse(toKeywordNormalForm(text));

  return parsed.success ? parsed.data : null;
};

// The keywords of a manifest the registry indexes: the first distinct normal forms in their order, skipping a keyword
// with none.
export const toIndexedKeywords = (keywords: string[]): Keyword[] =>
{
  const normalForms = keywords.map(toKeyword).filter((keyword) => keyword !== null);

  return [...new Set(normalForms)].slice(0, PACKAGE_INDEXED_KEYWORD_MAX_COUNT);
};

// What a keyword holds in its normal form, for each refusal of a text without one.
export const keywordRuleText =
  `up to ${KEYWORD_MAX_LENGTH} letters, digits, and - _ . + #, starting with a letter or a digit`;

// A keyword as a reader typed it, parsed into its normal form.
export const keywordQuerySchema = z.string().transform((text, context): Keyword =>
{
  const keyword = toKeyword(text);

  if (keyword === null)
  {
    context.addIssue({ code: 'custom', message: `not a keyword: ${keywordRuleText}` });

    return z.NEVER;
  }

  return keyword;
});
