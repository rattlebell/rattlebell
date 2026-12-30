import type { ContractsDocument, OfferedFunction } from '@rattlebell/contract/contracts-document';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { FunctionHome } from './function-home.ts';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { findClosestPath, joinPathSegments, splitPathSegments } from '../rattle-paths.ts';
import { findFunctionHome, getModulePath } from './function-home.ts';

type UnmatchedPath = {
  // Of a function, a type, or a module of the document; null where none is close.
  closestPath: string | null;
};

// Of a method as a person names it, below its type or its trait: `acme__shapes::Square::width`.
const buildNamedPath = (home: FunctionHome, offered: OfferedFunction): string =>
{
  switch (home.kind)
  {
    case 'module':
      return offered.path;
    case 'type':
    case 'trait':
      return joinPathSegments([home.path, offered.name]);
  }
};

// Every path that ends at the function, each from the outermost module on.
const listFunctionChains = (crateName: PackageName, offered: OfferedFunction): string[][] =>
{
  const home = findFunctionHome(crateName, offered);
  const namedSegments = splitPathSegments(buildNamedPath(home, offered));
  const placedSegments = home.kind === 'type' && !home.isOfPackage
    ? [...splitPathSegments(home.modulePath), ...namedSegments]
    : namedSegments;

  return [placedSegments, splitPathSegments(offered.path)];
};

const hasRun = (segments: string[], run: string[]): boolean =>
{
  return segments.some((_, start) => run.every((segment, offset) => segments[start + offset] === segment));
};

// A person may name the crate as the package is shown, such as @acme/shapes, or lead with the separator, as in `::half`,
// which tells a path in the project from a package.
const parseTypedPath = (crateName: PackageName, path: string): string[] =>
{
  const [first = '', ...rest] = splitPathSegments(path);

  if (first === '' && rest.length > 0)
  {
    return rest;
  }

  return [first === formatPackageDisplayName(crateName) ? crateName : first, ...rest];
};

export type DocumentPath = {
  kind: 'module' | 'type' | 'trait' | 'function';
  path: string;
};

// The paths a reader can use both to narrow the document and to correct a misspelling.
// Several impls may share a method name. Its one path selects all of them.
export const listDocumentPaths = (document: ContractsDocument): DocumentPath[] =>
{
  const modules = new Set<string>();
  const types = new Set<string>(document.types.map((type) => type.path));
  const traits = new Set<string>();
  const functions = new Set<string>();

  for (const offered of document.functions)
  {
    const home = findFunctionHome(document.name, offered);

    modules.add(home.modulePath);
    functions.add(buildNamedPath(home, offered));

    switch (home.kind)
    {
      case 'type':
        types.add(home.path);
        break;
      case 'trait':
        traits.add(home.path);
        break;
      case 'module':
        break;
    }
  }

  for (const type of document.types)
  {
    modules.add(getModulePath(document.name, type.path));
  }

  const entries = (kind: DocumentPath['kind'], paths: Set<string>): DocumentPath[] =>
  {
    return Array.from(paths, (path) => ({ kind: kind, path: path }));
  };

  return [
    ...entries('module', modules),
    ...entries('type', types),
    ...entries('trait', traits),
    ...entries('function', functions),
  ];
};

// The document with what the path names and everything below it alone.
export const narrowDocument = (document: ContractsDocument, path: string): Result<ContractsDocument, UnmatchedPath> =>
{
  const run = parseTypedPath(document.name, path);
  const functions = document.functions.filter((offered) =>
  {
    return listFunctionChains(document.name, offered).some((chain) => hasRun(chain, run));
  });
  const types = document.types.filter((type) => hasRun(splitPathSegments(type.path), run));

  if (functions.length === 0 && types.length === 0)
  {
    const closestPath = findClosestPath(joinPathSegments(run), listDocumentPaths(document).map((entry) => entry.path));

    return { success: false, error: { closestPath: closestPath } };
  }

  return { success: true, value: { ...document, functions: functions, types: types } };
};
