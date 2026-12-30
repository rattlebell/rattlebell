import type { MutationKind } from '@rattlebell/contract/mutate-command';
import type { SourceToken } from './source-tokens.ts';

import { endsOperand, isBraceGroup, isPlainToken, readBodyTokens } from './source-tokens.ts';

type MutationPlace = {
  // body is the whole of it, condition that of an if, a while, or a guard, and sign one between two operands.
  kind: 'body' | 'statement' | 'condition' | 'sign' | 'number';
  items: [SourceToken, ...SourceToken[]];
};

type MutationOperator = {
  kind: MutationKind;
  placeKind: MutationPlace['kind'];
  // What can stand in the place instead; empty where the operator changes nothing there.
  listReplacements: (params: { items: SourceToken[]; text: string; resultType: string; }) => string[];
};

const otherComparisons: Record<string, string> = { '<': '<=', '<=': '<', '>': '>=', '>=': '>', '==': '!=', '!=': '==' };

const arithmeticSigns = Object.entries(
  { '+': '-', '-': '+', '*': '/', '/': '*', '%': '/', '<<': '>>', '>>': '<<', '&': '|', '|': '&', '^': '|' },
);

const otherArithmetic: Record<string, string> = Object.fromEntries(
  // Each with its assignment.
  arithmeticSigns.flatMap(([sign, other]) => [[sign, other], [`${sign}=`, `${other}=`]]),
);

const listOtherSign = (otherSigns: Record<string, string>, sign: string): string[] =>
{
  const other = otherSigns[sign];

  return other === undefined ? [] : [other];
};

const integerPattern = /^(?<prefix>0[xob])?(?<digits>[\da-f_]+?)(?<suffix>[iu](?:8|16|32|64|128|size))?$/iu;

const digitBases: Record<string, number> = { '0x': 16, '0o': 8, '0b': 2 };

// None for a number of another kind, such as 1.5 or 1e3.
const listNextInteger = (number: string): string[] =>
{
  const { prefix = '', digits = '', suffix = '' } = integerPattern.exec(number)?.groups ?? {};
  const plainDigits = digits.replaceAll('_', '');

  if (plainDigits === '' || (prefix === '' && /\D/u.test(plainDigits)))
  {
    return [];
  }

  const nextDigits = (BigInt(`${prefix}${plainDigits}`) + 1n)
    .toString(digitBases[prefix] ?? 10)
    .padStart(plainDigits.length, '0');

  return [`${prefix}${/[A-F]/u.test(plainDigits) ? nextDigits.toUpperCase() : nextDigits}${suffix}`];
};

const resultValues: { type: RegExp; values: string[]; }[] = [
  { type: /^[iu](?:8|16|32|64|128|size)$/u, values: ['0', '1'] },
  { type: /^bool$/u, values: ['false', 'true'] },
  { type: /^\(\)$/u, values: [''] },
  { type: /^core::option::Option</u, values: ['None'] },
  { type: /^core::result::Result<\(\), /u, values: ['Ok(())'] },
  { type: /^&str$/u, values: ['""'] },
  { type: /^(?:std|alloc)::string::String$/u, values: ['String::new()'] },
  { type: /^(?:std|alloc)::vec::Vec</u, values: ['Vec::new()'] },
];

const listOtherBodies = (body: string, resultType: string): string[] =>
{
  const values = resultValues.find((entry) => entry.type.test(resultType))?.values ?? [];

  return values
    .filter((value) => value !== body.slice(1, -1).trim())
    .map((value) => value === '' ? '{}' : `{ ${value} }`);
};

const isBinarySign = (items: SourceToken[], index: number): boolean =>
{
  const [previous, token, next] = [items[index - 1], items[index], items[index + 1]];

  if (token?.kind !== 'sign' || previous === undefined || next === undefined || !endsOperand(previous))
  {
    return false;
  }

  const spacedBefore = previous.end < token.start;
  const spacedAfter = token.end < next.start;

  // These are also brackets of types and of the parameters of a closure. Any other sign with one operand that follows a
  // value follows a block, with a space before it alone.
  return isPlainToken(token, '<', '>', '<<', '>>', '&', '|')
    ? spacedBefore && spacedAfter
    : spacedBefore === spacedAfter;
};

