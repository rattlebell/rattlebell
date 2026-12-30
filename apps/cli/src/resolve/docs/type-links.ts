import type { TypeUse } from '@rattlebell/contract/contracts-document';

import { closingBracketsByOpening } from '@rattlebell/contracts-comparison/code-text';

import { getLastSegment, visitPathParts } from '../rattle-paths.ts';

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
  const paths: string[] = [];

  visitPathParts(typeText, (part) =>
  {
    if (part.isPath)
    {
      paths.push(part.text);
    }
  });

  return paths;
};

type TypeIndex = {
  // By the name as the source writes it. Two different resolutions make that name ambiguous.
  pathsByName: Map<string, string | null>;
  // In the order of the first use, including a type hidden by an alias.
  usedPaths: Set<string>;
};

const indexNamedTypes = (uses: TypeUse[]): TypeIndex =>
{
  const pathsByName = new Map<string, string | null>();
  const usedPaths = new Set<string>();

  const remember = (name: string, resolved: string): void =>
  {
    const known = pathsByName.get(name);

    pathsByName.set(name, known === undefined || known === resolved ? resolved : null);
  };

  for (const use of uses)
  {
    const resolvedText: string = use.resolved;
    const resolved = listPaths(resolvedText);

    for (const path of resolved)
    {
      usedPaths.add(path);
    }

    if (use.written === null)
    {
      continue;
    }

    const written = use.written === resolvedText ? resolved : listPaths(use.written);
    const sameShape = written === resolved || (written.length === resolved.length
      && written.every((path, index) => getLastSegment(path) === getLastSegment(resolved[index] ?? '')));

    if (sameShape)
    {
      written.forEach((name, index) =>
      {
        const path = resolved[index];

        if (path !== undefined)
        {
          remember(name, path);
        }
      });
      continue;
    }

    // An alias can change the shape. A last name then suffices only where it picks one path.
    const byLastName = Map.groupBy(new Set(resolved), getLastSegment);

    for (const name of written)
    {
      const paths = byLastName.get(getLastSegment(name));

      if (paths?.length === 1 && paths[0] !== undefined)
      {
        remember(name, paths[0]);
      }
    }
  }

  return { pathsByName: pathsByName, usedPaths: usedPaths };
};

const declaringWords = ['fn', 'struct', 'enum'];

// Wait for the next word or punctuation before linking a name, since a colon makes it a field
// or a parameter. Only the matching names need parts of their own in the result.
const visitTypeWords = (text: string, visit: (path: string, end: number) => void): void =>
{
  // In logic only braces count, since it can hold a `<` that closes nowhere.
  const openBrackets: { closing: string; isLogic: boolean; }[] = [];
  let previous = '';
  let previousEnd = 0;
  let canLink = false;
  let end = 0;

  visitPathParts(text, (part) =>
  {
    const word = part.text;
    end += word.length;

    if (word.trim() === '')
    {
      return;
    }

    if (canLink && word !== ':')
    {
      visit(previous, previousEnd);
    }

    const before = previous;
    previous = word;
    previousEnd = end;
    const innermost = openBrackets.at(-1);
    const isInLogic = innermost?.isLogic === true;
    canLink = false;

    if (part.isPath)
    {
      const isName = before === "'"
        || declaringWords.includes(before)
        || (innermost?.closing === '}' && (before === '{' || before === ','));

      canLink = !isInLogic && !isName;
      return;
    }

    const closing = closingBracketsByOpening.get(word);

    if (closing !== undefined && (!isInLogic || word === '{'))
    {
      const opensLogic = word === '{' && (before === ':' || before === '=');

      openBrackets.push({ closing: closing, isLogic: isInLogic || opensLogic });
    }
    else if (innermost?.closing === word && !(word === '>' && before === '-'))
    {
      openBrackets.pop();
    }
  });

  if (canLink)
  {
    visit(previous, previousEnd);
  }
};

export const linkTypes = (params: {
  text: string;
  uses: TypeUse[];
  // Of every type the document declares.
  typePaths: ReadonlySet<string>;
}): LinkedText =>
{
  const { pathsByName, usedPaths } = indexNamedTypes(params.uses);
  const parts: LinkedPart[] = [];
  let plainStart = 0;

  if (pathsByName.size > 0 && !usedPaths.isDisjointFrom(params.typePaths))
  {
    visitTypeWords(params.text, (word, end) =>
    {
      const path = pathsByName.get(word);

      if (path === undefined || path === null || !params.typePaths.has(path))
      {
        return;
      }

      const last = getLastSegment(word);
      const start = end - last.length;

      if (start > plainStart)
      {
        parts.push({ text: params.text.slice(plainStart, start), typePath: null });
      }

      parts.push({ text: last, typePath: path });
      plainStart = end;
      usedPaths.delete(path);
    });
  }

  if (plainStart < params.text.length)
  {
    parts.push({ text: params.text.slice(plainStart), typePath: null });
  }

  return {
    parts: parts,
    otherTypePaths: [...usedPaths].filter((path) => params.typePaths.has(path)),
  };
};
