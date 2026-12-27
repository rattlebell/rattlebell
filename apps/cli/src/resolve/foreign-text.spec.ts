import { describe, expect, it } from 'vitest';

import { toOneLine } from './foreign-text.ts';

describe('toOneLine', () =>
{
  it.each([
    { title: 'a plain text as it is', text: 'MIT OR Apache-2.0', line: 'MIT OR Apache-2.0' },
    { title: 'letters beyond ASCII as they are', text: 'Größe 你好', line: 'Größe 你好' },
    { title: 'line breaks as one blank', text: 'MIT\r\n\nproved: yes', line: 'MIT proved: yes' },
    { title: 'a next line, a line, and a paragraph separator', text: 'a\u0085b\u2028c\u2029d', line: 'a b c d' },
    { title: 'tabs and wide blanks as one blank', text: 'a\t \u00a0\u3000b', line: 'a b' },
    { title: 'no blank around the text', text: '\n MIT \n', line: 'MIT' },
    { title: 'an escape sequence without its escape', text: '\u001b[2JMIT\u009b0m', line: '[2JMIT0m' },
    { title: 'no bidirectional override', text: '\u202eTIM\u202c \u2066x\u2069', line: 'TIM x' },
    { title: 'no zero-width character', text: 'M\u200bI\ufeffT\u200d', line: 'MIT' },
    { title: 'no blank for a character taken out between two', text: 'a \u200b\u0007 b', line: 'a b' },
    { title: 'nothing of a text without a visible character', text: '\u200b\n\u0000', line: '' },
  ])('answers $title', (example) =>
  {
    expect(toOneLine(example.text)).toBe(example.line);
  });
});
