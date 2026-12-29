import type { DocCommentSpan } from './doc-comment-spans.ts';

import { countRun, parseDocCommentSpans } from './doc-comment-spans.ts';

type DocCommentBlockParagraph = {
  kind: 'paragraph';
  spans: DocCommentSpan[];
};

type DocCommentBlockHeading = {
  kind: 'heading';
  spans: DocCommentSpan[];
};

type DocCommentBlockList = {
  kind: 'list';
  // The number of the first item; null for a list without numbers.
  firstNumber: number | null;
  items: DocCommentBlock[][];
};

type DocCommentBlockCode = {
  kind: 'code-block';
  // Without a line break at its end.
  text: string;
};

export type DocCommentBlock =
  | DocCommentBlockParagraph
  | DocCommentBlockHeading
  | DocCommentBlockList
  | DocCommentBlockCode;

// A list below that many others stays the characters it is, so neither this parser nor a form that draws the tree calls
// itself more often.
const LIST_DEPTH_MAX = 8;

const TAB_WIDTH = 4;
// A line that starts further right is code, or goes on with the paragraph above it.
const BLOCK_INDENT_MAX = 3;
const CODE_INDENT = 4;

const FENCE_MIN_LENGTH = 3;
const THEMATIC_BREAK_MIN_LENGTH = 3;
const HEADING_MARKS_MAX_LENGTH = 6;

type CommentLine = {
  // In columns.
  indent: number;
  // Behind the indent; empty for a blank line.
  text: string;
};

const parseLine = (line: string, startColumn: number): CommentLine =>
{
  let column = startColumn;
  let index = 0;

  while (line.charAt(index) === ' ' || line.charAt(index) === '\t')
  {
    column += line.charAt(index) === '\t' ? TAB_WIDTH - column % TAB_WIDTH : 1;
    index += 1;
  }

  const text = line.slice(index);

  return text.trim() === '' ? { indent: 0, text: '' } : { indent: column - startColumn, text: text };
};

const formatCodeLine = (line: CommentLine, removedIndent: number): string =>
{
  return `${' '.repeat(Math.max(0, line.indent - removedIndent))}${line.text}`;
};

type Fence = {
  character: string;
  length: number;
  indent: number;
};

const findFence = (line: CommentLine): Fence | null =>
{
  const character = line.text.charAt(0);
  const length = countRun(line.text, 0);

  if (
    line.indent > BLOCK_INDENT_MAX || !['`', '~'].includes(character) || length < FENCE_MIN_LENGTH
    // It is a code span within one line.
    || (character === '`' && line.text.includes('`', length))
  )
  {
    return null;
  }

  return { character: character, length: length, indent: line.indent };
};

const isFenceEnd = (line: CommentLine, fence: Fence): boolean =>
{
  const length = countRun(line.text, 0);

  return line.indent <= BLOCK_INDENT_MAX && line.text.startsWith(fence.character) && length >= fence.length
    && line.text.slice(length).trim() === '';
};

const findHeadingText = (line: CommentLine): string | null =>
{
  const marksLength = line.text.startsWith('#') ? countRun(line.text, 0) : 0;

  if (
    line.indent > BLOCK_INDENT_MAX || marksLength === 0 || marksLength > HEADING_MARKS_MAX_LENGTH
    || !['', ' ', '\t'].includes(line.text.charAt(marksLength))
  )
  {
    return null;
  }

  const text = line.text.slice(marksLength).trim();
  let closingStart = text.length;

  while (text.charAt(closingStart - 1) === '#')
  {
    closingStart -= 1;
  }

  return closingStart === 0 || [' ', '\t'].includes(text.charAt(closingStart - 1))
    ? text.slice(0, closingStart).trim()
    : text;
};

// Such as `* * *`, which would else be a list in a list in a list.
const isThematicBreak = (text: string): boolean =>
{
  const mark = text.charAt(0);
  let markCount = 0;

  if (!['-', '*', '_'].includes(mark))
  {
    return false;
  }

  for (const character of text)
  {
    if (character === mark)
    {
      markCount += 1;
    }
    else if (character !== ' ' && character !== '\t')
    {
      return false;
    }
  }

  return markCount >= THEMATIC_BREAK_MIN_LENGTH;
};

type ListMarker = {
  // The items of one list share it.
  character: string;
  number: number | null;
  // The column the content of the item starts at.
  contentIndent: number;
  firstLine: CommentLine;
};