const operandSigns = [...Object.keys(otherComparisons), ...Object.keys(otherArithmetic), '&&', '||'];

const listNegation = (condition: SourceToken[], text: string): string[] =>
{
  const signs = condition.filter((token, index) =>
  {
    return isPlainToken(token, ...operandSigns) && isBinarySign(condition, index);
  });

  // The swap of its one comparison says the same.
  if (signs.length === 1 && isPlainToken(signs[0], '==', '!='))
  {
    return [];
  }

  // The parentheses keep the operand apart from the keyword of `if!a`.
  return signs.length === 0 && isPlainToken(condition[0], '!') ? [`(${text.slice(1).trimStart()})`] : [`!(${text})`];
};

// One more operator is one more entry.
const mutationOperators: MutationOperator[] = [
  { kind: 'result', placeKind: 'body', listReplacements: (place) => listOtherBodies(place.text, place.resultType) },
  { kind: 'statement', placeKind: 'statement', listReplacements: () => [''] },
  { kind: 'condition', placeKind: 'condition', listReplacements: (place) => listNegation(place.items, place.text) },
  { kind: 'comparison', placeKind: 'sign', listReplacements: (place) => listOtherSign(otherComparisons, place.text) },
  { kind: 'arithmetic', placeKind: 'sign', listReplacements: (place) => listOtherSign(otherArithmetic, place.text) },
  { kind: 'constant', placeKind: 'number', listReplacements: (place) => listNextInteger(place.text) },
];

// The length of the items where none is found.
const findItemIndex = (items: SourceToken[], fromIndex: number, ...texts: string[]): number =>
{
  // A block can have thousands of statements. Do not copy its whole tail to find each semicolon.
  for (let index = fromIndex; index < items.length; index++)
  {
    if (isPlainToken(items[index], ...texts))
    {
      return index;
    }
  }

  return items.length;
};

// The block of an if, a while, a for, or a match, whose condition starts at the index: the first braces that are neither
// a part of the condition nor of a pattern.
const findBlockIndex = (items: SourceToken[], fromIndex: number): number =>
{
  let index = fromIndex;

  while (index < items.length)
  {
    const previous = items[index - 1];
    const isBlock = isBraceGroup(items[index])
      && (endsOperand(previous) || isPlainToken(previous, '..'))
      && !isPlainToken(items[index + 1], '=', '|', 'in');

    if (isBlock)
    {
      return index;
    }

    index = isPlainToken(items[index], 'match', 'if') ? findBlockEnd(items, index) : index + 1;
  }

  return index;
};

// Where the expression that ends with a block and starts at the index ends, with each else; the index itself where no
// such expression starts there.
const findBlockEnd = (items: SourceToken[], index: number): number =>
{
  const blockIndex = isPlainToken(items[index], 'loop', 'unsafe') ? index + 1 : index;

  if (isBraceGroup(items[blockIndex]))
  {
    return blockIndex + 1;
  }

  if (!isPlainToken(items[index], 'if', 'match', 'while', 'for'))
  {
    return index;
  }

  const end = Math.min(findBlockIndex(items, index + 1) + 1, items.length);

  return isPlainToken(items[end], 'else') ? findBlockEnd(items, end + 1) : end;
};

// Each ends with its block, or without one at its semicolon, and its functions are functions of their own.
const itemWords = ['fn', 'struct', 'enum', 'impl', 'trait', 'mod', 'macro_rules', 'extern'];

