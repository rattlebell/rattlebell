import type { SourceLanguage } from '@rattlebell/contract/source-language';

// The lexical rules of Rattle and of AnTT: what of a text is code, and what a comment or a literal. Every text is read
// to its end, also one that is no code, since who asks has to answer for a source that does not compile.

const codeTokenKinds = ['gap', 'comment', 'text', 'lifetime', 'number', 'word', 'sign'] as const;

export type CodeToken = {
  // A text is a string or a character, and a lifetime also the label of a loop. Logic is the braces of a clause or of
  // prove!, with the AnTT between them.
  kind: (typeof codeTokenKinds)[number] | 'logic';
  text: string;
  // In characters of the text the token was read from, the end excluded.
  start: number;
  end: number;
  // False for one whose end is missing, which reaches to the end of the text, and for a single quote that starts nothing.
  isClosed: boolean;
};

const codePattern = new RegExp(
  [
    /(?<gap>\s+)/u,
    /(?<comment>(?<openComment>\/\*)|\/\/[^\n]*)/u,
    /(?<text>(?<openRawText>[bc]?r(?<hashes>#*)")|(?<openText>[bc]?")|b?'(?:\\(?:x\w{2}|u\{[^}'\n]*\}|.)|[^'\\\n])')/u,
    /(?<lifetime>'[a-z_]\w*)/u,
    // The point of 1..2, of 1.max(2), and of pair.0.first is none of the number before it.
    /(?<number>0[box]\w*|\d[\d_]*(?:\.\d[\d_]*|\.(?![\w.]))?(?:e[+\-]?_*\d[\d_]*)?\w*)/u,
    /(?<word>(?:r#|\$)?[a-z_]\w*)/u,
    /(?<sign><<=|>>=|\.\.\.|\.\.=|::|->|=>|&&|\|\||[=!<>+\-*\/%^&|]=|<<|>>|\.\.|[^\w\s"])/u,
  ].map((part) => part.source).join('|'),
  'isuy',
);

// Two hyphens start a comment only where a word can start, and so does the literal of a byte.
const logicPattern = new RegExp(
  [
    /(?<comment>(?<openComment>\{-)|(?<=^|[\s(){}.;,@"»⦃⦄])--[^\n]*)/u,
    /(?<brace>[{}])/u,
    /(?<text>(?<openText>")|(?<=^|[\s(){};,@"»⦃⦄])b'(?:[^'\\\n]|\\[\\"'nrt0])'(?=[\s(){}.;,@"«»⦃⦄]))/u,
    /(?<word>«[^»\n]*»?|[^{}"«b\-]+|.)/u,
  ].map((part) => part.source).join('|'),
  'suy',
);

// The text matches at every index, since each pattern takes any character in one of its parts.
const matchAt = (pattern: RegExp, text: string, index: number): RegExpExecArray =>
{
  pattern.lastIndex = index;

  const match = pattern.exec(text);

  if (match === null)
  {
    throw new Error(`No token starts at the character ${index} of a source.`);
  }

  return match;
};

// Block comments of both languages nest, and each of their marks is two characters long. null for one that never ends.
const findCommentEnd = (text: string, start: number): number | null =>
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
const findTextMark = (text: string, start: number, marks: string[]): number | null =>
{
  const mark = text.slice(start).matchAll(/\\.|["\n]/gu).find((match) => marks.includes(match[0]));

  return mark === undefined ? null : start + mark.index;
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

const logicTokenKinds = ['comment', 'text', 'brace', 'word'] as const;

type LogicToken = {
  // A word is any run of the others.
  kind: (typeof logicTokenKinds)[number];
  text: string;
  end: number;
};

// A text of AnTT ends with its line at the latest.
const findLogicTextEnd = (text: string, start: number): number =>
{
  const markIndex = findTextMark(text, start, ['"', '\n']) ?? text.length;

  return text[markIndex] === '"' ? markIndex + 1 : markIndex;
};

const findLogicTokenEnd = (text: string, match: RegExpExecArray): number =>
{
  const end = match.index + match[0].length;

  if (match.groups?.['openComment'] !== undefined)
  {
    return findCommentEnd(text, match.index) ?? text.length;
  }

  return match.groups?.['openText'] === undefined ? end : findLogicTextEnd(text, end);
};

const readLogicToken = (text: string, start: number): LogicToken =>
{
  const match = matchAt(logicPattern, text, start);
  const kind = logicTokenKinds.find((name) => match.groups?.[name] !== undefined) ?? 'word';
  const end = findLogicTokenEnd(text, match);

  return { kind: kind, text: text.slice(start, end), end: end };
};

// By the rules of AnTT for comments and texts, whose braces close nothing. The start is the opening brace.
const findLogicEnd = (text: string, start: number): number | null =>
{
  let depth = 1;
  let index = start + 1;

  while (index < text.length)
  {
    const token = readLogicToken(text, index);

    index = token.end;

    if (token.kind === 'brace')
    {
      depth += token.text === '{' ? 1 : -1;
    }

    if (depth === 0)
    {
      return index;
    }
  }

  return null;
};

export const isCodeToken = (token: CodeToken | undefined, ...texts: string[]): boolean =>
{
  return token !== undefined && token.kind !== 'logic' && texts.includes(token.text);
};

const wordsBeforeOperand = /^(?:as|break|const|dyn|else|for|if|in|let|loop|match|move|mut|ref|return|unsafe|while)$/u;

// Whether a value can end with the token, so that a sign behind it takes two operands.
export const isOperandEnd = (token: CodeToken | undefined): boolean =>
{
  return token?.kind === 'word'
    ? !wordsBeforeOperand.test(token.text)
    : token?.kind === 'number' || token?.kind === 'text' || isCodeToken(token, ')', ']', '}', '?');
};

const reservedClauseWords = ['requires', 'ensures', 'ghost'];

// Ordinary names but where a clause can follow: behind the result type of a function, the parameters of a closure, or
// another clause. In a head, as in `if !canceled {`, each is an ordinary name.
const freeClauseWords = ['always', 'canceled', 'panics_only_if', 'spec', 'total_if'];

// Such as `ensures io`, `requires*`, or `ghost limit:`.
const CLAUSE_START_MAX_LENGTH = 4;

const canClauseFollow = (token: CodeToken | undefined): boolean =>
{
  return isOperandEnd(token) || token?.kind === 'logic' || isCodeToken(token, '>', '>>', '|', '||', '!');
};

// Of an if, a for, a match, and a while. The one of a for is its in, since a for also starts a bound such as for<'a>.
const headWords = ['if', 'in', 'match', 'while'];

// Keeps for the text, and for each bracket open in it, whether its last token stands in a head, whose brace opens a
// block. A bracket within a head starts anew, so a closure in the parentheses of a call can have a clause.
const updateOpenHeads = (openHeads: boolean[], token: CodeToken): void =>
{
  if (isCodeToken(token, '(', '[', '{'))
  {
    openHeads.push(false);

    return;
  }

  // Code that does not compile can close more brackets than it opens.
  if (isCodeToken(token, ')', ']', '}') && openHeads.length > 1)
  {
    openHeads.pop();
  }

  if (isCodeToken(token, ...headWords))
  {
    openHeads[openHeads.length - 1] = true;
  }
  else if (isCodeToken(token, ';', '}', '=>'))
  {
    openHeads[openHeads.length - 1] = false;
  }
};

// Whether a brace behind the tokens, which hold no gap and no comment, opens logic.
const opensLogic = (tokens: CodeToken[], isInHead: boolean): boolean =>
{
  const [beforeLast, last] = [tokens.at(-2), tokens.at(-1)];
  const isProof = isCodeToken(beforeLast, 'prove') && isCodeToken(last, '!');
  // The second braces of `ghost limit: { … } = { … }`.
  const isValueOfLogic = beforeLast?.kind === 'logic' && isCodeToken(last, '=');

  if (isProof || isValueOfLogic)
  {
    return true;
  }

  const lastTokens = tokens.slice(-CLAUSE_START_MAX_LENGTH);
  const wordIndex = lastTokens.findLastIndex((token) =>
  {
    return isCodeToken(token, ...reservedClauseWords, ...freeClauseWords);
  });
  const isClauseStart = wordIndex !== -1 && lastTokens.slice(wordIndex + 1).every((token) =>
  {
    return token.kind === 'word' || isCodeToken(token, '*', ':', '=');
  });

  return isClauseStart && (
    isCodeToken(lastTokens[wordIndex], ...reservedClauseWords)
    || (!isInHead && canClauseFollow(tokens[tokens.length - lastTokens.length + wordIndex - 1]))
  );
};

// null for a token whose end is missing.
const findCodeTokenEnd = (params: {
  text: string;
  match: RegExpExecArray;
  isLogic: boolean;
}): number | null =>
{
  const start = params.match.index;
  const end = start + params.match[0].length;
  const groups = params.match.groups ?? {};

  if (params.isLogic)
  {
    return findLogicEnd(params.text, start);
  }

  if (groups['openComment'] !== undefined)
  {
    return findCommentEnd(params.text, start);
  }

  if (groups['openRawText'] !== undefined)
  {
    return findRawTextEnd(params.text, end, groups['hashes'] ?? '');
  }

  return groups['openText'] === undefined ? end : findTextEnd(params.text, end);
};

// The tokens of a text of Rattle, each behind the one before it with nothing between them. No bracket is matched, and
// types are not told from expressions.
export const listCodeTokens = (text: string): CodeToken[] =>
{
  const tokens: CodeToken[] = [];
  // Without the gaps and the comments, which say nothing about the braces behind them.
  const readTokens: CodeToken[] = [];
  // Kept along the way, since a walk back from each brace takes the square of the time for a long run of clauses.
  const openHeads = [false];
  let index = 0;

  while (index < text.length)
  {
    const match = matchAt(codePattern, text, index);
    const kind = codeTokenKinds.find((name) => match.groups?.[name] !== undefined) ?? 'sign';
    const isLogic = match[0] === '{' && opensLogic(readTokens, openHeads.at(-1) === true);
    const end = findCodeTokenEnd({ text: text, match: match, isLogic: isLogic });
    const token: CodeToken = {
      kind: isLogic ? 'logic' : kind,
      text: text.slice(index, end ?? text.length),
      start: index,
      end: end ?? text.length,
      isClosed: end !== null && match[0] !== "'",
    };

    tokens.push(token);

    if (kind !== 'gap' && kind !== 'comment')
    {
      readTokens.push(token);
      updateOpenHeads(openHeads, token);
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
  let index = 0;

  while (index < text.length)
  {
    const token = readLogicToken(text, index);

    parts.push(token.kind === 'comment' || token.kind === 'text' ? blankText(token.text) : token.text);
    index = token.end;
  }

  return parts.join('');
};

const blankCodeTexts = (text: string): string =>
{
  return listCodeTokens(text).map((token) =>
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
export const blankCommentsAndTexts = (text: string, language: SourceLanguage): string =>
{
  switch (language)
  {
    case 'rattle':
      return blankCodeTexts(text);
    case 'antt':
      return blankLogicTexts(text);
  }
};
