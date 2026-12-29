import type { ContractsDocument, OfferedFunction } from '@rattlebell/contract/contracts-document';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { findClosestPath } from '../../lib/closest-name.ts';
import { findFunctionHome, getModulePath } from './function-home.ts';
import { joinPathSegments, splitPathSegments } from './rattle-paths.ts';

type UnmatchedPath = {
  // Of a function, a type, or a module of the document; null where none is close.
  closestPath: string | null;
};

// Of a method as a person names it, below its type or its trait: `acme__shapes::Square::width`.
const buildNamedPath = (crateName: PackageName, offered: OfferedFunction): string =>
{
  const home = findFunctionHome(crateName, offered);

  switch (home.kind)
  {
    case 'module':
      return offered.path;
    case 'type':
    case 'trait':
      return `${home.path}::${offered.name}`;
  }
};

// Every path that ends at the function, each from the outermost module on.
const listFunctionChains = (crateName: PackageName, offered: OfferedFunction): string[][] =>
{
  const home = findFunctionHome(crateName, offered);
  const namedSegments = splitPathSegments(buildNamedPath(crateName, offered));
  const placedSegments = home.kind === 'type' && !home.isOfPackage
    ? [...splitPathSegments(home.modulePath), ...namedSegments]
    : namedSegments;

  return [placedSegments, splitPathSegments(offered.path)];
};

const holdsRun = (segments: string[], run: string[]): boolean =>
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

const listNamedPaths = (document: ContractsDocument): string[] =>
{
  const typePaths = document.types.map((type) => type.path);
  const homes = document.functions.map((offered) => findFunctionHome(document.name, offered));
  const modulePaths = [
    ...homes.map((home) => home.modulePath),
    ...typePaths.map((typePath) => getModulePath(document.name, typePath)),
  ];
  const ownerPaths = homes.flatMap((home) => home.kind === 'module' ? [] : [home.path]);
  const functionPaths = document.functions.map((offered) => buildNamedPath(document.name, offered));

  return [...new Set([...modulePaths, ...typePaths, ...ownerPaths, ...functionPaths])];
};

// The document with what the path names and everything below it alone.
export const narrowDocument = (document: ContractsDocument, path: string): Result<ContractsDocument, UnmatchedPath> =>
{
  const run = parseTypedPath(document.name, path);
  const functions = document.functions.filter((offered) =>
  {
    return listFunctionChains(document.name, offered).some((chain) => holdsRun(chain, run));
  });
  const types = document.types.filter((type) => holdsRun(splitPathSegments(type.path), run));

  if (functions.length === 0 && types.length === 0)
  {
    const closestPath = findClosestPath(joinPathSegments(run), listNamedPaths(document));

    return { success: false, error: { closestPath: closestPath } };
  }

  return { success: true, value: { ...document, functions: functions, types: types } };
};
