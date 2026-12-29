import { describe, expect, it } from 'vitest';

import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { Integrity } from '@rattlebell/contract/versions';

import type { LockedSources } from './locked-sources.ts';

import { buildSpecIntegrity, SPEC_COMPILER_INTEGRITY } from '@rattlebell/contract/listed-toolchains.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';

import { buildSpecAppLockfile, buildSpecRegistryEntry, SPEC_INTEGRITY } from '../../testing/project-crates.ts';
import { listLockedSources, listVersionsToRead } from './locked-sources.ts';

const jsonLockfile = buildSpecAppLockfile({
  text: buildSpecRegistryEntry([]),
  json: buildSpecRegistryEntry(['text']),
  http: buildSpecRegistryEntry(['json']),
  sqlite: buildSpecRegistryEntry([]),
});

const getSources = (
  lockfile: LockfileFormat2,
  name: string,
  compilerIntegrity: Integrity | null = SPEC_COMPILER_INTEGRITY,
): LockedSources =>
{
  const sources = listLockedSources(lockfile, compilerIntegrity).get(packageNameSchema.parse(name));

  if (sources === undefined)
  {
    throw new Error(`The lockfile of the spec holds no ${name}.`);
  }

  return sources;
};

describe('listLockedSources', () =>
{
  it('names the rule, the compiler, and each package at and below, sorted, and keys the package by them', () =>
  {
    const { sourcesText, key } = getSources(jsonLockfile, 'json');

    expect(JSON.parse(sourcesText)).toEqual({
      readingRule: 1,
      compilerIntegrity: SPEC_COMPILER_INTEGRITY,
      packages: [['json', '1.0.0', SPEC_INTEGRITY], ['text', '1.0.0', SPEC_INTEGRITY]],
    });
    expect(key).toEqual({ name: 'json', version: '1.0.0', integrity: SPEC_INTEGRITY, sourcesText: sourcesText });
  });

  it.each([
    { title: 'version below', text: buildSpecRegistryEntry([], '1.1.0') },
    { title: 'integrity below', text: { ...buildSpecRegistryEntry([]), integrity: buildSpecIntegrity('x') } },
  ])('gives another text for another $title', (testCase) =>
  {
    const changedLockfile = buildSpecAppLockfile({ ...jsonLockfile.packages, text: testCase.text });

    expect(getSources(changedLockfile, 'http').sourcesText).not.toBe(getSources(jsonLockfile, 'http').sourcesText);
    expect(getSources(changedLockfile, 'sqlite')).toEqual(getSources(jsonLockfile, 'sqlite'));
  });

  it('gives another text for another compiler, and no key without one', () =>
  {
    const sources = getSources(jsonLockfile, 'json');

    expect(getSources(jsonLockfile, 'json', buildSpecIntegrity('x')).sourcesText).not.toBe(sources.sourcesText);
    expect(getSources(jsonLockfile, 'json', null)).toMatchObject({
      key: null,
      sourcesText: expect.stringContaining('text') as unknown,
    });
  });

  it('takes a path package by its path, and keys nothing at or above it', () =>
  {
    const lockfile = buildSpecAppLockfile({
      ...jsonLockfile.packages,
      text: { source: 'path', path: '../text', dependencies: ['sqlite'] },
    });

    expect(getSources(lockfile, 'json').sourcesText).toContain('["text","../text"]');
    expect(getSources(lockfile, 'text').key).toBeNull();
    expect(getSources(lockfile, 'http').key).toBeNull();
    expect(getSources(lockfile, 'sqlite').key).not.toBeNull();
  });

  it('ends at a cycle, which gives each of its packages the same text', () =>
  {
    const lockfile = buildSpecAppLockfile({
      json: buildSpecRegistryEntry(['text']),
      text: buildSpecRegistryEntry(['json']),
    });

    expect(getSources(lockfile, 'json').sourcesText).toBe(getSources(lockfile, 'text').sourcesText);
  });
});

describe('listVersionsToRead', () =>
{
  const listNames = (previous: LockfileFormat2, next: LockfileFormat2): string[] =>
  {
    const versions = listVersionsToRead(listLockedSources(previous, SPEC_COMPILER_INTEGRITY), {
      lockfile: next,
      sources: listLockedSources(next, SPEC_COMPILER_INTEGRITY),
    });

    return versions.map((locked) => locked.name);
  };

  it('names the changed package and those above it, and a new one, in the order of the lockfile', () =>
  {
    const next = buildSpecAppLockfile({
      ...jsonLockfile.packages,
      json: buildSpecRegistryEntry(['text'], '1.1.0'),
      yaml: buildSpecRegistryEntry([]),
    });

    expect(listNames(jsonLockfile, next)).toEqual(['json', 'http', 'yaml']);
    expect(listNames(next, next)).toEqual([]);
  });

  it('leaves a path package out, and names one that came from a path before', () =>
  {
    const withPath = buildSpecAppLockfile({
      ...jsonLockfile.packages,
      text: { source: 'path', path: '../text', dependencies: [] },
    });

    expect(listNames(jsonLockfile, withPath)).toEqual(['json', 'http']);
    expect(listNames(withPath, jsonLockfile)).toEqual(['text', 'json', 'http']);
  });
});
