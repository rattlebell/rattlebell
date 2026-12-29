import type { OfferedFunction } from '@rattlebell/contract/contracts-document';

import type { JudgedChange, PromiseChange, PromiseStep } from './contract-change.ts';

import { promiseSteps } from './contract-change.ts';

// The name Rattle gives a clause on the calls of the system.
export const IO_CLAUSE_NAME = 'io';

const getTerminationStep = (offered: OfferedFunction): PromiseStep<'termination'> =>
{
  if (offered.isTotal)
  {
    return 'total';
  }

  return offered.isPanicFree ? 'panic-free' : 'unpromised';
};

// A contract that did not read whole can hold a clause on IO nobody saw, so of it no-io is never said.
const getIoStep = (offered: OfferedFunction): PromiseStep<'io'> =>
{
  if (offered.isUnconfined)
  {
    return 'unconfined';
  }

  const canHaveIoClause = !offered.isComplete || offered.clauses.some((clause) => clause.name === IO_CLAUSE_NAME);

  return canHaveIoClause ? 'confined' : 'no-io';
};

const getBodyStep = (offered: OfferedFunction): PromiseStep<'body'> => offered.isAssumed ? 'assumed' : 'checked';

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

  // Between two confined ones the clauses decide, and they tell it only where both contracts read whole.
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
