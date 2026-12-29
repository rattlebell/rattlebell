import { describe, expect, it } from 'vitest';

import { findClosestName, findClosestPath } from './closest-name.ts';

const names = ['init', 'install', 'build', 'publish', 'unpublish', 'toolchain install', 'toolchain ls', 'store prune'];

describe('findClosestName', () =>
{
  it.each([
    { mistyped: 'instal', closest: 'install' },
    { mistyped: 'biuld', closest: 'build' },
    { mistyped: 'publsh', closest: 'publish' },
    { mistyped: 'toolchain lst', closest: 'toolchain ls' },
    { mistyped: 'store', closest: 'store prune' },
    { mistyped: 'toolchan', closest: 'toolchain install' },
  ])('answers $closest for $mistyped', (example) =>
  {
    expect(findClosestName(example.mistyped, names)).toBe(example.closest);
  });

  it.each(['frobnicate', 'x'])('answers nothing for %s, which no name is close to', (mistyped) =>
  {
    expect(findClosestName(mistyped, names)).toBeNull();
  });

  it('answers nothing where there is no name', () =>
  {
    expect(findClosestName('build', [])).toBeNull();
  });
});

describe('findClosestPath', () =>
{
  const paths = ['geometry::codec', 'geometry::codec::encode', 'geometry::area'];

  it.each([
    { path: 'encod', closest: 'geometry::codec::encode' },
    { path: 'codex::encode', closest: 'geometry::codec::encode' },
    { path: 'geometri::area', closest: 'geometry::area' },
    { path: 'parse', closest: null },
  ])('answers $closest for $path, by an end of as many segments', (example) =>
  {
    expect(findClosestPath(example.path, paths)).toBe(example.closest);
  });
});
