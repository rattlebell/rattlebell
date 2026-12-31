import { describe, expect, it } from 'vitest';

import { gitObjectIdSchema, gitRefNameSchema, gitRepositoryUrlSchema } from './git-source.ts';
import { gitObjectIdTexts, gitRefNameTexts, gitRepositoryUrlTexts } from './manifest.fixtures.ts';

describe.each([
  { name: 'gitRepositoryUrlSchema', schema: gitRepositoryUrlSchema, texts: gitRepositoryUrlTexts },
  { name: 'gitRefNameSchema', schema: gitRefNameSchema, texts: gitRefNameTexts },
  { name: 'gitObjectIdSchema', schema: gitObjectIdSchema, texts: gitObjectIdTexts },
])('$name', ({ schema, texts }) =>
{
  it.each(texts.accepted)('accepts %j', (text) =>
  {
    expect(schema.parse(text)).toBe(text);
  });

  it.each(texts.refused)('refuses %j', (text) =>
  {
    expect(schema.safeParse(text).success).toBe(false);
  });
});
