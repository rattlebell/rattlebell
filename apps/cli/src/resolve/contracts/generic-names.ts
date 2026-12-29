import type { OfferedFunction } from '@rattlebell/contract/contracts-document';

import type { GenericRename, JudgedChange, SubjectChangeGenericsRenamed } from './contract-change.ts';

// The name of a parameter says nothing to a caller, so texts are compared with each parameter by its position.

type Generic = OfferedFunction['generics'][number];

// The spelling of each position by the name that stands for it.
export type GenericPositions = Map<string, string>;

// Of Rattle: a comment, a text, a character, a lifetime, a name behind a point or a path separator, or else a name. A
// comment or a text that nothing ends runs to the end.
const codeNamePattern = new RegExp(
  [
    /\/\/[^\n]*/u,
    /\/\*.*?(?:\*\/|$)/u,
    /"(?:\\.|[^"\\])*"?/u,
    /'(?:\\.[^'\n]*|[^'\\])'/u,
    /'[\p{L}_][\p{L}\p{N}_]*/u,
    /(?:\.|::)\s*[\p{L}\p{N}_]+/u,
    /[\p{L}\p{N}_]+/u,
  ].map((part) => part.source).join('|'),
  'gsu',
);

// Of a word of AnTT, whose names take nearly every character, such as T' and T₁. One behind a point is a part of what
// stands before it.
const logicNamePattern = /\.?[^.;,@]+/gu;

// foreign-text.ts lets no control character into a document, so no source holds the spelling.
export const buildGenericPositions = (generics: Generic[]): GenericPositions =>
{
  return new Map(generics.map((generic, i) => [generic.name, `\u0000${i}`]));
};

const replaceNames = (text: string, pattern: RegExp, positions: GenericPositions): string =>
{
  return positions.size === 0 ? text : text.replaceAll(pattern, (name) => positions.get(name) ?? name);
};

// For a text of Rattle, such as a path, a signature, a bound, or a type.
export const toPositionalText = (text: string, positions: GenericPositions): string =>
{
  return replaceNames(text, codeNamePattern, positions);
};

// For a word of AnTT that stands between blanks, brackets, and literals.
export const toPositionalWord = (word: string, positions: GenericPositions): string =>
{
  return replaceNames(word, logicNamePattern, positions);
};

// What a caller passes for each; two lists of the same kinds differ at most in names.
export const buildGenericKindsKey = (generics: Generic[]): string =>
{
  return JSON.stringify(
    generics.map((generic) => generic.kind === 'const' ? [generic.kind, generic.type] : [generic.kind]),
  );
};

// As the source writes them, such as `<T, const WIDTH: usize>`; empty for none.
export const formatGenerics = (generics: Generic[]): string =>
{
  const texts = generics.map((generic) =>
  {
    return generic.kind === 'const' ? `const ${generic.name}: ${generic.type}` : generic.name;
  });

  return texts.length === 0 ? '' : `<${texts.join(', ')}>`;
};

type MatchedGenerics = {
  before: GenericPositions;
  after: GenericPositions;
  renames: GenericRename[];
};

// Lists of another length or of other kinds name no position, so what uses them is compared as it stands. So is what
// uses two lists of the same names, where both ways say the same.
export const matchGenerics = (before: Generic[], after: Generic[]): MatchedGenerics =>
{
  const renames = buildGenericKindsKey(before) === buildGenericKindsKey(after)
    ? before.flatMap((generic, i) =>
    {
      const nameAfter = after[i]?.name;

      return nameAfter === undefined || nameAfter === generic.name ? [] : [{ before: generic.name, after: nameAfter }];
    })
    : [];

  return renames.length === 0
    ? { before: new Map(), after: new Map(), renames: [] }
    : { before: buildGenericPositions(before), after: buildGenericPositions(after), renames: renames };
};

export const listRenameChanges = (
  pathBefore: string,
  renames: GenericRename[],
): JudgedChange<SubjectChangeGenericsRenamed>[] =>
{
  return renames.length === 0
    ? []
    : [{
      tier: 'note',
      detail: { kind: 'generics-renamed', pathBefore: pathBefore, renames: renames },
      canStemFromCompilers: false,
    }];
};
