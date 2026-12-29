// What the paths of a contracts document are made of. The compiler wrote them over names of a stranger, so each function
// takes any text, in linear time.

import { findClosestName } from '../lib/closest-name.ts';
import { codeClosersByOpener } from './logic-text.ts';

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
const textTokenExpression = /\p{XID_Continue}+|\s+|::|[^]/gu;

type PathRun = {
  start: number;
  end: number;
  endsInSeparator: boolean;
};

// The names of a signature, a declaration, or a type, apart from everything around them. The parts joined are the text.
export const visitPathParts = (text: string, visit: (part: RattleTextPart) => void): void =>
{
  let run: PathRun | null = null;

  const pushRun = (ended: PathRun): void =>
  {
    const runText = text.slice(ended.start, ended.end);

    visit({ isPath: !ended.endsInSeparator && !runText.startsWith(PATH_SEPARATOR), text: runText });
  };

  for (const { 0: token, index } of text.matchAll(textTokenExpression))
  {
    const end = index + token.length;
    const isSeparator = token === PATH_SEPARATOR;
    const isWord = wordExpression.test(token);

    if (run !== null && (isSeparator || (isWord && run.endsInSeparator)))
    {
      run = { start: run.start, end: end, endsInSeparator: isSeparator };
      continue;
    }

    if (run !== null)
    {
      pushRun(run);
      run = null;
    }

    if (isSeparator || isWord)
    {
      run = { start: index, end: end, endsInSeparator: isSeparator };
    }
    else
    {
      visit({ isPath: false, text: token });
    }
  }

  if (run !== null)
  {
    pushRun(run);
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
  return splitPathParts(typeText).map((part) => part.isPath ? getLastSegment(part.text) : part.text).join('');
};

const referenceStartExpression = /^(?:&|mut )+/u;

// The path of a type or a trait without its generics, and without the `&` of an impl for a reference: `acme__shapes::Grid`
// for `&acme__shapes::Grid<T, WIDTH>`. null for one that no path names, such as `[u8]`.
export const findBasePath = (typeText: string): string | null =>
{
  const [name, next] = splitPathParts(typeText.replace(referenceStartExpression, ''));

  return name?.isPath === true && (next === undefined || next.text === '<') ? name.text : null;
};
