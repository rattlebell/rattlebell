import type { DocCommentSpan } from '../../resolve/docs/doc-comment-spans.ts';
import type { DocCommentBlock } from '../../resolve/docs/doc-comment.ts';
import type { DocsEntry, DocsPage } from '../../resolve/docs/page.ts';

import { toOneLine } from '@rattlebell/contract/foreign-text';

import { joinNeighbors } from '../../lib/join-neighbors.ts';
import { blankExpression, isFlanking } from '../../resolve/docs/doc-comment-spans.ts';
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

const emphasisMarks = { strong: '**', emphasis: '*' } as const;

type EmphasisPair = {
  kind: keyof typeof emphasisMarks;
  // Whether its marks go, so the words between them stand without emphasis.
  isLeftOut: boolean;
};

type InlinePiece = {
  kind: 'text' | 'code';
  text: string;
};

type InlineMark = {
  kind: 'mark';
  pair: EmphasisPair;
  isOpening: boolean;
};

type InlinePart = InlinePiece | InlineMark;

const wordExpression = /([^\s()[\]{}<>"',;!?]+)/u;

// A mention, an email address, an issue, an address, a commit, or the name of an emoji, such as the `:b:` in `a::b::c`.
// GitHub looks for them after it read the Markdown, so code keeps them as they are and a backslash does not.
const linkedWordExpression = /@\w|#\d|\bgh-\d|:\/\/|www\.|\b[\da-f]{7,40}\b|:[\w+-]+:/iu;

// A text with the marks that stand in it.
type MarkedText = {
  text: string;
  marks: { mark: InlineMark; offset: number; }[];
};

// Reads the words across the marks, so the words are the same whichever marks go. A mark within a word that has to stand
// as code goes, since code holds none.
const listWordParts = (marked: MarkedText): InlinePart[] =>
{
  const parts: InlinePart[] = [];
  let markIndex = 0;
  let wordStart = 0;

  for (const word of marked.text.split(wordExpression))
  {
    const kind = linkedWordExpression.test(word) ? 'code' : 'text';
    const wordEnd = wordStart + word.length;
    let position = wordStart;

    for (
      let placed = marked.marks[markIndex];
      placed !== undefined && placed.offset < wordEnd;
      placed = marked.marks[markIndex]
    )
    {
      if (kind === 'code' && placed.offset > wordStart)
      {
        placed.mark.pair.isLeftOut = true;
      }
      else
      {
        parts.push({ kind: kind, text: marked.text.slice(position, placed.offset) }, placed.mark);
        position = placed.offset;
      }

      markIndex += 1;
    }

    parts.push({ kind: kind, text: marked.text.slice(position, wordEnd) });
    wordStart = wordEnd;
  }

  return [...parts, ...marked.marks.slice(markIndex).map((placed) => placed.mark)];
};

const splitWords = (parts: InlinePart[]): InlinePart[] =>
{
  const wordParts: InlinePart[][] = [];
  let marked: MarkedText = { text: '', marks: [] };

  for (const part of parts)
  {
    switch (part.kind)
    {
      case 'text':
        marked.text += part.text;
        break;
      case 'mark':
        marked.marks.push({ mark: part, offset: marked.text.length });
        break;
      case 'code':
        wordParts.push(listWordParts(marked), [part]);
        marked = { text: '', marks: [] };
        break;
    }
  }

  return [...wordParts, listWordParts(marked)].flat().filter((part) => part.kind === 'mark' || part.text !== '');
};

// What every reader of Markdown takes for a blank or for punctuation. Older ones take a symbol such as € for a letter.
const separatorExpression = /^$|[\p{Zs}\t\n\f\r\p{P}$+<=>^`|~]/u;

// The character of the text that stands nearest to each part, past the marks between; empty where there is none. Code
// ends in backticks.
const listNearestCharacters = (parts: InlinePart[], side: 'before' | 'after'): string[] =>
{
  let nearest = '';
  const characters = (side === 'before' ? parts : parts.toReversed()).map((part) =>
  {
    const character = nearest;

    switch (part.kind)
    {
      case 'text':
        nearest = (side === 'before' ? [...part.text.slice(-2)].at(-1) : [...part.text.slice(0, 2)][0]) ?? nearest;
        break;
      case 'code':
        nearest = '`';
        break;
      case 'mark':
        break;
    }

    return character;
  });

  return side === 'before' ? characters : characters.toReversed();
};

type OpenPair = {
  pair: EmphasisPair;
  // Whether an inner pair opens in the same run of asterisks.
  isRunShared: boolean;
};

