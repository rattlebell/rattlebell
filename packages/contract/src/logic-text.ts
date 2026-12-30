// The lexical rules of AnTT: which of a text is a comment, a literal, a name in marks, or a bracket, none of which looks
// into the others. What it shares with Rattle stands here too, since a text of Rattle holds AnTT and never the reverse.

export const codeClosersByOpener = { '(': ')', '[': ']', '{': '}' } as const;

// Of AnTT, which has a pair of its own.
export const logicClosersByOpener = { ...codeClosersByOpener, '⦃': '⦄' } as const;

type TextPieceRange = {
  text: string;
  // In characters of the text it was read from, the end excluded.
  start: number;
  end: number;
};

type LogicPieceEnclosed = TextPieceRange & {
  // A literal is a text or a byte such as b'(', and a marked name stands in marks, such as «a (b».
  kind: 'comment' | 'literal' | 'marked-name';
  // False where nothing ends it. A comment then runs to the end, and any other to the end of its line.
  isClosed: boolean;
};

type LogicPieceBracket = TextPieceRange & {
  kind: 'bracket';
};

// What stands between the others, with its white space.
type LogicPiecePlain = TextPieceRange & {
  kind: 'plain';
};

type LogicPiece = LogicPieceEnclosed | LogicPieceBracket | LogicPiecePlain;

// The characters that end a word of AnTT, for the class of a pattern. Any other stands in one, such as a hyphen or a
// prime.
export const LOGIC_WORD_ENDS = String.raw`\s(){}⦃⦄«».,;@"`;

const logicBrackets = new Set([...Object.keys(logicClosersByOpener), ...Object.values(logicClosersByOpener)]);

// The start of the remaining pieces, and the whole of what ends with its line at the latest.
const logicPiecePattern = new RegExp(
  [
    /(?<openComment>\{-)/u,
    // Two hyphens start a comment only where a word can start, and so does the literal of a byte, but not behind a point.
    new RegExp(String.raw`(?<lineComment>(?<=^|[${LOGIC_WORD_ENDS}])--[^\n]*)`, 'u'),
    new RegExp(
      String.raw`(?<byte>(?<=^|[${LOGIC_WORD_ENDS}])(?<!\.)b'(?:[^'\\\n]|\\[\\"'nrt0])'(?=$|[${LOGIC_WORD_ENDS}]))`,
      'u',
    ),
    /(?<openText>")/u,
    /(?<markedName>«[^»\n]*»?)/u,
  ].map((part) => part.source).join('|'),
  'uy',
);

// Stops at each character another piece can start with.
const plainRunPattern = /[^()[\]{}⦃⦄"«b\-]+/uy;

export const matchAt = (pattern: RegExp, text: string, index: number): RegExpExecArray | null =>
{
  pattern.lastIndex = index;

  return pattern.exec(text);
};

// Block comments of both languages nest, and each of their marks is two characters long. null for one that never ends.
export const findBlockCommentEnd = (text: string, start: number): number | null =>
{
  const opener = text.slice(start, start + 2);
  const marks = text.slice(start).matchAll(opener === '/*' ? /\/\*|\*\//gu : /\{-|-\}/gu);
  let depth = 0;

  for (const mark of marks)
  {
    depth += mark[0] === opener ? 1 : -1;

    if (depth === 0)
    {
      return start + mark.index + mark[0].length;
    }
  }

  return null;
};

// The index of the first of the marks with no backslash before it. A loop, since one expression over the whole of a long
// literal overflows the stack of the engine.
export const findTextMark = (text: string, start: number, marks: string[]): number | null =>
{
  const mark = text.slice(start).matchAll(/\\.|["\n]/gu).find((match) => marks.includes(match[0]));

  return mark === undefined ? null : start + mark.index;
};

const findPlainEnd = (text: string, start: number): number =>
{
  let end = start;

  while (end < text.length)
  {
    end += matchAt(plainRunPattern, text, end)?.[0].length ?? 0;

    // Of the characters that stop a run, only b and - can also be part of a word.
    if ((text[end] !== 'b' && text[end] !== '-') || matchAt(logicPiecePattern, text, end) !== null)
    {
      break;
    }

    end++;
  }

  return end;
};

type PieceEnd = Pick<LogicPieceEnclosed, 'end' | 'isClosed'>;

const findCommentPieceEnd = (text: string, start: number): PieceEnd =>
{
  const end = findBlockCommentEnd(text, start);

  return { end: end ?? text.length, isClosed: end !== null };
};

const findTextPieceEnd = (text: string, start: number): PieceEnd =>
{
  const markIndex = findTextMark(text, start + 1, ['"', '\n']) ?? text.length;
  const isClosed = text[markIndex] === '"';

  return { end: isClosed ? markIndex + 1 : markIndex, isClosed: isClosed };
};

// The piece that starts at the index, which stands in no comment and in no literal; null at the end of the text.
export const readLogicPiece = (text: string, start: number): LogicPiece | null =>
{
  if (start >= text.length)
  {
    return null;
  }

  // Brackets are common in generated contracts. Recognise one without building a match and all its groups.
  // The opener of a block comment takes precedence over a brace.
  const character = text.charAt(start);

  if (logicBrackets.has(character) && !text.startsWith('{-', start))
  {
    return { kind: 'bracket', text: character, start: start, end: start + 1 };
  }

  const match = matchAt(logicPiecePattern, text, start);

  if (match === null)
  {
    const end = findPlainEnd(text, start);

    return { kind: 'plain', text: text.slice(start, end), start: start, end: end };
  }

  if (match.groups?.['openComment'] !== undefined)
  {
    const pieceEnd = findCommentPieceEnd(text, start);

    return { kind: 'comment', text: text.slice(start, pieceEnd.end), start: start, ...pieceEnd };
  }

  if (match.groups?.['openText'] !== undefined)
  {
    const pieceEnd = findTextPieceEnd(text, start);

    return { kind: 'literal', text: text.slice(start, pieceEnd.end), start: start, ...pieceEnd };
  }

  const range = { text: match[0], start: start, end: start + match[0].length };

  if (match.groups?.['markedName'] !== undefined)
  {
    return { kind: 'marked-name', isClosed: match[0].endsWith('»'), ...range };
  }

  return { kind: match.groups?.['byte'] === undefined ? 'comment' : 'literal', isClosed: true, ...range };
};
