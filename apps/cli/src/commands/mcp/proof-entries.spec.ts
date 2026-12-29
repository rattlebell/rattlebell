import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { DetailedAnswer, OpenGoal } from '@rattlebell/proof-system/proof-system';

import { getJsonByteCount } from '@rattlebell/contract/json-text';
import { describe, expect, it } from 'vitest';

import {
  buildSpecCrateAnswer,
  buildSpecGoalsAnswer,
  specAcceptedAnswer,
  specDependencyRefusedAnswer,
  specDetailedGoal,
  specOpenGoal,
  specRejectedAnswer,
  specTrustingAnswer,
} from '../../testing/proof-system.ts';
import { buildProofSummary, listProofEntries, selectFunctionEntries } from './proof-entries.ts';

const buildGoal = (functionName: string): OpenGoal =>
{
  return { ...specOpenGoal, functionName: functionName };
};

const buildFieldsOf = (name: string): { name: string; version: string; } =>
{
  return { name: name, version: '1.0.0' };
};

describe('listProofEntries', () =>
{
  it('lists the goals of the project, those of the others, the packages without a proof, then the accepted ones', () =>
  {
    const entries = listProofEntries([
      buildSpecCrateAnswer('clock', specTrustingAnswer),
      buildSpecCrateAnswer('parser', specRejectedAnswer),
      buildSpecCrateAnswer('geometry', buildSpecGoalsAnswer([specOpenGoal])),
      buildSpecCrateAnswer('shapes', specDependencyRefusedAnswer),
      buildSpecCrateAnswer('app', buildSpecGoalsAnswer([specDetailedGoal, buildGoal('main')])),
    ]);

    expect(entries).toEqual([
      { ...buildFieldsOf('app'), state: 'refused', cause: 'goals-unproved', ...specDetailedGoal },
      { ...buildFieldsOf('app'), state: 'refused', cause: 'goals-unproved', ...buildGoal('main') },
      { ...buildFieldsOf('geometry'), state: 'refused', cause: 'goals-unproved', ...specOpenGoal },
      {
        ...buildFieldsOf('parser'),
        state: 'refused',
        cause: 'source-rejected',
        message: 'expected `;`',
        place: specOpenGoal.place,
      },
      {
        ...buildFieldsOf('shapes'),
        state: 'refused',
        cause: 'dependency-refused',
        dependency: buildFieldsOf('geometry'),
      },
      {
        ...buildFieldsOf('clock'),
        state: 'accepted',
        cause: 'proved',
        assumed: { functionNames: ['clock::now'], isComplete: true },
      },
    ]);
  });

  it.each<{ answer: CheckAnswer; fields: Record<string, unknown>; }>([
    {
      answer: { state: 'refused', cause: { kind: 'goals-unproved', goals: [], goalCount: 1 } },
      fields: { state: 'refused', cause: 'goals-unproved' },
    },
    {
      answer: { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 60 } },
      fields: { state: 'undecided', cause: 'timed-out', timeoutSeconds: 60 },
    },
    {
      answer: { state: 'undecided', cause: { kind: 'no-verdict', message: 'out of memory' } },
      fields: { state: 'undecided', cause: 'no-verdict', message: 'out of memory' },
    },
    {
      answer: { state: 'undecided', cause: { kind: 'not-reached' } },
      fields: { state: 'undecided', cause: 'not-reached' },
    },
    {
      answer: { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['root'] } },
      fields: { state: 'uncheckable', cause: 'setting-unsupported', settings: ['root'] },
    },
    {
      answer: { state: 'uncheckable', cause: { kind: 'foreign-call', functionNames: ['clock::now'] } },
      fields: { state: 'uncheckable', cause: 'foreign-call', functionNames: ['clock::now'] },
    },
  ])('keeps what the cause $fields.cause says', ({ answer, fields }) =>
  {
    expect(listProofEntries([buildSpecCrateAnswer('app', answer)])).toEqual([{ ...buildFieldsOf('app'), ...fields }]);
  });
});

