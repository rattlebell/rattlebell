// The text of AnTT, as deep as a reader of a contract needs it: its comments, its literals, and its brackets, none of
// which looks into the others. The brackets of Rattle, the end of a block comment, and the search for the end of plain
// text serve the readers of Rattle code as well.

export const codeClosersByOpener = { '(': ')', '[': ']', '{': '}' } as const;

// Of AnTT, which has a pair of its own.
export const logicClosersByOpener = { ...codeClosersByOpener, '⦃': '⦄' } as const;

export type TextPieceRange = {
  text: string;
  // In characters of the text it was read from, the end excluded.
  start: number;
  end: number;
};

type LogicPieceEnclosed = TextPieceRange & {
  // A literal is a text, a byte such as b'(', or a marked name such as «a (b».
  kind: 'comment' | 'literal';
  // False where nothing ends it. A comment then runs to the end, and a literal to the end of its line.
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

// All but what is plain.
const logicPiecePattern = new RegExp(
  [
    /(?<blockComment>\{-)/u,
    /(?<bracket>[()[\]{}⦃⦄])/u,
    // Two hyphens start a comment only where a word can start, and so does the literal of a byte.
    /(?<lineComment>(?<=^|[ \n(){}.;,@"»⦃⦄])--[^\n]*)/u,
    /(?<byte>(?<=^|[ \n(){};,@"»⦃⦄])b'(?:[^'\\\n]|\\[\\"'nrt0])'(?=$|[ \n(){}.;,@"«»⦃⦄]))/u,
    // A text and a marked name end with their line at the latest.
    /"(?:\\[^\n]|[^"\\\n])*(?<quote>")?/u,
    /«[^»\n]*(?<mark>»)?/u,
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

// Block comments of Rattle and of AnTT nest, and each of their marks is two characters long. null for one that never
// ends.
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

export const findPlainEnd = (params: {
  text: string;
  start: number;
  // Each sticky. The first matches a piece of any other kind, and the second what holds the start of none.
  piecePattern: RegExp;
  runPattern: RegExp;
}): number =>
{
  let end = params.start;

  while (end < params.text.length && matchAt(params.piecePattern, params.text, end) === null)
  {
    end += matchAt(params.runPattern, params.text, end)?.[0].length ?? 1;
  }

  return end;
};

// The piece that starts at the index, which stands in no comment and in no literal; null at the end of the text.
export const readLogicPiece = (text: string, start: number): LogicPiece | null =>
{
  if (start >= text.length)
  {
    return null;
  }

  const match = matchAt(logicPiecePattern, text, start);

  if (match === null)
  {
    const plainEnd = findPlainEnd({
      text: text,
      start: start,
      piecePattern: logicPiecePattern,
      runPattern: plainRunPattern,
    });

    return { kind: 'plain', text: text.slice(start, plainEnd), start: start, end: plainEnd };
  }

  if (match.groups?.['blockComment'] !== undefined)
  {
    const commentEnd = findBlockCommentEnd(text, start);
    const end = commentEnd ?? text.length;

    return { kind: 'comment', isClosed: commentEnd !== null, text: text.slice(start, end), start: start, end: end };
  }

  const range = { text: match[0], start: start, end: start + match[0].length };

  if (match.groups?.['lineComment'] !== undefined)
  {
    return { kind: 'comment', isClosed: true, ...range };
  }

  if (match.groups?.['bracket'] !== undefined)
  {
    return { kind: 'bracket', ...range };
  }

  const closers = [match.groups?.['byte'], match.groups?.['quote'], match.groups?.['mark']];

  return { kind: 'literal', isClosed: closers.some((closer) => closer !== undefined), ...range };
};