const listMarkerExpression = /^(?:[-*+]|(?<number>\d{1,9})[.)])(?=[ \t]|$)/u;

const findListMarker = (line: CommentLine, depth: number): ListMarker | null =>
{
  const match = depth < LIST_DEPTH_MAX && line.indent <= BLOCK_INDENT_MAX && !isThematicBreak(line.text)
    ? listMarkerExpression.exec(line.text)
    : null;

  if (match === null)
  {
    return null;
  }

  const [mark] = match;
  const number = match.groups?.['number'];
  const markEnd = line.indent + mark.length;
  const content = parseLine(line.text.slice(mark.length), markEnd);
  // Content that starts further right is code in the item, one column behind the mark.
  const gap = content.text === '' || content.indent > CODE_INDENT ? 1 : content.indent;

  return {
    character: mark.slice(-1),
    number: number === undefined ? null : Number(number),
    contentIndent: markEnd + gap,
    firstLine: { indent: Math.max(0, content.indent - gap), text: content.text },
  };
};

const isBlockStart = (line: CommentLine, depth: number): boolean =>
{
  return findHeadingText(line) !== null || findFence(line) !== null || findListMarker(line, depth) !== null;
};

// A line of prose can start with a number and a period, so only a first item ends a paragraph.
const isParagraphEnd = (line: CommentLine, depth: number): boolean =>
{
  const marker = findListMarker(line, depth);
  const isFirstItem = marker !== null && marker.firstLine.text !== '' && (marker.number ?? 1) === 1;

  return line.text === '' || findHeadingText(line) !== null || findFence(line) !== null || isFirstItem;
};

type TakenBlock = {
  block: DocCommentBlock;
  // The index of the first line behind it.
  end: number;
};

const takeFencedCode = (lines: CommentLine[], start: number, fence: Fence): TakenBlock =>
{
  let contentEnd = start + 1;

  // Without a closing fence the rest is code.
  for (let line = lines[contentEnd]; line !== undefined && !isFenceEnd(line, fence); line = lines[contentEnd])
  {
    contentEnd += 1;
  }

  const content = lines.slice(start + 1, contentEnd).map((line) => formatCodeLine(line, fence.indent));

  return { block: { kind: 'code-block', text: content.join('\n') }, end: contentEnd + 1 };
};

const takeIndentedCode = (lines: CommentLine[], start: number): TakenBlock =>
{
  let end = start;
  let contentEnd = start;

  for (let line = lines[end]; line !== undefined && (line.text === '' || line.indent >= CODE_INDENT); line = lines[end])
  {
    end += 1;
    contentEnd = line.text === '' ? contentEnd : end;
  }

  const content = lines.slice(start, contentEnd).map((line) => formatCodeLine(line, CODE_INDENT));

  return { block: { kind: 'code-block', text: content.join('\n') }, end: end };
};

const takeParagraph = (lines: CommentLine[], start: number, depth: number): TakenBlock =>
{
  let end = start + 1;

  for (let line = lines[end]; line !== undefined && !isParagraphEnd(line, depth); line = lines[end])
  {
    end += 1;
  }

  const text = lines.slice(start, end).map((line) => line.text.trimEnd()).join('\n');

  return { block: { kind: 'paragraph', spans: parseDocCommentSpans(text) }, end: end };
};

// What the lines of an item read so far end in.
type ItemEnd = {
  // Of the items within it that are open, from the outermost on, each counted from the content of the one around it.
  contentIndents: number[];
  fence: Fence | null;
  // Whether a paragraph is open, which alone goes on in a line that starts too far left.
  isInParagraph: boolean;
};

const emptyItemEnd: ItemEnd = { contentIndents: [], fence: null, isInParagraph: false };

