import { describe, expect, it } from 'vitest';

import { formatCheckerLogLine } from './log.ts';

describe('formatCheckerLogLine', () =>
{
  it('writes one JSON object of the time, the run, the event, and the facts on one line', () =>
  {
    const line = formatCheckerLogLine({
      timeMs: Date.UTC(2026, 11, 21, 9, 30),
      runId: 'run-7f3a',
      event: 'prover-stderr',
      facts: { line: 'first\nsecond' },
    });

    expect(line).toBe(
      '{"time":"2026-12-21T09:30:00.000Z","runId":"run-7f3a","event":"prover-stderr","line":"first\\nsecond"}\n',
    );
  });

  it('writes a runId of null outside a check', () =>
  {
    const line = formatCheckerLogLine({
      timeMs: 0,
      runId: null,
      event: 'environment-invalid',
      facts: { variableNames: ['AWS_REGION'] },
    });

    expect(line).toBe(
      '{"time":"1970-01-01T00:00:00.000Z","runId":null,"event":"environment-invalid","variableNames":["AWS_REGION"]}\n',
    );
  });
});
