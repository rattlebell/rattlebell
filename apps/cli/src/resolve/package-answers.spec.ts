import { describe, expect, it } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';

import { buildSpecCrateAnswer, specAcceptedAnswer, specDependencyRefusedAnswer } from '../testing/proof-system.ts';
import { isEveryPackageAccepted, isTimedOutPackage, isUnreachedPackage } from './package-answers.ts';

const timedOutAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 60 } };
const notReachedAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'not-reached' } };

describe('isEveryPackageAccepted', () =>
{
  it.each([
    { title: 'accepted packages alone', app: specAcceptedAnswer, isAccepted: true },
    { title: 'a refused package beside an accepted one', app: specDependencyRefusedAnswer, isAccepted: false },
    { title: 'an undecided package beside an accepted one', app: notReachedAnswer, isAccepted: false },
  ])('answers $isAccepted for $title', ({ app, isAccepted }) =>
  {
    const packages = [buildSpecCrateAnswer('geometry', specAcceptedAnswer), buildSpecCrateAnswer('app', app)];

    expect(isEveryPackageAccepted(packages)).toBe(isAccepted);
  });
});

describe('isUnreachedPackage and isTimedOutPackage', () =>
{
  it.each([
    { title: 'a package the run did not reach', answer: notReachedAnswer, isUnreached: true, isTimedOut: false },
    { title: 'a package the timeout stopped', answer: timedOutAnswer, isUnreached: false, isTimedOut: true },
    { title: 'an accepted package', answer: specAcceptedAnswer, isUnreached: false, isTimedOut: false },
    { title: 'a refused package', answer: specDependencyRefusedAnswer, isUnreached: false, isTimedOut: false },
  ])('tell $title apart', ({ answer, isUnreached, isTimedOut }) =>
  {
    const crate = buildSpecCrateAnswer('app', answer);

    expect(isUnreachedPackage(crate)).toBe(isUnreached);
    expect(isTimedOutPackage(crate)).toBe(isTimedOut);
  });
});