// Leaves out each pair whose marks would stand as asterisks or pair with others. No character beside a mark depends on
// the marks that go, so one pass settles all of them.
const leaveOutBrokenPairs = (parts: InlinePart[]): void =>
{
  const charactersBefore = listNearestCharacters(parts, 'before');
  const charactersAfter = listNearestCharacters(parts, 'after');
  const openPairs: OpenPair[] = [];
  let last: InlinePart | null = null;

  for (const [index, part] of parts.entries())
  {
    const before = charactersBefore[index] ?? '';
    const after = charactersAfter[index] ?? '';

    if (part.kind === 'mark')
    {
      const [inner, outer] = part.isOpening ? [after, before] : [before, after];
      const isWorking = isFlanking({ inner: inner, outer: outer, separatorExpression: separatorExpression });

      part.pair.isLeftOut ||= !isWorking;
    }
  }

  for (const [index, part] of parts.entries())
  {
    if (part.kind === 'mark' && part.isOpening && !part.pair.isLeftOut)
    {
      const outerPair = openPairs.at(-1);
      const sharesRun = last?.kind === 'mark' && last.isOpening;
      // Right behind a closing mark both would be one run. In a pair whose run opened another one too, a mark that can
      // also close would take the asterisks of the outer pair.
      const isBroken = (last?.kind === 'mark' && !last.isOpening)
        || (outerPair?.isRunShared === true && !blankExpression.test(charactersBefore[index] ?? ''));

      if (isBroken)
      {
        part.pair.isLeftOut = true;
      }
      else
      {
        if (outerPair !== undefined && sharesRun)
        {
          outerPair.isRunShared = true;
        }

        openPairs.push({ pair: part.pair, isRunShared: false });
      }
    }
    else if (part.kind === 'mark' && !part.pair.isLeftOut)
    {
      openPairs.pop();
    }

    if (part.kind !== 'mark' || !part.pair.isLeftOut)
    {
      last = part;
    }
  }
};

// Two code spans side by side would share their backticks.
const joinPieces = (parts: InlinePart[]): InlinePart[] =>
{
  return joinNeighbors(parts, (last, next) =>
  {
    return last.kind !== 'mark' && last.kind === next.kind
      ? { kind: last.kind, text: `${last.text}${next.text}` }
      : null;
  });
};

const formatPart = (part: InlinePart): string =>
{
  switch (part.kind)
  {
    case 'text':
      return escapeText(part.text);
    case 'code':
      return formatCodeSpan(part.text);
    case 'mark':
      return emphasisMarks[part.pair.kind];
  }
};

// Neither two blanks at the end of a line nor an indent at its start is markup without them.
const trimLines = (text: string): string =>
{
  return text.split('\n').map((line) => line.trim()).filter((line) => line !== '').join('\n');
};

const formatParts = (parts: InlinePart[]): string =>
{
  const wordParts = splitWords(parts);

  leaveOutBrokenPairs(wordParts);

  const keptParts = joinPieces(wordParts.filter((part) => part.kind !== 'mark' || !part.pair.isLeftOut));

  return escapeLineStarts(trimLines(keptParts.map(formatPart).join('')));
};

const formatSentence = (text: string): string =>
{
  return formatParts([{ kind: 'text', text: toOneLine(text) }]);
};

const listSpanParts = (spans: DocCommentSpan[], openKinds: EmphasisPair['kind'][]): InlinePart[] =>
{
  return spans.flatMap((span): InlinePart[] =>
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
        const parts = listSpanParts(span.spans, [...openKinds, span.kind]);
        const pair: EmphasisPair = { kind: span.kind, isLeftOut: false };

        // Marks around nothing, or right within the same marks, would read as other marks.
        return openKinds.includes(span.kind) || parts.every((part) => part.kind === 'mark' || part.text.trim() === '')
          ? parts
          : [{ kind: 'mark', pair: pair, isOpening: true }, ...parts, { kind: 'mark', pair: pair, isOpening: false }];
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

// Such as the markers of a list in a list in a list whose items are empty.
const threeDashesExpression = /^- - -(?:\n|$)/u;

const formatListItem = (marker: string, item: DocCommentBlock[]): string =>
{
  const start = `${marker} `;
  const content = prefixLines(formatCommentBlocks(item), ' '.repeat(start.length));
  const markdown = `${start}${content.trimStart()}`.trimEnd();

  // Markdown reads such a line as a break, so the content starts below its marker.
  return threeDashesExpression.test(markdown) ? `${marker}\n${content}` : markdown;
};

const formatCommentBlock = (block: DocCommentBlock): string =>
{
  switch (block.kind)
  {
    case 'paragraph':
      return formatParts(listSpanParts(block.spans, []));
    case 'heading':
      return formatParts(listSpanParts([{ kind: 'strong', spans: block.spans }], []));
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
