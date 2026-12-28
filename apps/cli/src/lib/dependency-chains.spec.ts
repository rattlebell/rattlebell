import { describe, expect, it } from 'vitest';

import type { LockedPackage } from '@rattlebell/contract/lockfile';

import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { findOwnEntry, packageNameSchema } from '@rattlebell/contract/names';

import { findShortestChain, formatLink } from './dependency-chains.ts';
import { collectReachableNames } from './locked-packages.ts';

const buildLockedEntry = (dependencies: string[]): Record<string, unknown> =>
{
  return { source: 'registry', version: '1.0.0', integrity: `sha256-${'A'.repeat(43)}=`, dependencies: dependencies };
};

const { packages } = lockfileFormat2Schema.parse({
  formatVersion: 2,
  packages: {
    http: buildLockedEntry(['json', 'tls']),
    acme__local: { source: 'path', path: '../local', dependencies: ['json', 'yaml'] },
    tls: buildLockedEntry(['bytes', 'http']),
    json: buildLockedEntry(['bytes']),
    bytes: buildLockedEntry([]),
    yaml: buildLockedEntry([]),
    stale: buildLockedEntry([]),
  },
});

const getLockedEntry = (name: string): LockedPackage =>
{
  const locked = findOwnEntry(packages, packageNameSchema.parse(name));

  if (locked === null)
  {
    throw new Error(`The lockfile of the spec holds no ${name}.`);
  }

  return locked;
};

const findChainNames = (startNames: string[], targetName: string): string[] =>
{
  const chain = findShortestChain({
    reachedFrom: collectReachableNames({
      startNames: startNames.map((name) => packageNameSchema.parse(name)),
      getNextNames: (name) =>
      {
        return findOwnEntry(packages, name)?.dependencies ?? [];
      },
    }),
    packages: packages,
    targetName: packageNameSchema.parse(targetName),
  });

  // Each link holds the entry the lockfile has for its name.
  expect(chain).toEqual(chain.map((link) => ({ name: link.name, locked: getLockedEntry(link.name) })));

  return chain.map((link) => link.name);
};

describe('findShortestChain', () =>
{
  it.each([
    { title: 'a direct dependency as a chain of itself', starts: ['http', 'json'], target: 'json', chain: ['json'] },
    { title: 'the shortest of several chains', starts: ['http', 'json'], target: 'bytes', chain: ['json', 'bytes'] },
    {
      title: 'the first by name of two chains of one length',
      starts: ['http'],
      target: 'bytes',
      chain: ['http', 'json', 'bytes'],
    },
    {
      title: 'a chain through a path dependency',
      starts: ['acme__local', 'http'],
      target: 'yaml',
      chain: ['acme__local', 'yaml'],
    },
    { title: 'no chain to a package nothing leads to', starts: ['http'], target: 'stale', chain: [] },
    { title: 'no chain to a package the lockfile does not hold', starts: ['missing'], target: 'missing', chain: [] },
  ])('finds $title', (example) =>
  {
    expect(findChainNames(example.starts, example.target)).toEqual(example.chain);
  });
});

describe('formatLink', () =>
{
  it('writes the package with its locked version or its path', () =>
  {
    const texts = ['json', 'acme__local'].map((name) =>
    {
      return formatLink({ name: packageNameSchema.parse(name), locked: getLockedEntry(name) });
    });

    expect(texts).toEqual(['json 1.0.0', '@acme/local path ../local']);
  });
});
