import type { DocCommentBlock, DocCommentSpan } from '../../resolve/docs/doc-comment.ts';
import type { DocsEntry, DocsPage } from '../../resolve/docs/page.ts';

import { toOneLine } from '@rattlebell/contract/foreign-text';

import { joinNeighbors } from '../../lib/join-neighbors.ts';
import { parseDocComment } from '../../resolve/docs/doc-comment.ts';
import { listContractParts } from './contract-parts.ts';

const FENCE_MIN_LENGTH = 3;

const measureLongestBacktickRun = (text: string): number =>
{
  return (text.match(/`+/gu) ?? []).reduce((longest, run) => Math.max(longest, run.length), 0);
};

// GitHub colors a signature and a declaration rightly as Rust, but not a clause, whose logic Rust does not know.
const formatFence = (text: string, language: 'rust' | null): string =>
{
  const fence = '`'.repeat(Math.max(FENCE_MIN_LENGTH, measureLongestBacktickRun(text) + 1));

  return `${fence}${language ?? ''}\n${text}\n${fence}`;
};

const formatCodeSpan = (text: string): string =>
{
  if (text === '')
  {
    return '';
  }

  const line = text.replaceAll('\n', ' ');
  const quote = '`'.repeat(measureLongestBacktickRun(line) + 1);
  // Markdown takes one blank from each side where both have one.
  const isPadded = line.startsWith('`') || line.endsWith('`') || (line.startsWith(' ') && line.endsWith(' '));

  return isPadded ? `${quote} ${line} ${quote}` : `${quote}${line}${quote}`;
};

const markupCharacterExpression = /[\\`*[<~$|&]/gu;
const wordCharacterExpression = /[\p{L}\p{N}]/u;

// An underscore between letters, as in `row_width`, forms no emphasis and stays readable without a backslash.
const escapeUnderscores = (text: string): string =>
{
  return text.replaceAll(/_+/gu, (run, offset: number) =>
  {
    const isWithinWord = wordCharacterExpression.test(text.charAt(offset - 1))
      && wordCharacterExpression.test(text.charAt(offset + run.length));

    return isWithinWord ? run : '\\_'.repeat(run.length);
  });
};

const escapeText = (text: string): string =>
{
  return escapeUnderscores(text.replaceAll(markupCharacterExpression, '\\$&'));
};

const lineStartExpression = /^[-+=:#>]/gmu;
const numberedLineStartExpression = /^(\d+)([.)])/gmu;

const escapeLineStarts = (markdown: string): string =>
{
  return markdown.replaceAll(lineStartExpression, '\\$&').replaceAll(numberedLineStartExpression, '$1\\$2');
};

type InlinePiece = {
  // markup is of bell and stays as it is.
  kind: 'text' | 'code' | 'markup';
  text: string;
};

const wordExpression = /([^\s()[\]{}<>"',;!?]+)/u;

// A mention, an email address, an issue, an address, a commit, or the name of an emoji, such as the `:b:` in `a::b::c`.
// GitHub looks for them after it read the Markdown, so code keeps them as they are and a backslash does not.
const linkedWordExpression = /@\w|#\d|\bgh-\d|:\/\/|www\.|\b[\da-f]{7,40}\b|:[\w+-]+:/iu;

const listWordPieces = (piece: InlinePiece): InlinePiece[] =>
{
  if (piece.kind !== 'text')
  {
    return [piece];
  }

  return piece.text.split(wordExpression).map((word): InlinePiece =>
  {
    return { kind: linkedWordExpression.test(word) ? 'code' : 'text', text: word };
  });
};

// Two code spans side by side would share their backticks, and a mention could stand in two texts.
const joinPieces = (pieces: InlinePiece[]): InlinePiece[] =>
{
  return joinNeighbors(pieces.filter((piece) => piece.text !== ''), (last, next) =>
  {
    return last.kind === next.kind && last.kind !== 'markup'
      ? { kind: last.kind, text: `${last.text}${next.text}` }
      : null;
  });
};

const formatPiece = (piece: InlinePiece): string =>
{
  switch (piece.kind)
  {
    case 'text':
      return escapeText(piece.text);
    case 'code':
      return formatCodeSpan(piece.text);
    case 'markup':
      return piece.text;
  }
};

// Neither two blanks at the end of a line nor an indent at its start is markup without them.
const trimLines = (text: string): string =>
{
  return text.split('\n').map((line) => line.trim()).filter((line) => line !== '').join('\n');
};

const formatPieces = (pieces: InlinePiece[]): string =>
{
  const wordPieces = joinPieces(joinPieces(pieces).flatMap(listWordPieces));

  return escapeLineStarts(trimLines(wordPieces.map(formatPiece).join('')));
};

const formatSentence = (text: string): string =>
{
  return formatPieces([{ kind: 'text', text: toOneLine(text) }]);
};

const emphasisMarks = { strong: '**', emphasis: '*' } as const;

type EmphasisKind = keyof typeof emphasisMarks;

const listSpanPieces = (spans: DocCommentSpan[], openKinds: EmphasisKind[]): InlinePiece[] =>
{
  return spans.flatMap((span): InlinePiece[] =>
  {
    switch (span.kind)
    {
      case 'text':
        return [{ kind: 'text', text: span.text }];
      case 'code':
      case 'address':
        return [{ kind: 'code', text: span.text }];
      case 'strong':
      case 'emphasis':
      {
        const pieces = listSpanPieces(span.spans, [...openKinds, span.kind]);
        const mark: InlinePiece = { kind: 'markup', text: emphasisMarks[span.kind] };

        // Marks around nothing, or right within the same marks, would read as other marks.
        return openKinds.includes(span.kind) || pieces.every((piece) => piece.text.trim() === '')
          ? pieces
          : [mark, ...pieces, mark];
      }
    }
  });
};

const joinBlocks = (blocks: string[]): string =>
{
  return blocks.filter((block) => block !== '').join('\n\n');
};

const prefixLines = (text: string, prefix: string): string =>
{
  return text.split('\n').map((line) => line === '' ? prefix.trimEnd() : `${prefix}${line}`).join('\n');
};

// Markdown reads no longer number as the start of an item.
const ITEM_NUMBER_MAX = 999_999_999;

const formatListItem = (marker: string, item: DocCommentBlock[]): string =>
{
  const start = `${marker} `;

  return `${start}${prefixLines(formatCommentBlocks(item), ' '.repeat(start.length)).trimStart()}`.trimEnd();
};

const formatCommentBlock = (block: DocCommentBlock): string =>
{
  switch (block.kind)
  {
    case 'paragraph':
      return formatPieces(listSpanPieces(block.spans, []));
    case 'heading':
      return formatPieces(listSpanPieces([{ kind: 'strong', spans: block.spans }], []));
    case 'list':
      return block.items.map((item, index) =>
      {
        const { firstNumber } = block;
        const marker = firstNumber === null ? '-' : `${Math.min(firstNumber + index, ITEM_NUMBER_MAX)}.`;

        return formatListItem(marker, item);
      }).join('\n');
    case 'code-block':
      return formatFence(block.text, null);
  }
};

// Two lists in a row are one for Markdown unless something stands between them.
const LIST_SEPARATOR = '<!-- -->';

const formatCommentBlocks = (blocks: DocCommentBlock[]): string =>
{
  return joinBlocks(blocks.flatMap((block, index) =>
  {
    const isBehindList = block.kind === 'list' && blocks[index - 1]?.kind === 'list';

    return [isBehindList ? LIST_SEPARATOR : '', formatCommentBlock(block)];
  }));
};

// As a quote, so no line of a stranger passes for one of bell, such as for a finding.
const formatComment = (comment: string): string =>
{
  const markdown = formatCommentBlocks(parseDocComment(comment));

  return markdown === '' ? '' : prefixLines(markdown, '> ');
};

const formatEntry = (entry: DocsEntry): string =>
{
  const contractBlocks = listContractParts(entry).flatMap((part) =>
  {
    return [formatFence(part.text, null), part.note === null ? '' : formatSentence(part.note)];
  });
  const statements = [...entry.marks, ...entry.findings.map((finding) => finding.text)];

  return joinBlocks([
    `${'#'.repeat(entry.depth + 1)} ${entry.kind} ${formatCodeSpan(entry.path)}`,
    entry.implOf === null ? '' : formatCodeSpan(entry.implOf),
    entry.code === null ? '' : formatFence(entry.code.text, 'rust'),
    ...contractBlocks,
    statements.map((statement) => `- ${formatSentence(statement)}`).join('\n'),
    entry.comment === null ? '' : formatComment(entry.comment),
  ]);
};

export const formatDocsMarkdown = (page: DocsPage): string =>
{
  const markdown = joinBlocks([
    `# ${formatSentence(page.title)}`,
    ...page.lead.map(formatSentence),
    ...page.entries.map(formatEntry),
    // Parts the notes from the last entry, since they belong to the whole page.
    page.notes.length === 0 ? '' : '---',
    ...page.notes.map(formatSentence),
  ]);

  return `${markdown}\n`;
};
