import { describe, expect, it } from 'vitest';

import type { BisectOutcome } from './bisect-result.ts';
import type { BisectPlan } from './changes.ts';
import type { BisectEnd, BisectEndFound } from './search.ts';

import {
  buildSpecBisectResult,
  buildSpecCulprit,
  buildSpecCulpritPackage,
  buildSpecFoundOutcome,
  buildSpecReplacedStart,
} from './bisect-result.fixtures.ts';
import { bisectEndToOutcome, getBisectExitStatus, listChangeNames } from './bisect-result.ts';
import { specBisectPlan } from './bisect.fixtures.ts';

const planWithReplacedStart: BisectPlan = {
  ...specBisectPlan,
  replacedStarts: [buildSpecReplacedStart(['json', '0.9.0', '1.0.0'], null)],
};

describe('listChangeNames', () =>
{
  it('names every package of the changes', () =>
  {
    expect(listChangeNames(specBisectPlan, [0, 1])).toEqual(['http', 'json', 'yaml']);
    expect(listChangeNames(specBisectPlan, [])).toEqual([]);
  });
});

describe('bisectEndToOutcome', () =>
{
  it.each<{ end: Exclude<BisectEnd, BisectEndFound>; outcome: object; replacedOutcome: object; }>([
    {
      end: { kind: 'nothing-broken' },
      outcome: { kind: 'nothing-broken' },
      replacedOutcome: { kind: 'nothing-broken' },
    },
    {
      end: { kind: 'current-unanswered' },
      outcome: { kind: 'current-unanswered' },
      replacedOutcome: { kind: 'current-unanswered' },
    },
    {
      end: { kind: 'base-refused' },
      outcome: { kind: 'project', hasMovedPackages: true },
      replacedOutcome: { kind: 'earlier-unreachable' },
    },
    {
      end: { kind: 'earlier-unanswered' },
      outcome: { kind: 'earlier-unanswered' },
      replacedOutcome: { kind: 'earlier-unanswered' },
    },
    {
      end: { kind: 'changes-unanswered', indexes: [1] },
      outcome: { kind: 'packages-unanswered', names: ['yaml'] },
      replacedOutcome: { kind: 'packages-unanswered', names: ['yaml'] },
    },
  ])('reads $end.kind without and with a replaced start', ({ end, outcome, replacedOutcome }) =>
  {
    expect(bisectEndToOutcome(specBisectPlan, end)).toEqual(outcome);
    expect(bisectEndToOutcome(planWithReplacedStart, end)).toEqual(replacedOutcome);
  });

  it('says that no package moved where the plan holds no change', () =>
  {
    expect(bisectEndToOutcome({ changes: [], replacedStarts: [], leftOut: [] }, { kind: 'base-refused' }))
      .toEqual({ kind: 'project', hasMovedPackages: false });
  });
});

describe('getBisectExitStatus', () =>
{
  const culprit = buildSpecCulprit([buildSpecCulpritPackage(['json', '1.0.0', '2.0.0'])]);

  it.each<{ outcome: BisectOutcome; status: number; }>([
    { outcome: { kind: 'nothing-broken' }, status: 0 },
    { outcome: buildSpecFoundOutcome([culprit]), status: 2 },
    { outcome: { kind: 'current-unanswered' }, status: 3 },
    { outcome: { kind: 'earlier-unanswered' }, status: 3 },
    { outcome: { kind: 'earlier-unreachable' }, status: 3 },
    { outcome: { kind: 'packages-unanswered', names: [] }, status: 3 },
    { outcome: { kind: 'project', hasMovedPackages: true }, status: 4 },
    { outcome: { kind: 'interrupted' }, status: 130 },
  ])('answers $status for $outcome.kind', ({ outcome, status }) =>
  {
    expect(getBisectExitStatus(buildSpecBisectResult(outcome))).toBe(status);
  });
});
