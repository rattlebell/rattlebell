import type { PackageListing } from '@rattlebell/contract/routes/packages';
import type { SpecAnsweredVersion } from '@rattlebell/resolver/range-judgment.fixtures';

import { packageListingSchema } from '@rattlebell/contract/routes/packages';
import { SPEC_NOW } from '@rattlebell/resolver/range-judgment.fixtures';
import { describe, expect, it } from 'vitest';

import type { NameChoice, RangeChoice } from './completion-choices.ts';

import { listNameChoices, listRangeChoices } from './completion-choices.ts';
import { buildSpecAnswer } from './judged-entries.fixtures.ts';
import { planRangeCompletion } from './lookup-plan.ts';
import { getCursorAtBar, readTextAtBar } from './manifest-cursors.fixtures.ts';

const buildListing = (name: string, description = 'A package.'): PackageListing =>
{
  return packageListingSchema.parse({
    name: name,
    owner: 'acme',
    description: description,
    latestVersion: '1.0.0',
    latestVersionCheckState: 'accepted',
    updatedAt: '2026-01-01T00:00:00.000Z',
    weeklyDownloads: 0,
  });
};

const completeNames = (textWithBar: string, listings: PackageListing[]): NameChoice[] =>
{
  return listNameChoices({
    listings: listings,
    entries: readTextAtBar(textWithBar).reading.entries,
    cursor: getCursorAtBar(textWithBar, 'name'),
  });
};

describe('listNameChoices', () =>
{
  const listings = ['a', 'b', 'c', 'd', 'e'].map((name) => buildListing(name));

  it.each([
    {
      title: 'the names of the three lists but the one under the cursor',
      text:
        '{ "dependencies": { "a|": "1.0.0" }, "unsafeDependencies": { "b": "1.0.0" }, "failedProofDependencies": { "c": "1.0.0" }, "overrides": { "d": "1.0.0" } }',
      names: ['a', 'd', 'e'],
    },
    {
      title: 'the names of overrides alone for a cursor there',
      text: '{ "dependencies": { "a": "1.0.0" }, "overrides": { "b": "1.0.0", "c|" } }',
      names: ['a', 'c', 'd', 'e'],
    },
  ])('leaves out $title', ({ text, names }) =>
  {
    expect(completeNames(text, listings).map((choice) => choice.name)).toEqual(names);
  });

  it('gives the display name and the description as one line', () =>
  {
    expect(completeNames('{ "dependencies": {|} }', [buildListing('acme__http', ' An HTTP\n\u202Eparser. ')])).toEqual([
      { name: 'acme__http', displayName: '@acme/http', description: 'An HTTP parser.' },
    ]);
  });
});

const completeRanges = (textWithBar: string, versions: SpecAnsweredVersion[]): RangeChoice[] =>
{
  const cursor = getCursorAtBar(textWithBar, 'range');
  const lookup = planRangeCompletion(readTextAtBar(textWithBar).reading, cursor);

  if (lookup === null)
  {
    throw new Error(`Nothing is completed in ${textWithBar}.`);
  }

  return listRangeChoices({ cursor: cursor, lookup: lookup, answer: buildSpecAnswer(versions), now: SPEC_NOW });
};

const listOffered = (choices: RangeChoice[]): string[] =>
{
  return choices.map((choice) => `${choice.version} ${choice.refusalText === null ? 'taken' : 'held back'}`);
};

describe('listRangeChoices', () =>
{
  it('offers the candidates first, then those held back, each newest first with its prereleases last', () =>
  {
    const versions: SpecAnsweredVersion[] = [
      { version: '1.0.0' },
      { version: '1.10.0' },
      { version: '1.9.0' },
      { version: '2.0.0-rc.1' },
      { version: '3.0.0', platform: 'refused' },
      { version: '4.0.0', platform: 'pending' },
      { version: '5.0.0-rc.1', platform: 'pending' },
      { version: '6.0.0', yankedFor: 'Broken.' },
      { version: '7.0.0', isUnpublished: true },
    ];
    const choices = completeRanges('{ "dependencies": { "acme__http": "|" } }', versions);

    expect(listOffered(choices)).toEqual([
      '1.10.0 taken',
      '1.9.0 taken',
      '1.0.0 taken',
      '2.0.0-rc.1 taken',
      '4.0.0 held back',
      '3.0.0 held back',
      '5.0.0-rc.1 held back',
    ]);
    expect(choices.find((choice) => choice.version === '3.0.0')?.refusalText).toBe('the platform refused its proof');
  });

  const waivableVersions: SpecAnsweredVersion[] = [
    { version: '1.0.0' },
    { version: '2.0.0', platform: 'not-checked' },
    { version: '3.0.0', platform: 'refused' },
  ];

  it.each([
    { member: '"dependencies": { "acme__http": "|" }', offered: ['1.0.0 taken', '3.0.0 held back', '2.0.0 held back'] },
    {
      member: '"unsafeDependencies": { "acme__http": "x|" }',
      offered: ['1.0.0 taken', '2.0.0 taken', '3.0.0 held back'],
    },
    {
      member: '"failedProofDependencies": { "acme__http": "1.0.0|" }',
      offered: ['1.0.0 taken', '2.0.0 taken', '3.0.0 taken'],
    },
    {
      member: '"overrides": { "acme__http": "|" }',
      offered: ['1.0.0 taken', '3.0.0 held back', '2.0.0 held back'],
    },
    {
      member: '"unsafeDependencies": { "acme__http": "*" }, "overrides": { "acme__http": "|" }',
      offered: ['1.0.0 taken', '2.0.0 taken', '3.0.0 held back'],
    },
    {
      member: '"unsafeDependencies": { "acme__http": "*" }, "dependencies": { "acme__http": "|" }',
      offered: ['1.0.0 taken', '3.0.0 held back', '2.0.0 held back'],
    },
  ])('judges by the list of the cursor in $member', ({ member, offered }) =>
  {
    expect(listOffered(completeRanges(`{ ${member} }`, waivableVersions))).toEqual(offered);
  });

  it.each([
    { list: 'dependencies', typed: '', rangeText: '^1.2.0' },
    { list: 'dependencies', typed: '1', rangeText: '^1.2.0' },
    { list: 'dependencies', typed: '^', rangeText: '^1.2.0' },
    { list: 'unsafeDependencies', typed: '~1', rangeText: '~1.2.0' },
    { list: 'overrides', typed: '>=1.', rangeText: '>=1.2.0' },
    { list: 'failedProofDependencies', typed: '^1', rangeText: '1.2.0' },
  ])('writes $rangeText for "$typed" in $list', ({ list, typed, rangeText }) =>
  {
    const choices = completeRanges(`{ "${list}": { "acme__http": "${typed}|" } }`, [{ version: '1.2.0' }]);

    expect(choices.map((choice) => choice.rangeText)).toEqual([rangeText]);
  });

  it('offers the caret range of 1.0.0 and the version alone of the largest one beside it', () =>
  {
    const choices = completeRanges('{ "dependencies": { "acme__http": "|" } }', [
      { version: '1.0.0' },
      { version: '9007199254740991.0.0', platform: 'refused' },
    ]);

    expect(choices.map((choice) => choice.rangeText)).toEqual(['^1.0.0', '9007199254740991.0.0']);
  });

  it('writes the version alone for a typed ~ before the largest minor version', () =>
  {
    const choices = completeRanges('{ "unsafeDependencies": { "acme__http": "~|" } }', [
      { version: '0.9007199254740991.0' },
    ]);

    expect(choices.map((choice) => choice.rangeText)).toEqual(['0.9007199254740991.0']);
  });
});
