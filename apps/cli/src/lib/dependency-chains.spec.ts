import { describe, expect, it } from 'vitest';

import type { LockedPackage } from '@rattlebell/contract/lockfile';

import { findOwnEntry, packageNameSchema } from '@rattlebell/contract/names';

import { buildSpecAppLockfile, buildSpecCrateManifest, buildSpecRegistryEntry } from '../testing/project-crates.ts';
import { collectShortestChains, formatDependencyChainLink } from './dependency-chains.ts';

// The dependencies of http stand out of order, so the first chain by name does not follow from the lockfile.
const { packages } = buildSpecAppLockfile({
  http: buildSpecRegistryEntry(['tls', 'json']),
  acme__local: { source: 'path', path: '../local', dependencies: ['json', 'yaml'] },
  tls: buildSpecRegistryEntry(['bytes', 'http']),
  json: buildSpecRegistryEntry(['bytes']),
  bytes: buildSpecRegistryEntry([]),
  yaml: buildSpecRegistryEntry([]),
  stale: buildSpecRegistryEntry([]),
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

describe('collectShortestChains', () =>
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
      title: 'the first by name of two direct dependencies that lead to it',
      starts: ['tls', 'json'],
      target: 'bytes',
      chain: ['json', 'bytes'],
    },
    {
      title: 'a chain through a path dependency',
      starts: ['http', 'acme__local'],
      target: 'yaml',
      chain: ['acme__local', 'yaml'],
    },
    { title: 'no chain to a package nothing leads to', starts: ['http'], target: 'stale', chain: null },
    { title: 'no chain to a package the lockfile does not hold', starts: ['missing'], target: 'missing', chain: null },
  ])('finds $title', (example) =>
  {
    const manifest = buildSpecCrateManifest({
      name: 'app',
      dependencies: Object.fromEntries(example.starts.map((name) => [name, '^1.0.0'])),
    });
    const chain = collectShortestChains(manifest, packages).get(packageNameSchema.parse(example.target)) ?? null;

    expect(chain).toEqual(example.chain?.map((name) => ({ name: name, locked: getLockedEntry(name) })) ?? null);
  });
});

describe('formatDependencyChainLink', () =>
{
  it('writes the package with its locked version or its path', () =>
  {
    const texts = ['json', 'acme__local'].map((name) =>
    {
      return formatDependencyChainLink({ name: packageNameSchema.parse(name), locked: getLockedEntry(name) });
    });

    expect(texts).toEqual(['json 1.0.0', '@acme/local path ../local']);
  });
});
