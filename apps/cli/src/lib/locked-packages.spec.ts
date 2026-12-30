import { describe, expect, it } from 'vitest';

import {
  buildLockedRegistryPackage,
  buildSpecLockfile,
  buildSpecManifest,
  toSpecName,
} from '../testing/dependency-commands.ts';
import {
  collectNamesLeadingTo,
  collectNamesReachableFromManifest,
  collectReachableNames,
  findLockedVersion,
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

describe('findLockedVersion', () =>
{
  it('finds the version of a registry package and none of a path entry, an absent one, or without a lockfile', () =>
  {
    const names = ['json', 'file_path', 'yaml'].map(toSpecName);

    expect(names.map((name) => findLockedVersion(lockfile, name))).toEqual(['1.4.0', null, null]);
    expect(findLockedVersion(null, toSpecName('json'))).toBeNull();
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

describe('collectNamesLeadingTo', () =>
{
  it('keeps the number of scans bounded where two branches meet and a cycle leads back', () =>
  {
    let reads = 0;
    const { packages } = buildSpecLockfile({
      client: {
        source: 'path',
        path: '../client',
        get dependencies()
        {
          reads += 1;

          return [toSpecName('yaml'), toSpecName('json')];
        },
      },
      yaml: buildLockedRegistryPackage('yaml', '1.0.0', ['text']),
      json: buildLockedRegistryPackage('json', '1.0.0', ['text']),
      text: buildLockedRegistryPackage('text', '1.0.0', ['client']),
    });

    expect([...collectNamesLeadingTo(packages, toSpecName('text'))]).toEqual(['text', 'yaml', 'json', 'client']);
    expect(reads).toBeLessThanOrEqual(2);
  });

  it('reaches the packages naming an absent entry, including a name shared with a property of Object', () =>
  {
    const { packages } = buildSpecLockfile({
      constructor: buildLockedRegistryPackage('constructor', '1.0.0', ['missing']),
      top: buildLockedRegistryPackage('top', '1.0.0', ['constructor']),
    });

    expect([...collectNamesLeadingTo(packages, toSpecName('missing'))]).toEqual(['missing', 'constructor', 'top']);
  });

  it('answers the package and every one that reaches it, those from a path among them, and none beside or below', () =>
  {
    const { packages } = buildSpecLockfile({
      client: buildLockedRegistryPackage('client', '1.0.0', ['http']),
      http: buildLockedRegistryPackage('http', '1.0.0', ['json', 'yaml']),
      json: buildLockedRegistryPackage('json', '1.4.0', ['text']),
      server: buildLockedRegistryPackage('server', '1.0.0', ['tools']),
      text: buildLockedRegistryPackage('text', '1.0.0'),
      tools: { source: 'path', path: '../tools', dependencies: [toSpecName('json')] },
      yaml: buildLockedRegistryPackage('yaml', '1.0.0'),
    });

    expect([...collectNamesLeadingTo(packages, toSpecName('json'))].toSorted()).toEqual([
      'client',
      'http',
      'json',
      'server',
      'tools',
    ]);
  });
});

describe('collectNamesReachableFromManifest', () =>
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

    expect([...collectNamesReachableFromManifest(manifest, packages).keys()].toSorted()).toEqual([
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
