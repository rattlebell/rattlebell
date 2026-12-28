import { describe, expect, it } from 'vitest';

import { findDocComment, splitSourceLines } from './doc-comments.ts';

// Finds the comment of the declaration whose first character the mark @ stands before.
const findMarkedDocComment = (markedText: string): string | null =>
{
  const [textBefore = '', textAfter = ''] = markedText.split('@');
  const linesBefore = textBefore.split('\n');

  return findDocComment(splitSourceLines(`${textBefore}${textAfter}`), {
    line: linesBefore.length,
    column: [...(linesBefore.at(-1) ?? '')].length + 1,
  });
};

describe('findDocComment', () =>
{
  it.each([
    { title: 'the line above', text: '/// Adds.\n@fn add() {}', expected: 'Adds.' },
    {
      title: 'lines above across blank lines and plain comments',
      text: '/// One.\n\n// no\n/// Two.\n@fn add() {}',
      expected: 'One.\nTwo.',
    },
    {
      title: 'lines above, among, and below attributes',
      text: '/// One.\n@#[total]\n/// Two.\n#[inline] // no\n/// Three.\nfn add() {}',
      expected: 'One.\nTwo.\nThree.',
    },
    { title: 'a line above a further attribute', text: '/// One.\n#[total]\n@fn add() {}', expected: 'One.' },
    {
      title: 'the line after an attribute of several lines',
      text: '@#[derive(\n  Clone, // ]\n  Copy,\n)] #[inline]\n/// One.\nstruct Sum;',
      expected: 'One.',
    },
    {
      title: 'the line after an attribute whose texts hold brackets',
      text: '@#[note("]\\"", \']\', r#"]"]"#)]\n/// One.\nfn add() {}',
      expected: 'One.',
    },
    {
      title: 'the line after an attribute whose text and comment go on over a line end',
      text: '@#[note("] \\\n", /* ]\n*/)]\n/// One.\nfn add() {}',
      expected: 'One.',
    },
    {
      title: 'an indented line with a line break of Windows',
      text: '  /// One.\r\n  ///  Two.\r\n  @fn add() {}',
      expected: 'One.\n Two.',
    },
    { title: 'a text without a blank after the marker', text: '///One.\n@fn add() {}', expected: 'One.' },
    {
      title: 'a text without blank ends',
      text: '///\n/// One.\n///\n/// Two.  \n///\n@fn add() {}',
      expected: 'One.\n\nTwo.',
    },
    {
      title: 'a first line indented as code',
      text: '///\n///     one()\n/// One.\n@fn add() {}',
      expected: '    one()\nOne.',
    },
    { title: 'the line above a word alone on its line', text: '/// One.\n@pub\nfn add() {}', expected: 'One.' },
    { title: 'the line above a keyword alone on its line', text: '/// One.\n@struct // it\nSum;', expected: 'One.' },
    { title: 'the line above a comment after a keyword', text: '/// One.\n@fn /* it */ add() {}', expected: 'One.' },
  ])('takes $title', (testCase) =>
  {
    expect(findMarkedDocComment(testCase.text)).toBe(testCase.expected);
  });

  it.each([
    { title: 'no comment stands', text: 'mod sums;\n@fn add() {}' },
    { title: 'the comment is blank', text: '///\n///  \n@fn add() {}' },
    { title: 'the comment has another form', text: '//! No.\n//// No.\n// No.\n@fn add() {}' },
    { title: 'a block comment stands', text: '/** No. */\n@fn add() {}' },
    { title: 'code stands between', text: '/// Of one.\nfn one() {}\n@fn add() {}' },
    { title: 'code stands after an attribute between', text: '/// Of one.\n#[inline] fn one() {}\n@fn add() {}' },
    { title: 'the comment follows code on its line', text: 'fn one() {} /// No.\n@fn add() {}' },
    {
      title: 'something stands before the declaration on its line',
      text: '/// Of the module.\nmod sums { @fn add() {} }',
    },
    { title: 'a macro is called at the place', text: '/// Of something else.\n@make!(Sum);' },
    { title: 'a macro is called by its path', text: '/// Of something else.\n@crate::sums::make!(Sum);' },
    { title: 'a macro is called over several lines', text: '/// Of something else.\n@make /* it */\n!(Sum);' },
  ])('answers null where $title', (testCase) =>
  {
    expect(findMarkedDocComment(testCase.text)).toBeNull();
  });

  // Read again from each of them, a line of this length takes longer than a spec may.
  it.each([
    { title: 'comments', opening: '#[note(', part: '/* ', closing: '*/ '.repeat(100_000) },
    { title: 'raw texts', opening: '#[note(', part: 'r#" ', closing: '"#' },
    { title: 'texts', opening: '#[note("', part: '\\" ', closing: '"' },
  ])('reads a line once that opens many $title without their end', (testCase) =>
  {
    const attribute = `${testCase.opening}${testCase.part.repeat(100_000)}\n${testCase.closing})]`;

    expect(findMarkedDocComment(`@${attribute}\n/// One.\nfn add() {}`)).toBe('One.');
  });

  it('counts the column in characters', () =>
  {
    const lines = splitSourceLines('/// One.\n\u{1F600} fn add() {}');

    expect(findDocComment(lines, { line: 2, column: 3 })).toBeNull();
    expect(findDocComment(lines, { line: 2, column: 1 })).toBe('One.');
  });

  it('answers null for a line the file lacks', () =>
  {
    expect(findDocComment(splitSourceLines('/// One.'), { line: 9, column: 1 })).toBeNull();
  });
});
