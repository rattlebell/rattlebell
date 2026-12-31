import { describe, expect, it } from 'vitest';

import { packageScoreReadingSchema } from './package-scores.ts';

const scoredReading = {
  state: 'scored',
  version: '1.2.3',
  score: 87,
  scoreTenths: 874,
  measuredAt: '2026-01-01T00:00:00.000Z',
  dimensions: [
    { dimension: 'never-panics', level: 'perfect' },
    { dimension: 'result-determined', level: 'undecided' },
  ],
  contractCoverage: 'almost-perfect',
  trustBase: 'nothing-assumed',
  misleadingContracts: 'none-found',
  stability: 'first-version',
};

describe('packageScoreReadingSchema', () =>
{
  it.each([
    scoredReading,
    { state: 'no-public-functions', version: '1.2.3' },
    { state: 'not-scored' },
  ])('reads a package that is $state', (reading) =>
  {
    expect(packageScoreReadingSchema.parse(reading)).toEqual(reading);
  });

  it('passes over a dimension it does not know, such as one the registry no longer asks for', () =>
  {
    const reading = {
      ...scoredReading,
      dimensions: [
        { dimension: 'no-effects', level: 'good' },
        { dimension: 'never-sleeps', level: 'deep' },
        ...scoredReading.dimensions,
      ],
    };

    expect(packageScoreReadingSchema.parse(reading)).toEqual(scoredReading);
  });

  it.each([0, 100])('takes the score %d', (score) =>
  {
    expect(packageScoreReadingSchema.safeParse({ ...scoredReading, score: score }).success).toBe(true);
  });

  it.each([-1, 101, 87.5, null])('refuses the score %j', (score) =>
  {
    expect(packageScoreReadingSchema.safeParse({ ...scoredReading, score: score }).success).toBe(false);
  });

  it.each([
    { dimensions: [{ dimension: 'never-panics', level: 'excellent' }] },
    { contractCoverage: 'stable' },
    { trustBase: 'good' },
    { misleadingContracts: 'nothing-assumed' },
    { stability: 'undecided' },
  ])('refuses %j, which names a value its list does not hold', (fields) =>
  {
    expect(packageScoreReadingSchema.safeParse({ ...scoredReading, ...fields }).success).toBe(false);
  });
});
