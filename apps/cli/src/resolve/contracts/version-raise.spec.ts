import type { Version } from '@rattlebell/contract/versions';
import type { ContractChangeTier } from '@rattlebell/contracts-comparison/contract-change';

import { VERSION_PART_MAX, versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { findVersionRaise, isRaiseCertain } from './version-raise.ts';

const findRaise = (
  published: string,
  tiers: ContractChangeTier[],
  next: string = published,
): ReturnType<typeof findVersionRaise> =>
{
  return findVersionRaise({
    publishedVersion: versionSchema.parse(published),
    nextVersion: versionSchema.parse(next),
    changes: tiers.map((tier) => ({ tier: tier })),
  });
};

const formatTarget = (target: { level: string; version: Version | null; }): string =>
{
  return `${target.level} ${target.version ?? 'none'}`;
};

describe('findVersionRaise', () =>
{
  it.each<[string, ContractChangeTier[], string]>([
    // What the caret range of the published version does not admit.
    ['1.2.3', ['breaking'], 'major 2.0.0'],
    ['1.2.3', ['added', 'weaker', 'note'], 'major 2.0.0'],
    ['0.2.3', ['weaker'], 'minor 0.3.0'],
    ['0.0.3', ['breaking'], 'patch 0.0.4'],
    // The most it admits.
    ['1.2.3', ['note', 'added'], 'minor 1.3.0'],
    ['0.2.3', ['added'], 'patch 0.2.4'],
    ['0.0.3', ['added'], 'patch 0.0.4'],
    ['1.2.3', ['note'], 'patch 1.2.4'],
    ['1.2.3', [], 'patch 1.2.4'],
    // The range of a prerelease admits its release.
    ['1.3.0-rc.1', ['breaking'], 'major 2.0.0'],
    ['2.0.0-rc.1', ['breaking'], 'major 3.0.0'],
    ['0.3.0-rc.1', ['weaker'], 'minor 0.4.0'],
    ['0.0.3-rc.1', ['weaker'], 'patch 0.0.4'],
    ['1.3.0-rc.1', ['added'], 'minor 1.3.0'],
    ['1.3.0-rc.1', ['note'], 'patch 1.3.0'],
    // No version stands behind the largest number of a part.
    [`1.2.${VERSION_PART_MAX}`, ['note'], 'patch none'],
    [`1.2.${VERSION_PART_MAX}`, ['added'], 'minor 1.3.0'],
    [`1.2.${VERSION_PART_MAX}`, ['breaking'], 'major 2.0.0'],
    [`1.${VERSION_PART_MAX}.0`, ['added'], `patch 1.${VERSION_PART_MAX}.1`],
    [`${VERSION_PART_MAX}.${VERSION_PART_MAX}.${VERSION_PART_MAX}`, ['breaking'], 'major none'],
  ])('asks of %s with the changes %j for %s', (published, tiers, target) =>
  {
    const raise = findRaise(published, tiers);

    expect(formatTarget(raise.least)).toBe(target);
    expect(raise.most).toEqual(raise.least);
  });

  it.each<[ContractChangeTier[], string, string]>([
    [['unknown'], 'patch 1.2.4', 'major 2.0.0'],
    [['unknown', 'added'], 'minor 1.3.0', 'major 2.0.0'],
    [['unknown', 'breaking'], 'major 2.0.0', 'major 2.0.0'],
  ])('counts an unknown change among %j as harmless at least and as breaking at most', (tiers, least, most) =>
  {
    const raise = findRaise('1.2.3', tiers);

    expect(formatTarget(raise.least)).toBe(least);
    expect(formatTarget(raise.most)).toBe(most);
  });

  it.each<[string, ContractChangeTier, string, boolean]>([
    ['1.2.3', 'breaking', '2.0.0', true],
    ['1.2.3', 'breaking', '3.1.0', true],
    ['1.2.3', 'breaking', '2.0.0-rc.1', true],
    ['1.2.3', 'breaking', '1.9.0', false],
    ['1.2.3', 'note', '1.2.3', false],
    ['1.2.3', 'note', '1.2.3-rc.1', false],
    ['1.2.3', 'note', '1.2.4', true],
    ['1.3.0-rc.1', 'note', '1.3.0-rc.1', false],
    ['1.3.0-rc.1', 'added', '1.3.0-rc.2', true],
    ['1.3.0-rc.1', 'added', '1.3.0', true],
    ['2.0.0-rc.1', 'breaking', '2.0.0', false],
    ['0.3.0-rc.1', 'breaking', '0.4.0', true],
    [`${VERSION_PART_MAX}.${VERSION_PART_MAX}.${VERSION_PART_MAX}`, 'breaking', '1.0.0', false],
  ])('from %s with a change of the tier %s, says of %s that it is enough: %s', (published, tier, next, isReached) =>
  {
    expect(findRaise(published, [tier], next).least.isReached).toBe(isReached);
  });

  it('says of 0.0.3 after 0.0.3-rc.1 that it is enough but where the unknown change breaks callers', () =>
  {
    const raise = findRaise('0.0.3-rc.1', ['unknown'], '0.0.3');

    expect([raise.least.isReached, raise.most.isReached]).toEqual([true, false]);
  });
});

describe('isRaiseCertain', () =>
{
  it.each<[string, ContractChangeTier[], string, string, boolean]>([
    ['1.2.3', ['breaking', 'unknown'], 'major 2.0.0', 'major 2.0.0', true],
    ['1.2.3', ['unknown'], 'patch 1.2.4', 'major 2.0.0', false],
    ['0.0.3', ['unknown'], 'patch 0.0.4', 'patch 0.0.4', true],
    // One level, two versions.
    ['0.0.3-rc.1', ['unknown'], 'patch 0.0.3', 'patch 0.0.4', false],
    ['1.3.0-rc.1', ['unknown'], 'patch 1.3.0', 'major 2.0.0', false],
    ['2.0.0-rc.1', ['unknown', 'added'], 'major 2.0.0', 'major 3.0.0', false],
    // Neither version exists, and the levels still differ.
    [`${VERSION_PART_MAX}.${VERSION_PART_MAX}.${VERSION_PART_MAX}`, ['unknown'], 'patch none', 'major none', false],
    [`${VERSION_PART_MAX}.${VERSION_PART_MAX}.${VERSION_PART_MAX}`, ['weaker'], 'major none', 'major none', true],
  ])('of %s with the changes %j, from %s to %s, says %s', (published, tiers, least, most, isCertain) =>
  {
    const raise = findRaise(published, tiers);

    expect(formatTarget(raise.least)).toBe(least);
    expect(formatTarget(raise.most)).toBe(most);
    expect(isRaiseCertain(raise)).toBe(isCertain);
  });
});
