import type { GenericPositions } from './generic-names.ts';

import { logicClosersByOpener, readLogicPiece } from '../logic-text.ts';
import { toPositionalWord } from './generic-names.ts';

// The parts of a clause that each hold on their own, so that another order, another split into clauses, or another
// layout is no change: `P → (A × B)` says `P → A` and `P → B`. It compares texts and knows no meaning of one.

export type Conjunct = {
  // Each once and sorted, with one space between two tokens and each parameter by its position, as in the conclusion.
  premises: string[];
  conclusion: string;
  // As the source writes it.
  text: string;
};

type Token = {
  text: string;
  comparedText: string;
  startIndex: number;
  endIndex: number;
};

type TokenList = {
  tokens: Token[];
  // Whether each literal and each comment ends.
  isClosed: boolean;
};

type ClauseTokens = {
  text: string;
  tokens: Token[];
  // The index of the closing bracket by that of the opening one.
  bracketPairs: Map<number, number>;
};

// Of tokens, from the first one to before the end.
type TokenRange = {
  startIndex: number;
  endIndex: number;
};

type Premise = {
  tokenText: string;
  sourceText: string;
};

type PendingPart = {
  range: TokenRange;
  premises: Premise[];
};

// A package writes a clause of any length and depth, and each part repeats its premises, so a clause past a limit does
// not split. The ratio counts lengths of the clause itself, so many long clauses stay bounded together.
const PART_MAX_COUNT = 300;
const REPEATED_TEXT_MAX_RATIO = 4;
// In characters, whatever the ratio says: an ordinary clause repeats its premises often and stays short all the same.
const REPEATED_TEXT_ALWAYS_ALLOWED_LENGTH = 2000;

const closingBrackets = new Map<string, string>(Object.entries(logicClosersByOpener));
const closingBracketCharacters = new Set<string>(closingBrackets.values());

const implications = new Set(['→']);
const conjunctions = new Set(['×']);
// Each binds weaker than a conjunction, so what stands around it is one part. The library of a release has no ∨ and no
// ∧: a package that declares one gives it a strength that no clause shows.
const looserOperators = new Set(['⊎', '∨₁', '↔', '≃', '↪', 'if', '∨', '∧']);
// Each takes all that follows it, also as the last argument of a call.
const tailWords = new Set(['λ', 'let', 'unfold', 'do']);

// A bracket, a literal, or a whole word. A name can hold an arrow or a cross, so either parts a clause only where it
// stands alone. A comment is none; one that nothing ends stands for itself, so that no change in it is lost.
const listTokens = (text: string, positions: GenericPositions): TokenList =>
{
  const tokens: Token[] = [];
  let isClosed = true;

  for (let piece = readLogicPiece(text, 0); piece !== null; piece = readLogicPiece(text, piece.end))
  {
    if (piece.kind === 'plain')
    {
      for (const word of piece.text.matchAll(/\S+/gu))
      {
        const startIndex = piece.start + word.index;

        tokens.push({
          text: word[0],
          comparedText: toPositionalWord(word[0], positions),
          startIndex: startIndex,
          endIndex: startIndex + word[0].length,
        });
      }

      continue;
    }

    const isOpen = piece.kind !== 'bracket' && !piece.isClosed;

    isClosed &&= !isOpen;

    if (piece.kind !== 'comment' || isOpen)
    {
      tokens.push({ text: piece.text, comparedText: piece.text, startIndex: piece.start, endIndex: piece.end });
    }
  }

  return { tokens: tokens, isClosed: isClosed };
};

// null where a bracket has no other.
const pairBrackets = (tokens: Token[]): Map<number, number> | null =>
{
  const pairs = new Map<number, number>();
  const openIndexes: number[] = [];

  for (const [i, token] of tokens.entries())
  {
    if (closingBrackets.has(token.text))
    {
      openIndexes.push(i);
    }

    if (closingBracketCharacters.has(token.text))
    {
      const openIndex = openIndexes.pop() ?? -1;

      if (closingBrackets.get(tokens[openIndex]?.text ?? '') !== token.text)
      {
        return null;
      }

      pairs.set(openIndex, i);
    }
  }

  return openIndexes.length === 0 ? pairs : null;
};

const formatTokens = (tokens: Token[]): string => tokens.map((token) => token.comparedText).join(' ');

const removeParentheses = (clause: ClauseTokens, range: TokenRange): TokenRange =>
{
  let { startIndex, endIndex } = range;

  while (clause.tokens[startIndex]?.text === '(' && clause.bracketPairs.get(startIndex) === endIndex - 1)
  {
    startIndex += 1;
    endIndex -= 1;
  }

  return { startIndex: startIndex, endIndex: endIndex };
};

