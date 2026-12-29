import { describe, expect, it } from 'vitest';

import {
  findBasePath,
  findClosestPath,
  formatWithoutModules,
  splitPathParts,
  splitPathSegments,
} from './rattle-paths.ts';

describe('splitPathSegments', () =>
{
  it.each([
    { path: 'a::b::f', segments: ['a', 'b', 'f'] },
    { path: '<a::T as b::Tr>::f', segments: ['<a::T as b::Tr>', 'f'] },
    { path: 'a::Grid<b::T, fn(c::A) -> d::B>::f', segments: ['a', 'Grid<b::T, fn(c::A) -> d::B>', 'f'] },
    { path: 'a>>::b', segments: ['a>>', 'b'] },
    { path: '', segments: [''] },
  ])('splits $path between its brackets alone', (testCase) =>
  {
    expect(splitPathSegments(testCase.path)).toEqual(testCase.segments);
  });
});

describe('findClosestPath', () =>
{
  const paths = ['geometry::codec', 'geometry::codec::encode', 'geometry::area', '<a::T as b::Tr>::f'];

  it.each([
    { path: 'encod', closest: 'geometry::codec::encode' },
    { path: 'codex::encode', closest: 'geometry::codec::encode' },
    { path: 'geometri::area', closest: 'geometry::area' },
    { path: 'T::f', closest: '<a::T as b::Tr>::f' },
    { path: 'parse', closest: null },
  ])('answers $closest for $path, by an end of as many segments', (example) =>
  {
    expect(findClosestPath(example.path, paths)).toBe(example.closest);
  });
});

describe('splitPathParts', () =>
{
  it('tells the names from what stands around them', () =>
  {
    const parts = splitPathParts("&'a fmt::Error, <T as Tr>::Item, ::std::X, Vec::<u8>");

    expect(parts.filter((part) => part.isPath).map((part) => part.text))
      .toEqual(['a', 'fmt::Error', 'T', 'as', 'Tr', 'u8']);
  });

  it.each(['', '::', 'a::', ':::a', 'α::β\n\t{\uD800}😀'])('gives %j back unchanged', (text) =>
  {
    expect(splitPathParts(text).map((part) => part.text).join('')).toBe(text);
  });
});

it.each([
  { type: 'a::Grid<a::b::Square, 3>', short: 'Grid<Square, 3>' },
  { type: '&[core::fmt::Error]', short: '&[Error]' },
])('writes $type as $short', (testCase) =>
{
  expect(formatWithoutModules(testCase.type)).toBe(testCase.short);
});

it.each([
  { type: 'a::Grid<T, WIDTH>', path: 'a::Grid' },
  { type: '&mut a::Square', path: 'a::Square' },
  { type: 'u32', path: 'u32' },
  { type: '[a::Square]', path: null },
  { type: 'dyn a::Shape', path: null },
  { type: '', path: null },
])('finds the base path $path of $type', (testCase) =>
{
  expect(findBasePath(testCase.type)).toBe(testCase.path);
});
