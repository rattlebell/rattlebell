import { describe, expect, it } from 'vitest';

import type { Block } from '../output/blocks.ts';

import { buildNext, buildNote, buildStatus, buildStatusRow, parseProse } from '../output/blocks.ts';
import { drawPlainBlocks, drawPlainError } from './draw-plain.ts';

describe('drawPlainBlocks', () =>
{
  it('writes short lines without a sign, a bar, a blank line, or a next step', () =>
  {
    const blocks: Block[] = [
      {
        kind: 'status',
        rows: [
          buildStatusRow({ state: 'done', title: '36 packages', detail: '32 downloaded' }),
          buildStatusRow({ state: 'done', title: 'Lockfile', detail: 'unchanged', lines: ['for bell 0.9'] }),
        ],
        body: [buildNote('a body')],
      },
      buildStatus({ state: 'attention', title: 'json 1.0.0 is yanked' }),
      {
        kind: 'bar',
        parts: [{ role: 'done', label: 'proved', count: 1 }, { role: 'aside', label: 'no contract', count: 1999 }],
        caption: null,
      },
      { kind: 'bar', parts: [{ role: 'done', label: 'proved', count: 2 }], caption: '2 of 2 packages proved' },
      buildNext({ command: 'build', text: null }),
    ];

    expect(drawPlainBlocks(blocks)).toBe(`36 packages  32 downloaded
Lockfile     unchanged
  for bell 0.9
  a body
warning  json 1.0.0 is yanked
proved           1   <1 %
no contract  1,999  >99 %
2 of 2 packages proved
`);
  });

  it('writes the details of a line one step deeper, each line of them', () =>
  {
    const lines = ['a line', { text: 'a goal', details: ['one\ntwo', 'three'] }];

    expect(drawPlainBlocks([buildStatus({ state: 'broken', title: 'app', lines: lines })])).toBe(`app
  a line
  a goal
    one
    two
    three
`);
  });

  it('names a command by the full name of bell, in backticks within a sentence', () =>
  {
    expect(drawPlainBlocks([buildNote(parseProse('Run `bell build` or `make`.'))])).toBe(
      'Run `bell build` or `make`.\n',
    );
    expect(drawPlainBlocks([buildNote([{ role: 'command', words: 'build' }])])).toBe('bell build\n');
  });

  it('writes a table with its columns, and a tree as one chain for each leaf', () =>
  {
    const table: Block = { kind: 'table', header: ['Package', 'Locked'], rows: [['json', '1.0.0']] };
    const tree: Block = {
      kind: 'tree',
      roots: [{ text: 'app', children: [{ text: 'http', children: [] }, { text: 'json', children: [] }] }],
    };

    expect(drawPlainBlocks([table, tree])).toBe(`Package  Locked
json     1.0.0
app → http
app → json
`);
  });

  it('sets a section apart with one blank line, and none at the start or at the end', () =>
  {
    const sections: Block[] = ['One', 'Two'].map((title) =>
    {
      return { kind: 'section', title: title, body: [buildNote('a line')] };
    });

    expect(drawPlainBlocks(sections)).toBe('One:\n  a line\n\nTwo:\n  a line\n');
  });

  it('writes a text for another program byte for byte', () =>
  {
    for (const text of ['a\n\n\n  b', 'a\r\n\x07b\r\n', ''])
    {
      expect(drawPlainBlocks([{ kind: 'verbatim', text: text }])).toBe(text);
    }
  });

  it('writes each line of a quote as it is, but for its control characters', () =>
  {
    const quote: Block = { kind: 'quote', text: `Call:\n\n\tjoin(a,  b)\n    ${'word '.repeat(40)}end\x1b[2J` };

    expect(drawPlainBlocks([{ kind: 'section', title: 'Details', body: [quote] }])).toBe(
      `Details:\n  Call:\n\n  \tjoin(a,  b)\n      ${'word '.repeat(40)}end\n`,
    );
  });

  it('writes nothing for no block', () =>
  {
    expect(drawPlainBlocks([])).toBe('');
  });

  it('takes every control character out of a text from outside', () =>
  {
    expect(drawPlainBlocks([buildNote('a\x1b[2Jb\x07')])).toBe('ab\n');
  });
});

describe('drawPlainError', () =>
{
  it('writes the code, the cause, and the fix whole, further lines below their text', () =>
  {
    expect(drawPlainError({
      code: 'build-failed',
      message: 'The sources do not build:\n  src/main.rt:3:5: mismatched types',
      fix: 'Mend them, then run `bell build` again.',
    })).toBe(`error  build-failed
cause  The sources do not build:
         src/main.rt:3:5: mismatched types
fix    Mend them, then run \`bell build\` again.
`);
  });
});
