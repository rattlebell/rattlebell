import { expect, it } from 'vitest';

import { getTryBound } from './try-bound.ts';

it.each([
  { baseProofSeconds: 3, leftSeconds: 600, bound: { timeoutSeconds: 60, isCutByRun: false } },
  { baseProofSeconds: 12.3, leftSeconds: 600, bound: { timeoutSeconds: 62, isCutByRun: false } },
  { baseProofSeconds: 3, leftSeconds: 60, bound: { timeoutSeconds: 60, isCutByRun: false } },
  { baseProofSeconds: 3, leftSeconds: 59.9, bound: { timeoutSeconds: 59, isCutByRun: true } },
  { baseProofSeconds: 3, leftSeconds: 1, bound: { timeoutSeconds: 1, isCutByRun: true } },
  { baseProofSeconds: 3, leftSeconds: 0.9, bound: null },
])('bounds a try by a proof of $baseProofSeconds s with $leftSeconds s left', ({ bound, ...params }) =>
{
  expect(getTryBound(params)).toEqual(bound);
});
