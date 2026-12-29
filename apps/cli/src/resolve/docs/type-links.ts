import type { TypeUse } from '@rattlebell/contract/contracts-document';

import type { RattleTextPart } from './rattle-paths.ts';

import { getLastSegment, splitPathParts } from './rattle-paths.ts';

export type LinkedPart = {
  text: string;
  // The path of the type of the document this word names; null for every other text.
  typePath: string | null;
};

export type LinkedText = {
  // Together they are the text.
  parts: LinkedPart[];
  // Of the types the uses name and no word of the text does, such as one behind an alias.
  otherTypePaths: string[];
};

const listPaths = (typeText: string): string[] =>
{
  return splitPathParts(typeText).filter((part) => part.isPath).map((part) => part.text);
};

type NamedType = {
  // As the source writes it, such as `codec::Error`.
  written: string;
  resolvedPath: string;
};

// Which path each written name stands for. A name behind an alias or an import has another last name than its path, and
// stands for none here.
const listNamedTypes = (written: string, resolved: string): NamedType[] =>
{
  const writtenPaths = listPaths(written);
  const resolvedPaths = listPaths(resolved);
  const isSameShape = writtenPaths.length === resolvedPaths.length
    && writtenPaths.every((path, index) => getLastSegment(path) === getLastSegment(resolvedPaths[index] ?? ''));

  if (isSameShape)
  {
    return writtenPaths.flatMap((path, index) =>
    {
      const resolvedPath = resolvedPaths[index];

      return resolvedPath === undefined ? [] : [{ written: path, resolvedPath: resolvedPath }];
    });
  }

  const pathsByLastName = new Map<string, Set<string>>();

  for (const resolvedPath of resolvedPaths)
  {
    const lastName = getLastSegment(resolvedPath);
    const paths = pathsByLastName.get(lastName) ?? new Set();

    paths.add(resolvedPath);
    pathsByLastName.set(lastName, paths);
  }

  return writtenPaths.flatMap((path) =>
  {
    const [resolvedPath, ...otherPaths] = pathsByLastName.get(getLastSegment(path)) ?? [];

    // Of two types with the last name, such as one an alias adds, nothing says which the word means.
    return resolvedPath === undefined || otherPaths.length > 0 ? [] : [{ written: path, resolvedPath: resolvedPath }];
  });
};

// By the name as the source writes it; null for a name two uses take for different types.
const indexNamedTypes = (uses: TypeUse[]): Map<string, string | null> =>
{
  const typePathsByName = new Map<string, string | null>();

  for (const use of uses)
  {
    const namedTypes = use.written === null ? [] : listNamedTypes(use.written, use.resolved);

    for (const { written, resolvedPath } of namedTypes)
    {
      const known = typePathsByName.get(written);

      typePathsByName.set(written, known === undefined || known === resolvedPath ? resolvedPath : null);
    }
  }

  return typePathsByName;
};

const closingBracketsByOpening: Partial<Record<string, string>> = { '(': ')', '[': ']', '{': '}', '<': '>' };
const declaringWords = ['fn', 'struct', 'enum'];

// The parts that stand where a type can, by their index. A parameter, a field, a variant, and the item itself can bear
// the name of a type without naming it, and logic between braces names definitions of its own.
const findTypePositions = (parts: RattleTextPart[]): Set<number> =>
{
  const positions = new Set<number>();
  // The innermost last. In logic only braces count, since it can hold a `<` that closes nowhere.
  const openBrackets: { closing: string; isLogic: boolean; }[] = [];
  const solidIndexes = [...parts.keys()].filter((index) => parts[index]?.text.trim() !== '');

  for (const [order, index] of solidIndexes.entries())
  {
    const part = parts[index];
    const previousText = parts[solidIndexes[order - 1] ?? -1]?.text ?? '';
    const nextText = parts[solidIndexes[order + 1] ?? -1]?.text ?? '';
    const innermost = openBrackets.at(-1);
    const text = part?.text ?? '';
    const isInLogic = innermost?.isLogic === true;

    if (part?.isPath === true)
    {
      const isName = nextText === ':'
        || previousText === "'"
        || declaringWords.includes(previousText)
        || (innermost?.closing === '}' && (previousText === '{' || previousText === ','));

      if (!isInLogic && !isName)
      {
        positions.add(index);
      }

      continue;
    }

    const closing = closingBracketsByOpening[text];

    if (closing !== undefined && (!isInLogic || text === '{'))
    {
      const opensLogic = text === '{' && (previousText === ':' || previousText === '=');

      openBrackets.push({ closing: closing, isLogic: isInLogic || opensLogic });
    }
    else if (innermost?.closing === text && !(text === '>' && previousText === '-'))
    {
      openBrackets.pop();
    }
  }

  return positions;
};

const joinPlainParts = (parts: LinkedPart[]): LinkedPart[] =>
{
  const joined: LinkedPart[] = [];

  for (const part of parts)
  {
    const last = joined.at(-1);

    if (last !== undefined && last.typePath === null && part.typePath === null)
    {
      last.text += part.text;
    }
    else if (part.text !== '')
    {
      joined.push({ ...part });
    }
  }

  return joined;
};

export const linkTypes = (params: {
  text: string;
  uses: TypeUse[];
  // Of every type the document declares.
  typePaths: ReadonlySet<string>;
}): LinkedText =>
{
  const typePathsByName = indexNamedTypes(params.uses);
  const textParts = splitPathParts(params.text);
  const typePositions = findTypePositions(textParts);
  const linkedParts = textParts.flatMap((part, index): LinkedPart[] =>
  {
    const typePath = typePositions.has(index) ? typePathsByName.get(part.text) ?? null : null;

    if (typePath === null || !params.typePaths.has(typePath))
    {
      return [{ text: part.text, typePath: null }];
    }

    const lastName = getLastSegment(part.text);

    return [
      { text: part.text.slice(0, part.text.length - lastName.length), typePath: null },
      { text: lastName, typePath: typePath },
    ];
  });
  const linkedPaths = new Set(linkedParts.map((part) => part.typePath));
  const usedPaths = new Set(params.uses.flatMap((use) => listPaths(use.resolved)));

  return {
    parts: joinPlainParts(linkedParts),
    otherTypePaths: [...usedPaths].filter((path) => params.typePaths.has(path) && !linkedPaths.has(path)),
  };
};
