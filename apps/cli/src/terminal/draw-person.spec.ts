import { stripVTControlCharacters } from 'node:util';

import { describe, expect, it } from 'vitest';

import type { Block } from '../output/blocks.ts';

import { buildAside, buildNext, buildNote, buildStatus, buildStatusRow, parseProse } from '../output/blocks.ts';
import { drawPersonBlocks } from './draw-person.ts';
import { measureTextColumns } from './text-columns.ts';

const drawBlocks = (blocks: Block[], columns = 80): string =>
{
  return drawPersonBlocks(blocks, { columns: columns, hasColors: false, programName: 'b' });
};

const functionBar: Block = {
  kind: 'bar',
  parts: [
    { role: 'done', label: 'proved', count: 0 },
    { role: 'attention', label: 'contract, no proof', count: 1606 },
    { role: 'aside', label: 'no contract', count: 2145 },
  ],
  caption: null,
};

const buildReport: Block[] = [
  buildStatus({ state: 'done', title: 'Built hello', detail: '58.9 s', lines: [buildAside('x86-64 Linux')] }),
  buildNote('No proof behind this build'),
  functionBar,
  buildNext({ command: 'check', text: 'prove the contracts' }, { command: 'run', text: null }),
];

describe('drawPersonBlocks', () =>
{
  it('draws status, note, bar with legend, and next steps with one blank line between them', () =>
  {
    expect(drawBlocks(buildReport)).toBe(`
  ✓ Built hello   58.9 s
    x86-64 Linux

  No proof behind this build

  ${'╱'.repeat(17)}${'■'.repeat(23)}

  ━ proved                    0     0 %
  ╱ contract, no proof    1,606    43 %
  ■ no contract           2,145    57 %

  Next   b check   prove the contracts
         b run
`);
  });

  it('keeps quiet text in the foreground of the terminal and colors the other parts of the bar', () =>
  {
    const colored = drawPersonBlocks(buildReport, { columns: 80, hasColors: true, programName: 'b' });

    expect(stripVTControlCharacters(colored)).toBe(drawBlocks(buildReport));
    expect(colored).toContain('\x1b[32m✓\x1b[39m Built hello');
    expect(colored).toContain(`\x1b[33m${'╱'.repeat(17)}\x1b[39m${'■'.repeat(23)}`);
    expect(colored).not.toContain('\x1b[90m');
    expect(colored).toContain('\x1b[35mb check\x1b[39m');
  });

  it('matches each part to its legend at a narrow width, even where several parts have one color', () =>
  {
    const bar: Block = {
      kind: 'bar',
      parts: ['a', 'b', 'c', 'd', 'e'].map((label) => ({ role: 'aside', label: label, count: 1 })),
      caption: null,
    };
    const [line = '', , ...legend] = drawBlocks([bar], 23).trim().split('\n');
    const marks = legend.map((row) => row.trimStart().charAt(0));

    expect(new Set(marks).size).toBe(5);
    expect(measureTextColumns(line)).toBe(20);
    expect(line).toBe(marks.map((mark) => mark.repeat(4)).join(''));
  });

  it('gives a part of the bar that counts little one cell, and a bar that counts nothing none', () =>
  {
    const drawBar = (proved: number, open: number): string | undefined =>
    {
      const bar: Block = {
        kind: 'bar',
        parts: [{ role: 'done', label: 'proved', count: proved }, { role: 'broken', label: 'open', count: open }],
        caption: 'a caption',
      };
      const colored = drawPersonBlocks([bar], { columns: 80, hasColors: true, programName: 'b' });

      return colored.split('\n')[1];
    };

    expect(drawBar(1, 9999)).toBe(`  \x1b[32m━\x1b[39m\x1b[31m${'╱'.repeat(39)}\x1b[39m`);
    expect(drawBar(0, 0)).toBe('');
  });

  it('lines up the details of the rows of one status', () =>
  {
    const rows = [
      buildStatusRow({ state: 'done', title: '36 packages', detail: '32 downloaded' }),
      buildStatusRow({ state: 'done', title: 'Lockfile', detail: 'unchanged' }),
    ];

    expect(drawBlocks([{ kind: 'status', rows: rows, body: [] }])).toBe(`
  ✓ 36 packages   32 downloaded
  ✓ Lockfile      unchanged
`);
  });

  it('draws a sign for each state', () =>
  {
    const states = ['done', 'attention', 'broken', 'question', 'verdict'] as const;
    const signs = states.map((state) => drawBlocks([buildStatus({ state: state, title: 'It' })]).trim().slice(0, 1));

    expect(signs).toEqual(['✓', '▲', '✗', '?', '◆']);
  });

  it('rings once for a verdict alone, after the text', () =>
  {
    const verdict = drawBlocks([buildStatus({ state: 'verdict', title: 'Every contract holds' })]);

    expect(verdict).toBe('\n  ◆ Every contract holds\n\x07');
    expect(drawBlocks(buildReport)).not.toContain('\x07');
  });

  it('draws the body of a status below it, one level deeper', () =>
  {
    const blocks = [buildStatus({ state: 'broken', title: '2 packages', body: [buildNote('app', 'json')] })];

    expect(drawBlocks(blocks)).toBe('\n  ✗ 2 packages\n\n    app\n    json\n');
  });

  it('wraps at the width of the terminal, and breaks no command', () =>
  {
    const text = 'Wait until docker answers, then run `bell build --verbose` again.';

    expect(drawBlocks([buildStatus({ state: 'attention', title: 'Docker', lines: [parseProse(text)] })], 41)).toBe(`
  ▲ Docker
    Wait until docker answers, then run
    b build --verbose again.
`);
  });

  it('wraps the details of a line one step deeper, and leaves a line of source among them as it is', () =>
  {
    const lines = [{ text: 'a goal', details: ['known: one, two, three, four', 'a\n    b is a long line of source'] }];

    expect(drawBlocks([buildStatus({ state: 'broken', title: 'app', lines: lines })], 27)).toBe(`
  ✗ app
    a goal
      known: one, two,
      three, four
      a
          b is a long line of source
`);
  });

  it('keeps the wide gaps between the names of a list it wraps', () =>
  {
    expect(drawBlocks([buildNote('add -g  ls -g  update -g  remove -g')], 28)).toBe(`
  add -g  ls -g  update -g
  remove -g
`);
  });

  it('counts the whole gap even when it crosses a change of color', () =>
  {
    const list = [{ role: 'content', text: 'one  two ' }, { role: 'aside', text: ' three  four  five' }] as const;

    expect(drawBlocks([buildNote([...list])], 22)).toBe('\n  one  two  three\n  four  five\n');
  });

  it('leaves a line that starts with an indent of its own as it is, and every line where no width is known', () =>
  {
    const long = 'word '.repeat(40).trimEnd();

    expect(drawBlocks([buildNote(`  ${long}`)], 40)).toBe(`\n    ${long}\n`);
    expect(drawBlocks([buildNote(long)], 0)).toBe(`\n  ${long}\n`);
  });

  it('draws a table with its header and wraps its last column in place', () =>
  {
    const table: Block = {
      kind: 'table',
      header: ['Package', 'Summary'],
      rows: [['json', 'Reads and writes a text of JSON'], ['@acme/url', 'Reads a URL']],
    };

    expect(drawBlocks([table], 36)).toBe(`
  Package     Summary
  json        Reads and writes a
              text of JSON
  @acme/url   Reads a URL
`);
  });

  it('keeps a table that fits when just an extra detail has to move below it', () =>
  {
    const table: Block = {
      kind: 'table',
      header: ['Version', 'State', 'Platform check'],
      rows: [
        ['1.2.0', 'published', 'accepted', 'yanked after a change to the API'],
        ['1.3.0', 'published', 'accepted'],
      ],
    };

    expect(drawBlocks([table], 46)).toBe(`
  Version   State       Platform check
  1.2.0     published   accepted
    yanked after a change to the API
  1.3.0     published   accepted
`);
  });

  it('keeps short facts aligned beside one long value and leaves a URL intact', () =>
  {
    const table: Block = {
      kind: 'table',
      header: null,
      rows: [['Owner', 'acme'], ['Repository', 'https://github.com/acme/file_path'], ['Newest', '1.3.0']],
    };

    expect(drawBlocks([table], 40)).toBe(`
  Owner        acme
  Repository
    https://github.com/acme/file_path
  Newest       1.3.0
`);
  });

  it('keeps the name of each column with its value when the columns no longer fit', () =>
  {
    const table: Block = {
      kind: 'table',
      header: ['Package', 'Version', 'Score', 'Bells', 'Description'],
      rows: [
        ['@acme/file-watcher', '1.2.3', '8.6', '1,024', 'Reads and watches paths'],
        ['小路', '0.9.9', '-', '2', 'Lists files', [{ role: 'broken', text: 'a problem with the release' }]],
      ],
    };
    const text = drawBlocks([table], 40);

    expect(text).toBe(`
  Package       @acme/file-watcher
  Version       1.2.3
  Score         8.6
  Bells         1,024
  Description   Reads and watches paths

  Package       小路
  Version       0.9.9
  Score         -
  Bells         2
  Description   Lists files
    a problem with the release
`);
    const colored = drawPersonBlocks([table], { columns: 40, hasColors: true, programName: 'b' });

    expect(stripVTControlCharacters(colored)).toBe(text);
    expect(colored).not.toBe(text);
    expect(drawBlocks([table], 0)).toMatch(/Package +Version +Score +Bells +Description/u);
  });

  it('keeps a table without headings in order and a command in one piece', () =>
  {
    const table: Block = {
      kind: 'table',
      header: null,
      rows: [
        ['@acme/parser', '1.0.0', 'Reads the files in the folder'],
        ['@acme/checker', '1.0.1', [{ role: 'command', words: 'check --offline' }]],
      ],
    };

    expect(drawBlocks([table], 27)).toBe(`
  @acme/parser
    1.0.0
    Reads the files in the
    folder

  @acme/checker
    1.0.1
    b check --offline
`);
  });

  it('puts a wide value below its heading if it fits there alone', () =>
  {
    const table: Block = {
      kind: 'table',
      header: ['Package', 'State', 'Platform check'],
      rows: [['漢字漢字漢字漢字漢字', 'published', 'accepted']],
    };

    for (let columns = 25; columns <= 70; columns += 1)
    {
      const text = drawBlocks([table], columns);

      expect(text).toContain('漢字漢字漢字漢字漢字');
      expect(text).toContain('published');
      expect(text).toContain('accepted');
      expect(text.split('\n').every((line) => measureTextColumns(line) < columns)).toBe(true);
    }
  });

  it('draws a tree with its branches', () =>
  {
    const tree: Block = {
      kind: 'tree',
      roots: [
        {
          text: 'app',
          children: [
            { text: 'http 2.0.0', children: [{ text: 'json 1.0.0', children: [] }] },
            { text: 'json 1.0.0', children: [] },
          ],
        },
      ],
    };

    expect(drawBlocks([tree])).toBe(`
  app
  ├─ http 2.0.0
  │  └─ json 1.0.0
  └─ json 1.0.0
`);
  });

  it('ends a branch at its last child and starts each new root at the left', () =>
  {
    const tree: Block = {
      kind: 'tree',
      roots: [
        {
          text: 'one',
          children: [
            { text: 'a', children: [{ text: 'b', children: [{ text: 'c', children: [] }] }] },
            { text: 'd', children: [{ text: 'e', children: [] }] },
          ],
        },
        { text: 'two', children: [{ text: 'f', children: [] }] },
        { text: 'three', children: [] },
      ],
    };

    expect(drawBlocks([tree])).toBe(`
  one
  ├─ a
  │  └─ b
  │     └─ c
  └─ d
     └─ e
  two
  └─ f
  three
`);
  });

  it('writes a text for another program with nothing beside it, and without its control characters', () =>
  {
    expect(drawBlocks([{ kind: 'verbatim', text: '_bell()\n{\n\n  true\x1b[2J\n}\n' }])).toBe(
      '_bell()\n{\n\n  true\n}\n',
    );
  });

  it('wraps each line of a quote under its own indent, with a tab as blanks', () =>
  {
    const text = 'Call:\n\n\tjoin(a,  b) with a path you checked\n  and no other\x1b[2J';

    expect(drawBlocks([{ kind: 'quote', text: text }], 36)).toBe(`
  Call:

      join(a,  b) with a path you
      checked
    and no other
`);
  });

  it.each([
    {
      title: 'an indent wider than the line',
      text: `${' '.repeat(90)}one two three four five six`,
      start: ' '.repeat(19),
    },
    { title: 'a word wider than the line', text: `  ${'x'.repeat(100)}`, start: '    x' },
    { title: 'words between wide blanks', text: 'word\u00a0'.repeat(30), start: '  word' },
  ])('starts no part of a quote with $title at the left edge', ({ text, start }) =>
  {
    const lines = drawBlocks([{ kind: 'quote', text: text }], 40).split('\n').slice(1, -1);

    expect(lines.length).toBeGreaterThan(1);
    expect(lines.filter((line) => !line.startsWith(start) || line.length > 39)).toEqual([]);
  });

  it.each([
    { title: 'a character of an East Asian script', character: '漢' },
    { title: 'a circled number of these scripts', character: '\u3248' },
    { title: 'a sign drawn as an emoji', character: '\u26a0\ufe0f' },
    { title: 'a keycap', character: '1\ufe0f\u20e3' },
  ])('cuts a quote by two columns for $title, and never within it', ({ character }) =>
  {
    expect(drawBlocks([{ kind: 'quote', text: character.repeat(20) }], 33)).toBe(
      `\n  ${character.repeat(15)}\n  ${character.repeat(5)}\n`,
    );
  });

  it('counts two columns for a character a terminal draws so wide', () =>
  {
    expect(drawBlocks([buildNote(`${'漢'.repeat(10)} fits no more`)], 33)).toBe(
      `\n  ${'漢'.repeat(10)} fits no\n  more\n`,
    );
    expect(drawBlocks([{ kind: 'table', header: null, rows: [['漢字', 'one'], ['json', 'two']] }])).toBe(
      '\n  漢字   one\n  json   two\n',
    );
  });

  it('draws nothing for blocks without a line', () =>
  {
    expect(drawBlocks([])).toBe('');
    expect(drawBlocks([buildNext(), buildNote()])).toBe('');
  });

  it('takes every control character out of a text from outside', () =>
  {
    expect(drawBlocks([buildNote('a\x1b[2Jb\x07')])).toBe('\n  ab\n');
  });
});
