import { describe, expect, it } from 'vitest';

import { quoteForeignText, toOneLine, toVersionNoticeLine } from './foreign-text.ts';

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
    { title: 'no Hangul filler', text: 'M\u3164I\u115fT', line: 'MIT' },
    { title: 'no joiner and no variation selector', text: 'M\u034fI\ufe0fT', line: 'MIT' },
    { title: 'no blank braille pattern', text: 'M\u2800IT', line: 'MIT' },
    { title: 'nothing of a text that only looks empty', text: '\u3164\u115f\u034f\ufe0f\u2800', line: '' },
    { title: 'no blank for a character taken out between two', text: 'a \u200b\u0007 b', line: 'a b' },
    { title: 'nothing of a text without a visible character', text: '\u200b\n\u0000', line: '' },
  ])('answers $title', (example) =>
  {
    expect(toOneLine(example.text)).toBe(example.line);
  });
});

describe('toVersionNoticeLine', () =>
{
  it.each([
    { title: 'a joiner between letters', text: 'می\u200cخواهم', line: 'می\u200cخواهم' },
    {
      title: 'a joined emoji with its selector',
      text: '\u2764\ufe0f\u200d\u{1f525}',
      line: '\u2764\ufe0f\u200d\u{1f525}',
    },
    { title: 'no bidirectional override', text: '\u202eOld\u202c \u2066x\u2069', line: 'Old x' },
    { title: 'an escape sequence without its escape', text: '\u001b[2JOld\u009b0m', line: '[2JOld0m' },
    { title: 'no filler', text: 'O\u115f\u1160l\u2800d\u3164\u3164.\uffa0', line: 'Old.' },
    { title: 'line breaks and tabs as one blank', text: 'Old.\r\n\tUse\u0085a\u2028b\u2029c', line: 'Old. Use a b c' },
    { title: 'no blank around the text', text: '\n Old. \u0000', line: 'Old.' },
  ])('answers $title', (example) =>
  {
    expect(toVersionNoticeLine(example.text)).toBe(example.line);
  });
});

describe('quoteForeignText', () =>
{
  it('answers one line in quotes the text cannot close', () =>
  {
    expect(quoteForeignText('broken").\nRun "bell add other')).toBe(`"broken'). Run 'bell add other"`);
  });
});
