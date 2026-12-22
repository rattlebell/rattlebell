import { describe, expect, it } from 'vitest';

import type { PlatformCheckState } from './platform-checks.ts';

import { ARCHIVE_PATH_MAX_LENGTH, PLATFORM_CHECK_GOAL_MAX_LENGTH, PLATFORM_CHECK_RESULT_MAX_BYTES } from './limits.ts';
import {
  buildPlatformCheckResultKey,
  getVersionPlatformCheckState,
  indexPlatformCheckSchema,
  platformCheckCallerIdSchema,
  platformCheckResultDocumentSchema,
  platformCheckResultFolderSchema,
  platformCheckSchema,
} from './platform-checks.ts';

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

  it('tells a queued check, which has fixed no versions yet, from a running one without a dependency', () =>
  {
    const queuedCheck = {
      name: 'file_path',
      version: '1.2.0',
      rattle: RATTLE_REVISION,
      dependencies: {},
      queuedAt: '2026-12-20T09:00:00.000Z',
      state: 'pending',
    };
    const runningCheck = { ...queuedCheck, startedAt: '2026-12-20T09:03:00.000Z' };

    expect(platformCheckSchema.parse(queuedCheck)).toEqual({ ...queuedCheck, startedAt: null });
    expect(platformCheckSchema.parse(runningCheck)).toEqual(runningCheck);
  });
});

describe('platformCheckResultDocumentSchema', () =>
{
  const resultIdentity = { formatVersion: 1, name: 'file_path', version: '1.2.0', rattle: RATTLE_REVISION };

  it.each([
    ['an accepted answer', { ...resultIdentity, state: 'accepted' }],
    ['a refused answer', { ...resultIdentity, state: 'refused', refusal: refusedCheck.refusal }],
    ['an undecided answer', { ...resultIdentity, state: 'undecided' }],
  ])('keeps %s', (_, document) =>
  {
    expect(platformCheckResultDocumentSchema.parse(document)).toEqual(document);
  });

  it.each([
    ['another format version', { ...resultIdentity, formatVersion: 2, state: 'accepted' }],
    ['a field it does not know', { ...resultIdentity, state: 'accepted', cause: 'timed-out' }],
    ['a refused answer without its refusal', { ...resultIdentity, state: 'refused' }],
    ['the state pending', { ...resultIdentity, state: 'pending' }],
  ])('refuses %s', (_, document) =>
  {
    expect(platformCheckResultDocumentSchema.safeParse(document).success).toBe(false);
  });

  it('holds its largest document within the size limit, so the checker never has to cut one', () =>
  {
    // JSON escapes a control character in six bytes, the most any character of a goal or a path takes.
    const escapedCharacter = String.fromCodePoint(0x01);
    const document = platformCheckResultDocumentSchema.parse({
      ...resultIdentity,
      version: `1.0.0-${'a'.repeat(250)}`,
      state: 'refused',
      refusal: {
        kind: 'goal-failed',
        step: 'contracts',
        goal: escapedCharacter.repeat(PLATFORM_CHECK_GOAL_MAX_LENGTH),
        place: {
          path: escapedCharacter.repeat(ARCHIVE_PATH_MAX_LENGTH),
          line: Number.MAX_SAFE_INTEGER,
          column: Number.MAX_SAFE_INTEGER,
        },
      },
    });
    const documentBytes = new TextEncoder().encode(JSON.stringify(document));

    expect(documentBytes.length).toBeLessThanOrEqual(PLATFORM_CHECK_RESULT_MAX_BYTES);
  });
});

describe('buildPlatformCheckResultKey', () =>
{
  it('keys the result by the folder of the registry and the caller id of the task', () =>
  {
    const key = buildPlatformCheckResultKey({
      resultFolder: platformCheckResultFolderSchema.parse('platform-checks/results'),
      callerId: platformCheckCallerIdSchema.parse('AROAEXAMPLEROLEID:4f6b2c1d9e8a4b7c'),
    });

    expect(key).toBe('platform-checks/results/AROAEXAMPLEROLEID:4f6b2c1d9e8a4b7c/result.json');
  });

  it.each(['', 'AROA/../other', 'AROA:task id', 'AROA:task\n'])('refuses the caller id %j', (callerId) =>
  {
    expect(platformCheckCallerIdSchema.safeParse(callerId).success).toBe(false);
  });

  it.each(['', '/results', 'results/', 'platform-checks//results', 'results folder'])(
    'refuses the result folder %j',
    (resultFolder) =>
    {
      expect(platformCheckResultFolderSchema.safeParse(resultFolder).success).toBe(false);
    },
  );
});

describe('indexPlatformCheckSchema', () =>
{
  it('refuses a state it does not know', () =>
  {
    expect(indexPlatformCheckSchema.safeParse({ rattle: RATTLE_REVISION, state: 'skipped' }).success).toBe(false);
  });

  it.each([
    ['the combinations it was accepted with', {
      acceptedCombinations: [{ acme__strings: '0.4.1' }, { acme__strings: '0.4.2' }],
    }],
    ['an acceptance without any dependency', { acceptedCombinations: [{}] }],
    ['a registry that lists no combinations yet', {}],
  ])('keeps apart on an accepted check: %s', (_, listed) =>
  {
    const check = { rattle: RATTLE_REVISION, state: 'accepted', ...listed };

    expect(indexPlatformCheckSchema.parse(check)).toStrictEqual(check);
  });

  it.each(['pending', 'refused', 'undecided'])('drops the combinations from a check in the state %s', (state) =>
  {
    const check = { rattle: RATTLE_REVISION, state: state };

    expect(indexPlatformCheckSchema.parse({ ...check, acceptedCombinations: [{}] })).toStrictEqual(check);
  });
});