const findStatementEnd = (items: SourceToken[], index: number): number =>
{
  if (isPlainToken(items[index], ...itemWords))
  {
    for (let next = index; next < items.length; next++)
    {
      if (isBraceGroup(items[next]) || isPlainToken(items[next], ';'))
      {
        return next + 1;
      }
    }

    return items.length;
  }

  const blockEnd = findBlockEnd(items, index);

  return blockEnd === index || isPlainToken(items[blockEnd], ';', '.', '?')
    ? Math.min(findItemIndex(items, index, ';') + 1, items.length)
    : blockEnd;
};

const toPlaces = (kind: MutationPlace['kind'], items: SourceToken[]): MutationPlace[] =>
{
  const [firstItem, ...otherItems] = items;

  return firstItem === undefined ? [] : [{ kind: kind, items: [firstItem, ...otherItems] }];
};

const listConditionPlaces = (condition: SourceToken[]): MutationPlace[] =>
{
  return condition.some((token) => isPlainToken(token, 'let')) ? [] : toPlaces('condition', condition);
};

const listNumberPlaces = (items: SourceToken[], index: number): MutationPlace[] =>
{
  // A number behind a point names a field.
  return items[index]?.kind === 'number' && !isPlainToken(items[index - 1], '.')
    ? toPlaces('number', items.slice(index, index + 1))
    : [];
};

const listPatternPlaces = (items: SourceToken[]): MutationPlace[] =>
{
  return items.flatMap((token, index) =>
  {
    return token.kind === 'group' ? listPatternPlaces(token.items) : listNumberPlaces(items, index);
  });
};

const listGuardedPatternPlaces = (items: SourceToken[]): MutationPlace[] =>
{
  const guardIndex = findItemIndex(items, 0, 'if');
  const guard = items.slice(guardIndex + 1);

  return [
    ...listPatternPlaces(items.slice(0, guardIndex)),
    ...listConditionPlaces(guard),
    ...listCodePlaces(guard),
  ];
};

// A single block can have more places than a call to push can take as arguments.
const appendPlaces = (places: MutationPlace[], more: MutationPlace[]): void =>
{
  for (const place of more)
  {
    places.push(place);
  }
};

const listArmPlaces = (items: SourceToken[]): MutationPlace[] =>
{
  const places: MutationPlace[] = [];
  let index = 0;

  while (index < items.length)
  {
    const valueIndex = findItemIndex(items, index, '=>') + 1;
    const valueEnd = isBraceGroup(items[valueIndex]) ? valueIndex + 1 : findItemIndex(items, valueIndex, ',');

    appendPlaces(places, listGuardedPatternPlaces(items.slice(index, valueIndex - 1)));
    appendPlaces(places, listCodePlaces(items.slice(valueIndex, valueEnd)));
    index = isPlainToken(items[valueEnd], ',') ? valueEnd + 1 : valueEnd;
  }

  return places;
};

// An item, a jump, or what an attribute belongs to.
const keptWords = [...itemWords, 'let', 'const', 'static', 'use', 'type', 'pub', '#', 'return', 'break', 'continue'];

const isRemovable = (statement: SourceToken[]): boolean =>
{
  const head = statement[0]?.kind === 'lifetime' ? statement[2] : statement[0];

  if (isPlainToken(statement.at(-1), ';'))
  {
    // A clause or a prove! holds logic.
    return statement.length > 1
      && !isPlainToken(statement[0], ...keptWords)
      && !statement.some((token) => token.kind === 'logic');
  }

  return isBraceGroup(statement.at(-1))
    && isPlainToken(head, 'for', 'while', 'if')
    && !statement.some((token) => isPlainToken(token, 'else'));
};

const listStatementPlaces = (items: SourceToken[]): MutationPlace[] =>
{
  const places: MutationPlace[] = [];
  let index = 0;

  while (index < items.length)
  {
    // The label of a loop is a lifetime and a colon.
    const headIndex = items[index]?.kind === 'lifetime' ? index + 2 : index;
    const end = findStatementEnd(items, headIndex);
    const statement = items.slice(index, end);

    places.push(...(isRemovable(statement) ? toPlaces('statement', statement) : []));
    index = Math.max(end, index + 1);
  }

  return places;
};

