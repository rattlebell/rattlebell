import type { OfferedClause, OfferedFunction } from '@rattlebell/contract/contracts-document';

import { isIoClause } from '@rattlebell/contract/contracts-document';

import type { JudgedChange, PromiseChange, PromiseStep } from './contract-change.ts';

import { isPromisingClause } from './clause-changes.ts';
import { promiseSteps } from './contract-change.ts';

const getTerminationStep = (offered: OfferedFunction): PromiseStep<'termination'> =>
{
  if (offered.isTotal)
  {
    return 'total';
  }

  return offered.isPanicFree ? 'panic-free' : 'unpromised';
};

// Whether the clause says which IO the function may do. A `requires io` asks something of its caller instead.
export const isIoPromise = (clause: OfferedClause): boolean =>
{
  return isIoClause(clause) && isPromisingClause(clause);
};

export const hasIoPromise = (offered: OfferedFunction): boolean =>
{
  return offered.clauses.some(isIoPromise);
};

// A contract that did not read whole can hold a clause on IO nobody saw, so of it no-io is never said.
const getIoStep = (offered: OfferedFunction): PromiseStep<'io'> =>
{
  if (offered.isUnconfined)
  {
    return 'unconfined';
  }

  if (!offered.isComplete || hasIoPromise(offered))
  {
    return 'confined';
  }

  // Beside a `requires io`, a promise that is missing promises nothing.
  return offered.clauses.some(isIoClause) ? 'unconfined' : 'no-io';
};

const getBodyStep = (offered: OfferedFunction): PromiseStep<'body'> =>
{
  return offered.isAssumed ? 'assumed' : 'checked';
};

const listPromises = (before: OfferedFunction, after: OfferedFunction): PromiseChange[] =>
{
  const promises: PromiseChange[] = [
    {
      kind: 'promise-changed',
      promise: 'termination',
      before: getTerminationStep(before),
      after: getTerminationStep(after),
    },
    { kind: 'promise-changed', promise: 'body', before: getBodyStep(before), after: getBodyStep(after) },
  ];

  // Where no mark makes one unconfined the clauses decide, and they tell it only where both contracts read whole.
  if ((before.isComplete && after.isComplete) || before.isUnconfined || after.isUnconfined)
  {
    promises.push({ kind: 'promise-changed', promise: 'io', before: getIoStep(before), after: getIoStep(after) });
  }

  return promises;
};

// How many steps the promise rose, below 0 where it fell.
const getClimb = (change: PromiseChange): number =>
{
  const steps: readonly string[] = promiseSteps[change.promise];

  return steps.indexOf(change.after) - steps.indexOf(change.before);
};

export const comparePromises = (params: {
  before: OfferedFunction;
  after: OfferedFunction;
  // Two compilers read the versions, and the texts of the function say the same.
  canStemFromCompilers: boolean;
}): JudgedChange<PromiseChange>[] =>
{
  return listPromises(params.before, params.after)
    .filter((change) => getClimb(change) !== 0)
    .map((change) =>
    {
      return {
        tier: getClimb(change) > 0 ? 'added' : 'weaker',
        detail: change,
        canStemFromCompilers: params.canStemFromCompilers,
      };
    });
};
