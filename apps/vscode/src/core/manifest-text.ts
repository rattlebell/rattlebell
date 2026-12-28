import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { DependencyListName, PathDependency } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range, Version } from '@rattlebell/contract/versions';
import type { SearchRoot } from '@rattlebell/resolver/version-refusals';
import type { Node } from 'jsonc-parser';

import { dependencyListNames, projectManifestSchema } from '@rattlebell/contract/manifest';
import { findOwnEntry, packageNameSchema } from '@rattlebell/contract/names';
import { rangeSchema } from '@rattlebell/contract/versions';
import { createScanner, getLocation, getNodeValue, parseTree } from 'jsonc-parser';

const manifestRuleKeys = ['rattle', 'minimumReleaseAgeHours', 'minimumReleaseAgeExclude'] as const;

// Offsets into the text of the file; the quotes of a JSON string belong to it, and end is the offset behind it.
export type TextSpan = {
  start: number;
  end: number;
};

export type ManifestListName = DependencyListName | 'overrides';

type ManifestEntryValueRange = {
  kind: 'range';
  // In failedProofDependencies the range of the one version the entry names.
  range: Range;
};

type ManifestEntryValuePath = {
  kind: 'path';
};

// Such as a range that is half typed.
type ManifestEntryValueUnreadable = {
  kind: 'unreadable';
  // Whether it is an object, the form of a path dependency alone.
  isObject: boolean;
};

export type ManifestEntryValue = ManifestEntryValueRange | ManifestEntryValuePath | ManifestEntryValueUnreadable;

export type ManifestEntry = {
  list: ManifestListName;
  name: PackageName;
  keySpan: TextSpan;
  // Empty where no value stands yet.
  valueSpan: TextSpan;
  value: ManifestEntryValue;
};

export type ManifestRulesReadable = {
  kind: 'readable';
  // Built from the entries that parse, and no others.
  root: SearchRoot;
  // null for a file without one.
  pin: CompilerPin | null;
};

export type ManifestRulesUnreadable = {
  kind: 'unreadable';
  // The first one that does not read.
  key: (typeof manifestRuleKeys)[number];
};

export type ManifestReading = {
  // In the order of the file, without an entry whose name does not read.
  entries: ManifestEntry[];
  // What every entry is judged by.
  rules: ManifestRulesReadable | ManifestRulesUnreadable;
};

export type ManifestCursorName = {
  kind: 'name';
  list: ManifestListName;
  // Up to the cursor, without the quote.
  typedText: string;
  // Empty where no string stands yet. That of a string without its closing quote ends at the cursor.
  span: TextSpan;
  // Whether the entry has a value already, so a completion replaces its key alone.
  hasValue: boolean;
};

export type ManifestCursorRange = {
  kind: 'range';
  list: ManifestListName;
  name: PackageName;
  typedText: string;
  span: TextSpan;
};

export type ManifestCursor = ManifestCursorName | ManifestCursorRange;

type ReadEntry = {
  entry: ManifestEntry;
  // The value as JSON, before any schema parsed it.
  json: unknown;
};

type TextToken = {
  span: TextSpan;
  text: string;
};

const manifestListNames: ManifestListName[] = [...dependencyListNames, 'overrides'];

const manifestKeySchemas = projectManifestSchema.shape;

const closedStringExpression = /^"(?:[^"\\]|\\.)*"$/u;

const getNodeSpan = (node: Node): TextSpan =>
{
  return { start: node.offset, end: node.offset + node.length };
};

// By the key of each: the last one of a key that stands twice, as for JSON.parse.
const mapPropertiesByKey = (node: Node | undefined): Map<unknown, Node> =>
{
  const properties = node?.type === 'object' ? node.children ?? [] : [];

  return new Map(properties.map((property) => [property.children?.[0]?.value, property]));
};

