import { describe, expect, it } from 'vitest';

import type { PlatformCheckState } from './platform-checks.ts';

import { PLATFORM_CHECK_GOAL_MAX_LENGTH } from './limits.ts';
import { getVersionPlatformCheckState, indexPlatformCheckSchema, platformCheckSchema } from './platform-checks.ts';

const RATTLE_REVISION = '0123456789abcdef0123456789abcdef01234567';

const buildChecks = (states: PlatformCheckState[]): { state: PlatformCheckState; }[] =>
{
  return states.map((state) => ({ state: state }));
};

const refusedCheck = {
  name: 'file_path',
  version: '1.2.0',
  rattle: RATTLE_REVISION,
  dependencies: { acme__strings: '0.4.1' },
  queuedAt: '2026-12-20T09:00:00.000Z',
  state: 'refused',
  finishedAt: '2026-12-20T09:12:00.000Z',
  refusal: {
    kind: 'goal-failed',
    step: 'theorem',
    goal: 'len(join(parts)) == sum(len(part) for part in parts)',
    place: { path: 'src/join.rt', line: 42, column: 7 },
  },
};

describe('getVersionPlatformCheckState', () =>
{
  it.each<[PlatformCheckState[], PlatformCheckState]>([
    [['accepted'], 'accepted'],
    [['refused'], 'refused'],
    [['refused', 'accepted'], 'refused'],
    [['accepted', 'refused'], 'accepted'],
    [['pending', 'accepted'], 'accepted'],
    [['undecided', 'refused'], 'refused'],
    [['undecided', 'pending', 'accepted'], 'accepted'],
  ])('lets the newest answer count over %j: %s', (states, expected) =>
  {
    expect(getVersionPlatformCheckState(buildChecks(states))).toBe(expected);
  });

  it.each<[PlatformCheckState[], PlatformCheckState]>([
    [[], 'pending'],
    [['pending'], 'pending'],
    [['undecided', 'pending'], 'pending'],
    [['pending', 'undecided'], 'pending'],
    [['undecided'], 'undecided'],
    [['undecided', 'undecided'], 'undecided'],
  ])('answers pending while a check may still answer, else undecided, over %j: %s', (states, expected) =>
  {
    expect(getVersionPlatformCheckState(buildChecks(states))).toBe(expected);
  });
});

describe('platformCheckSchema', () =>
{
  it('keeps a refusal with its goal and its place', () =>
  {
    expect(platformCheckSchema.parse(refusedCheck)).toEqual(refusedCheck);
  });

  it('keeps a refusal for a refused dependency', () =>
  {
    const check = { ...refusedCheck, refusal: { kind: 'dependency-refused', name: 'acme__strings', version: '0.4.1' } };

    expect(platformCheckSchema.parse(check)).toEqual(check);
  });

  it('takes a goal up to its limit and refuses a longer or an empty one', () =>
  {
    const buildCheckWithGoal = (goal: string): unknown =>
    {
      return { ...refusedCheck, refusal: { ...refusedCheck.refusal, goal: goal } };
    };

    expect(platformCheckSchema.safeParse(buildCheckWithGoal('g'.repeat(PLATFORM_CHECK_GOAL_MAX_LENGTH))).success)
      .toBe(true);
    expect(platformCheckSchema.safeParse(buildCheckWithGoal('g'.repeat(PLATFORM_CHECK_GOAL_MAX_LENGTH + 1))).success)
      .toBe(false);
    expect(platformCheckSchema.safeParse(buildCheckWithGoal('')).success).toBe(false);
  });

  it.each([
    ['an empty path', { path: '', line: 1, column: 1 }],
    ['line 0', { path: 'src/join.rt', line: 0, column: 1 }],
    ['column 0', { path: 'src/join.rt', line: 1, column: 0 }],
  ])('refuses a place with %s', (_, place) =>
  {
    const check = { ...refusedCheck, refusal: { ...refusedCheck.refusal, place: place } };

    expect(platformCheckSchema.safeParse(check).success).toBe(false);
  });

  it('refuses a refused check without its refusal', () =>
  {
    const checkWithoutRefusal = { ...refusedCheck, refusal: undefined };

    expect(platformCheckSchema.safeParse(checkWithoutRefusal).success).toBe(false);
  });
});

describe('indexPlatformCheckSchema', () =>
{
  it('refuses a state it does not know', () =>
  {
    expect(indexPlatformCheckSchema.safeParse({ rattle: RATTLE_REVISION, state: 'skipped' }).success).toBe(false);
  });
});
