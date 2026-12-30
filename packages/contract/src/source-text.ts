import type { SourceExtension } from './source-language.ts';

import {
  codeClosersByOpener,
  findBlockCommentEnd,
  findTextMark,
  LOGIC_WORD_ENDS,
  matchAt,
  readLogicPiece,
} from './logic-text.ts';

// The lexical rules of Rattle, and what of a source of either language is code. Every text is read to its end, also one
// that is no code, since who asks has to answer for a source that does not compile.

// Those of paths and signatures too. A map, since a word of foreign text can be the name of a property every object has.
export const closingBracketsByOpening = new Map<string, string>([...Object.entries(codeClosersByOpener), ['<', '>']]);

// One capture per alternative identifies the token. Keep the groups within a part non-capturing so a token
// needs no dictionary of group names, even in a source that holds millions of them.
const codeParts = [
  { kind: 'gap', pattern: /\s+/u },
  { kind: 'comment', pattern: /\/\*|\/\/[^\n]*/u },
  { kind: 'text', pattern: /[bc]?r#*"|[bc]?"|b?'(?:\\(?:x\w{2}|u\{[^}'\n]*\}|.)|[^'\\\n])'/u },
  { kind: 'lifetime', pattern: /'[\p{ID_Start}_]\p{ID_Continue}*/u },
  // The point of 1..2, of 1.max(2), and of pair.0.first is none of the number before it.
  { kind: 'number', pattern: /0[box]\w*|\d[\d_]*(?:\.\d[\d_]*|\.(?![\w.]))?(?:e[+\-]?_*\d[\d_]*)?\w*/u },
  { kind: 'word', pattern: /(?:r#|\$)?[\p{ID_Start}_]\p{ID_Continue}*/u },
  { kind: 'sign', pattern: /<<=|>>=|\.\.\.|\.\.=|::|->|=>|&&|\|\||[=!<>+\-*\/%^&|]=|<<|>>|\.\.|[^\w\s"]/u },
] as const;

const codePattern = new RegExp(codeParts.map((part) => `(${part.pattern.source})`).join('|'), 'isuy');

export type CodeToken = {
  // A text is a string or a character, and a lifetime also the label of a loop. Logic is the braces of a clause or of
  // prove!, with the AnTT between them.
  kind: (typeof codeParts)[number]['kind'] | 'logic';
  text: string;
  // In characters of the text the token was read from, the end excluded.
  start: number;
  end: number;
  // False for one whose end is missing, which reaches to the end of the text, and for a single quote that starts nothing.
  isClosed: boolean;
};

const findTextEnd = (text: string, start: number): number | null =>
{
  const quoteIndex = findTextMark(text, start, ['"']);

  return quoteIndex === null ? null : quoteIndex + 1;
};

const findRawTextEnd = (text: string, start: number, hashes: string): number | null =>
{
  const closer = `"${hashes}`;
  const closerIndex = text.indexOf(closer, start);

  return closerIndex === -1 ? null : closerIndex + closer.length;
};

const braceDepthChanges = new Map([['{', 1], ['}', -1]]);

// By the rules of AnTT for comments and texts, whose braces close nothing. The start is the opening brace.
const findLogicEnd = (text: string, start: number): number | null =>
{
  let depth = 1;

  for (let piece = readLogicPiece(text, start + 1); piece !== null; piece = readLogicPiece(text, piece.end))
  {
    depth += piece.kind === 'bracket' ? braceDepthChanges.get(piece.text) ?? 0 : 0;

    if (depth === 0)
    {
      return piece.end;
    }
  }

  return null;
};

export const isCodeToken = (token: CodeToken | undefined, ...texts: string[]): boolean =>
{
  return token !== undefined && token.kind !== 'logic' && texts.includes(token.text);
};

const wordsBeforeOperand =
  /^(?:as|async|break|const|dyn|else|for|if|in|let|loop|match|move|mut|ref|return|unsafe|while)$/u;

// Whether a value can end with the token, so that a sign behind it takes two operands.
export const isOperandEnd = (token: CodeToken | undefined): boolean =>
{
  return token?.kind === 'word'
    ? !wordsBeforeOperand.test(token.text)
    : token?.kind === 'number' || token?.kind === 'text' || isCodeToken(token, ')', ']', '}', '?');
};

const reservedClauseWords = ['requires', 'ensures', 'ghost'];

// Such as `ensures io`, `requires*`, or `ghost limit:`.
const RESERVED_CLAUSE_START_MAX_LENGTH = 4;

const isReservedClauseStart = (tokens: CodeToken[]): boolean =>
{
  const lastTokens = tokens.slice(-RESERVED_CLAUSE_START_MAX_LENGTH);
  const wordIndex = lastTokens.findLastIndex((token) => isCodeToken(token, ...reservedClauseWords));

  return wordIndex !== -1 && lastTokens.slice(wordIndex + 1).every((token) =>
  {
    return token.kind === 'word' || isCodeToken(token, '*', ':', '=');
  });
};

// Ordinary names but in a signature.
const freeClauseWords = ['always', 'canceled', 'panics_only_if', 'spec', 'total_if'];

const clauseWords = [...reservedClauseWords, ...freeClauseWords];

type CodePlaceOutside = {
  kind: 'outside';
};

type CodePlaceClosureParameters = {
  kind: 'closure-parameters';
};

// Behind the parameters of a closure, whose body follows at once unless it has a result type or a clause.
type CodePlaceClosureClauses = {
  kind: 'closure-clauses';
};

// Behind the name of a function or the -> of a closure, up to the brace of the body.
type CodePlaceSignature = {
  kind: 'signature';
  // How many < are open. A brace within them holds the value of a parameter and is no body.
  angleDepth: number;
};

// Where code stands in the innermost bracket around it.
type CodePlace = CodePlaceOutside | CodePlaceClosureParameters | CodePlaceClosureClauses | CodePlaceSignature;

const outsidePlace: CodePlaceOutside = { kind: 'outside' };

const findOpenedPlace = (before: CodeToken | undefined, token: CodeToken): CodePlace =>
{
  if (isCodeToken(before, 'fn') && token.kind === 'word')
  {
    return { kind: 'signature', angleDepth: 0 };
  }

  // No closure is compared, so the > in front of a bar ends a type, as in `size as Wrapping<u8> || canceled`.
  if (isOperandEnd(before) || isCodeToken(before, '>', '>>'))
  {
    return outsidePlace;
  }

  if (isCodeToken(token, '|'))
  {
    return { kind: 'closure-parameters' };
  }

  return isCodeToken(token, '||') ? { kind: 'closure-clauses' } : outsidePlace;
};

const isPartOfClosureClauses = (before: CodeToken | undefined, token: CodeToken): boolean =>
{
  return token.kind === 'logic'
    || isCodeToken(token, ...clauseWords)
    || (isCodeToken(token, '*') && isCodeToken(before, ...reservedClauseWords))
    || (token.kind === 'word' && isCodeToken(before, ...clauseWords, '*'));
};

const angleDepthChanges = new Map([['<', 1], ['<<', 2], ['>', -1], ['>>', -2]]);

const findPlaceInSignature = (params: {
  place: CodePlaceSignature;
  tokensBefore: CodeToken[];
  token: CodeToken;
}): CodePlace =>
{
  // The braces of a macro that stands for a type, and not of a body behind the type !.
  const isMacroBrace = params.tokensBefore.at(-2)?.kind === 'word' && isCodeToken(params.tokensBefore.at(-1), '!');
  const isBody = isCodeToken(params.token, '{') && params.place.angleDepth === 0 && !isMacroBrace;

  if (isBody || isCodeToken(params.token, ';'))
  {
    return outsidePlace;
  }

  const angleDepth = params.place.angleDepth + (angleDepthChanges.get(params.token.text) ?? 0);

  return { kind: 'signature', angleDepth: Math.max(0, angleDepth) };
};

const findNextPlace = (params: {
  place: CodePlace;
  tokensBefore: CodeToken[];
  token: CodeToken;
}): CodePlace =>
{
  const before = params.tokensBefore.at(-1);

  switch (params.place.kind)
  {
    case 'outside':
      return findOpenedPlace(before, params.token);
    case 'closure-parameters':
      if (isCodeToken(params.token, '|'))
      {
        return { kind: 'closure-clauses' };
      }

      // The bar in front of the first pattern of a match arm opened no closure.
      return isCodeToken(params.token, '=>', ';') ? outsidePlace : params.place;
    case 'closure-clauses':
      if (isCodeToken(params.token, '->'))
      {
        return { kind: 'signature', angleDepth: 0 };
      }

      return isPartOfClosureClauses(before, params.token) ? params.place : findOpenedPlace(before, params.token);
    case 'signature':
      return findPlaceInSignature({ place: params.place, tokensBefore: params.tokensBefore, token: params.token });
  }
};

// Whether the tokens end where a signature names a type or a bound, which can bear the name of a clause.
const isTypeAwaited = (tokens: CodeToken[]): boolean =>
{
  const before = tokens.at(-1);

  return isCodeToken(before, '->', ':', '::', '+', '?', '&', '&&', 'const', 'dyn', 'impl', 'mut')
    || (before?.kind === 'lifetime' && isCodeToken(tokens.at(-2), '&', '&&'));
};

const FREE_CLAUSE_START_MAX_LENGTH = 2;

// The word, and at most one name behind it, as in `always io`.
const isFreeClauseStart = (tokens: CodeToken[]): boolean =>
{
  const lastTokens = tokens.slice(-FREE_CLAUSE_START_MAX_LENGTH);
  const wordIndex = lastTokens.findLastIndex((token) => isCodeToken(token, ...freeClauseWords));
  const clauseStart = lastTokens.slice(wordIndex);

  return wordIndex !== -1
    && clauseStart.every((token) => token.kind === 'word')
    && !isTypeAwaited(tokens.slice(-clauseStart.length - 2, -clauseStart.length));
};

// Whether a brace behind the tokens, which hold no gap and no comment, opens logic.
const isLogicOpening = (tokens: CodeToken[], place: CodePlace): boolean =>
{
  const [beforeLast, last] = [tokens.at(-2), tokens.at(-1)];
  const isProof = isCodeToken(beforeLast, 'prove') && isCodeToken(last, '!');
  // The second braces of `ghost limit: { … } = { … }`.
  const isValueOfLogic = beforeLast?.kind === 'logic' && isCodeToken(last, '=');
  const canFreeClauseStand = place.kind === 'closure-clauses' || (place.kind === 'signature' && place.angleDepth === 0);

  return isProof
    || isValueOfLogic
    || isReservedClauseStart(tokens)
    || (canFreeClauseStand && isFreeClauseStart(tokens));
};

// null for a token whose end is missing.
const findCodeTokenEnd = (text: string, match: RegExpExecArray, kind: CodeToken['kind']): number | null =>
{
  const start = match.index;
  const opening = match[0];
  const end = start + opening.length;

  if (kind === 'logic')
  {
    return findLogicEnd(text, start);
  }

  if (opening === '/*')
  {
    return findBlockCommentEnd(text, start);
  }

  if (kind !== 'text' || !opening.endsWith('"'))
  {
    return end;
  }

  // A raw text can begin with b or c, and its quote can have any number of hashes before it.
  const raw = /r(#*)"/iu.exec(opening);

  return raw === null ? findTextEnd(text, end) : findRawTextEnd(text, end, raw[1] ?? '');
};

type CodeExtension = Exclude<SourceExtension, '.antt'>;

// The tokens of a text of Rattle, each behind the one before it with nothing between them. No bracket is matched, and
// types are not told from expressions.
export const listCodeTokens = (text: string, extension: CodeExtension): CodeToken[] =>
{
  const tokens: CodeToken[] = [];
  // Only .rt files have logic. In a .rs file no later brace needs the stack or the tokens before it.
  const readTokens: CodeToken[] | undefined = extension === '.rt' ? [] : undefined;
  // Kept along the way, since a walk back from each brace takes the square of the time for a long run of clauses.
  const outerPlaces: CodePlace[] = [];
  let place: CodePlace = outsidePlace;
  let index = 0;

  while (index < text.length)
  {
    const match = matchAt(codePattern, text, index);

    // The pattern takes any character in one of its parts.
    if (match === null)
    {
      throw new Error(`No token starts at the character ${index} of a source.`);
    }

    const isLogic = readTokens !== undefined && match[0] === '{' && isLogicOpening(readTokens, place);
    const kind = isLogic ? 'logic' : codeParts.find((_, part) => match[part + 1] !== undefined)?.kind ?? 'sign';
    const end = findCodeTokenEnd(text, match, kind);
    const token: CodeToken = {
      kind: kind,
      text: end === index + match[0].length ? match[0] : text.slice(index, end ?? text.length),
      start: index,
      end: end ?? text.length,
      isClosed: end !== null && match[0] !== "'",
    };

    tokens.push(token);

    // Gaps and comments say nothing about the braces behind them.
    if (readTokens !== undefined && kind !== 'gap' && kind !== 'comment')
    {
      if (isCodeToken(token, ')', ']', '}'))
      {
        // Code that does not compile can close more brackets than it opens.
        place = outerPlaces.pop() ?? outsidePlace;
      }
      else
      {
        place = findNextPlace({ place: place, tokensBefore: readTokens, token: token });
      }

      if (isCodeToken(token, '(', '[', '{'))
      {
        outerPlaces.push(place);
        place = outsidePlace;
      }

      readTokens.push(token);
    }

    index = token.end;
  }

  return tokens;
};

const blankText = (text: string): string =>
{
  return text.replaceAll(/[^\n]+/gu, ' ');
};

const blankLogicTexts = (text: string): string =>
{
  const parts: string[] = [];

  for (let piece = readLogicPiece(text, 0); piece !== null; piece = readLogicPiece(text, piece.end))
  {
    parts.push(piece.kind === 'comment' || piece.kind === 'literal' ? blankText(piece.text) : piece.text);
  }

  return parts.join('');
};

const blankCodeTexts = (text: string, extension: CodeExtension): string =>
{
  return listCodeTokens(text, extension).map((token) =>
  {
    switch (token.kind)
    {
      case 'comment':
      case 'text':
      case 'lifetime':
        return blankText(token.text);
      case 'logic':
        return `{${blankLogicTexts(token.text.slice(1))}`;
      case 'gap':
      case 'number':
      case 'word':
      case 'sign':
        return token.text;
    }
  }).join('');
};

// The code of a text alone: a blank stands for each comment, each literal of characters, and each lifetime. Every line
// break stays, so a line keeps its number.
export const blankCommentsAndTexts = (text: string, extension: SourceExtension): string =>
{
  switch (extension)
  {
    case '.rt':
    case '.rs':
      return blankCodeTexts(text, extension);
    case '.antt':
      return blankLogicTexts(text);
  }
};

const codeWordPattern = /\p{ID_Continue}+/gu;

const wordPatterns: Record<SourceExtension, RegExp> = {
  '.rt': codeWordPattern,
  '.rs': codeWordPattern,
  '.antt': new RegExp(`[^${LOGIC_WORD_ENDS}]+`, 'gu'),
};

// Each whole word of a code without comments and literals, and of a path each part.
export const listCodeWords = (code: string, extension: SourceExtension): string[] =>
{
  return code.match(wordPatterns[extension]) ?? [];
};
