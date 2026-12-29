import { styleText } from 'node:util';

import type {
  BarPart,
  Block,
  DetailedLine,
  NextStep,
  RichText,
  SpanRole,
  StatusRow,
  StatusState,
  TreeNode,
} from '../output/blocks.ts';
import type { TerminalColor } from './colors.ts';

import { joinNeighbors } from '../lib/join-neighbors.ts';
import { formatBarLegend, sumBarCounts } from './bar-legend.ts';
import { stripTerminalControls } from './terminal-controls.ts';
import { measureTextColumns, takeFittingStart } from './text-columns.ts';

// What the drawing needs of the terminal and of the person before it.
export type PersonView = {
  // 0 where the terminal tells no width, which wraps no line.
  columns: number;
  hasColors: boolean;
  // The name the person called bell by.
  programName: string;
};

type LineSpan = {
  role: SpanRole;
  text: string;
};

type Line = LineSpan[];

const INDENT = '  ';
const COLUMN_GAP = '   ';
// Match the legend by position, since two parts can share a role, such as foreign and uncontracted functions.
const BAR_SIGNS = ['━', '╱', '■', '═', '╳'];
const BAR_WIDTH = 40;
const LEGEND_GAP = '    ';
const NEXT_LABEL = 'Next';

// A longer line tires the eye, however wide the terminal is.
const LINE_MAX_WIDTH = 100;
const LINE_MIN_WIDTH = 20;

const TAB_BLANKS = '    ';

const TERMINAL_BELL = '\x07';

const roleColors = {
  content: null,
  // The bright black of some themes is as dark as the background. Keep the chosen foreground for quiet text.
  aside: null,
  input: 'magenta',
  done: 'green',
  attention: 'yellow',
  broken: 'red',
} as const satisfies Record<SpanRole, TerminalColor | null>;

const stateSigns = {
  done: { role: 'done', text: '✓' },
  attention: { role: 'attention', text: '▲' },
  broken: { role: 'broken', text: '✗' },
  question: { role: 'attention', text: '?' },
  verdict: { role: 'done', text: '◆' },
} as const satisfies Record<StatusState, LineSpan>;

const measureLine = (line: Line): number =>
{
  return line.reduce((width, span) => width + measureTextColumns(span.text), 0);
};

const padLine = (line: Line, width: number): Line =>
{
  return [...line, { role: 'content', text: ' '.repeat(Math.max(0, width - measureLine(line))) }];
};

const indentLine = (line: Line, indent: string): Line =>
{
  return measureLine(line) === 0 ? [] : [{ role: 'content', text: indent }, ...line];
};

const indentLines = (lines: Line[]): Line[] =>
{
  return lines.map((line) => indentLine(line, INDENT));
};

const splitAtLineBreaks = (spans: LineSpan[]): Line[] =>
{
  const lines: Line[] = [[]];

  for (const span of spans)
  {
    const [first = '', ...others] = span.text.split('\n');

    lines.at(-1)?.push({ role: span.role, text: first });
    lines.push(...others.map((text): Line => [{ role: span.role, text: text }]));
  }

  return lines;
};

const toLines = (text: RichText, view: PersonView): Line[] =>
{
  const spans = typeof text === 'string' ? [{ role: 'content' as const, text: text }] : text;

  return splitAtLineBreaks(spans.map((span): LineSpan =>
  {
    return span.role === 'command'
      ? { role: 'input', text: stripTerminalControls(`${view.programName} ${span.words}`) }
      : { role: span.role, text: stripTerminalControls(span.text) };
  }));
};

// What stands between two blanks, of one span or of several without a blank between them.
type Word = {
  // The blanks before it, which a list of names has two of.
  gap: string;
  spans: LineSpan[];
};

// Something to type stays one word, so no command breaks at the end of a line.
const splitIntoWords = (line: Line): Word[] =>
{
  const words: Word[] = [];
  let word: Word = { gap: '', spans: [] };

  for (const span of line)
  {
    // The blanks stand at the odd places.
    const parts = span.role === 'input' ? [span.text] : span.text.split(/( +)/u);

    for (const [index, part] of parts.entries())
    {
      if (index % 2 === 1)
      {
        if (word.spans.length > 0)
        {
          words.push(word);
          word = { gap: '', spans: [] };
        }

        word.gap += part;
      }
      else if (part !== '')
      {
        word.spans.push({ role: span.role, text: part });
      }
    }
  }

  return word.spans.length > 0 ? [...words, word] : words;
};

const startsWithBlank = (line: Line): boolean =>
{
  return /^\s/u.test(line.map((span) => span.text).join(''));
};

