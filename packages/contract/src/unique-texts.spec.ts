import { describe, expect, it } from 'vitest';

import { hasUniqueTexts } from './unique-texts.ts';

describe('hasUniqueTexts', () =>
{
  it.each([
    { texts: [], isUnique: true },
    { texts: ['a'], isUnique: true },
    { texts: ['a', 'A', ''], isUnique: true },
    { texts: ['a', 'b', 'a'], isUnique: false },
    { texts: ['', ''], isUnique: false },
  ])('answers $isUnique for $texts', (testCase) =>
  {
    expect(hasUniqueTexts(testCase.texts)).toBe(testCase.isUnique);
  });
});
