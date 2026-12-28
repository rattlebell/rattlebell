import type { CrateFinding, ProveEnd, ProveFindings } from './prove-report.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { buildRefusedFindings } from './proof-findings.ts';
import { KEPT_GOAL_MAX_COUNT } from './prove-report.ts';

const baseName = packageNameSchema.parse('acme__base');

const refusedEnd: ProveEnd = {
  reason: 'prove-finished',
  verdict: 'refused',
  exit_status: 101,
  goals: 0,
  errors: 0,
  errors_found: null,
  message: null,
  assumed: [],
  assumed_may_lack: false,
  alone: [],
};

const place = { path: 'src/lib.rt', line: 4, column: 5 };

const buildFindings = (entries: CrateFinding[], goalCount: number): ProveFindings =>
{
  return {
    crates: new Map([[baseName, { entries: entries, goalCount: goalCount }]]),
    goalLineCount: goalCount,
    errorLineCount: 0,
  };
};

describe('buildRefusedFindings', () =>
{
  it.each<{ finding: CrateFinding; functionName: string | null; isRefusal: boolean; }>([
    {
      finding: { kind: 'goal', message: 'open', place: place, declaration: 'volume', isTimedOut: false },
      functionName: 'volume',
      isRefusal: true,
    },
    {
      finding: { kind: 'goal', message: 'given up', place: place, declaration: 'volume', isTimedOut: true },
      functionName: 'volume',
      isRefusal: false,
    },
    { finding: { kind: 'rejection', message: 'no such name', place: place }, functionName: null, isRefusal: true },
    { finding: { kind: 'unread-include', message: 'no file', place: place }, functionName: null, isRefusal: false },
    {
      finding: { kind: 'unsupported-setting', message: 'not yet', place: place, settingName: 'language-feature' },
      functionName: null,
      isRefusal: false,
    },
    {
      finding: { kind: 'foreign-call', message: 'foreign', place: null, foreignFunctionName: 'acme__base::getpid' },
      functionName: null,
      isRefusal: false,
    },
    { finding: { kind: 'undecided', message: 'compiler bug', place: null }, functionName: null, isRefusal: false },
  ])('says of a finding of the kind $finding.kind whether it refuses the code: $isRefusal', (testCase) =>
  {
    expect(buildRefusedFindings(buildFindings([testCase.finding], 1), refusedEnd)).toEqual({
      entries: [{
        crateName: baseName,
        message: testCase.finding.message,
        place: testCase.finding.place,
        functionName: testCase.functionName,
        isRefusal: testCase.isRefusal,
      }],
      isComplete: true,
    });
  });

  it.each([
    { title: 'the tool found more errors than it lists', goalCount: 0, errorsFound: 140 },
    { title: 'a crate has more goals than the report keeps', goalCount: KEPT_GOAL_MAX_COUNT + 1, errorsFound: null },
  ])('says that some are missing where $title', (testCase) =>
  {
    const end = { ...refusedEnd, errors_found: testCase.errorsFound };

    expect(buildRefusedFindings(buildFindings([], testCase.goalCount), end).isComplete).toBe(false);
  });
});
