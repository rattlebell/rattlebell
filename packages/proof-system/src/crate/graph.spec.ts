import type { Result } from '@rattlebell/contract/errors';

import type { CrateCycle } from './graph.ts';

import { describe, expect, it } from 'vitest';

import { buildCrateClosures, collectReachableNames, listReachedCrateNames, orderByUses } from './graph.ts';

type SpecCrate = { name: string; usedNames: string[]; };

const orderSpecCrates = (
  usedNamesByName: Record<string, string[]>,
  startNames: string[],
): Result<string[], CrateCycle<string> | string> =>
{
  const getSpecCrate = (name: string): SpecCrate =>
  {
    return { name: name, usedNames: usedNamesByName[name] ?? [] };
  };
  const ordered = orderByUses({
    startCrates: startNames.map(getSpecCrate),
    listUsedNames: (crate) => crate.usedNames,
    findCrate: (name, user) =>
    {
      return Object.hasOwn(usedNamesByName, name)
        ? { success: true, value: getSpecCrate(name) }
        : { success: false, error: `${user.name} lacks ${name}` };
    },
  });

  return ordered.success ? { success: true, value: ordered.value.map((crate) => crate.name) } : ordered;
};

describe('orderByUses', () =>
{
  it('puts each crate behind those it uses, once, and leaves out what no start reaches', () =>
  {
    const uses = {
      app: ['left', 'right'],
      left: ['base'],
      right: ['base', 'left'],
      base: [],
      lone: [],
      other: ['base'],
    };

    expect(orderSpecCrates(uses, ['app', 'other'])).toEqual({
      success: true,
      value: ['base', 'left', 'right', 'app', 'other'],
    });
  });

  it('names a cycle from the crate that closes it', () =>
  {
    expect(orderSpecCrates({ app: ['a'], a: ['b'], b: ['c'], c: ['a'] }, ['app'])).toEqual({
      success: false,
      error: { kind: 'cycle', names: ['a', 'b', 'c', 'a'] },
    });
    expect(orderSpecCrates({ a: ['a'] }, ['a'])).toEqual({
      success: false,
      error: { kind: 'cycle', names: ['a', 'a'] },
    });
  });

  it('ends at the first fault on its way, a missing crate or a cycle', () =>
  {
    expect(orderSpecCrates({ app: ['gone', 'app'] }, ['app'])).toEqual({ success: false, error: 'app lacks gone' });
    expect(orderSpecCrates({ app: ['app', 'gone'] }, ['app'])).toMatchObject({ error: { kind: 'cycle' } });
  });
});

describe('collectReachableNames', () =>
{
  const collectNames = (startNames: string[], nextNames: Record<string, string[]>): [string, string | null][] =>
  {
    const reachedFrom = collectReachableNames<string>({
      startNames: startNames,
      getNextNames: (name) =>
      {
        return nextNames[name] ?? [];
      },
    });

    return [...reachedFrom];
  };

  it('answers the start names and every name their edges lead to, no unreachable one, and ends at a cycle', () =>
  {
    expect(collectNames(['a'], { a: ['b'], b: ['a', 'c'], c: [], d: ['a'] })).toEqual([
      ['a', null],
      ['b', 'a'],
      ['c', 'b'],
    ]);
  });

  it('goes breadth-first, so each name stands with the first of the names nearest to a start', () =>
  {
    expect(collectNames(['a', 'b'], { a: ['c'], b: ['e', 'd'], c: ['d', 'e'], d: ['e'] })).toEqual([
      ['a', null],
      ['b', null],
      ['c', 'a'],
      ['e', 'b'],
      ['d', 'b'],
    ]);
  });
});

describe('listReachedCrateNames', () =>
{
  it('answers the main crate and those it reaches, in the order given, whatever the order of their uses', () =>
  {
    const crates = [
      { name: 'main', dependencyNames: ['std', 'codec'] },
      { name: 'codec', dependencyNames: ['table', 'other_package'] },
      { name: 'spare', dependencyNames: ['table', 'main'] },
      { name: 'table', dependencyNames: [] },
    ];

    expect([...listReachedCrateNames(crates, 'main')]).toEqual(['main', 'codec', 'table']);
    expect([...listReachedCrateNames(crates.toReversed(), 'main')]).toEqual(['table', 'codec', 'main']);
  });
});

describe('buildCrateClosures', () =>
{
  it('holds each crate below a crate and the crate itself', () =>
  {
    const closures = buildCrateClosures([
      { name: 'base', dependencyNames: ['std'] },
      { name: 'left', dependencyNames: ['base'] },
      { name: 'app', dependencyNames: ['left', 'base'] },
    ]);

    expect([...closures].map(([name, names]) => [name, ...names])).toEqual([
      ['base', 'base'],
      ['left', 'base', 'left'],
      ['app', 'base', 'left', 'app'],
    ]);
  });
});
