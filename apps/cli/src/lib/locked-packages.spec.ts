import { describe, expect, it } from 'vitest';

import { buildLockedRegistryPackage, buildSpecLockfile, buildSpecManifest } from '../testing/dependency-commands.ts';
import {
  collectProjectPackageNames,
  collectReachableNames,
  findRegistryVersion,
  formatLockedPackage,
  listPackageChanges,
} from './locked-packages.ts';

const lockfile = buildSpecLockfile({
  json: buildLockedRegistryPackage('json', '1.4.0'),
  file_path: { source: 'path', path: 'vendor/file_path', dependencies: [] },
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

describe('collectProjectPackageNames', () =>
{
  it('answers what the dependencies of every list lead to, also without an entry, and no other entry', () =>
  {
    const manifest = buildSpecManifest(
      { http: '^1.0.0', constructor: '^1.0.0' },
      { unsafeDependencies: { yaml: '^1.0.0' }, failedProofDependencies: { toml: '1.0.0' } },
    );
    const { packages } = buildSpecLockfile({
      http: buildLockedRegistryPackage('http', '1.0.0', ['json', 'unlocked']),
      json: buildLockedRegistryPackage('json', '1.4.0'),
      toml: buildLockedRegistryPackage('toml', '1.0.0'),
      yaml: buildLockedRegistryPackage('yaml', '1.0.0', ['text']),
      text: buildLockedRegistryPackage('text', '1.0.0'),
      stale: buildLockedRegistryPackage('stale', '1.0.0', ['json']),
    });

    expect([...collectProjectPackageNames(manifest, packages)].toSorted()).toEqual([
      'constructor',
      'http',
      'json',
      'text',
      'toml',
      'unlocked',
      'yaml',
    ]);
  });
});

describe('listPackageChanges', () =>
{
  const previous = buildSpecLockfile({
    http: buildLockedRegistryPackage('http', '1.0.0'),
    json: buildLockedRegistryPackage('json', '1.4.0'),
    yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
    file_path: buildLockedRegistryPackage('file_path', '2.0.0'),
  });
  const took = buildSpecLockfile({
    http: buildLockedRegistryPackage('http', '1.1.0'),
    json: buildLockedRegistryPackage('json', '1.4.0'),
    toml: buildLockedRegistryPackage('toml', '0.5.0'),
    file_path: { source: 'path', path: 'vendor/file_path', dependencies: [] },
  });

  it('lists each moved, added, and removed registry version by name, and no kept version or switch to a path', () =>
  {
    expect(listPackageChanges(previous, took.packages)).toEqual([
      { kind: 'moved', name: 'http', leftVersion: '1.0.0', tookVersion: '1.1.0' },
      { kind: 'added', name: 'toml', tookVersion: '0.5.0' },
      { kind: 'removed', name: 'yaml', leftVersion: '0.3.0' },
    ]);
  });

  it('lists every registry version as added without a lockfile before', () =>
  {
    expect(listPackageChanges(null, previous.packages).map((change) => change.kind)).toEqual([
      'added',
      'added',
      'added',
      'added',
    ]);
  });
});