const readEntryValue = (params: {
  list: ManifestListName;
  name: PackageName;
  valueNode: Node | undefined;
  json: unknown;
}): ManifestEntryValue =>
{
  const unreadable: ManifestEntryValueUnreadable = {
    kind: 'unreadable',
    isObject: params.valueNode?.type === 'object',
  };
  const parsed = manifestKeySchemas[params.list].safeParse({ [params.name]: params.json });

  if (!parsed.success)
  {
    return unreadable;
  }

  const entries: Record<PackageName, Range | Version | PathDependency> = parsed.data;
  const value = findOwnEntry(entries, params.name);

  if (value === null)
  {
    return unreadable;
  }

  return typeof value === 'string' ? { kind: 'range', range: rangeSchema.parse(value) } : { kind: 'path' };
};

const readListEntries = (list: ManifestListName, listNode: Node | undefined): ReadEntry[] =>
{
  return [...mapPropertiesByKey(listNode)].flatMap(([key, property]): ReadEntry[] =>
  {
    const name = packageNameSchema.safeParse(key);
    const [keyNode, valueNode] = property.children ?? [];

    if (!name.success || keyNode === undefined)
    {
      return [];
    }

    const json: unknown = valueNode === undefined ? undefined : getNodeValue(valueNode);
    const emptyValueOffset = property.colonOffset === undefined
      ? getNodeSpan(keyNode).end
      : property.colonOffset + 1;
    const entry: ManifestEntry = {
      list: list,
      name: name.data,
      keySpan: getNodeSpan(keyNode),
      valueSpan: valueNode === undefined
        ? { start: emptyValueOffset, end: emptyValueOffset }
        : getNodeSpan(valueNode),
      value: readEntryValue({ list: list, name: name.data, valueNode: valueNode, json: json }),
    };

    return [{ entry: entry, json: json }];
  });
};

// The JSON of the entries of a list that read, so the schema of the list takes all of it.
const buildReadableListJson = (entries: ReadEntry[], list: ManifestListName): Record<string, unknown> =>
{
  const readable = entries.filter(({ entry }) => entry.list === list && entry.value.kind !== 'unreadable');

  return Object.fromEntries(readable.map(({ entry, json }) => [entry.name, json]));
};

const readManifestRules = (properties: Map<unknown, Node>, entries: ReadEntry[]): ManifestReading['rules'] =>
{
  const getKeyJson = (key: ManifestRulesUnreadable['key']): unknown =>
  {
    const property = properties.get(key);

    if (property === undefined)
    {
      return undefined;
    }

    const valueNode = property.children?.[1];

    // A key without its value yet must not take the default of a missing key; no schema of the three takes an empty text.
    return valueNode === undefined ? '' : getNodeValue(valueNode);
  };
  const unreadableKey = manifestRuleKeys.find((key) => !manifestKeySchemas[key].safeParse(getKeyJson(key)).success);

  if (unreadableKey !== undefined)
  {
    return { kind: 'unreadable', key: unreadableKey };
  }

  return {
    kind: 'readable',
    root: {
      dependencies: manifestKeySchemas.dependencies.parse(buildReadableListJson(entries, 'dependencies')),
      unsafeDependencies: manifestKeySchemas.unsafeDependencies.parse(
        buildReadableListJson(entries, 'unsafeDependencies'),
      ),
      failedProofDependencies: manifestKeySchemas.failedProofDependencies.parse(
        buildReadableListJson(entries, 'failedProofDependencies'),
      ),
      overrides: manifestKeySchemas.overrides.parse(buildReadableListJson(entries, 'overrides')),
      minimumReleaseAgeHours: manifestKeySchemas.minimumReleaseAgeHours.parse(getKeyJson('minimumReleaseAgeHours')),
      minimumReleaseAgeExclude: manifestKeySchemas.minimumReleaseAgeExclude.parse(
        getKeyJson('minimumReleaseAgeExclude'),
      ),
    },
    pin: manifestKeySchemas.rattle.parse(getKeyJson('rattle')),
  };
};

export const readManifestText = (text: string): ManifestReading =>
{
  const properties = mapPropertiesByKey(parseTree(text));
  const entries = manifestListNames
    .flatMap((list) => readListEntries(list, properties.get(list)?.children?.[1]))
    .toSorted((left, right) => left.entry.keySpan.start - right.entry.keySpan.start);

  return { entries: entries.map(({ entry }) => entry), rules: readManifestRules(properties, entries) };
};

