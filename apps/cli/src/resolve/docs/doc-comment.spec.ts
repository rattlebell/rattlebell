import type { DocCommentSpan } from './doc-comment-spans.ts';
import type { DocCommentBlock } from './doc-comment.ts';

import { describe, expect, it } from 'vitest';

import { recordedDocuments } from '@rattlebell/proof-system/recorded-documents.fixtures';

import { parseDocComment } from './doc-comment.ts';

const buildText = (text: string): DocCommentSpan =>
{
  return { kind: 'text', text: text };
};

const buildParagraph = (...spans: (string | DocCommentSpan)[]): DocCommentBlock =>
{
  return { kind: 'paragraph', spans: spans.map((span) => typeof span === 'string' ? buildText(span) : span) };
};

const buildList = (firstNumber: number | null, ...items: DocCommentBlock[][]): DocCommentBlock =>
{
  return { kind: 'list', firstNumber: firstNumber, items: items };
};

const buildCode = (text: string): DocCommentBlock =>
{
  return { kind: 'code-block', text: text };
};

describe('parseDocComment', () =>
{
  it.each<{ title: string; text: string; blocks: DocCommentBlock[]; }>([
    { title: 'nothing in an empty comment', text: '\n  \n', blocks: [] },
    {
      title: 'paragraphs with the line breaks of the comment',
      text: 'One\n  goes on.\n\n\nTwo.',
      blocks: [buildParagraph('One\ngoes on.'), buildParagraph('Two.')],
    },
    {
      title: 'a heading, which ends the paragraph above it',
      text: 'Text\n## Errors ##\n#none',
      blocks: [
        buildParagraph('Text'),
        { kind: 'heading', spans: [buildText('Errors')] },
        buildParagraph('#none'),
      ],
    },
    {
      title: 'a fenced block, whatever stands in it',
      text: '```rt\nlet a = 1;\n\n  # *b*\n~~~\n```\nText',
      blocks: [buildCode('let a = 1;\n\n  # *b*\n~~~'), buildParagraph('Text')],
    },
    {
      title: 'a fence that nobody closes, up to the end',
      text: '~~~\na\n```',
      blocks: [buildCode('a\n```')],
    },
    {
      title: 'a block of indented code between paragraphs, and no indented line of a paragraph',
      text: 'Text\n    goes on\n\n    a\n\n\t  b\n\nEnd',
      blocks: [buildParagraph('Text\ngoes on'), buildCode('a\n\n  b'), buildParagraph('End')],
    },
    {
      title: 'a list in a list, with a line that goes on too far left',
      text: '- one\ngoes on\n  1. inner\n  2. other\n- two\n\n  below\n\nText',
      blocks: [
        buildList(
          null,
          [buildParagraph('one\ngoes on'), buildList(1, [buildParagraph('inner')], [buildParagraph('other')])],
          [buildParagraph('two'), buildParagraph('below')],
        ),
        buildParagraph('Text'),
      ],
    },
    {
      title: 'the first number of a list, and another list behind another mark',
      text: '3. three\n4. four\n* star\n-',
      blocks: [
        buildList(3, [buildParagraph('three')], [buildParagraph('four')]),
        buildList(null, [buildParagraph('star')]),
        buildList(null, []),
      ],
    },
    {
      title: 'code in an item of a list',
      text: '- ```\n  a\n\n  - b\n  ```\n- c',
      blocks: [buildList(null, [buildCode('a\n\n- b')], [buildParagraph('c')])],
    },
    {
      title: 'a line behind the fence of an item as a paragraph of its own',
      text: '1. Do:\n   ```\n   x\n   ```\nThen go on.',
      blocks: [buildList(1, [buildParagraph('Do:'), buildCode('x')]), buildParagraph('Then go on.')],
    },
    {
      title: 'a line behind the indented code of an item as a paragraph of its own',
      text: '- a\n\n      x\nText',
      blocks: [buildList(null, [buildParagraph('a'), buildCode('x')]), buildParagraph('Text')],
    },
    {
      title: 'a line behind the heading of an item as a paragraph of its own',
      text: '- # H\ntext',
      blocks: [buildList(null, [{ kind: 'heading', spans: [buildText('H')] }]), buildParagraph('text')],
    },
    {
      title: 'a line behind the code of an inner item as a paragraph of its own',
      text: '- - ```\n    x\n    ```\ntext',
      blocks: [buildList(null, [buildList(null, [buildCode('x')])]), buildParagraph('text')],
    },
    {
      title: 'a line behind the paragraph of an inner item as part of it, however deep it stands',
      text: '- a\n  - b\n\n        c\n\n    d\ngoes on',
      blocks: [
        buildList(null, [
          buildParagraph('a'),
          buildList(null, [buildParagraph('b'), buildCode('c'), buildParagraph('d\ngoes on')]),
        ]),
      ],
    },
    {
      title: 'a number at the start of a line of prose as prose',
      text: 'It is of\n1950. A text.',
      blocks: [buildParagraph('It is of\n1950. A text.')],
    },
    {
      title: 'a table, a quote, a line, and HTML as their characters',
      text: '| a | b |\n|---|---|\n\n> quote\n\n* * *\n\n<b class="*x*">*</b>',
      blocks: [
        buildParagraph('| a | b |\n|---|---|'),
        buildParagraph('> quote'),
        buildParagraph('* * *'),
        buildParagraph('<b class="*x*">*</b>'),
      ],
    },
  ])('reads $title', (testCase) =>
  {
    expect(parseDocComment(testCase.text)).toEqual(testCase.blocks);
  });

  it('reads the comment of a published function', () =>
  {
    const decode = recordedDocuments.base64.functions.find((entry) => entry.path.endsWith('Config::decode'));
    const blocks = parseDocComment(decode?.docComment ?? '');

    expect(blocks.map((block) => block.kind)).toEqual(['paragraph', 'paragraph', 'list']);
    expect(blocks[2]).toMatchObject({ firstNumber: 1, items: { length: 5 } });
  });
});

