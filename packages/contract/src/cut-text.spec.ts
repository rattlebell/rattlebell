import { describe, expect, it } from 'vitest';

import { cutText } from './cut-text.ts';

describe('cutText', () =>
{
  it.each([
    { title: 'a text of the length as it is', text: 'abc', cut: 'abc' },
    { title: 'the start of a longer text', text: 'abcd', cut: 'abc' },
    { title: 'no half of a character of two code units', text: 'ab\u{1f525}', cut: 'ab' },
  ])('answers $title', (example) =>
  {
    expect(cutText(example.text, 3)).toBe(example.cut);
  });
});