// Every token but white space, the comments among them.
const listTextTokens = (text: string): TextToken[] =>
{
  const scanner = createScanner(text);
  const tokens: TextToken[] = [];

  scanner.scan();

  while (scanner.getTokenLength() > 0)
  {
    const start = scanner.getTokenOffset();
    const span = { start: start, end: start + scanner.getTokenLength() };
    const tokenText = text.slice(span.start, span.end);

    if (tokenText.trim() !== '')
    {
      tokens.push({ span: span, text: tokenText });
    }

    scanner.scan();
  }

  return tokens;
};

const isComment = (token: TextToken): boolean =>
{
  return token.text.startsWith('/');
};

const isString = (token: TextToken): boolean =>
{
  return token.text.startsWith('"');
};

// Whether a character typed right behind the token still belongs to it.
const isOpenEnded = (token: TextToken): boolean =>
{
  return token.text.startsWith('//')
    || (token.text.startsWith('/*') && !token.text.endsWith('*/'))
    || (isString(token) && !closedStringExpression.test(token.text));
};

const findTokenAround = (tokens: TextToken[], offset: number): TextToken | null =>
{
  return tokens.find((token) =>
  {
    return token.span.start < offset
      && (offset < token.span.end || (offset === token.span.end && isOpenEnded(token)));
  }) ?? null;
};

// Which part of an entry the string is; null for one the parser skipped as a fault.
const getStringPart = (token: TextToken, location: ReturnType<typeof getLocation>): ManifestCursor['kind'] | null =>
{
  if (location.previousNode?.offset !== token.span.start)
  {
    return null;
  }

  return location.previousNode.type === 'property' ? 'name' : 'range';
};

// Which part of an entry a string typed at the offset would be; null where none can stand.
const findEmptyPart = (params: {
  text: string;
  tokens: TextToken[];
  offset: number;
}): ManifestCursor['kind'] | null =>
{
  const previous = params.tokens.findLast((token) => token.span.end <= params.offset);
  const next = params.tokens.find((token) => token.span.start >= params.offset);
  // What follows in a later line is an entry of its own, whose comma people have not typed yet.
  const isFree = next === undefined || next.text === ',' || next.text === '}'
    || params.text.slice(params.offset, next.span.start).includes('\n');

  if (!isFree)
  {
    return null;
  }

  if (previous?.text === ':')
  {
    return 'range';
  }

  return previous?.text === '{' || previous?.text === ',' ? 'name' : null;
};

// null where no name and no range of a list stands.
export const findManifestCursor = (text: string, offset: number): ManifestCursor | null =>
{
  const location = getLocation(text, offset);
  const [listKey, entryKey, ...deeperPath] = location.path;
  const list = manifestListNames.find((name) => name === listKey);

  if (list === undefined || typeof entryKey !== 'string' || deeperPath.length > 0)
  {
    return null;
  }

  const allTokens = listTextTokens(text);
  const around = findTokenAround(allTokens, offset);

  if (around !== null && !isString(around))
  {
    return null;
  }

  const tokens = allTokens.filter((token) => !isComment(token));
  const part = around === null
    ? findEmptyPart({ text: text, tokens: tokens, offset: offset })
    : getStringPart(around, location);
  const typedText = around === null ? '' : text.slice(around.span.start + 1, offset);
  // An open string runs to the end of its line, over a comma or a brace that belongs to the file.
  const span = around === null || isOpenEnded(around)
    ? { start: around?.span.start ?? offset, end: offset }
    : around.span;

  switch (part)
  {
    case null:
      return null;
    case 'name':
      return {
        kind: 'name',
        list: list,
        typedText: typedText,
        span: span,
        hasValue: tokens.find((token) => token.span.start >= span.end)?.text === ':',
      };
    case 'range':
    {
      const name = packageNameSchema.safeParse(entryKey);

      return name.success
        ? { kind: 'range', list: list, name: name.data, typedText: typedText, span: span }
        : null;
    }
  }
};