// At each separator that stands in no bracket and behind no word that takes all that follows it.
const splitRange = (clause: ClauseTokens, range: TokenRange, separators: Set<string>): TokenRange[] =>
{
  const parts: TokenRange[] = [];
  let partStartIndex = range.startIndex;
  let i = range.startIndex;

  while (i < range.endIndex && !tailWords.has(clause.tokens[i]?.text ?? ''))
  {
    if (separators.has(clause.tokens[i]?.text ?? ''))
    {
      parts.push({ startIndex: partStartIndex, endIndex: i });
      partStartIndex = i + 1;
    }

    i = (clause.bracketPairs.get(i) ?? i) + 1;
  }

  return [...parts, { startIndex: partStartIndex, endIndex: range.endIndex }];
};

const formatSource = (clause: ClauseTokens, range: TokenRange): string =>
{
  return clause.text.slice(clause.tokens[range.startIndex]?.startIndex, clause.tokens[range.endIndex - 1]?.endIndex);
};

const toPremise = (clause: ClauseTokens, range: TokenRange): Premise =>
{
  const { startIndex, endIndex } = removeParentheses(clause, range);

  return {
    tokenText: formatTokens(clause.tokens.slice(startIndex, endIndex)),
    sourceText: formatSource(clause, range),
  };
};

// (x : A), whose name all that follows it can use.
const isNamedPart = (clause: ClauseTokens, range: TokenRange): boolean =>
{
  const content = removeParentheses(clause, range);

  return content.startIndex > range.startIndex && splitRange(clause, content, new Set([':'])).length > 1;
};

const splitConjunction = (clause: ClauseTokens, range: TokenRange): TokenRange[] =>
{
  const parts = splitRange(clause, range, conjunctions);
  const namedIndex = parts.findIndex((part) => isNamedPart(clause, part));
  const namedPart = parts[namedIndex];

  return namedPart === undefined
    ? parts
    : [...parts.slice(0, namedIndex), { startIndex: namedPart.startIndex, endIndex: range.endIndex }];
};

// The parts one step further down, or null for a part that holds none.
const splitPart = (clause: ClauseTokens, part: PendingPart): PendingPart[] | null =>
{
  const range = removeParentheses(clause, part.range);
  const steps = splitRange(clause, range, implications);
  const conclusion = steps.pop();

  if (conclusion !== undefined && steps.length > 0)
  {
    return [{ range: conclusion, premises: [...part.premises, ...steps.map((step) => toPremise(clause, step))] }];
  }

  const isOnePart = splitRange(clause, range, looserOperators).length > 1;
  const parts = isOnePart ? [] : splitConjunction(clause, range);

  return parts.length > 1 ? parts.map((entry) => ({ range: entry, premises: part.premises })) : null;
};

const toConjunct = (clause: ClauseTokens, part: PendingPart): Conjunct =>
{
  const { startIndex, endIndex } = removeParentheses(clause, part.range);

  return {
    premises: [...new Set(part.premises.map((premise) => premise.tokenText))].toSorted(),
    conclusion: formatTokens(clause.tokens.slice(startIndex, endIndex)),
    text: [...part.premises.map((premise) => premise.sourceText), formatSource(clause, part.range)].join(' → '),
  };
};

export const toWholeConjunct = (text: string, positions: GenericPositions): Conjunct =>
{
  return { premises: [], conclusion: formatTokens(listTokens(text, positions).tokens), text: text };
};

// null for a clause past a limit, or whose brackets do not pair, or with a literal or a comment that nothing ends.
export const parseConjuncts = (text: string, positions: GenericPositions): Conjunct[] | null =>
{
  const { tokens, isClosed } = listTokens(text, positions);
  const bracketPairs = pairBrackets(tokens);

  if (bracketPairs === null || !isClosed)
  {
    return null;
  }

  const textMaxLength = Math.max(text.length * REPEATED_TEXT_MAX_RATIO, REPEATED_TEXT_ALWAYS_ALLOWED_LENGTH);
  const clause = { text: text, tokens: tokens, bracketPairs: bracketPairs };
  const conjuncts: Conjunct[] = [];
  // The next one last.
  const pendingParts: PendingPart[] = [{ range: { startIndex: 0, endIndex: tokens.length }, premises: [] }];
  let partCount = 0;
  let textLength = 0;

  for (let part = pendingParts.pop(); part !== undefined; part = pendingParts.pop())
  {
    const parts = splitPart(clause, part) ?? [];

    partCount += 1;

    // Before the parts are pushed, since a call takes only so many arguments.
    if (partCount + pendingParts.length + parts.length > PART_MAX_COUNT)
    {
      return null;
    }

    if (parts.length === 0)
    {
      const conjunct = toConjunct(clause, part);

      conjuncts.push(conjunct);
      textLength += conjunct.text.length;
    }

    pendingParts.push(...parts.toReversed());

    if (textLength > textMaxLength)
    {
      return null;
    }
  }

  return conjuncts;
};

// What two texts share that claim the same, whatever their layout, order, and grouping.
export const buildClaimsKey = (text: string, positions: GenericPositions): string =>
{
  const conjuncts = parseConjuncts(text, positions) ?? [toWholeConjunct(text, positions)];
  const keys = conjuncts.map((conjunct) => JSON.stringify([conjunct.premises, conjunct.conclusion]));

  return JSON.stringify([...new Set(keys)].toSorted());
};
