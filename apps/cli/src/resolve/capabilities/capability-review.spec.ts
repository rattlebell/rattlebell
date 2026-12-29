import { describe, expect, it } from 'vitest';

import type { CapabilityReading } from '@rattlebell/contract/capabilities';
import type { BellError } from '@rattlebell/contract/errors';

import type { CapabilityReview, ReviewedGraph } from './capability-review.ts';

import { listLockedRegistryVersions } from '../../lib/locked-packages.ts';
import { buildSpecReading, buildSpecReadings, specUnreadError } from '../../testing/capability-readings.ts';
import { toSpecName } from '../../testing/dependency-commands.ts';
import { buildSpecAppLockfile, buildSpecRegistryEntry } from '../../testing/project-crates.ts';
import { buildCapabilityReview } from './capability-review.ts';

type SpecHeldJson = {
  // Left out, the project held none.
  entry?: Record<string, unknown>;
  reading?: CapabilityReading | BellError;
  isProved?: boolean;
};

const buildGraph = (held: SpecHeldJson): ReviewedGraph =>
{
  return {
    readings: buildSpecReadings(held.reading === undefined ? {} : { json: held.reading }),
    provedNames: new Set(held.isProved === false ? [] : [toSpecName('json')]),
  };
};

const reviewJson = (previous: SpecHeldJson, next: Omit<SpecHeldJson, 'entry'>): CapabilityReview =>
{
  return buildCapabilityReview({
    versions: listLockedRegistryVersions(buildSpecAppLockfile({ json: buildSpecRegistryEntry([], '1.5.0') })),
    previous: {
      ...buildGraph(previous),
      packages: buildSpecAppLockfile(previous.entry === undefined ? {} : { json: previous.entry }).packages,
    },
    next: buildGraph(next),
  });
};

const quietJson: SpecHeldJson = {
  entry: buildSpecRegistryEntry([], '1.4.0'),
  reading: buildSpecReading('json'),
};
const reachingReading = buildSpecReading('json', ['any-io']);

describe('buildCapabilityReview', () =>
{
  it('names what a new version may do that the one before could not', () =>
  {
    expect(reviewJson(quietJson, { reading: reachingReading })).toEqual({
      gained: [{
        name: 'json',
        previousVersion: '1.4.0',
        version: '1.5.0',
        isNew: false,
        gains: [{
          capability: 'any-io',
          state: 'present',
          before: 'absent',
          functions: [{ path: 'json::reach_1', place: { path: 'src/net.rt', line: 2, column: 3 } }],
        }],
      }],
      unread: [],
    });
  });

  it.each([
    { title: 'the project did not hold', previous: {}, isNew: true },
    {
      title: 'the project held from a path, which was another package',
      previous: { entry: { source: 'path', path: '../json', dependencies: [] } },
      isNew: false,
    },
  ])('counts everything as gained of a package $title', ({ previous, isNew }) =>
  {
    expect(reviewJson(previous, { reading: reachingReading }).gained).toMatchObject([
      { previousVersion: null, isNew: isNew, gains: [{ capability: 'any-io', before: 'absent' }] },
    ]);
  });

  it('says that nobody knew before where the version before was not read', () =>
  {
    expect(reviewJson({ ...quietJson, reading: specUnreadError }, { reading: reachingReading }).gained).toMatchObject([
      { previousVersion: '1.4.0', gains: [{ capability: 'any-io', before: 'unknown' }] },
    ]);
  });

  it('warns where a proved package gives way to one without a proof', () =>
  {
    const review = reviewJson(quietJson, { reading: buildSpecReading('json'), isProved: false });

    expect(review.gained).toMatchObject([{
      gains: [
        { capability: 'any-io', state: 'unknown', reason: 'not-proved' },
        { capability: 'contract-io', state: 'unknown', reason: 'not-proved' },
      ],
    }]);
  });

  it('claims no gain of a package nobody read', () =>
  {
    expect(reviewJson(quietJson, { reading: specUnreadError })).toEqual({
      gained: [],
      unread: [{ name: 'json', error: specUnreadError }],
    });
  });

  it('says nothing of a package that may do no more than before', () =>
  {
    expect(reviewJson({ ...quietJson, reading: reachingReading }, { reading: reachingReading })).toEqual({
      gained: [],
      unread: [],
    });
  });
});