const wrapLine = (line: Line, width: number): Line[] =>
{
  // A line with an indent of its own, such as a line of source, has its form from elsewhere.
  if (measureLine(line) <= width || startsWithBlank(line))
  {
    return [line];
  }

  const lines: Line[] = [];
  let current: Line = [];

  for (const word of splitIntoWords(line))
  {
    if (current.length === 0)
    {
      current = [...word.spans];
    }
    else if (measureLine(current) + word.gap.length + measureLine(word.spans) > width)
    {
      lines.push(current);
      current = [...word.spans];
    }
    else
    {
      // The blanks take the role of the word before them, so a run of one color stays one.
      current = [...current, { role: current.at(-1)?.role ?? 'content', text: word.gap }, ...word.spans];
    }
  }

  return [...lines, current];
};

const wrapRichText = (params: { text: RichText; width: number; view: PersonView; }): Line[] =>
{
  return toLines(params.text, params.view).flatMap((line) => wrapLine(line, params.width));
};

// The last cell of a row wraps within its own column.
const layOutRow = (cells: { line: Line; width: number; }[], lastLines: Line[]): Line[] =>
{
  const start = cells.flatMap((cell): Line =>
  {
    return [...padLine(cell.line, cell.width), { role: 'content', text: COLUMN_GAP }];
  });
  const startWidth = measureLine(start);

  return lastLines.map((line, index) =>
  {
    return index === 0 ? [...start, ...line] : indentLine(line, ' '.repeat(startWidth));
  });
};

// Where even the start of the row leaves no room for the rest, keep each entry together.
// Some tables have no headings, others have an extra note after the last named column.
const stackTableRows = (rows: Line[][], headings: Line[], width: number): Line[] =>
{
  const labelWidth = Math.max(0, ...headings.map(measureLine));
  const remaining = width - labelWidth - COLUMN_GAP.length;

  return rows.flatMap((cells, index) =>
  {
    const entry = cells.flatMap((cell, column) =>
    {
      const label = headings[column];

      if (label === undefined)
      {
        return column === 0 ? wrapLine(cell, width) : indentLines(wrapLine(cell, width - INDENT.length));
      }

      const lines = wrapLine(cell, Math.max(LINE_MIN_WIDTH, remaining));

      if (lines.every((line) => measureLine(line) <= remaining))
      {
        return layOutRow([{ line: label, width: labelWidth }], lines);
      }

      return [...wrapLine(label, width), ...indentLines(wrapLine(cell, width - INDENT.length))];
    });

    return index === 0 ? entry : [[], ...entry];
  });
};

const layOutTable = (table: Extract<Block, { kind: 'table'; }>, width: number, view: PersonView): Line[] =>
{
  const headings = table.header?.map((name) => toLines([{ role: 'aside', text: name }], view).flat()) ?? [];
  const rows = table.rows.map((row) => row.map((cell) => toLines(cell, view).flat()));
  const cellLines = headings.length === 0 ? rows : [headings, ...rows];
  const columnCount = cellLines.reduce((count, row) => Math.max(count, row.length), 0);
  const columnWidths: number[] = [];

  for (const cells of cellLines)
  {
    for (const [column, cell] of cells.entries())
    {
      // The final column needs no padding. A shorter row can end in a column others pad.
      if (column < columnCount - 1)
      {
        columnWidths[column] = Math.max(columnWidths[column] ?? 0, measureLine(cell));
      }
    }
  }

  const lines: Line[] = [];

  for (const cells of cellLines)
  {
    const lastCell = cells.at(-1) ?? [];
    const startCells = cells.slice(0, -1).map((line, column) =>
    {
      return { line: line, width: columnWidths[column] ?? 0 };
    });
    const startWidth = startCells.reduce((total, cell) => total + cell.width + COLUMN_GAP.length, 0);
    const remaining = width - startWidth;
    const lastLines = wrapLine(lastCell, Math.max(LINE_MIN_WIDTH, remaining));

    if (startCells.length === 0 || lastLines.every((line) => measureLine(line) <= remaining))
    {
      lines.push(...layOutRow(startCells, lastLines));
      continue;
    }

    // A long value after a label, or a note behind the named columns, can stand on its own
    // line without making the whole table change shape.
    const lastStart = startCells.at(-1);
    const isDetail = headings.length === 0 ? columnCount === 2 : startCells.length === headings.length;

    if (isDetail && lastStart !== undefined && startWidth - COLUMN_GAP.length <= width)
    {
      lines.push(...layOutRow(startCells.slice(0, -1), [lastStart.line]));
      lines.push(...indentLines(wrapLine(lastCell, width - INDENT.length)));
      continue;
    }

    return rows.length === 0 ? stackTableRows(cellLines, [], width) : stackTableRows(rows, headings, width);
  }

  return lines;
};

