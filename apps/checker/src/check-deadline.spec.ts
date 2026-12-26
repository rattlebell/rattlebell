import { describe, expect, it } from 'vitest';

import { getCheckDeadlines, getProverTimeout } from './check-deadline.ts';

const STARTED_AT_MS = 1_800_000_000_000;

describe('getCheckDeadlines', () =>
{
  it('ends the proof 10 s before the hard stop, and that 30 s before the timeout of the check', () =>
  {
    expect(getCheckDeadlines({ startedAtMs: STARTED_AT_MS, timeoutSeconds: 3600 })).toEqual({
      proofDeadlineMs: STARTED_AT_MS + 3_560_000,
      hardStopMs: STARTED_AT_MS + 3_570_000,
    });
  });
});

describe('getProverTimeout', () =>
{
  it('lands the SIGKILL at the hard stop', () =>
  {
    expect(getProverTimeout({ hardStopMs: STARTED_AT_MS + 570_000, nowMs: STARTED_AT_MS })).toEqual({
      afterMs: 568_000,
      graceMs: 2000,
    });
  });

  it.each([2000, 0, -30_000])('answers null for %s ms left before the hard stop', (msLeft) =>
  {
    expect(getProverTimeout({ hardStopMs: STARTED_AT_MS + msLeft, nowMs: STARTED_AT_MS })).toBeNull();
  });

  it('answers a timeout for a hard stop a moment past the grace', () =>
  {
    expect(getProverTimeout({ hardStopMs: STARTED_AT_MS + 2001, nowMs: STARTED_AT_MS })).toEqual({
      afterMs: 1,
      graceMs: 2000,
    });
  });
});
