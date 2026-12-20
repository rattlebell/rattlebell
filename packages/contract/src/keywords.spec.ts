import { describe, expect, it } from 'vitest';

import { keywordQuerySchema, keywordSchema, toIndexedKeywords, toKeyword } from './keywords.ts';
import { KEYWORD_MAX_LENGTH, PACKAGE_INDEXED_KEYWORD_MAX_COUNT } from './limits.ts';

describe('toKeyword', () =>
{
  it.each([
    ['rust', 'rust'],
    ['  Rust  ', 'rust'],
    ['Machine Learning', 'machine-learning'],
    ['machine \t learning', 'machine-learning'],
    ['ＭＡＣＨＩＮＥ-learning', 'machine-learning'],
    ['c++', 'c++'],
    ['C#', 'c#'],
    ['node.js', 'node.js'],
    ['file_path', 'file_path'],
    ['2fa', '2fa'],
    ['日本語', '日本語'],
    ['Straße', 'straße'],
    ['हिन्दी', 'हिन्दी'],
  ])('maps %j to %j', (text, keyword) =>
  {
    expect(toKeyword(text)).toBe(keyword);
  });

  it.each(['', '   ', '-rust', '.rust', '#rust', 'rust/web', 'rust,web', '@scope', 'a'.repeat(KEYWORD_MAX_LENGTH + 1)])(
    'has no keyword for %j',
    (text) =>
    {
      expect(toKeyword(text)).toBeNull();
    },
  );

  it('takes a keyword of the longest length', () =>
  {
    expect(toKeyword('a'.repeat(KEYWORD_MAX_LENGTH))).toBe('a'.repeat(KEYWORD_MAX_LENGTH));
  });

  it('counts the length in characters, not in code units', () =>
  {
    expect(toKeyword('𠀀'.repeat(KEYWORD_MAX_LENGTH))).toBe('𠀀'.repeat(KEYWORD_MAX_LENGTH));
    expect(toKeyword('𠀀'.repeat(KEYWORD_MAX_LENGTH + 1))).toBeNull();
  });

  it.each(['Machine Learning', 'ＭＡＣＨＩＮＥ-learning', 'Straße', 'C#', 'ℌello'])(
    'is its own normal form for %j',
    (text) =>
    {
      const keyword = toKeyword(text);

      expect(keyword).not.toBeNull();
      expect(toKeyword(keyword ?? '')).toBe(keyword);
    },
  );
});

describe('keywordSchema', () =>
{
  it('takes a keyword in its normal form', () =>
  {
    expect(keywordSchema.safeParse('machine-learning').success).toBe(true);
  });

  it.each(['Rust', ' rust', 'machine learning', 'ＲＵＳＴ', ''])(
    'refuses %j, which is not its own normal form',
    (text) =>
    {
      expect(keywordSchema.safeParse(text).success).toBe(false);
    },
  );
});

describe('keywordQuerySchema', () =>
{
  it('parses a typed keyword into its normal form', () =>
  {
    expect(keywordQuerySchema.parse(' Machine Learning ')).toBe('machine-learning');
  });

  it.each(['', '-', 'rust/web'])('refuses %j', (text) =>
  {
    expect(keywordQuerySchema.safeParse(text).success).toBe(false);
  });
});

describe('toIndexedKeywords', () =>
{
  it('keeps the first distinct normal forms in the order of the manifest', () =>
  {
    expect(toIndexedKeywords(['Web', 'rust', 'web', 'Machine Learning', 'machine-learning'])).toEqual([
      'web',
      'rust',
      'machine-learning',
    ]);
  });

  it('skips a keyword without a normal form', () =>
  {
    expect(toIndexedKeywords(['rust/web', 'rust', ''])).toEqual(['rust']);
  });

  it('indexes at most the limit', () =>
  {
    const keywords = Array.from({ length: PACKAGE_INDEXED_KEYWORD_MAX_COUNT + 4 }, (_, i) => `keyword${i}`);

    expect(toIndexedKeywords(keywords)).toEqual(keywords.slice(0, PACKAGE_INDEXED_KEYWORD_MAX_COUNT));
  });

  it('counts the limit after the duplicates are gone', () =>
  {
    const keywords = Array.from({ length: PACKAGE_INDEXED_KEYWORD_MAX_COUNT }, (_, i) => `keyword${i}`);

    expect(toIndexedKeywords(['keyword0', 'KEYWORD0', ...keywords])).toEqual(keywords);
  });
});
