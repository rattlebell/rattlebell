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
    { title: 'Tangut', text: '\u{17000}', columns: 2 },
    { title: 'the circled numbers of the East Asian scripts', text: '\u3248\u324f', columns: 4 },
    { title: 'an emoji of two code units', text: '🚀', columns: 2 },
    { title: 'a sign drawn as an emoji', text: '\u26a0\ufe0f', columns: 2 },
    { title: 'a keycap', text: '1\ufe0f\u20e3', columns: 2 },
    { title: 'the signs of bell', text: '✓▲✗◆■━└─', columns: 8 },
  ])('counts the columns of $title', (testCase) =>
  {
    expect(measureTextColumns(testCase.text)).toBe(testCase.columns);
  });
});
