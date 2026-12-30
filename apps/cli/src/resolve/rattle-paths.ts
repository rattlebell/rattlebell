// What the paths of a contracts document are made of. The compiler wrote them over names of a stranger, so each function
// takes any text, in linear time.

import { codeClosersByOpener } from '@rattlebell/proof-system/logic-text';

import { findClosestName } from '../lib/closest-name.ts';

export const PATH_SEPARATOR = '::';

// A map, since a word of foreign text can be the name of a property every object has.
export const closingBracketsByOpening = new Map<string, string>([...Object.entries(codeClosersByOpener), ['<', '>']]);

const closingBrackets = new Set(closingBracketsByOpening.values());

// `<a::T as b::Tr>::f` has the two segments `<a::T as b::Tr>` and `f`: a separator between brackets splits nothing.
export const splitPathSegments = (path: string): string[] =>
{
  const segments: string[] = [];
  let segmentStart = 0;
  let depth = 0;
  let index = 0;

  while (index < path.length)
  {
    const character = path.charAt(index);

    if (depth === 0 && path.startsWith(PATH_SEPARATOR, index))
    {
      segments.push(path.slice(segmentStart, index));
      index += PATH_SEPARATOR.length;
      segmentStart = index;
      continue;
    }

    if (closingBracketsByOpening.has(character))
    {
      depth += 1;
    }
    else if (closingBrackets.has(character) && !path.startsWith('->', index - 1))
    {
      depth = Math.max(0, depth - 1);
    }

    index += 1;
  }

  return [...segments, path.slice(segmentStart)];
};

export const joinPathSegments = (segments: string[]): string =>
{
  return segments.join(PATH_SEPARATOR);
};

// The path, such as geometry::codec::encode, that a mistyped end of one most likely means; null when none is close. A
// path is only close to an end of as many segments. Brackets hold no segment together here, so a mistyped `T::f` still
// finds `<a::T as b::Tr>::f`.
export const findClosestPath = (path: string, paths: string[]): string | null =>
{
  const segmentCount = path.split(PATH_SEPARATOR).length;
  const pathsByEnd = new Map(paths.map((candidate) =>
  {
    return [joinPathSegments(candidate.split(PATH_SEPARATOR).slice(-segmentCount)), candidate];
  }));
  const closestEnd = findClosestName(path, [...pathsByEnd.keys()]);

  return closestEnd === null ? null : pathsByEnd.get(closestEnd) ?? null;
};

export type RattleTextPart = {
  // Whether it is a name with the modules before it, such as `fmt::Error`. What follows a closing bracket, as in
  // `<T as Tr>::Item`, is none.
  isPath: boolean;
  text: string;
};

const wordExpression = /^\p{XID_Continue}/u;
// Read the word and its modules together. An incomplete path such as a trailing separator stays one part too.
const textTokenExpression = /(?:\p{XID_Continue}|::)+|\s+|[^]/gu;

// The names of a signature, a declaration, or a type, apart from everything around them. The parts joined are the text.
export const visitPathParts = (text: string, visit: (part: RattleTextPart) => void): void =>
{
  for (const [part] of text.matchAll(textTokenExpression))
  {
    visit({ isPath: wordExpression.test(part) && !part.endsWith(PATH_SEPARATOR), text: part });
  }
};

export const splitPathParts = (text: string): RattleTextPart[] =>
{
  const parts: RattleTextPart[] = [];
  visitPathParts(text, (part) => parts.push(part));

  return parts;
};

export const getLastSegment = (path: string): string =>
{
  const separatorIndex = path.lastIndexOf(PATH_SEPARATOR);

  return separatorIndex === -1 ? path : path.slice(separatorIndex + PATH_SEPARATOR.length);
};

// `Grid<Square>` for `acme__shapes::Grid<acme__shapes::Square>`.
export const formatWithoutModules = (typeText: string): string =>
{
  if (!typeText.includes(PATH_SEPARATOR))
  {
    return typeText;
  }

  const parts: string[] = [];

  visitPathParts(typeText, (part) =>
  {
    parts.push(part.isPath ? getLastSegment(part.text) : part.text);
  });

  return parts.join('');
};

const referenceStartExpression = /^(?:&|mut )+/u;

// The path of a type or a trait without its generics, and without the `&` of an impl for a reference: `acme__shapes::Grid`
// for `&acme__shapes::Grid<T, WIDTH>`. null for one that no path names, such as `[u8]`.
export const findBasePath = (typeText: string): string | null =>
{
  // The first angle bracket ends a path. There is no need to read every type in its arguments.
  const opening = typeText.indexOf('<');
  const before = opening === -1 ? typeText : typeText.slice(0, opening);
  const [name, next] = splitPathParts(before.replace(referenceStartExpression, ''));

  return name?.isPath === true && next === undefined ? name.text : null;
};
