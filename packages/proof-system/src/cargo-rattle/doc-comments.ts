// The doc comment of a declaration, read from the text of its file, since the tool names none. It takes the comments the
// docs tool of Rattle takes: `///` lines alone, also apart from the declaration by attributes, plain comments, and blank
// lines. The file is a stranger's, so no search reads a part of it twice.

type SourceLine = {
  // The offset of its first character in the text.
  start: number;
  // How many characters of white space it starts with.
  indent: number;
};

type SourceText = {
  text: string;
  lines: SourceLine[];
};

// The place of a declaration in its file, which is its first attribute or, without one, its first word.
type DeclarationPlace = {
  // Both count from 1, the column in characters.
  line: number;
  column: number;
};

// Once per file, so the many declarations of a file share it.
export const indexSourceText = (text: string): SourceText =>
{
  let nextStart = 0;

  const lines = text.split('\n').map((line) =>
  {
    const start = nextStart;

    nextStart += line.length + 1;

    return { start: start, indent: line.length - line.trimStart().length };
  });

  return { text: text, lines: lines };
};

const blanksPattern = /\s+/uy;
const lineCommentPattern = /\/\/[^\n]*/uy;
const wordPattern = /[\p{ID_Continue}#]+/uy;

// Takes a sticky pattern, so it reads at the offset alone.
const matchTextAt = (text: string, offset: number, pattern: RegExp): string | null =>
{
  pattern.lastIndex = offset;

  return pattern.exec(text)?.[0] ?? null;
};

// A part of the text that ends where as many closing marks as opening ones stand.
type Nest = {
  opening: string;
  closing: string;
  // Matches both marks, and whole each part whose marks do not count.
  partPattern: RegExp;
  // A nest within this one whose marks do not count either.
  innerNest: Nest | null;
};

const blockCommentNest: Nest = {
  opening: '/*',
  closing: '*/',
  partPattern: /\/\*|\*\//gu,
  innerNest: null,
};

// A text without its end takes the rest, so thousands of open ones are still read once.
const rawTextPattern = /\b[bc]?r(?<hashes>#*)".*?(?:"\k<hashes>|$)/su;
// Ends at a quote after an even count of backslashes. A greedy loop over the escapes overflows the stack in a long text.
const textPattern = /".*?(?:(?<!\\)(?:\\\\)*?"|$)/su;
const characterPattern = /'(?:\\[^\n][^'\n]*|[^\\'\n])'/u;
const codePartPatterns = [
  lineCommentPattern,
  /\/\*/u,
  rawTextPattern,
  textPattern,
  characterPattern,
  /[[\]]/u,
];
const codePartPattern = new RegExp(codePartPatterns.map((pattern) => pattern.source).join('|'), 'gsu');

const attributeNest: Nest = {
  opening: '[',
  closing: ']',
  partPattern: codePartPattern,
  innerNest: blockCommentNest,
};

// The offset after the nest that opens first from the start on; the end of the text where it has no end.
const findNestEnd = (text: string, start: number, nest: Nest): number =>
{
  let openCount = 0;
  let offset = start;

  while (offset < text.length)
  {
    nest.partPattern.lastIndex = offset;

    const part = nest.partPattern.exec(text);

    if (part === null)
    {
      break;
    }

    offset = part.index + part[0].length;

    if (part[0] === nest.innerNest?.opening)
    {
      offset = findNestEnd(text, part.index, nest.innerNest);
    }

    if (part[0] === nest.opening)
    {
      openCount += 1;
    }

    if (part[0] === nest.closing)
    {
      openCount -= 1;

      if (openCount === 0)
      {
        return offset;
      }
    }
  }

  return text.length;
};

const isDocLine = (lineComment: string): boolean =>
{
  return lineComment.startsWith('///') && !lineComment.startsWith('////');
};

type Gap = {
  docLines: string[];
  // The offset of the code after it.
  end: number;
};

// Reads down over the white space, the comments, and the attributes from the start on.
const readGap = (text: string, start: number): Gap =>
{
  const docLines: string[] = [];
  let offset = start;

  while (offset < text.length)
  {
    const lineComment = matchTextAt(text, offset, lineCommentPattern);

    if (lineComment !== null && isDocLine(lineComment))
    {
      docLines.push(lineComment);
    }

    const passedText = lineComment ?? matchTextAt(text, offset, blanksPattern);

    if (passedText !== null)
    {
      offset += passedText.length;
    }
    else if (text.startsWith('/*', offset))
    {
      offset = findNestEnd(text, offset, blockCommentNest);
    }
    else if (text.startsWith('#[', offset))
    {
      offset = findNestEnd(text, offset, attributeNest);
    }
    else
    {
      break;
    }
  }

  return { docLines: docLines, end: offset };
};

const isMacroCall = (text: string, itemStart: number): boolean =>
{
  if (text.startsWith('::', itemStart))
  {
    return true;
  }

  const word = matchTextAt(text, itemStart, wordPattern);

  if (word === null)
  {
    return false;
  }

  const wordGap = readGap(text, itemStart + word.length);

  return text.startsWith('::', wordGap.end) || text.startsWith('!', wordGap.end);
};

// The offset after the last character before the given one that is no white space.
const findTextEndBefore = (text: string, offset: number): number =>
{
  let end = offset;

  while (end > 0 && text.charAt(end - 1).trim() === '')
  {
    end -= 1;
  }

  return end;
};

// null where no block comment ends at the end, and for one that holds another, whose start is not the next one above. So
// the search for doc lines stops at such a comment, and misses the ones above it.
const findBlockCommentStart = (text: string, end: number): number | null =>
{
  if (!text.endsWith('*/', end))
  {
    return null;
  }

  for (let offset = end - '/**/'.length; offset >= 0 && !text.startsWith('*/', offset); offset -= 1)
  {
    if (text.startsWith('/*', offset))
    {
      return offset;
    }
  }

  return null;
};

// false where the mark at the offset stands within a line comment or a text of its line, which then takes it whole.
const isBlockCommentOpening = (text: string, offset: number): boolean =>
{
  const lineStart = text.lastIndexOf('\n', offset) + 1;
  const parts = text.slice(lineStart, offset + '/*'.length).match(codePartPattern);

  return parts?.at(-1) === '/*';
};

// The doc lines above the declaration, in their order. It reads upwards, since a file also holds code of another language
// with comments of its own, and only the place is surely code of Rattle.
const readDocLinesAbove = (source: SourceText, placeLineIndex: number): string[] =>
{
  const docLines: string[] = [];
  let lineIndex = placeLineIndex;
  let line = source.lines[lineIndex];
  let end = findTextEndBefore(source.text, line?.start ?? 0);

  while (line !== undefined)
  {
    if (end <= line.start)
    {
      lineIndex -= 1;
      line = source.lines[lineIndex];
      continue;
    }

    const lineComment = matchTextAt(source.text, line.start + line.indent, lineCommentPattern);
    const blockCommentStart = findBlockCommentStart(source.text, end);
    // The last line of a block comment can look like a line comment.
    const isLineComment = lineComment !== null
      && (blockCommentStart === null || !isBlockCommentOpening(source.text, blockCommentStart));

    if (isLineComment && isDocLine(lineComment))
    {
      docLines.push(lineComment);
    }

    const commentStart = isLineComment ? line.start : blockCommentStart;

    if (commentStart === null)
    {
      break;
    }

    end = findTextEndBefore(source.text, commentStart);
  }

  return docLines.toReversed();
};

// null where the declaration has none, where something else stands before it on its line, and at the call of a macro,
// whose doc comment is none of what the macro wrote.
export const findDocComment = (source: SourceText, place: DeclarationPlace): string | null =>
{
  const placeLineIndex = place.line - 1;
  const placeLine = source.lines[placeLineIndex];

  if (placeLine === undefined || placeLine.indent < place.column - 1)
  {
    return null;
  }

  const head = readGap(source.text, placeLine.start + placeLine.indent);

  if (isMacroCall(source.text, head.end))
  {
    return null;
  }

  const docLines = [...readDocLinesAbove(source, placeLineIndex), ...head.docLines]
    .map((line) => line.slice('///'.length).replace(/^ /u, '').replace(/\r$/u, ''));
  const firstTextIndex = docLines.findIndex((line) => line.trim() !== '');

  // The first line keeps its indent, which makes it code.
  return firstTextIndex === -1 ? null : docLines.slice(firstTextIndex).join('\n').trimEnd();
};
