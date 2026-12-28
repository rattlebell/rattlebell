import { describe, expect, it } from 'vitest';

import { packageNameSchema } from '@rattlebell/contract/names';

import { listOwnFunctions, parseFunctionSelector, selectFunctions } from './function-selection.ts';
import { buildSpecFunction, specRootName } from './mutant.fixtures.ts';

const encode = buildSpecFunction('geometry::codec::encode', { place: { path: 'src/codec.rt', line: 9, column: 1 } });
const encodeAll = buildSpecFunction('geometry::codec::encode_all');
const functions = [encode, encodeAll];

it('keeps the functions of the root crate', () =>
{
  const other = buildSpecFunction('colors::mix', { crateName: packageNameSchema.parse('colors') });

  expect(listOwnFunctions([other, ...functions], specRootName)).toEqual(functions);
});

it.each([['src/a.rt', 'file'], ['b.rs', 'file'], ['codec::encode', 'function']])('reads %s as a %s', (path, kind) =>
{
  expect(parseFunctionSelector(path)).toEqual({ kind: kind, path: path });
});

describe('selectFunctions', () =>
{
  it.each([
    [[], functions],
    [['encode'], [encode]],
    [['encode_all', 'src/codec.rt', 'encode'], functions],
    [['geometry::codec::encode_all'], [encodeAll]],
  ])('selects by %j', (selectors, selected) =>
  {
    const result = selectFunctions(functions, selectors.map(parseFunctionSelector));

    expect(result).toEqual({ success: true, value: selected });
  });

  it.each([
    ['codec::encod', 'geometry::codec::encode'],
    ['ncode', 'geometry::codec::encode'],
    ['src/codex.rt', 'src/codec.rt'],
    ['parse', null],
  ])('answers for %s the closest name %s', (path, closestName) =>
  {
    expect(selectFunctions(functions, [parseFunctionSelector('encode'), parseFunctionSelector(path)])).toEqual({
      success: false,
      error: { selector: parseFunctionSelector(path), closestName: closestName },
    });
  });
});
