import { describe, expect, it } from 'vitest';

import { getCheckBudgetSeconds, getCheckerCommandTimeout, getPlatformCheckDeadlineMs } from './check-deadline.ts';

const STARTED_AT_MS = 1_800_000_000_000;

describe('getPlatformCheckDeadlineMs', () =>
{
  it('adds the timeout of the check to the start of the runner', () =>
  {
    expect(getPlatformCheckDeadlineMs({ startedAtMs: STARTED_AT_MS, timeoutSeconds: 3600 })).toBe(
      STARTED_AT_MS + 3_600_000,
    );
  });
});

describe('getCheckBudgetSeconds', () =>
{
  it.each([
    { secondsLeft: 3600, budgetSeconds: 3550 },
    { secondsLeft: 100.9, budgetSeconds: 50 },
    { secondsLeft: 51, budgetSeconds: 1 },
  ])('leaves bell check $budgetSeconds s of $secondsLeft s left', (testCase) =>
  {
    const budgetSeconds = getCheckBudgetSeconds({
      deadlineMs: STARTED_AT_MS + testCase.secondsLeft * 1000,
      nowMs: STARTED_AT_MS,
    });

    expect(budgetSeconds).toBe(testCase.budgetSeconds);
  });

  it.each([50.9, 50, 0, -10])('answers null for %s s left', (secondsLeft) =>
  {
    expect(getCheckBudgetSeconds({ deadlineMs: STARTED_AT_MS + secondsLeft * 1000, nowMs: STARTED_AT_MS })).toBeNull();
  });
});

describe('getCheckerCommandTimeout', () =>
{
  it('lands the SIGKILL 30 s before the deadline', () =>
  {
    const timeout = getCheckerCommandTimeout({ deadlineMs: STARTED_AT_MS + 600_000, nowMs: STARTED_AT_MS });

    expect(timeout).toEqual({ afterMs: 568_000, graceMs: 2000 });
  });

  it.each([32_000, 30_000, 0])('answers null for %s ms left before the deadline', (msLeft) =>
  {
    expect(getCheckerCommandTimeout({ deadlineMs: STARTED_AT_MS + msLeft, nowMs: STARTED_AT_MS })).toBeNull();
  });

  it('answers a timeout for a hard stop a moment past the grace', () =>
  {
    expect(getCheckerCommandTimeout({ deadlineMs: STARTED_AT_MS + 32_001, nowMs: STARTED_AT_MS })).toEqual({
      afterMs: 1,
      graceMs: 2000,
    });
  });
});