describe('the spans of a paragraph', () =>
{
  const buildCodeSpan = (text: string): DocCommentSpan =>
  {
    return { kind: 'code', text: text };
  };

  const buildAddress = (text: string): DocCommentSpan =>
  {
    return { kind: 'address', text: text };
  };

  const buildStrong = (...spans: DocCommentSpan[]): DocCommentSpan =>
  {
    return { kind: 'strong', spans: spans };
  };

  const buildEmphasis = (...spans: DocCommentSpan[]): DocCommentSpan =>
  {
    return { kind: 'emphasis', spans: spans };
  };

  it.each<{ text: string; spans: (string | DocCommentSpan)[]; }>([
    { text: 'a `b *c*` d', spans: ['a ', buildCodeSpan('b *c*'), ' d'] },
    { text: '`` a`b `` ` c', spans: [buildCodeSpan('a`b'), ' ` c'] },
    { text: '`two\nlines`', spans: [buildCodeSpan('two lines')] },
    { text: '**a** and *b*', spans: [buildStrong(buildText('a')), ' and ', buildEmphasis(buildText('b'))] },
    { text: '__c__ and _d_', spans: [buildStrong(buildText('c')), ' and ', buildEmphasis(buildText('d'))] },
    { text: '***a** b*', spans: [buildEmphasis(buildStrong(buildText('a')), buildText(' b'))] },
    { text: '*a **b*', spans: ['*a *', buildEmphasis(buildText('b'))] },
    { text: '*a**b*', spans: [buildEmphasis(buildText('a**b'))] },
    { text: 'greeting_volume_max, 2 * 3 * 4, a* b', spans: ['greeting_volume_max, 2 * 3 * 4, a* b'] },
    { text: '\\*a\\* \\`b\\` \\c \\\\', spans: ['*a* `b` \\c \\'] },
    { text: '[`a`](www.b.c/d_(e) "Title").', spans: [buildCodeSpan('a'), ' (', buildAddress('www.b.c/d_(e)'), ').'] },
    {
      text: '[a](<b c>) [d](Vec::new)',
      spans: ['a (', buildAddress('b c'), ') d (', buildAddress('Vec::new'), ')'],
    },
    { text: '*[a](b)*', spans: [buildEmphasis(buildText('a ('), buildAddress('b'), buildText(')'))] },
    { text: '[a [b](c) d](e)', spans: ['a b (', buildAddress('c'), ') d (', buildAddress('e'), ')'] },
    { text: '**https://a.b/c_d**,', spans: [buildStrong(buildAddress('https://a.b/c_d')), ','] },
    { text: '(See www.a.b/c_(d)).', spans: ['(See ', buildAddress('www.a.b/c_(d)'), ').'] },
    { text: '<https://a.b> and https://', spans: ['<', buildAddress('https://a.b'), '> and https://'] },
    { text: '[a], [a][b], [a]() and [a](b c)', spans: ['[a], [a][b], [a]() and [a](b c)'] },
    {
      text: '![*a*](b.png) and ![c](https://a.b)',
      spans: ['![*a*](b.png) and ![c](', buildAddress('https://a.b'), ')'],
    },
    { text: '[![a](b)](c)', spans: ['![a](b) (', buildAddress('c'), ')'] },
    {
      text: '<a title="*b*" href="https://a.b">',
      spans: ['<a title="*b*" href="', buildAddress('https://a.b'), '">'],
    },
  ])('are read from $text', (testCase) =>
  {
    expect(parseDocComment(testCase.text)).toEqual([buildParagraph(...testCase.spans)]);
  });
});

