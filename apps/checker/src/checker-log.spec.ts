import { describe, expect, it } from 'vitest';

import { createCheckerLog, formatCheckerLogLine } from './checker-log.ts';

describe('formatCheckerLogLine', () =>
{
  it('writes one JSON object of the time, the run, the event, and the facts on one line', () =>
  {
    const line = formatCheckerLogLine({
      timeMs: Date.UTC(2026, 11, 21, 9, 30),
      runId: 'run-7f3a',
      event: 'command-stderr',
      facts: { command: 'bell install --json', line: 'first\nsecond' },
    });

    expect(line).toBe(
      '{"time":"2026-12-21T09:30:00.000Z","runId":"run-7f3a","event":"command-stderr","command":"bell install --json","line":"first\\nsecond"}\n',
    );
  });
});

describe('createCheckerLog', () =>
{
  it('writes each entry with the clock and the run it was created with', () =>
  {
    const lines: string[] = [];
    const log = createCheckerLog({
      runId: null,
      now: () => 0,
      writeLine: (line) =>
      {
        lines.push(line);
      },
    });

    log('environment-invalid', { variableNames: ['AWS_REGION'] });

    expect(lines).toEqual([
      '{"time":"1970-01-01T00:00:00.000Z","runId":null,"event":"environment-invalid","variableNames":["AWS_REGION"]}\n',
    ]);
  });
});
