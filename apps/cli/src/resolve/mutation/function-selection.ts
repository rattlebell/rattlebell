import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { FunctionContract } from '@rattlebell/proof-system/proof-system';

import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { findClosestName, findClosestPath } from '../../lib/closest-name.ts';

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

export const parseFunctionSelector = (argument: string): FunctionSelector =>
{
  return { kind: findSourceLanguage(argument) === 'rattle' ? 'file' : 'function', path: argument };
};

// The crates beside the root have a proof of their own to answer for.
export const listOwnFunctions = (functions: FunctionContract[], rootName: PackageName): FunctionContract[] =>
{
  return functions.filter((functionContract) => functionContract.crateName === rootName);
};

const isSelected = (functionContract: FunctionContract, selector: FunctionSelector): boolean =>
{
  switch (selector.kind)
  {
    case 'file':
      return functionContract.place.path === selector.path;
    case 'function':
      return functionContract.path === selector.path
        || functionContract.path.endsWith(`::${selector.path}`);
  }
};

const findClosestSelected = (functions: FunctionContract[], selector: FunctionSelector): string | null =>
{
  switch (selector.kind)
  {
    case 'file':
      return findClosestName(selector.path, functions.map((functionContract) => functionContract.place.path));
    case 'function':
      return findClosestPath(selector.path, functions.map((functionContract) => functionContract.path));
  }
};

// Those that at least one selector names, in the order of the source; every one where there is no selector. The first
// selector that names none is the error.
export const selectFunctions = (
  functions: FunctionContract[],
  selectors: FunctionSelector[],
): Result<FunctionContract[], UnmatchedSelector> =>
{
  const unmatched = selectors.find((selector) =>
  {
    return !functions.some((functionContract) => isSelected(functionContract, selector));
  });

  if (unmatched !== undefined)
  {
    return {
      success: false,
      error: { selector: unmatched, closestName: findClosestSelected(functions, unmatched) },
    };
  }

  return {
    success: true,
    value: selectors.length === 0
      ? functions
      : functions.filter((functionContract) => selectors.some((selector) => isSelected(functionContract, selector))),
  };
};
