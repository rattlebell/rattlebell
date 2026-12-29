import { describe, expect, it } from 'vitest';

import type { BisectPlan } from './bisect-plan.ts';
import type { BisectOutcome, Culprit } from './bisect-result.ts';
import type { BisectEndWithoutFind } from './search.ts';

import { listSpecPackagesAtVersions } from '../../testing/dependency-commands.ts';
import {
  buildSpecBisectResult,
  buildSpecCulprit,
  buildSpecCulpritPackage,
  buildSpecFoundOutcome,
  buildSpecReplacedStart,
} from './bisect-result.fixtures.ts';
import { bisectEndToOutcome, getBisectExitStatus, listChangeNames, listOpenPartnerNames } from './bisect-result.ts';
import { specBisectPlan } from './bisect.fixtures.ts';

const planWithReplacedStart: BisectPlan = {
  ...specBisectPlan,
  replacedStarts: [
    buildSpecReplacedStart({ name: 'json', earlierVersion: '0.9.0', startVersion: '1.0.0', refusal: null }),
  ],
};

describe('listChangeNames', () =>
{
  it('names every package of the changes', () =>
  {
    expect(listChangeNames(specBisectPlan, [0, 1])).toEqual(['http', 'json', 'yaml']);
    expect(listChangeNames(specBisectPlan, [])).toEqual([]);
  });
});

describe('listOpenPartnerNames', () =>
{
  it('leaves out a package that a culprit names already', () =>
  {
    const yaml = buildSpecCulpritPackage({ name: 'yaml', lastGoodVersion: '2.0.0', firstBadVersion: '1.0.0' });
    const listNames = (culprit: Culprit): string[] =>
    {
      return listOpenPartnerNames({
        plan: specBisectPlan,
        end: {
          kind: 'found',
          found: [{ index: 1, goodState: [3, 0], badState: [3, 1] }],
          openPartners: [0],
        },
        culprits: [culprit],
      });
    };

    expect(listNames(buildSpecCulprit([yaml]))).toEqual(['http', 'json']);
    expect(listNames(buildSpecCulprit([yaml], { broughtAlong: listSpecPackagesAtVersions({ json: '2.0.0' }) })))
      .toEqual(['http']);
    expect(listNames(buildSpecCulprit([
      yaml,
      buildSpecCulpritPackage({ name: 'http', lastGoodVersion: '1.0.0', firstBadVersion: '3.0.0' }),
    ]))).toEqual(['json']);
  });
});

describe('bisectEndToOutcome', () =>
{
  it.each<{ end: BisectEndWithoutFind; outcome: object; replacedOutcome: object; }>([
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
  const culprit = buildSpecCulprit([
    buildSpecCulpritPackage({ name: 'json', lastGoodVersion: '1.0.0', firstBadVersion: '2.0.0' }),
  ]);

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
