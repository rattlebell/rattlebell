import type { BellError } from '@rattlebell/contract/errors';

import type { Block, DetailedLine, RichText, Span, StatusRow, TreeNode } from '../output/blocks.ts';

import { PROGRAM_NAME } from '../lib/program-name.ts';
import { formatTextColumns } from '../lib/text-columns.ts';
import { formatBarLegend } from './bar-legend.ts';
import { stripTerminalControls } from './terminal-controls.ts';
import { visitTree } from './tree-lines.ts';

const INDENT = '  ';
const COLUMN_GAP = '  ';
const CHAIN_ARROW = ' → ';

const ATTENTION_LABEL = 'warning';

const formatSpan = (span: Span, isWithinSentence: boolean): string =>
{
  switch (span.role)
  {
    case 'command':
    case 'input':
    {
      // An agent and the docs always read the full name.
      const words = span.role === 'command' ? `${PROGRAM_NAME} ${span.words}` : span.text;

      return isWithinSentence ? `\`${words}\`` : words;
    }
    case 'content':
    case 'aside':
    case 'done':
    case 'attention':
    case 'broken':
      return span.text;
  }
};

const formatRichText = (text: RichText): string =>
{
  const words = typeof text === 'string'
    ? text
    : text.map((span) => formatSpan(span, text.length > 1)).join('');

  return stripTerminalControls(words);
};

const splitRichText = (text: RichText): string[] =>
{
  return formatRichText(text).split('\n');
};

const indentLines = (lines: string[]): string[] =>
{
  return lines.map((line) => line === '' ? '' : `${INDENT}${line}`);
};

const formatDetailedLine = (line: DetailedLine): string[] =>
{
  return [...splitRichText(line.text), ...indentLines(line.details.flatMap(splitRichText))];
};

const formatStatusLines = (rows: StatusRow[]): string[] =>
{
  const titles = rows.map((row) =>
  {
    const title = formatRichText(row.title);

    // The other states stand in the words of their titles.
    return row.state === 'attention' ? `${ATTENTION_LABEL}${COLUMN_GAP}${title}` : title;
  });
  const titleWidth = Math.max(0, ...titles.map((title) => title.length));

  return rows.flatMap((row, index) =>
  {
    const title = titles[index] ?? '';
    const line = row.detail === null
      ? title
      : `${title.padEnd(titleWidth)}${COLUMN_GAP}${formatRichText(row.detail)}`;

    return [...line.split('\n'), ...indentLines(row.lines.flatMap(formatDetailedLine))];
  });
};

// One line for each way from a root to a leaf.
const formatChains = (roots: TreeNode[]): string[] =>
{
  const lines: string[] = [];

  visitTree(roots, (node, prefix) =>
  {
    const text = formatRichText(node.text);
    const chain = prefix === null ? text : `${prefix}${CHAIN_ARROW}${text}`;

    if (node.children.length === 0)
    {
      lines.push(chain);
    }

    return chain;
  });

  return lines;
};

const formatBlockLines = (block: Block): string[] =>
{
  switch (block.kind)
  {
    case 'status':
      return [...formatStatusLines(block.rows), ...indentLines(formatBlocksLines(block.body))];
    case 'note':
      return block.lines.flatMap(splitRichText);
    case 'section':
      return ['', `${stripTerminalControls(block.title)}:`, ...indentLines(formatBlocksLines(block.body)), ''];
    case 'table':
    {
      const rows = block.rows.map((row) => row.map(formatRichText));

      return formatTextColumns(block.header === null ? rows : [block.header, ...rows]);
    }
    case 'bar':
      return block.caption === null
        ? formatBarLegend(block.parts).map((cells) => cells.join(COLUMN_GAP))
        : splitRichText(block.caption);
    case 'tree':
      return formatChains(block.roots);
    case 'next':
      return [];
    case 'verbatim':
    case 'quote':
      return stripTerminalControls(block.text).split('\n');
  }
};

const formatBlocksLines = (blocks: Block[]): string[] =>
{
  const lines: string[] = [];
  let isBlankDue = false;

  // No blank line at the start, at the end, or beside another one.
  for (const line of blocks.flatMap(formatBlockLines))
  {
    if (line === '')
    {
      isBlankDue = lines.length > 0;
      continue;
    }

    if (isBlankDue)
    {
      lines.push('');
      isBlankDue = false;
    }

    lines.push(line);
  }

  return lines;
};

// The blocks as short lines without a color, a bar, or a sign, for a pipe, a file, CI, or an agent; the empty text for
// no line.
export const drawPlainBlocks = (blocks: Block[]): string =>
{
  // Another program reads the text, such as an editor that puts it in place of a source with the line ends of Windows,
  // so not even a control character may go.
  if (blocks.length === 1 && blocks[0]?.kind === 'verbatim')
  {
    return blocks[0].text;
  }

  const lines = formatBlocksLines(blocks);

  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
};

const ERROR_LABEL_WIDTH = 'error'.length;

const formatErrorField = (label: string, text: string): string =>
{
  const furtherIndent = ' '.repeat(ERROR_LABEL_WIDTH + COLUMN_GAP.length);

  return `${label.padEnd(ERROR_LABEL_WIDTH)}${COLUMN_GAP}${
    stripTerminalControls(text).replaceAll('\n', `\n${furtherIndent}`)
  }\n`;
};

// An error with each of its fields whole, since an agent acts on them.
export const drawPlainError = (error: BellError): string =>
{
  return [
    formatErrorField('error', error.code),
    formatErrorField('cause', error.message),
    formatErrorField('fix', error.fix),
  ].join('');
};