describe('buildProofSummary', () =>
{
  it('counts the goals the proof system names no more of', () =>
  {
    const packages = [
      buildSpecCrateAnswer('geometry', buildSpecGoalsAnswer([specOpenGoal])),
      buildSpecCrateAnswer('app', buildSpecGoalsAnswer([specOpenGoal, specDetailedGoal], 130)),
    ];

    expect(buildProofSummary(packages)).toEqual({
      isEveryPackageAccepted: false,
      openGoalCount: 131,
      unlistedGoalCount: 128,
    });
  });
});

describe('selectFunctionEntries', () =>
{
  const selectOf = (params: { geometry?: DetailedAnswer; app: DetailedAnswer; name: string; }): unknown =>
  {
    return selectFunctionEntries([
      buildSpecCrateAnswer('geometry', params.geometry ?? specAcceptedAnswer),
      buildSpecCrateAnswer('app', params.app),
    ], params.name);
  };

  it('answers the goals of the function, with the number of the others', () =>
  {
    expect(selectOf({ app: buildSpecGoalsAnswer([specOpenGoal, specDetailedGoal, buildGoal('main')]), name: 'scale' }))
      .toMatchObject({
        answer: { state: 'goals-open', otherGoalCount: 2, mayLackGoals: false },
        entries: [{ name: 'app', functionName: 'scale' }],
      });
  });

  it('says that goals of the function can be missing where the proof system named only the first ones', () =>
  {
    expect(selectOf({ app: buildSpecGoalsAnswer([specOpenGoal, specDetailedGoal], 9), name: 'scale' })).toMatchObject({
      answer: { state: 'goals-open', otherGoalCount: 8, mayLackGoals: true },
    });
  });

  it('says that nothing is open once every package is accepted', () =>
  {
    expect(selectOf({ app: specTrustingAnswer, name: 'scale' })).toMatchObject({
      answer: { state: 'nothing-open' },
      entries: [],
    });
  });

  it('names the functions with goals for a name none of them has', () =>
  {
    const app = buildSpecGoalsAnswer([specOpenGoal, specDetailedGoal, specOpenGoal]);

    expect(selectOf({ app: app, name: 'scael' })).toMatchObject({
      answer: {
        state: 'no-goal-of-this-name',
        openFunctionNames: ['scale', 'midpoint'],
        openFunctionCount: 2,
        meaning: expect.stringContaining('does not show the function is proved') as unknown,
      },
      entries: [],
    });
  });

  it.each([
    { title: 'the proof system named only the first goals', geometry: buildSpecGoalsAnswer([specDetailedGoal], 2) },
    { title: 'a package has no proof for another cause', geometry: specRejectedAnswer },
    { title: 'a package is refused without one named goal', geometry: buildSpecGoalsAnswer([], 1) },
  ])('says that it does not know where $title, before it says that no goal has the name', ({ geometry }) =>
  {
    expect(selectOf({ geometry: geometry, app: buildSpecGoalsAnswer([specOpenGoal]), name: 'main' })).toMatchObject({
      answer: { state: 'not-known', openFunctionNames: expect.arrayContaining(['scale']) as unknown },
    });
  });

  it('answers the packages whose cause hides the goals', () =>
  {
    expect(selectOf({ geometry: specRejectedAnswer, app: buildSpecGoalsAnswer([specOpenGoal]), name: 'main' }))
      .toMatchObject({ entries: [{ name: 'geometry', cause: 'source-rejected' }] });
  });

  it('names no more functions than fit beside the list of an answer, and counts them all', () =>
  {
    const goals = Array.from({ length: 100 }, (_, index) => buildGoal(`${'long_name_'.repeat(8)}${index}`));
    const { answer } = selectFunctionEntries([buildSpecCrateAnswer('app', buildSpecGoalsAnswer(goals))], 'main');

    expect(getJsonByteCount(answer)).toBeLessThan(2500);
    expect(answer).toMatchObject({ state: 'no-goal-of-this-name', openFunctionCount: 100 });
  });
});
