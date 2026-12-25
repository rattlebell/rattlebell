import { describe, expect, it } from 'vitest';

import type { LearnedConflicts, MendingVersions, OpenVersions } from './learned-conflicts.ts';
import type { VersionSet } from './version-set.ts';

import { packageNameSchema } from '@rattlebell/contract/names';

import { findLearnedConflict, isConflictStanding, learnConflict } from './learned-conflicts.ts';

type SpecConflict = {
  mendingVersions: MendingVersions;
};

const array = packageNameSchema.parse('array');
const map = packageNameSchema.parse('map');
const text = packageNameSchema.parse('text');

const older: VersionSet = 0b01n;
const newer: VersionSet = 0b10n;
const both: VersionSet = 0b11n;
const none: VersionSet = 0b00n;

// Array and map stand at their newer versions together in no graph.
const buildConflict = (): SpecConflict =>
{
  return { mendingVersions: new Map([[array, older], [map, older]]) };
};

describe('isConflictStanding', () =>
{
  it.each<{ title: string; openVersions: OpenVersions; isStanding: boolean; }>([
    {
      title: 'stands where no name is left a version that mends it',
      openVersions: new Map([[array, newer], [map, newer]]),
      isStanding: true,
    },
    {
      title: 'does not stand where one name can still take such a version',
      openVersions: new Map([[array, newer], [map, both]]),
      isStanding: false,
    },
    {
      title: 'does not stand where the graph does not require one of the names',
      openVersions: new Map([[array, newer]]),
      isStanding: false,
    },
  ])('$title', ({ openVersions, isStanding }) =>
  {
    expect(isConflictStanding(openVersions, buildConflict().mendingVersions)).toBe(isStanding);
  });

  it('needs a name in the graph that no version of it mends', () =>
  {
    const mendingVersions: MendingVersions = new Map([[array, none]]);

    expect(isConflictStanding(new Map(), mendingVersions)).toBe(false);
    expect(isConflictStanding(new Map([[array, both]]), mendingVersions)).toBe(true);
  });
});

describe('findLearnedConflict', () =>
{
  it('finds a conflict again whichever of its names changes last', () =>
  {
    const learned: LearnedConflicts<SpecConflict> = new Map();
    const conflict = buildConflict();

    learnConflict({ learned: learned, openVersions: new Map([[array, both], [map, both]]), conflict: conflict });

    const besideArray: OpenVersions = new Map([[array, newer], [map, both]]);
    const besideMap: OpenVersions = new Map([[array, both], [map, newer]]);
    const besideBoth: OpenVersions = new Map([[array, newer], [map, newer]]);

    expect(findLearnedConflict({ learned: learned, openVersions: besideArray, changedNames: [array] })).toBeNull();
    expect(findLearnedConflict({ learned: learned, openVersions: besideBoth, changedNames: [map] })).toBe(conflict);
    expect(findLearnedConflict({ learned: learned, openVersions: besideMap, changedNames: [map] })).toBeNull();
    expect(findLearnedConflict({ learned: learned, openVersions: besideBoth, changedNames: [array] })).toBe(conflict);
  });

  it('finds nothing while a further name can mend the conflict', () =>
  {
    const learned: LearnedConflicts<SpecConflict> = new Map();
    const conflict: SpecConflict = { mendingVersions: new Map([[array, older], [map, older], [text, older]]) };

    learnConflict({ learned: learned, openVersions: new Map(), conflict: conflict });

    const openVersions: OpenVersions = new Map([[array, newer], [map, newer], [text, both]]);

    expect(findLearnedConflict({ learned: learned, openVersions: openVersions, changedNames: [array, map] }))
      .toBeNull();
  });

  it('keeps the conflicts beside the one it finds', () =>
  {
    const learned: LearnedConflicts<SpecConflict> = new Map();
    const arrayConflict: SpecConflict = { mendingVersions: new Map([[array, older]]) };
    const olderArrayConflict: SpecConflict = { mendingVersions: new Map([[array, newer]]) };
    const openVersions: OpenVersions = new Map([[array, both]]);

    learnConflict({ learned: learned, openVersions: openVersions, conflict: arrayConflict });
    learnConflict({ learned: learned, openVersions: openVersions, conflict: olderArrayConflict });

    const besideNewer: OpenVersions = new Map([[array, newer]]);
    const besideOlder: OpenVersions = new Map([[array, older]]);

    expect(findLearnedConflict({ learned: learned, openVersions: besideNewer, changedNames: [array] }))
      .toBe(arrayConflict);
    expect(findLearnedConflict({ learned: learned, openVersions: besideOlder, changedNames: [array] }))
      .toBe(olderArrayConflict);
  });

  it('knows no conflict that stood already where it was learned', () =>
  {
    const learned: LearnedConflicts<SpecConflict> = new Map();
    const openVersions: OpenVersions = new Map([[array, newer], [map, newer]]);

    learnConflict({ learned: learned, openVersions: openVersions, conflict: buildConflict() });

    expect(findLearnedConflict({ learned: learned, openVersions: openVersions, changedNames: [array, map] }))
      .toBeNull();
  });
});
