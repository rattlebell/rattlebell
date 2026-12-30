import { logicClosersByOpener, readLogicPiece } from '@rattlebell/proof-system/logic-text';

import type { GenericPositions } from './generic-names.ts';

import { listWordNames, toPositionalWord } from './generic-names.ts';

// The parts of a clause that each hold on their own, so that another order, another split into clauses, or another
// layout is no change: `P → (A × B)` says `P → A` and `P → B`. It compares texts and knows no meaning of one.

export type Conjunct = {
  // What two parts share that claim the same.
  key: string;
  // Each once and sorted, with one space between two tokens and each parameter by its position, as in the conclusion.
  premises: string[];
  // Those of the premises that bind a name, such as (n : ℕ), which the conclusion or another premise uses. The part
  // claims itself for every value of the name, so it says neither more nor less than one without such a premise.
  usedBinders: string[];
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
  // Whether each literal, each marked name, and each comment ends.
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
  boundNames: string[];
  // Every name it holds, those it binds included.
  names: Set<string>;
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
// Takes all that follows it too, but where a part starts with it, the names behind it are a premise.
const QUANTIFIER = '∀';
// Stands in the place of a name that nothing can use.
const UNNAMED = '_';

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

const formatTokens = (tokens: Token[]): string =>
{
  return tokens.map((token) => token.comparedText).join(' ');
};

const listTokenNames = (tokens: Token[]): Set<string> =>
{
  return new Set(tokens.flatMap((token) => listWordNames(token.text)));
};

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

  while (i < range.endIndex)
  {
    const text = clause.tokens[i]?.text ?? '';

    if (tailWords.has(text) || (text === QUANTIFIER && i > range.startIndex))
    {
      break;
    }

    if (separators.has(text))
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

// The names that all behind the part can use: of (m n : A), of several such brackets in a row, or of all behind ∀, which
// need no type. Empty for a part that is anything else.
const listBoundNames = (clause: ClauseTokens, range: TokenRange): string[] =>
{
  const isQuantified = clause.tokens[range.startIndex]?.text === QUANTIFIER;
  const names: string[] = [];
  let i = isQuantified ? range.startIndex + 1 : range.startIndex;

  while (i < range.endIndex)
  {
    const closingIndex = clause.bracketPairs.get(i);
    const content = closingIndex === undefined
      ? { startIndex: i, endIndex: i + 1 }
      : removeParentheses(clause, { startIndex: i + 1, endIndex: closingIndex });
    const [named = content, ...types] = splitRange(clause, content, new Set([':']));

    if (!isQuantified && types.length === 0)
    {
      return [];
    }

    for (const token of clause.tokens.slice(named.startIndex, named.endIndex))
    {
      names.push(token.text);
    }

    i = (closingIndex ?? i) + 1;
  }

  return names;
};

const toPremise = (clause: ClauseTokens, range: TokenRange): Premise =>
{
  const { startIndex, endIndex } = removeParentheses(clause, range);
  const tokens = clause.tokens.slice(startIndex, endIndex);

  return {
    tokenText: formatTokens(tokens),
    sourceText: formatSource(clause, range),
    boundNames: listBoundNames(clause, range).filter((name) => name !== UNNAMED),
    names: listTokenNames(tokens),
  };
};

const splitConjunction = (clause: ClauseTokens, range: TokenRange): TokenRange[] =>
{
  const parts = splitRange(clause, range, conjunctions);
  const namedIndex = parts.findIndex((part) => listBoundNames(clause, part).length > 0);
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

const buildConjunct = (fields: Omit<Conjunct, 'key'>): Conjunct =>
{
  return { ...fields, key: JSON.stringify([fields.premises, fields.conclusion]) };
};

const listUsedBinders = (premises: Premise[], conclusionNames: Set<string>): string[] =>
{
  const premiseCounts = new Map<string, number>();

  for (const name of premises.flatMap((premise) => [...premise.names]))
  {
    premiseCounts.set(name, (premiseCounts.get(name) ?? 0) + 1);
  }

  return premises.filter((premise) =>
  {
    return premise.boundNames.some((name) => conclusionNames.has(name) || (premiseCounts.get(name) ?? 0) > 1);
  }).map((premise) => premise.tokenText);
};

const toConjunct = (clause: ClauseTokens, part: PendingPart): Conjunct =>
{
  const { startIndex, endIndex } = removeParentheses(clause, part.range);
  const tokens = clause.tokens.slice(startIndex, endIndex);

  return buildConjunct({
    premises: [...new Set(part.premises.map((premise) => premise.tokenText))].toSorted(),
    usedBinders: listUsedBinders(part.premises, listTokenNames(tokens)),
    conclusion: formatTokens(tokens),
    text: [...part.premises.map((premise) => premise.sourceText), formatSource(clause, part.range)].join(' → '),
  });
};

export const toWholeConjunct = (text: string, positions: GenericPositions): Conjunct =>
{
  return buildConjunct({
    premises: [],
    usedBinders: [],
    conclusion: formatTokens(listTokens(text, positions).tokens),
    text: text,
  });
};

// null for a clause past a limit, or whose brackets do not pair, or with a literal or a comment that nothing ends.
const splitClause = (text: string, positions: GenericPositions): Conjunct[] | null =>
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

type ParsedClause = {
  // The whole clause alone where it does not split.
  conjuncts: Conjunct[];
  // Whether the clause was read in parts, also where it holds a single one.
  hasSplit: boolean;
};

export const parseConjuncts = (text: string, positions: GenericPositions): ParsedClause =>
{
  const conjuncts = splitClause(text, positions);

  return { conjuncts: conjuncts ?? [toWholeConjunct(text, positions)], hasSplit: conjuncts !== null };
};

// What two texts share that claim the same, whatever their layout, order, and grouping.
export const buildClaimsKey = (text: string, positions: GenericPositions): string =>
{
  const keys = parseConjuncts(text, positions).conjuncts.map((conjunct) => conjunct.key);

  return JSON.stringify([...new Set(keys)].toSorted());
};
