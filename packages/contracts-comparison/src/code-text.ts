import type { TextPieceRange } from './logic-text.ts';

import { codeClosersByOpener, findBlockCommentEnd, findPlainEnd, matchAt } from './logic-text.ts';

// The text of Rattle, as deep as a reader of its names needs it: its comments, its literals, and its lifetimes, none of
// which holds a name of the code, and the brackets of its paths and signatures.

type CodePiece = TextPieceRange & {
  // A literal is a text, a raw text, a character, or a byte form of one. Plain is what stands between the others.
  kind: 'comment' | 'literal' | 'lifetime' | 'plain';
};

// Each of the patterns takes the flags i, s, and u.
export const lineCommentPattern = /\/\/[^\n]*/isu;

export const codeLiteralPattern = new RegExp(
  [
    /[bc]?r(?<hashes>#*)".*?"\k<hashes>/isu,
    /[bc]?"(?:\\.|[^"\\])*"/isu,
    // An escape ends at the next quote at the latest, so that many open ones stay cheap to read.
    /b?'(?:\\(?:x\w{2}|u\{[^}']*\}|.)|[^'\\\n])'/isu,
  ].map((part) => part.source).join('|'),
  'isu',
);

export const lifetimePattern = /'[a-z_]\w*/isu;

// A map, since a word of foreign text can be the name of a property every object has.
export const closingBracketsByOpening = new Map<string, string>([...Object.entries(codeClosersByOpener), ['<', '>']]);

const codePiecePattern = new RegExp(
  [
    '(?<blockComment>\\/\\*)',
    `(?<comment>${lineCommentPattern.source})`,
    // One that nothing ends runs to the end.
    `(?<literal>${codeLiteralPattern.source}|[bc]?(?:r#*)?".*)`,
    `(?<lifetime>${lifetimePattern.source})`,
  ].join('|'),
  'isuy',
);

// A whole word, since a letter within one starts no literal, or what no other piece starts with.
const plainRunPattern = /[\p{L}\p{N}_]+|[^\p{L}\p{N}_'"\/]+/uy;

const findPieceKind = (match: RegExpExecArray): CodePiece['kind'] =>
{
  if (match.groups?.['literal'] !== undefined)
  {
    return 'literal';
  }

  return match.groups?.['lifetime'] === undefined ? 'comment' : 'lifetime';
};

// The piece that starts at the index, which stands in no other piece and in no word; null at the end of the text. It
// reads any text, and a comment or a literal that nothing ends runs to the end.
export const readCodePiece = (text: string, start: number): CodePiece | null =>
{
  if (start >= text.length)
  {
    return null;
  }

  const match = matchAt(codePiecePattern, text, start);

  if (match === null)
  {
    const plainEnd = findPlainEnd({
      text: text,
      start: start,
      piecePattern: codePiecePattern,
      runPattern: plainRunPattern,
    });

    return { kind: 'plain', text: text.slice(start, plainEnd), start: start, end: plainEnd };
  }

  const end = match.groups?.['blockComment'] === undefined
    ? start + match[0].length
    : findBlockCommentEnd(text, start) ?? text.length;

  return { kind: findPieceKind(match), text: text.slice(start, end), start: start, end: end };
};
