import { codeClosersByOpener } from '../logic-text.ts';
import { closingBracketsByOpening } from '../rattle-paths.ts';

type OpenList = {
  closingText: string;
  commaCount: number;
  isParameterList: boolean;
};

// A word, or one character of anything else. Two signs mean the same with and without a space between them.
const tokenPattern = /[\p{L}\p{N}_]+|\S/gu;

const closingBrackets = new Set<string>(Object.values(codeClosersByOpener));
// A map, since a word of the signature can be the name of a property every object has.
const closingTexts = new Map(Object.entries(closingBracketsByOpening));

// Takes the innermost list off the open ones and gives it, or null where the bracket closes none.
const closeList = (openLists: OpenList[], bracket: string): OpenList | null =>
{
  // No list of generics ends with another bracket, so a < that stands there compares two numbers.
  while (bracket !== '>' && openLists.at(-1)?.closingText === '>')
  {
    openLists.pop();
  }

  return openLists.at(-1)?.closingText === bracket ? openLists.pop() ?? null : null;
};

// The last comma of a list says nothing, but for that of a tuple of one, which is another type than its part.
const isLastCommaIdle = (list: OpenList): boolean =>
{
  return list.closingText !== ')' || list.isParameterList || list.commaCount > 1;
};

// The text of a signature, or of a type in it, that every layout of it shares.
export const formatSignatureTokens = (signature: string): string =>
{
  const tokens: string[] = [];
  const openLists: OpenList[] = [];
  let isBeforeParameters = false;

  for (const token of signature.match(tokenPattern) ?? [])
  {
    const tokenBefore = tokens.at(-1);
    const isArrowHead = token === '>' && (tokenBefore === '-' || tokenBefore === '=');
    const isClosingBracket = closingBrackets.has(token) || (token === '>' && !isArrowHead);
    const closedList = isClosingBracket ? closeList(openLists, token) : null;
    const closingText = closingTexts.get(token);
    const isOutsideLists = openLists.length === 0;

    if (closedList !== null && tokenBefore === ',' && isLastCommaIdle(closedList))
    {
      tokens.pop();
    }

    if (closingText !== undefined)
    {
      const isParameterList: boolean = isBeforeParameters && isOutsideLists && token === '(';

      openLists.push({ closingText: closingText, commaCount: 0, isParameterList: isParameterList });
      isBeforeParameters &&= !isParameterList;
    }

    if (token === 'fn' && isOutsideLists)
    {
      isBeforeParameters = true;
    }

    const list = openLists.at(-1);

    if (token === ',' && list !== undefined)
    {
      list.commaCount += 1;
    }

    tokens.push(token);
  }

  return tokens.join(' ').replace(/ ,$/u, '');
};