type CodePart = {
  places: MutationPlace[];
  // The index of the first token behind it.
  end: number;
};

// The part of an expression or of a block that starts at the index, as far as it is read in one way.
const readCodePart = (items: SourceToken[], index: number): CodePart =>
{
  const [token, next, afterNext] = items.slice(index, index + 3);

  if (isPlainToken(token, 'let'))
  {
    const patternEnd = findItemIndex(items, index, ':', '=', ';');

    // A type stands behind the colon.
    return {
      places: listPatternPlaces(items.slice(index, patternEnd)),
      end: findItemIndex(items, patternEnd, '=', ';'),
    };
  }

  if (isPlainToken(token, ...itemWords))
  {
    return { places: [], end: findStatementEnd(items, index) };
  }

  if (isPlainToken(token, 'if', 'while'))
  {
    const condition = items.slice(index + 1, findBlockIndex(items, index + 1));

    return { places: listConditionPlaces(condition), end: index + 1 };
  }

  if (isPlainToken(token, 'match'))
  {
    const blockIndex = findBlockIndex(items, index + 1);
    const block = items[blockIndex];
    const armPlaces = block?.kind === 'group' ? listArmPlaces(block.items) : [];

    return { places: [...listCodePlaces(items.slice(index + 1, blockIndex)), ...armPlaces], end: blockIndex + 1 };
  }

  if (isPlainToken(token, 'matches') && isPlainToken(next, '!') && afterNext?.kind === 'group')
  {
    const commaIndex = findItemIndex(afterNext.items, 0, ',');
    const valuePlaces = listCodePlaces(afterNext.items.slice(0, commaIndex));

    return {
      places: [...valuePlaces, ...listGuardedPatternPlaces(afterNext.items.slice(commaIndex + 1))],
      end: index + 3,
    };
  }

  if (token?.kind === 'group')
  {
    const statementPlaces = isBraceGroup(token) ? listStatementPlaces(token.items) : [];

    return { places: [...statementPlaces, ...listCodePlaces(token.items)], end: index + 1 };
  }

  return {
    places: isBinarySign(items, index)
      ? toPlaces('sign', items.slice(index, index + 1))
      : listNumberPlaces(items, index),
    end: index + 1,
  };
};

const listCodePlaces = (items: SourceToken[]): MutationPlace[] =>
{
  const places: MutationPlace[] = [];
  let index = 0;

  while (index < items.length)
  {
    const part = readCodePart(items, index);

    appendPlaces(places, part.places);
    index = part.end;
  }

  return places;
};

export type BodyChange = {
  kind: MutationKind;
  // In characters of the body.
  start: number;
  original: string;
  replacement: string;
};

// The changes of the text of a body with its braces, one that holds another before it; null for a text that cannot be
// read. The type is the resolved one of what the body answers.
export const listBodyChanges = (body: string, resultType: string): BodyChange[] | null =>
{
  const tokens = readBodyTokens(body);

  if (tokens === null)
  {
    return null;
  }

  const places: MutationPlace[] = [{ kind: 'body', items: [tokens] }, ...listCodePlaces([tokens])];
  const changes = places.flatMap(({ kind: placeKind, items }) =>
  {
    const start = items[0].start;
    const text = body.slice(start, items.at(-1)?.end);

    return mutationOperators
      .filter((operator) => operator.placeKind === placeKind)
      .flatMap((operator) =>
      {
        const replacements = operator.listReplacements({ items: items, text: text, resultType: resultType });

        return replacements.map((replacement): BodyChange =>
        {
          return { kind: operator.kind, start: start, original: text, replacement: replacement };
        });
      });
  });

  return changes.toSorted((left, right) => left.start - right.start || right.original.length - left.original.length);
};
