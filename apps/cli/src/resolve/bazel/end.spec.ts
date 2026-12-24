import { describe, expect, it } from 'vitest';

import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';

import { hasBazelEndedByItself, hasEndedByItself, isInterrupted } from './end.ts';

describe('hasEndedByItself', () =>
{
  it.each<{ end: ChildProcessEnd; endedByItself: boolean; }>([
    { end: { kind: 'exited', exitCode: 0 }, endedByItself: true },
    { end: { kind: 'exited', exitCode: 8 }, endedByItself: true },
    { end: { kind: 'exited', exitCode: 127 }, endedByItself: true },
    { end: { kind: 'exited', exitCode: 128 }, endedByItself: false },
    { end: { kind: 'exited', exitCode: 137 }, endedByItself: false },
    { end: { kind: 'killed', signal: 'SIGKILL' }, endedByItself: false },
    { end: { kind: 'timed-out', exitCode: 1 }, endedByItself: false },
  ])('answers $endedByItself for the end $end', (testCase) =>
  {
    expect(hasEndedByItself(testCase.end)).toBe(testCase.endedByItself);
  });
});

describe('hasBazelEndedByItself', () =>
{
  it.each<{ end: ChildProcessEnd; endedByItself: boolean; }>([
    { end: { kind: 'exited', exitCode: 0 }, endedByItself: true },
    { end: { kind: 'exited', exitCode: 8 }, endedByItself: false },
    { end: { kind: 'exited', exitCode: 48 }, endedByItself: true },
    { end: { kind: 'exited', exitCode: 137 }, endedByItself: false },
    { end: { kind: 'killed', signal: 'SIGKILL' }, endedByItself: false },
    { end: { kind: 'timed-out', exitCode: 1 }, endedByItself: false },
  ])('answers $endedByItself for the end $end', (testCase) =>
  {
    expect(hasBazelEndedByItself(testCase.end)).toBe(testCase.endedByItself);
  });
});

describe('isInterrupted', () =>
{
  it.each<{ end: ChildProcessEnd; interrupted: boolean; }>([
    { end: { kind: 'exited', exitCode: 1 }, interrupted: false },
    { end: { kind: 'exited', exitCode: 8 }, interrupted: false },
    { end: { kind: 'exited', exitCode: 130 }, interrupted: true },
    { end: { kind: 'exited', exitCode: 137 }, interrupted: false },
    { end: { kind: 'killed', signal: 'SIGINT' }, interrupted: true },
    { end: { kind: 'killed', signal: 'SIGKILL' }, interrupted: false },
    { end: { kind: 'timed-out', exitCode: 8 }, interrupted: false },
  ])('answers $interrupted for the end $end', (testCase) =>
  {
    expect(isInterrupted(testCase.end)).toBe(testCase.interrupted);
  });
});
