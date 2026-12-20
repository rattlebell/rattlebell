import { describe, expect, it } from 'vitest';

import { lockfileSchema } from '@rattlebell/contract/lockfile';

import { collectReachableNames, findRegistryVersion, formatLockedPackage } from './locked-packages.ts';

const lockfile = lockfileSchema.parse({
  formatVersion: 1,
  packages: {
    json: { source: 'registry', version: '1.4.0', integrity: `sha256-${'A'.repeat(43)}=`, dependencies: [] },
    file_path: { source: 'path', path: 'vendor/file_path', dependencies: [] },
  },
});

describe('formatLockedPackage', () =>
{
  it('formats an entry of the registry as its version and a path entry as its path', () =>
  {
    expect(Object.values(lockfile.packages).map(formatLockedPackage)).toEqual(['1.4.0', 'path vendor/file_path']);
  });
});

describe('findRegistryVersion', () =>
{
  it('finds the version of an entry of the registry and none of a path entry or of no entry', () =>
  {
    expect([...Object.values(lockfile.packages), null].map(findRegistryVersion)).toEqual(['1.4.0', null, null]);
  });
});

describe('collectReachableNames', () =>
{
  it('answers the start names and every name their edges lead to, and ends at a cycle', () =>
  {
    const nextNamesByName = new Map([['a', ['b']], ['b', ['a', 'c']], ['c', []], ['d', ['a']]]);

    const reachedNames = collectReachableNames<string>({
      startNames: ['a'],
      getNextNames: (name) =>
      {
        return nextNamesByName.get(name) ?? [];
      },
    });

    expect([...reachedNames].toSorted()).toEqual(['a', 'b', 'c']);
  });
});
