// The doc comment of a declaration, read from the text of its file, since the tool names none. It takes the comments the
// docs tool of Rattle takes: `///` lines alone, also apart from the declaration by attributes, plain comments, and blank
// lines.

type SourceLine = {
  // How many characters of white space the line starts with.
  indent: number;
  // The line after them.
  text: string;
};

// The place of a declaration in its file, which is its first attribute or, without one, its first word.
export type DeclarationPlace = {
  // Both count from 1, the column in characters.
  line: number;
  column: number;
};

// Once per file, so the many declarations of one line share the read of its indent.
export const splitSourceLines = (sourceText: string): SourceLine[] =>
{
  return sourceText.split(/\r?\n/u).map((line) =>
  {
    const text = line.trimStart();

    return { indent: line.length - text.length, text: text };
  });
};

// The parts of an attribute that decide where it ends: a comment or a text, whose brackets do not count, or a bracket. A
// comment or a text without its end takes the rest, so a line that opens thousands of them is still read once.
const attributePartPattern =
  /\/\/[^\n]*|\/\*.*?(?:\*\/|$)|\b[bc]?r(#*)".*?(?:"\1|$)|"[^"\\]*(?:\\(?:.|$)[^"\\]*)*(?:"|$)|'(?:\\[^\n]+?|[^\\'\n])'|[[\]]/gsu;

// How many characters the attribute takes that the text starts with; null where the text does not hold its end.
const findAttributeLength = (text: string): number | null =>
{
  let openBracketCount = 0;

  for (const part of text.matchAll(attributePartPattern))
  {
    if (part[0] === '[')
    {
      openBracketCount += 1;
    }

    if (part[0] === ']')
    {
      openBracketCount -= 1;

      if (openBracketCount === 0)
      {
        return part.index + 1;
      }
    }
  }

  return null;
};

const startsWithAttribute = (text: string): boolean =>
{
  return text.startsWith('#[');
};

// What the line holds after its attributes; null where one of them does not end on it.
const removeLineAttributes = (text: string): string | null =>
{
  let rest = text;

  while (startsWithAttribute(rest))
  {
    const attributeLength = findAttributeLength(rest);

    if (attributeLength === null)
    {
      return null;
    }

    rest = rest.slice(attributeLength).trimStart();
  }

  return rest;
};

// A longer attribute ends the search, so no file makes the search of each declaration read the rest of it.
const ATTRIBUTE_LINE_MAX_COUNT = 100;

type HeadRest = {
  lineIndex: number;
  // Of the line at lineIndex, what follows the attributes; null where one of them has no end within the bound.
  text: string | null;
};

// Passes the attributes the text starts with, also one of several lines.
const passAttributes = (lines: SourceLine[], start: { lineIndex: number; text: string; }): HeadRest =>
{
  let lineIndex = start.lineIndex;
  let text = start.text;

  while (startsWithAttribute(text))
  {
    const attributeLength = findAttributeLength(text);

    if (attributeLength !== null)
    {
      text = text.slice(attributeLength).trimStart();
      continue;
    }

    const followingLines = lines.slice(lineIndex + 1, lineIndex + ATTRIBUTE_LINE_MAX_COUNT);
    const joinedText = [text, ...followingLines.map((line) => line.text)].join('\n');
    const joinedLength = findAttributeLength(joinedText);

    if (joinedLength === null)
    {
      return { lineIndex: lineIndex, text: null };
    }

    const lineBreakIndex = joinedText.indexOf('\n', joinedLength);

    lineIndex += joinedText.slice(0, joinedLength).split('\n').length - 1;
    text = joinedText.slice(joinedLength, lineBreakIndex === -1 ? undefined : lineBreakIndex).trimStart();
  }

  return { lineIndex: lineIndex, text: text };
};

const isBlankOrComment = (text: string): boolean =>
{
  return text === '' || text.startsWith('//');
};

const isDocLine = (text: string): boolean =>
{
  return text.startsWith('///') && !text.startsWith('////');
};

// The first line of a macro call: a word with `::` or `!` after it, there or on a later line. A declaration starts with
// one of the words named here, or goes on with another word or a bracket.
const macroCallPattern =
  /^(?:::|(?:(?!(?:async|const|default|enum|extern|fn|pub|safe|struct|unsafe)(?![\p{ID_Continue}#!:]))[\p{ID_Continue}#]+(?:\s|\/\*(?:(?!\*\/).)*\*\/)*(?:::|!|\/[/*]|$)))/u;

type DeclarationHead = {
  docLines: string[];
  // The text the item starts with; null where the search did not reach it.
  itemText: string | null;
};

// Reads down from the first attribute to the item itself.
const readDeclarationHead = (lines: SourceLine[], placeLineIndex: number): DeclarationHead =>
{
  const docLines: string[] = [];
  let lineIndex = placeLineIndex;

  while (lineIndex < lines.length)
  {
    const rest = passAttributes(lines, { lineIndex: lineIndex, text: lines[lineIndex]?.text ?? '' });

    if (rest.text === null || !isBlankOrComment(rest.text))
    {
      return { docLines: docLines, itemText: rest.text };
    }

    if (isDocLine(rest.text))
    {
      docLines.push(rest.text);
    }

    lineIndex = rest.lineIndex + 1;
  }

  return { docLines: docLines, itemText: null };
};

// The doc lines above the declaration, in their order. A line whose attribute starts on one before it ends the search, as
// a line of code does, since what stands above it can belong to something else.
const readDocLinesAbove = (lines: SourceLine[], placeLineIndex: number): string[] =>
{
  const docLines: string[] = [];

  for (let lineIndex = placeLineIndex - 1; lineIndex >= 0; lineIndex -= 1)
  {
    const rest = removeLineAttributes(lines[lineIndex]?.text ?? '');

    if (rest === null || !isBlankOrComment(rest))
    {
      break;
    }

    if (isDocLine(rest))
    {
      docLines.push(rest);
    }
  }

  return docLines.toReversed();
};

// null where the declaration has none, where something else stands before it on its line, and at the call of a macro,
// whose doc comment is none of what the macro wrote.
export const findDocComment = (lines: SourceLine[], place: DeclarationPlace): string | null =>
{
  const placeLineIndex = place.line - 1;
  const placeLine = lines[placeLineIndex];

  if (placeLine === undefined || placeLine.indent < place.column - 1)
  {
    return null;
  }

  const head = readDeclarationHead(lines, placeLineIndex);

  if (head.itemText !== null && macroCallPattern.test(head.itemText))
  {
    return null;
  }

  const docLines = [...readDocLinesAbove(lines, placeLineIndex), ...head.docLines]
    .map((line) => line.slice('///'.length).replace(/^ /u, ''));
  const firstTextIndex = docLines.findIndex((line) => line.trim() !== '');

  // The first line keeps its indent, which makes it code.
  return firstTextIndex === -1 ? null : docLines.slice(firstTextIndex).join('\n').trimEnd();
};
