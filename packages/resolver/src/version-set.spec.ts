import { describe, expect, it } from 'vitest';

import type { KnownPackageVersions } from './version-set.ts';

import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';

import {
  buildPackageVersions,
  EMPTY_VERSION_SET,
  getAdmittedVersionSet,
  getOrBuildPackageVersions,
  getSingleVersionSet,
} from './version-set.ts';

const oldest = versionSchema.parse('1.0.0');
const middle = versionSchema.parse('1.1.0');
const newest = versionSchema.parse('2.0.0');

describe('buildPackageVersions', () =>
{
  it('holds each version once, and all of them together', () =>
  {
    const versions = buildPackageVersions([newest, middle, oldest, middle]);
    const singles = [oldest, middle, newest].map((version) => getSingleVersionSet(versions, version));

    expect(new Set(singles).size).toBe(3);
    expect(singles.reduce((set, single) => set | single, EMPTY_VERSION_SET)).toBe(versions.all);
  });

  it('holds nothing of a package without a version', () =>
  {
    expect(buildPackageVersions([]).all).toBe(EMPTY_VERSION_SET);
  });

  it('tells more versions apart than a number has bits', () =>
  {
    const manyVersions = Array.from({ length: 100 }, (_, i) => versionSchema.parse(`1.${i}.0`));
    const versions = buildPackageVersions(manyVersions);

    expect(new Set(manyVersions.map((version) => getSingleVersionSet(versions, version))).size).toBe(100);
  });
});

describe('getOrBuildPackageVersions', () =>
{
  it('shares one entry between equal lists of versions', () =>
  {
    const known: KnownPackageVersions = new Map();

    expect(getOrBuildPackageVersions(known, [newest, oldest])).toBe(getOrBuildPackageVersions(known, [newest, oldest]));
  });

  it.each([
    { difference: 'other versions', versions: [newest, middle] },
    { difference: 'another order', versions: [oldest, newest] },
  ])('builds an entry of its own for a list with $difference', ({ versions }) =>
  {
    const known: KnownPackageVersions = new Map();
    const first = getOrBuildPackageVersions(known, [newest, oldest]);
    const second = getOrBuildPackageVersions(known, versions);

    expect(second).not.toBe(first);
    expect(second).toEqual(buildPackageVersions(versions));
  });
});

describe('getSingleVersionSet', () =>
{
  it('is empty for a version the package does not hold', () =>
  {
    expect(getSingleVersionSet(buildPackageVersions([oldest]), newest)).toBe(EMPTY_VERSION_SET);
  });
});

describe('getAdmittedVersionSet', () =>
{
  it.each([
    { range: '^1.0.0', admitted: [oldest, middle] },
    { range: '<1.1.0 || >1.1.0', admitted: [oldest, newest] },
    { range: '^3.0.0', admitted: [] },
  ])('holds the versions $range admits, also when asked again', ({ range, admitted }) =>
  {
    const versions = buildPackageVersions([newest, middle, oldest]);
    const expected = admitted.reduce((set, version) => set | getSingleVersionSet(versions, version), EMPTY_VERSION_SET);

    expect(getAdmittedVersionSet(versions, rangeSchema.parse(range))).toBe(expected);
    expect(getAdmittedVersionSet(versions, rangeSchema.parse(range))).toBe(expected);
  });
});