const drawDetailedLine = (line: DetailedLine, width: number, view: PersonView): Line[] =>
{
  const detailLines = line.details.flatMap((detail) =>
  {
    return wrapRichText({ text: detail, width: width - INDENT.length, view: view });
  });

  return [...wrapRichText({ text: line.text, width: width, view: view }), ...indentLines(detailLines)];
};

const drawStatusRows = (rows: StatusRow[], width: number, view: PersonView): Line[] =>
{
  const innerWidth = width - INDENT.length;
  const titleWidth = Math.max(
    0,
    ...rows.map((row) =>
    {
      return row.detail === null ? 0 : measureLine(toLines(row.title, view).flat());
    }),
  );

  return rows.flatMap((row) =>
  {
    const titleLines = row.detail === null
      ? wrapRichText({ text: row.title, width: innerWidth, view: view })
      : layOutRow(
        [{ line: toLines(row.title, view).flat(), width: titleWidth }],
        wrapRichText({
          text: row.detail,
          width: Math.max(LINE_MIN_WIDTH, innerWidth - titleWidth - COLUMN_GAP.length),
          view: view,
        }),
      );
    const furtherLines = row.lines.flatMap((line) => drawDetailedLine(line, innerWidth, view));
    const signedLines = titleLines.map((line, index): Line =>
    {
      return index === 0
        ? [stateSigns[row.state], { role: 'content', text: ' ' }, ...line]
        : indentLine(line, INDENT);
    });

    return [...signedLines, ...indentLines(furtherLines)];
  });
};

// The cells of each part by its share, at least one for a part that counts anything, taken from the longest one.
const measureBarCells = (parts: BarPart[], barWidth: number): number[] =>
{
  const total = sumBarCounts(parts);

  if (total === 0)
  {
    return parts.map(() => 0);
  }

  const cellCounts = parts.map((part) =>
  {
    return part.count === 0 ? 0 : Math.max(1, Math.round((part.count / total) * barWidth));
  });
  const longest = cellCounts.indexOf(Math.max(...cellCounts));
  const surplus = cellCounts.reduce((sum, cells) => sum + cells, 0) - barWidth;

  return cellCounts.map((cells, index) => index === longest ? cells - surplus : cells);
};

const getBarSign = (index: number): string =>
{
  return BAR_SIGNS[index] ?? index.toString(36);
};

const drawBar = (
  bar: Extract<Block, { kind: 'bar'; }>,
  width: number,
  view: PersonView,
): Line[] =>
{
  const cellCounts = measureBarCells(bar.parts, Math.min(BAR_WIDTH, width));
  const barLine = bar.parts.flatMap((part, index): Line =>
  {
    const cells = cellCounts[index] ?? 0;

    return cells === 0 ? [] : [{ role: part.role, text: getBarSign(index).repeat(cells) }];
  });

  if (bar.caption !== null)
  {
    return [barLine, ...wrapRichText({ text: bar.caption, width: width, view: view })];
  }

  const legendLines = formatBarLegend(bar.parts).map((cells, index): Line =>
  {
    return [
      { role: bar.parts[index]?.role ?? 'aside', text: getBarSign(index) },
      { role: 'content', text: ` ${stripTerminalControls(cells.join(LEGEND_GAP))}` },
    ];
  });

  return [barLine, [], ...legendLines];
};

const drawTreeBranches = (nodes: TreeNode[], view: PersonView): Line[] =>
{
  return nodes.flatMap((node, index) =>
  {
    const isLast = index === nodes.length - 1;
    const branch: LineSpan = { role: 'aside', text: isLast ? '└─ ' : '├─ ' };
    const trunk: LineSpan = { role: 'aside', text: isLast ? '   ' : '│  ' };

    return [
      [branch, ...toLines(node.text, view).flat()],
      ...drawTreeBranches(node.children, view).map((line) => [trunk, ...line]),
    ];
  });
};

const drawNextSteps = (steps: NextStep[], view: PersonView): Line[] =>
{
  const commands = steps.map((step) => toLines([{ role: 'command', words: step.command }], view).flat());
  const commandWidth = Math.max(0, ...commands.map(measureLine));

  return steps.map((step, index): Line =>
  {
    const label = index === 0 ? NEXT_LABEL : ' '.repeat(NEXT_LABEL.length);
    const command = commands[index] ?? [];
    const start: Line = [{ role: 'aside', text: label }, { role: 'content', text: COLUMN_GAP }];

    return step.text === null
      ? [...start, ...command]
      : [
        ...start,
        ...padLine(command, commandWidth),
        { role: 'aside', text: `${COLUMN_GAP}${stripTerminalControls(step.text)}` },
      ];
  });
};

