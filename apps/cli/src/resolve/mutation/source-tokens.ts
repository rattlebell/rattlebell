import type { CodeToken } from '@rattlebell/proof-system/source-text';

import { codeClosersByOpener } from '@rattlebell/proof-system/logic-text';
import { isCodeToken, isOperandEnd, listCodeTokens } from '@rattlebell/proof-system/source-text';

// The tokens of Rattle code, as deep as a change of a function body needs them: brackets are matched, comments left out,
// and types not told from expressions.

type GroupOpener = keyof typeof codeClosersByOpener;

export type SourceTokenGroup = Pick<CodeToken, 'start' | 'end'> & {
  kind: 'group';
  opener: GroupOpener;
  items: SourceToken[];
};

export type SourceToken = CodeToken | SourceTokenGroup;

export const isPlainToken = (token: SourceToken | undefined, ...texts: string[]): token is CodeToken =>
{
  return token?.kind !== 'group' && isCodeToken(token, ...texts);
};

export const isBraceGroup = (token: SourceToken | undefined): token is SourceTokenGroup =>
{
  return token?.kind === 'group' && token.opener === '{';
};

// Whether a value can end with the token, so that a sign behind it takes two operands.
export const endsOperand = (token: SourceToken | undefined): boolean =>
{
  return token?.kind === 'group' || isOperandEnd(token);
};

const closers: string[] = Object.values(codeClosersByOpener);

const isGroupOpener = (text: string): text is GroupOpener =>
{
  return Object.hasOwn(codeClosersByOpener, text);
};

// null for a text that is no code, such as one with an open bracket.
const readSourceTokens = (text: string): SourceToken[] | null =>
{
  // Each with the tokens that stand before it in the group around it.
  const openGroups: { opener: GroupOpener; start: number; before: SourceToken[]; }[] = [];
  let tokens: SourceToken[] = [];

  // A change is judged by a contract, and only a .rt file can hold one.
  for (const token of listCodeTokens(text, '.rt'))
  {
    if (!token.isClosed)
    {
      return null;
    }

    if (token.kind === 'gap' || token.kind === 'comment')
    {
      continue;
    }

    if (isGroupOpener(token.text))
    {
      openGroups.push({ opener: token.text, start: token.start, before: tokens });
      tokens = [];
    }
    else if (closers.includes(token.text))
    {
      const openGroup = openGroups.pop();

      if (openGroup === undefined || codeClosersByOpener[openGroup.opener] !== token.text)
      {
        return null;
      }

      openGroup.before.push({
        kind: 'group',
        opener: openGroup.opener,
        items: tokens,
        start: openGroup.start,
        end: token.end,
      });
      tokens = openGroup.before;
    }
    else
    {
      tokens.push(token);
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
