import { describe, expect, it } from 'vitest';

import { measureTextColumns } from './text-columns.ts';

describe('measureTextColumns', () =>
{
  it.each([
    { title: 'no text', text: '', columns: 0 },
    { title: 'Latin letters', text: 'Lösung', columns: 6 },
    { title: 'an accent of its own', text: 'e\u0301', columns: 1 },
    { title: 'Chinese', text: '漏洞', columns: 4 },
    { title: 'Japanese and Korean', text: 'かな한글', columns: 8 },
    { title: 'an emoji of two code units', text: '🚀', columns: 2 },
    { title: 'the signs of bell', text: '✓▲✗◆■━└─', columns: 8 },
  ])('counts the columns of $title', (testCase) =>
  {
    expect(measureTextColumns(testCase.text)).toBe(testCase.columns);
  });
});