const moveItemEnd = (params: {
  end: ItemEnd;
  // The next one, as the item holds it.
  line: CommentLine;
  // Of the blocks of the item.
  depth: number;
}): ItemEnd =>
{
  const contentIndents: number[] = [];
  let line = params.line;

  if (line.text === '')
  {
    return { contentIndents: params.end.contentIndents, fence: params.end.fence, isInParagraph: false };
  }

  for (const contentIndent of params.end.contentIndents)
  {
    if (line.indent < contentIndent)
    {
      break;
    }

    contentIndents.push(contentIndent);
    line = { indent: line.indent - contentIndent, text: line.text };
  }

  const depth = params.depth + contentIndents.length;
  const isWithin = contentIndents.length === params.end.contentIndents.length;
  const isContinued = params.end.isInParagraph
    && !(isWithin ? isParagraphEnd(line, depth) : isBlockStart(line, depth));

  if (isContinued)
  {
    return params.end;
  }

  if (isWithin && params.end.fence !== null)
  {
    const fence = isFenceEnd(line, params.end.fence) ? null : params.end.fence;

    return { contentIndents: contentIndents, fence: fence, isInParagraph: false };
  }

  for (
    let marker = findListMarker(line, depth);
    marker !== null;
    marker = findListMarker(line, params.depth + contentIndents.length)
  )
  {
    contentIndents.push(marker.contentIndent);
    line = marker.firstLine;
  }

  const fence = findFence(line);
  const isParagraph = line.text !== '' && line.indent < CODE_INDENT && fence === null && findHeadingText(line) === null;

  return { contentIndents: contentIndents, fence: fence, isInParagraph: isParagraph };
};

type TakenItem = {
  lines: CommentLine[];
  end: number;
};

const takeListItem = (params: {
  lines: CommentLine[];
  start: number;
  marker: ListMarker;
  depth: number;
}): TakenItem =>
{
  const itemLines = [params.marker.firstLine];
  let itemEnd = moveItemEnd({ end: emptyItemEnd, line: params.marker.firstLine, depth: params.depth + 1 });
  let end = params.start + 1;

  for (let line = params.lines[end]; line !== undefined; line = params.lines[end])
  {
    const isWithin = line.text === '' || line.indent >= params.marker.contentIndent;
    const isContinued = itemEnd.isInParagraph && !isBlockStart(line, params.depth);

    if (!isWithin && !isContinued)
    {
      break;
    }

    const itemLine = { indent: Math.max(0, line.indent - params.marker.contentIndent), text: line.text };

    itemEnd = moveItemEnd({ end: itemEnd, line: itemLine, depth: params.depth + 1 });
    itemLines.push(itemLine);
    end += 1;
  }

  return { lines: itemLines, end: end };
};

const takeList = (params: {
  lines: CommentLine[];
  start: number;
  firstMarker: ListMarker;
  depth: number;
}): TakenBlock =>
{
  const items: DocCommentBlock[][] = [];
  let marker: ListMarker | null = params.firstMarker;
  let end = params.start;

  while (marker !== null && marker.character === params.firstMarker.character)
  {
    const item = takeListItem({ lines: params.lines, start: end, marker: marker, depth: params.depth });
    const nextLine = params.lines[item.end];

    items.push(parseBlocks(item.lines, params.depth + 1));
    end = item.end;
    marker = nextLine === undefined ? null : findListMarker(nextLine, params.depth);
  }

  return { block: { kind: 'list', firstNumber: params.firstMarker.number, items: items }, end: end };
};

const takeBlock = (params: {
  lines: CommentLine[];
  start: number;
  // Not a blank one.
  firstLine: CommentLine;
  depth: number;
}): TakenBlock =>
{
  if (params.firstLine.indent >= CODE_INDENT)
  {
    return takeIndentedCode(params.lines, params.start);
  }

  const fence = findFence(params.firstLine);

  if (fence !== null)
  {
    return takeFencedCode(params.lines, params.start, fence);
  }

  const headingText = findHeadingText(params.firstLine);

  if (headingText !== null)
  {
    return { block: { kind: 'heading', spans: parseDocCommentSpans(headingText) }, end: params.start + 1 };
  }

  const marker = findListMarker(params.firstLine, params.depth);

  return marker === null
    ? takeParagraph(params.lines, params.start, params.depth)
    : takeList({ lines: params.lines, start: params.start, firstMarker: marker, depth: params.depth });
};

// Each line is read once for every list around it, so LIST_DEPTH_MAX keeps the time linear.
const parseBlocks = (lines: CommentLine[], depth: number): DocCommentBlock[] =>
{
  const blocks: DocCommentBlock[] = [];
  let index = 0;

  for (let line = lines[index]; line !== undefined; line = lines[index])
  {
    if (line.text === '')
    {
      index += 1;
      continue;
    }

    const taken = takeBlock({ lines: lines, start: index, firstLine: line, depth: depth });

    blocks.push(taken.block);
    index = taken.end;
  }

  return blocks;
};

// Reads the small part of Markdown a documentation comment may use. Everything else, HTML included, stays the
// characters it is.
export const parseDocComment = (text: string): DocCommentBlock[] =>
{
  return parseBlocks(text.split('\n').map((line) => parseLine(line, 0)), 0);
};