// Breaks at a blank, and within a word that alone is wider than the line, which the terminal would go on with at its
// left edge.
const wrapQuotedWords = (text: string, width: number): string[] =>
{
  const lines: string[] = [];
  let rest = text;
  let start = takeFittingStart(rest, width);

  while (start.length < rest.length)
  {
    const lastBlankIndex = rest.lastIndexOf(' ', start.length);
    const line = lastBlankIndex > 0 ? rest.slice(0, lastBlankIndex) : start;

    lines.push(line.trimEnd());
    rest = rest.slice(line.length).trimStart();
    start = takeFittingStart(rest, width);
  }

  return [...lines, rest];
};

// Every white space becomes blanks, since a tab or a wide one takes more columns than it has characters.
const drawQuoteLine = (text: string, width: number): Line[] =>
{
  const blankText = text.replaceAll('\t', TAB_BLANKS).replaceAll(/\s/gu, ' ').trimEnd();
  const words = blankText.trimStart();
  const indentWidth = Math.min(blankText.length - words.length, Math.max(0, width - LINE_MIN_WIDTH));

  return wrapQuotedWords(words, width - indentWidth).map((line) =>
  {
    return indentLine([{ role: 'content', text: line }], ' '.repeat(indentWidth));
  });
};

const drawBlock = (block: Block, width: number, view: PersonView): Line[] =>
{
  switch (block.kind)
  {
    case 'status':
    {
      const rowLines = drawStatusRows(block.rows, width, view);
      const bodyLines = drawBlocks(block.body, width - INDENT.length, view);

      return bodyLines.length === 0 ? rowLines : [...rowLines, [], ...indentLines(bodyLines)];
    }
    case 'note':
      return block.lines.flatMap((text) => wrapRichText({ text: text, width: width, view: view }));
    case 'section':
      return [
        [{ role: 'content', text: stripTerminalControls(block.title) }],
        ...indentLines(drawBlocks(block.body, width - INDENT.length, view)),
      ];
    case 'table':
      return layOutTable(block, width, view);
    case 'bar':
      return drawBar(block, width, view);
    case 'tree':
      return block.roots.flatMap((root) => [toLines(root.text, view).flat(), ...drawTreeBranches(root.children, view)]);
    case 'next':
      return drawNextSteps(block.steps, view);
    case 'verbatim':
      return toLines(block.text, view);
    case 'quote':
      return stripTerminalControls(block.text).split('\n').flatMap((text) => drawQuoteLine(text, width));
  }
};

const drawBlocks = (blocks: Block[], width: number, view: PersonView): Line[] =>
{
  return blocks
    .map((block) => drawBlock(block, width, view))
    .filter((lines) => lines.length > 0)
    .flatMap((lines, index) => index === 0 ? lines : [[], ...lines]);
};

// Neighbors of one role as one span, so a sentence takes one color once.
const joinSpansOfOneRole = (line: Line): Line =>
{
  return joinNeighbors(line, (last, next) =>
  {
    return last.role === next.role ? { role: last.role, text: `${last.text}${next.text}` } : null;
  });
};

const paintLine = (line: Line, hasColors: boolean): string =>
{
  return joinSpansOfOneRole(line).map((span) =>
  {
    const color = roleColors[span.role];

    // The caller decides by hasColors, so styleText asks no stream of its own.
    return color === null || !hasColors || span.text === ''
      ? span.text
      : styleText(color, span.text, { validateStream: false });
  }).join('').trimEnd();
};

const getLineWidth = (columns: number): number =>
{
  // A terminal that tells no width answers 0 or nothing.
  if (!(columns > 0))
  {
    return Number.POSITIVE_INFINITY;
  }

  // The column at the right edge stays free, so no terminal wraps a full line.
  return Math.max(LINE_MIN_WIDTH, Math.min(LINE_MAX_WIDTH, columns - 1) - INDENT.length);
};

const isVerdictBlock = (block: Block): boolean =>
{
  return block.kind === 'status' && block.rows.some((row) => row.state === 'verdict');
};

// The blocks for a person at a terminal, after a blank line that parts them from what stands above; the empty text for
// no line.
export const drawPersonBlocks = (blocks: Block[], view: PersonView): string =>
{
  // Another program may read the text, so nothing comes before it.
  if (blocks.length === 1 && blocks[0]?.kind === 'verbatim')
  {
    return stripTerminalControls(blocks[0].text);
  }

  const lines = indentLines(drawBlocks(blocks, getLineWidth(view.columns), view));

  if (lines.length === 0)
  {
    return '';
  }

  const text = lines.map((line) => `${paintLine(line, view.hasColors)}\n`).join('');

  return `\n${text}${blocks.some(isVerdictBlock) ? TERMINAL_BELL : ''}`;
};
