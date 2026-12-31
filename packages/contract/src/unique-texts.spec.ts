import { describe, expect, it } from 'vitest';

import { hasUniqueNames, hasUniqueTexts } from './unique-texts.ts';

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

describe('hasUniqueNames', () =>
{
  it.each([
    { entries: [{ name: 'a', size: 1 }, { name: 'b', size: 1 }], isUnique: true },
    { entries: [{ name: 'a', size: 1 }, { name: 'a', size: 2 }], isUnique: false },
  ])('answers $isUnique for $entries, by their names alone', (testCase) =>
  {
    expect(hasUniqueNames(testCase.entries)).toBe(testCase.isUnique);
  });
});
