import type { ContractChangeTier } from '@rattlebell/contracts-comparison/contract-change';

import { describe, expect, it } from 'vitest';

import type { ReviewedPackage } from './contract-review.ts';

import { toSpecVersion } from '../../testing/dependency-commands.ts';
import {
  buildSpecLostClause,
  buildSpecReviewedPackage,
  buildSpecUncomparedPackage,
} from './contract-review.fixtures.ts';
import { isVersionLeftOut, isWeakerMove } from './contract-review.ts';

const move = { name: 'json', previousVersion: '1.0.0', version: '1.1.0' };

describe('isWeakerMove', () =>
{
  it.each<{ tiers: ContractChangeTier[]; isWeaker: boolean; }>([
    { tiers: [], isWeaker: false },
    { tiers: ['note', 'added'], isWeaker: false },
    { tiers: ['unknown', 'added'], isWeaker: true },
    { tiers: ['weaker'], isWeaker: true },
    { tiers: ['breaking'], isWeaker: true },
  ])('answers $isWeaker for changes of the tiers $tiers', ({ tiers, isWeaker }) =>
  {
    const changes = tiers.map((tier) => buildSpecLostClause('json::parse', tier));

    expect(isWeakerMove(buildSpecReviewedPackage(move, changes))).toBe(isWeaker);
  });

  it('takes a move nobody could compare as weaker', () =>
  {
    expect(isWeakerMove(buildSpecUncomparedPackage(move))).toBe(true);
  });
});

describe('isVersionLeftOut', () =>
{
  const listLeftOut = (reviewed: ReviewedPackage): string[] =>
  {
    return ['1.0.0', '1.1.0', '1.2.0'].filter((version) => isVersionLeftOut(reviewed, toSpecVersion(version)));
  };

  it('answers for the version of the entry alone, compared or not', () =>
  {
    expect(listLeftOut(buildSpecReviewedPackage(move, []))).toEqual(['1.1.0']);
    expect(listLeftOut(buildSpecUncomparedPackage(move))).toEqual(['1.1.0']);
  });

  it('answers for every version but the locked one where that one has no contracts', () =>
  {
    const reviewed = buildSpecUncomparedPackage(move, { versionWithoutContracts: toSpecVersion('1.0.0') });

    expect(listLeftOut(reviewed)).toEqual(['1.1.0', '1.2.0']);
  });
});
