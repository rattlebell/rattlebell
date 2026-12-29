// The tokens of Rattle code, as deep as a change of a function body needs them: brackets are matched, comments left out,
// and types not told from expressions.

const plainTokenKinds = ['text', 'lifetime', 'number', 'word', 'sign'] as const;

// In characters of the text the tokens were read from, the end excluded.
type TokenRange = {
  start: number;
  end: number;
};

type SourceTokenPlain = TokenRange & {
  // A lifetime is also the label of a loop.
  kind: (typeof plainTokenKinds)[number];
  text: string;
};

// The braces of a clause or of prove!, with the AnTT between them, which nothing looks into.
type SourceTokenLogic = TokenRange & {
  kind: 'logic';
};

const closersByOpener = { '(': ')', '[': ']', '{': '}' } as const;

type GroupOpener = keyof typeof closersByOpener;

export type SourceTokenGroup = TokenRange & {
  kind: 'group';
  opener: GroupOpener;
  items: SourceToken[];
};

export type SourceToken = SourceTokenPlain | SourceTokenLogic | SourceTokenGroup;

const codePattern = new RegExp(
  [
    /(?<gap>\s+|\/\/[^\n]*)/u,
    /(?<text>[bc]?r(?<hashes>#*)".*?"\k<hashes>|[bc]?"(?:\\.|[^"\\])*"|b?'(?:\\(?:x\w{2}|u\{[^}]*\}|.)|[^'\\\n])')/u,
    /(?<lifetime>'[a-z_]\w*)/u,
    // The point of 1..2, of 1.max(2), and of pair.0.first is none of the number before it.
    /(?<number>0[box]\w*|\d[\d_]*(?:\.\d[\d_]*|\.(?![\w.]))?(?:e[+\-]?_*\d[\d_]*)?\w*)/u,
    /(?<word>(?:r#|\$)?[a-z_]\w*)/u,
    /(?<sign><<=|>>=|\.\.\.|\.\.=|::|->|=>|&&|\|\||[=!<>+\-*\/%^&|]=|<<|>>|\.\.|[^\w\s"'])/u,
  ].map((part) => part.source).join('|'),
  'isuy',
);

const logicPattern = new RegExp(
  [
    /(?<comment>\{-)/u,
    /(?<brace>[{}])/u,
    // Two hyphens start a comment only where a word can start, and so does the literal of a byte.
    /(?<=[ \n(){}.;,@"»⦃⦄])--[^\n]*/u,
    /(?<=[ \n(){};,@"»⦃⦄])b'(?:[^'\\\n]|\\[\\"'nrt0])'(?=[ \n(){}.;,@"«»⦃⦄])/u,
    // A text and a marked name end with their line at the latest.
    /"(?:\\[^\n]|[^"\\\n])*"?/u,
    /«[^»\n]*»?/u,
    /[^{}"«b\-]+/u,
    /./u,
  ].map((part) => part.source).join('|'),
  'suy',
);

const matchAt = (pattern: RegExp, text: string, index: number): RegExpExecArray | null =>
{
  pattern.lastIndex = index;

  return pattern.exec(text);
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

// By the rules of AnTT for comments and texts, whose braces close nothing.
const findLogicEnd = (text: string, start: number): number | null =>
{
  let depth = 1;
  let index = start + 1;

  while (depth > 0)
  {
    const match = matchAt(logicPattern, text, index);

    if (match === null)
    {
      return null;
    }

    const end = match.groups?.['comment'] === undefined
      ? index + match[0].length
      : findCommentEnd(text, index);

    if (end === null)
    {
      return null;
    }

    if (match.groups?.['brace'] !== undefined)
    {
      depth += match[0] === '{' ? 1 : -1;
    }

    index = end;
  }

  return index;
};

export const isPlainToken = (token: SourceToken | undefined, ...texts: string[]): token is SourceTokenPlain =>
{
  return token !== undefined && token.kind !== 'group' && token.kind !== 'logic' && texts.includes(token.text);
};

export const isBraceGroup = (token: SourceToken | undefined): token is SourceTokenGroup =>
{
  return token?.kind === 'group' && token.opener === '{';
};

const wordsBeforeOperand = /^(?:as|break|const|dyn|else|for|if|in|let|loop|match|move|mut|ref|return|unsafe|while)$/u;

// Whether a value can end with the token, so that a sign behind it takes two operands.
export const endsOperand = (token: SourceToken | undefined): boolean =>
{
  return token?.kind === 'word'
    ? !wordsBeforeOperand.test(token.text)
    : token?.kind === 'group' || token?.kind === 'number' || token?.kind === 'text' || isPlainToken(token, '?');
};

const reservedClauseWords = ['requires', 'ensures', 'ghost'];

// Ordinary names but where a clause can follow: behind the result type of a function, the parameters of a closure, or
// another clause.
const freeClauseWords = ['always', 'canceled', 'panics_only_if', 'spec', 'total_if'];

// Such as `ensures io`, `requires*`, or `ghost limit:`.
const CLAUSE_START_MAX_LENGTH = 4;

const canClauseFollow = (token: SourceToken | undefined): boolean =>
{
  return endsOperand(token) || token?.kind === 'logic' || isPlainToken(token, '>', '>>', '|', '||', '!');
};

// Whether a brace behind the tokens opens logic.
const opensLogic = (tokens: SourceToken[]): boolean =>
{
  if (isPlainToken(tokens.at(-1), '!') && isPlainToken(tokens.at(-2), 'prove'))
  {
    return true;
  }

  const lastTokens = tokens.slice(-CLAUSE_START_MAX_LENGTH);
  const wordIndex = lastTokens.findLastIndex((token) =>
  {
    return isPlainToken(token, ...reservedClauseWords, ...freeClauseWords);
  });
  const isClauseStart = wordIndex !== -1 && lastTokens.slice(wordIndex + 1).every((token) =>
  {
    return token.kind === 'word' || isPlainToken(token, '*', ':', '=');
  });

  return isClauseStart && (
    isPlainToken(lastTokens[wordIndex], ...reservedClauseWords)
    || canClauseFollow(tokens[tokens.length - lastTokens.length + wordIndex - 1])
  );
};

const closers: string[] = Object.values(closersByOpener);

const isGroupOpener = (text: string): text is GroupOpener =>
{
  return Object.hasOwn(closersByOpener, text);
};

// null for a text that is no code, such as one with an open bracket.
const readSourceTokens = (text: string): SourceToken[] | null =>
{
  // Each with the tokens that stand before it in the group around it.
  const openGroups: { opener: GroupOpener; start: number; before: SourceToken[]; }[] = [];
  let tokens: SourceToken[] = [];
  let index = 0;

  while (index < text.length)
  {
    if (text.startsWith('/*', index))
    {
      const commentEnd = findCommentEnd(text, index);

      if (commentEnd === null)
      {
        return null;
      }

      index = commentEnd;
      continue;
    }

    const match = matchAt(codePattern, text, index);

    if (match === null)
    {
      return null;
    }

    const start = index;
    const word = match[0];
    const kind = plainTokenKinds.find((plainKind) => match.groups?.[plainKind] !== undefined);

    index += word.length;

    if (kind === undefined)
    {
      continue;
    }

    if (word === '{' && opensLogic(tokens))
    {
      const logicEnd = findLogicEnd(text, start);

      if (logicEnd === null)
      {
        return null;
      }

      tokens.push({ kind: 'logic', start: start, end: logicEnd });
      index = logicEnd;
    }
    else if (isGroupOpener(word))
    {
      openGroups.push({ opener: word, start: start, before: tokens });
      tokens = [];
    }
    else if (closers.includes(word))
    {
      const openGroup = openGroups.pop();

      if (openGroup === undefined || closersByOpener[openGroup.opener] !== word)
      {
        return null;
      }

      openGroup.before.push({
        kind: 'group',
        opener: openGroup.opener,
        items: tokens,
        start: openGroup.start,
        end: index,
      });
      tokens = openGroup.before;
    }
    else
    {
      tokens.push({ kind: kind, text: word, start: start, end: index });
    }
  }

  return openGroups.length === 0 ? tokens : null;
};

// The braces of a function with what they hold; null for a text that is anything else.
export const readBodyTokens = (text: string): SourceTokenGroup | null =>
{
  const [body, ...others] = readSourceTokens(text) ?? [];

  return isBraceGroup(body) && others.length === 0 ? body : null;
};
