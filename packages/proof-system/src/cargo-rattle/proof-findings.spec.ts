import type { CrateFinding, ProveEnd, ProveFindings } from './prove-report.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { buildRefusedFindings } from './proof-findings.ts';
import { KEPT_GOAL_MAX_COUNT } from './prove-report.ts';
import { specProvedEnd } from './spec-project.fixtures.ts';

const baseName = packageNameSchema.parse('acme__base');

const refusedEnd: ProveEnd = { ...specProvedEnd, verdict: 'refused', exit_status: 101 };

const place = { path: 'src/lib.rt', line: 4, column: 5 };

const buildFindings = (entries: CrateFinding[], goalCount: number): ProveFindings =>
{
  return {
    findingsByPackage: new Map([[baseName, { entries: entries, goalCount: goalCount }]]),
    errorLineCount: 0,
    takenCrateNames: [],
  };
};

describe('buildRefusedFindings', () =>
{
  it.each<{ finding: CrateFinding; proofName: string | null; isRefusal: boolean; }>([
    {
      finding: { kind: 'goal', message: 'open', place: place, declaration: 'volume', isTimedOut: false, details: {} },
      proofName: 'volume',
      isRefusal: true,
    },
    {
      finding: {
        kind: 'goal',
        message: 'given up',
        place: place,
        declaration: 'volume',
        isTimedOut: true,
        details: {},
      },
      proofName: 'volume',
      isRefusal: false,
    },
    { finding: { kind: 'rejection', message: 'no such name', place: place }, proofName: null, isRefusal: true },
    { finding: { kind: 'unread-include', message: 'no file', place: place }, proofName: null, isRefusal: false },
    {
      finding: { kind: 'unsupported-setting', message: 'not yet', place: place, settingName: 'language-feature' },
      proofName: null,
      isRefusal: false,
    },
    {
      finding: { kind: 'foreign-call', message: 'foreign', place: null, foreignFunctionName: 'acme__base::getpid' },
      proofName: null,
      isRefusal: false,
    },
    { finding: { kind: 'undecided', message: 'compiler bug', place: null }, proofName: null, isRefusal: false },
  ])('says of a finding of the kind $finding.kind whether it refuses the code: $isRefusal', (testCase) =>
  {
    expect(buildRefusedFindings(buildFindings([testCase.finding], 1), refusedEnd)).toEqual({
      entries: [{
        crateName: baseName,
        message: testCase.finding.message,
        place: testCase.finding.place,
        proofName: testCase.proofName,
        isRefusal: testCase.isRefusal,
      }],
      isComplete: true,
    });
  });

  it.each([
    { title: 'the tool found more errors than it lists', goalCount: 0, errorsFound: 140 },
    { title: 'a package has more goals than the report keeps', goalCount: KEPT_GOAL_MAX_COUNT + 1, errorsFound: null },
  ])('says that some are missing where $title', (testCase) =>
  {
    const end = { ...refusedEnd, errors_found: testCase.errorsFound };

    expect(buildRefusedFindings(buildFindings([], testCase.goalCount), end).isComplete).toBe(false);
  });
});
