import { describe, expect, it } from 'vitest';

import type { CapabilitiesResult, ListedPackage } from './capability-list.ts';

import { buildSpecCrate } from '@rattlebell/proof-system/proof-crate.fixtures';

import { buildSpecReading, buildSpecReadings, specUnreadError } from '../../testing/capability-readings.ts';
import { toSpecName } from '../../testing/dependency-commands.ts';
import { buildSpecAppLockfile, buildSpecRegistryEntry } from '../../testing/project-crates.ts';
import { buildCapabilitiesResult } from './capability-list.ts';

// app depends on http and the package local of a path, both on json, and nothing depends on sqlite but local.
const buildSpecResult = (): CapabilitiesResult =>
{
  return buildCapabilitiesResult({
    project: {
      crates: [
        buildSpecCrate('json'),
        buildSpecCrate('sqlite'),
        buildSpecCrate('local', { dependencyNames: ['json', 'sqlite'] }),
        buildSpecCrate('http', { dependencyNames: ['json'] }),
        buildSpecCrate('app', { dependencyNames: ['http', 'local'] }),
      ],
      programs: { found: [], faults: [] },
    },
    lockfile: buildSpecAppLockfile({
      http: buildSpecRegistryEntry(['json']),
      json: buildSpecRegistryEntry([]),
      local: { source: 'path', path: '../local', dependencies: ['json', 'sqlite'] },
      sqlite: buildSpecRegistryEntry([]),
    }),
    readings: buildSpecReadings({
      app: buildSpecReading('app'),
      http: buildSpecReading('http', ['any-io']),
      json: buildSpecReading('json'),
      local: buildSpecReading('local', ['contract-io']),
      sqlite: specUnreadError,
    }),
    provedNames: new Set(['app', 'json', 'local'].map(toSpecName)),
    unchecked: [{ name: toSpecName('http'), error: specUnreadError }],
  });
};

const getListed = (name: string): ListedPackage | undefined =>
{
  return buildSpecResult().packages.find((listed) => listed.name === name);
};

describe('buildCapabilitiesResult', () =>
{
  it('lists the project first and then each package by name, with where it comes from', () =>
  {
    const result = buildSpecResult();

    expect(result.projectName).toBe('app');
    expect(result.packages.map((listed) => [listed.name, listed.version, listed.source])).toEqual([
      ['app', '1.0.0', 'project'],
      ['http', '1.0.0', 'registry'],
      ['json', '1.0.0', 'registry'],
      ['local', '1.0.0', 'path'],
      ['sqlite', '1.0.0', 'registry'],
    ]);
  });

  it('keeps what a package gets through every package below it apart from its own', () =>
  {
    expect(getListed('app')).toMatchObject({
      own: [{ state: 'absent' }, { state: 'absent' }, { state: 'absent' }],
      throughDependencies: [
        { capability: 'any-io', state: 'present', packages: ['http'] },
        { capability: 'contract-io', state: 'present', packages: ['local'] },
        { capability: 'foreign-code', state: 'unknown', packages: ['sqlite'] },
      ],
    });
    expect(getListed('http')?.throughDependencies.map((inherited) => inherited.state)).toEqual([
      'absent',
      'absent',
      'absent',
    ]);
  });

  it('names the packages nobody read, and passes on those nobody checked', () =>
  {
    const result = buildSpecResult();

    expect(result.unread).toEqual([{ name: 'sqlite', error: specUnreadError }]);
    expect(result.unchecked.map((entry) => entry.name)).toEqual(['http']);
  });
});
