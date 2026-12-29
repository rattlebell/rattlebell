import { describe, expect, it } from 'vitest';

import { startTimeBound, toWholeSeconds } from './time-bound.ts';

describe('startTimeBound', () =>
{
  it('counts down from the call, and below 0 once the time is over', () =>
  {
    let nowMs = 5000;
    const getLeftSeconds = startTimeBound(() => new Date(nowMs), 20);

    expect(getLeftSeconds()).toBe(20);

    nowMs += 1500;

    expect(getLeftSeconds()).toBe(18.5);

    nowMs += 20_000;

    expect(getLeftSeconds()).toBe(-1.5);
  });
});

describe('toWholeSeconds', () =>
{
  it.each([
    { leftSeconds: 18.9, wholeSeconds: 18 },
    { leftSeconds: 0.4, wholeSeconds: 1 },
    { leftSeconds: -3, wholeSeconds: 1 },
  ])('gives $wholeSeconds for $leftSeconds', (testCase) =>
  {
    expect(toWholeSeconds(testCase.leftSeconds)).toBe(testCase.wholeSeconds);
  });
});
