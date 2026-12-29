import type { Result } from '@rattlebell/contract/errors';
import type { SourceFunction } from '@rattlebell/proof-system/proof-system';

import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { findClosestName } from '../../lib/closest-name.ts';

type FunctionSelectorFile = {
  kind: 'file';
  // Relative to the root package, with forward slashes, before it selects.
  path: string;
};

type FunctionSelectorFunction = {
  kind: 'function';
  // Its whole path or the end of it, such as codec::encode.
  path: string;
};

export type FunctionSelector = FunctionSelectorFile | FunctionSelectorFunction;

export type UnmatchedSelector = {
  selector: FunctionSelector;
  // The path of a file or of a function, as the selector names one; null where none is close.
  closestName: string | null;
};

const PATH_SEPARATOR = '::';

export const parseFunctionSelector = (argument: string): FunctionSelector =>
{
  return { kind: findSourceLanguage(argument) === 'rattle' ? 'file' : 'function', path: argument };
};

const isSelected = (sourceFunction: SourceFunction, selector: FunctionSelector): boolean =>
{
  switch (selector.kind)
  {
    case 'file':
      return sourceFunction.place.path === selector.path;
    case 'function':
      return sourceFunction.path === selector.path
        || sourceFunction.path.endsWith(`${PATH_SEPARATOR}${selector.path}`);
  }
};

const findClosestPath = (functions: SourceFunction[], selector: FunctionSelector): string | null =>
{
  if (selector.kind === 'file')
  {
    return findClosestName(selector.path, functions.map((sourceFunction) => sourceFunction.place.path));
  }

  // A path is only close to an end of as many segments.
  const segmentCount = selector.path.split(PATH_SEPARATOR).length;
  const pathsByEnd = new Map(functions.map(({ path }) =>
  {
    return [path.split(PATH_SEPARATOR).slice(-segmentCount).join(PATH_SEPARATOR), path];
  }));
  const closestEnd = findClosestName(selector.path, [...pathsByEnd.keys()]);

  return closestEnd === null ? null : pathsByEnd.get(closestEnd) ?? null;
};

// Those that at least one selector names, in the order of the source; every one where there is no selector. The first
// selector that names none is the error.
export const selectFunctions = (
  functions: SourceFunction[],
  selectors: FunctionSelector[],
): Result<SourceFunction[], UnmatchedSelector> =>
{
  const unmatched = selectors.find((selector) =>
  {
    return !functions.some((sourceFunction) => isSelected(sourceFunction, selector));
  });

  if (unmatched !== undefined)
  {
    return {
      success: false,
      error: { selector: unmatched, closestName: findClosestPath(functions, unmatched) },
    };
  }

  return {
    success: true,
    value: selectors.length === 0
      ? functions
      : functions.filter((sourceFunction) => selectors.some((selector) => isSelected(sourceFunction, selector))),
  };
};
