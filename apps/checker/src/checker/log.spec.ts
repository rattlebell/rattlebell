import type { CheckerLogEvent, CheckerLogFacts } from './log.ts';

import { describe, expect, it } from 'vitest';

import { createPrivateCheckLog, formatCheckerLogLine } from './log.ts';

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

describe('createPrivateCheckLog', () =>
{
  it.each<{ event: CheckerLogEvent; facts: CheckerLogFacts; kept: CheckerLogFacts | null; }>([
    { event: 'run-started', facts: { name: 'acme__parser', version: '1.4.0' }, kept: {} },
    { event: 'step-ended', facts: { step: 'proof', durationMs: 5 }, kept: { step: 'proof', durationMs: 5 } },
    { event: 'check-answered', facts: { state: 'refused', cause: 'goals' }, kept: { state: 'refused' } },
    { event: 'result-saved', facts: { state: 'accepted' }, kept: { state: 'accepted' } },
    { event: 'result-not-saved', facts: { reason: 'AccessDenied' }, kept: { reason: 'AccessDenied' } },
    { event: 'toolchain-not-listed', facts: { reason: 'no such' }, kept: { reason: 'no such' } },
    {
      event: 'checker-user-invalid',
      facts: { userName: 'checker', reason: 'not-found' },
      kept: { userName: 'checker', reason: 'not-found' },
    },
    {
      event: 'storage-unavailable',
      facts: { failure: 'caller-unknown', reason: 'AccessDenied' },
      kept: { failure: 'caller-unknown', reason: 'AccessDenied' },
    },
    { event: 'step-ended', facts: { step: 'proof', name: 'acme__parser' }, kept: { step: 'proof' } },
    { event: 'crate-list-stderr', facts: { line: 'the name acme__parser' }, kept: null },
    { event: 'prover-stderr', facts: { line: 'a line of source' }, kept: null },
    { event: 'check-undecided', facts: { reason: 'a line of source' }, kept: null },
    { event: 'program-not-saved', facts: { name: 'serve', reason: 'AccessDenied' }, kept: null },
    { event: 'artifact-entry-not-saved', facts: { reason: 'the list leaves out acme__parser' }, kept: {} },
    { event: 'entry-left-out', facts: { name: 'acme__grammar', version: '0.3.0', reason: 'no room' }, kept: {} },
    { event: 'entry-hash-mismatch', facts: { name: 'acme__grammar', reason: 'acme__grammar.rti' }, kept: {} },
    { event: 'entries-taken', facts: { packages: ['acme__grammar'], count: 1 }, kept: { count: 1 } },
    { event: 'built-crate-mismatch-reported', facts: { reason: 'acme__grammar.rti' }, kept: {} },
    {
      event: 'proof-discarded',
      facts: { state: 'refused', cause: 'source-rejected', reason: 'a line of source' },
      kept: {},
    },
  ])('keeps $kept of $event with $facts', ({ event, facts, kept }) =>
  {
    const logged: unknown[] = [];

    createPrivateCheckLog((loggedEvent, loggedFacts) =>
    {
      logged.push([loggedEvent, loggedFacts]);
    })(event, facts);

    expect(logged).toEqual(kept === null ? [] : [[event, kept]]);
  });
});
