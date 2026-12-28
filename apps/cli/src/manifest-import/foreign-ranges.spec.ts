import type { Range } from '@rattlebell/contract/versions';

import { isVersionSatisfying, versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import {
  cargoRattleVersionToRange,
  cargoRequirementToRange,
  minimumVersionToRange,
  rattleryRequirementToRange,
} from './foreign-ranges.ts';

type RangeReader = (requirement: string) => Range | null;

const listTakenVersions = (readRange: RangeReader, requirement: string, versions: string[]): string[] | null =>
{
  const range = readRange(requirement);

  return range === null ? null : versions.filter((version) => isVersionSatisfying(versionSchema.parse(version), range));
};

describe('cargoRequirementToRange', () =>
{
  it.each([
    ['1.2.3', '^1.2.3'],
    ['0.4', '^0.4'],
    ['*', '*'],
    ['1.*', '1.*'],
    ['=1.2.3', '=1.2.3'],
    ['~1.2', '~1.2'],
    ['>= 1.2, <2', '>=1.2 <2'],
    ['1.0.0-rc.1', '^1.0.0-rc.1'],
  ])('reads %s as %s', (requirement, range) =>
  {
    expect(cargoRequirementToRange(requirement)).toBe(range);
  });

  it.each(['', 'latest', '1.2 || 2', '1.2.3 1.3', '1 - 2', 'v1', '01.2', '^', `>=1${',>=1'.repeat(1000)}`])(
    'reads no range from %j',
    (requirement) =>
    {
      expect(cargoRequirementToRange(requirement)).toBeNull();
    },
  );
});

describe('minimumVersionToRange', () =>
{
  it('takes each compatible version from the oldest one on', () =>
  {
    expect(minimumVersionToRange('1.2.0')).toBe('^1.2.0');
    expect(listTakenVersions(minimumVersionToRange, '1.2.0+build.1', ['1.1.9', '1.2.0', '1.9.0', '2.0.0'])).toEqual([
      '1.2.0',
      '1.9.0',
    ]);
  });

  it.each(['1.9.0.bcr.1', '>=1.0.0', '1.0.0 || 2.0.0', ''])('reads no range from %j', (version) =>
  {
    expect(minimumVersionToRange(version)).toBeNull();
  });
});

describe('cargoRattleVersionToRange', () =>
{
  it('compares the first two numbers alone below 1.0.0', () =>
  {
    expect(listTakenVersions(cargoRattleVersionToRange, '0.0.3', ['0.0.2', '0.0.4', '0.1.0'])).toEqual(['0.0.4']);
    expect(listTakenVersions(cargoRattleVersionToRange, '0.2.1', ['0.2.0', '0.2.9', '0.3.0'])).toEqual(['0.2.9']);
    expect(listTakenVersions(cargoRattleVersionToRange, '1.2.0', ['1.1.0', '1.9.0', '2.0.0'])).toEqual(['1.9.0']);
  });

  it('reads no range from another text', () =>
  {
    expect(cargoRattleVersionToRange('0.0.1 || 5.0.0')).toBeNull();
  });
});

describe('rattleryRequirementToRange', () =>
{
  it.each([
    ['^1.2', '^1.2'],
    ['~1.2.3', '~1.2.3'],
    ['=1.2', '=1.2'],
    ['>=1.0,<2', '>=1.0.0 <2.0.0'],
    ['> 1.2', '>1.2.0'],
    ['<=1.2', '<=1.2.0'],
  ])('reads %s as %s', (requirement, range) =>
  {
    expect(rattleryRequirementToRange(requirement)).toBe(range);
  });

  it('fills a partial version behind > with zeros', () =>
  {
    expect(listTakenVersions(rattleryRequirementToRange, '>1.2', ['1.2.0', '1.2.1', '1.3.0'])).toEqual([
      '1.2.1',
      '1.3.0',
    ]);
  });

  it.each(['', '1.2.3', '*', '^1.2 || ^2', '^1.x'])('reads no range from %j', (requirement) =>
  {
    expect(rattleryRequirementToRange(requirement)).toBeNull();
  });
});