// How deep the lists and the emphasis of a comment stand in one another.
const measureDepth = (nodes: (DocCommentBlock | DocCommentSpan)[]): number =>
{
  const depths = nodes.map((node) =>
  {
    switch (node.kind)
    {
      case 'list':
        return 1 + measureDepth(node.items.flat());
      case 'strong':
      case 'emphasis':
        return 1 + measureDepth(node.spans);
      case 'paragraph':
      case 'heading':
        return measureDepth(node.spans);
      case 'text':
      case 'code':
      case 'address':
      case 'code-block':
        return 0;
    }
  });

  return depths.reduce((deepest, depth) => Math.max(deepest, depth), 0);
};

const MEGABYTE = 1024 * 1024;
const TIME_MAX_MS = 15_000;

describe('a hostile comment of a megabyte', () =>
{
  it.each([
    'a',
    ' ',
    '\n',
    '\t',
    '\\',
    '*',
    '_',
    '*a',
    '**a*',
    '*a_b ',
    'a* *b ',
    '`',
    '` `` ``` ',
    '[',
    ']',
    '[a](',
    '[a](b c ',
    '![',
    '![a](b',
    '(',
    ')',
    '<',
    '<a',
    '<a>',
    'https://',
    'https://a.b/)',
    'https://a.b ',
    '<a https://a.b> ',
    'www.',
    '- ',
    '* a\n',
    '- a\n\n',
    '1. ',
    '> ',
    '#',
    '# a\n',
    '```\n',
    '~',
    '- ```\n',
    '    a\n',
    '\u{1F600}',
    '\uD800',
  ])('is read in linear time and to a small depth: %j', { timeout: TIME_MAX_MS }, (part) =>
  {
    const text = part.repeat(Math.ceil(MEGABYTE / part.length));

    expect(measureDepth(parseDocComment(text))).toBeLessThanOrEqual(16);
  });

  it.each([
    { title: 'nested links', opening: '[a](', closing: ')' },
    { title: 'nested images', opening: '![', closing: '](b)' },
    { title: 'links whose target is none', opening: '[a](b c', closing: ')' },
    { title: 'nested emphasis', opening: '*a ', closing: ' a*' },
    { title: 'emphasis of long runs', opening: '*', closing: 'a*' },
  ])('is read in linear time with $title', { timeout: TIME_MAX_MS }, (testCase) =>
  {
    const count = Math.ceil(MEGABYTE / (testCase.opening.length + testCase.closing.length));
    const text = `${testCase.opening.repeat(count)}x${testCase.closing.repeat(count)}`;

    expect(measureDepth(parseDocComment(text))).toBeLessThanOrEqual(16);
  });

  it('is read in linear time with each line of a list deeper than the one above', { timeout: TIME_MAX_MS }, () =>
  {
    const text = Array.from({ length: 1400 }, (_, index) => `${' '.repeat(index)}- a`).join('\n');

    expect(measureDepth(parseDocComment(text))).toBeLessThanOrEqual(16);
  });
});
