import { describe, expect, it } from 'vitest';

import type { PlatformCheckState } from './platform-checks.ts';

import {
  ARCHIVE_PATH_MAX_LENGTH,
  PLATFORM_CHECK_ASSUMPTION_MAX_COUNT,
  PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH,
  PLATFORM_CHECK_GOAL_MAX_LENGTH,
  PLATFORM_CHECK_RESULT_MAX_BYTES,
} from './limits.ts';
import {
  buildPlatformCheckResultKey,
  getVersionPlatformCheckState,
  indexPlatformCheckSchema,
  latestPlatformChecksSchema,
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

const checkIdentity = { name: 'file_path', version: '1.2.0', rattle: RATTLE_REVISION, target: 'x86_64-linux' };

const refusedCheck = {
  ...checkIdentity,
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

const provenance = {
  checkRule: 2,
  toolchainIntegrity: `sha256-${'A'.repeat(43)}=`,
  proofKitIntegrity: null,
  bellVersion: '0.4.0',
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

  it('keeps the open assumptions a check was refused for', () =>
  {
    const check = {
      ...refusedCheck,
      refusal: {
        kind: 'assumption-open',
        assumptions: [
          { kind: 'extern-item', name: 'file_path::read_link' },
          { kind: 'foreign', name: 'file_path::getpid' },
          { kind: 'unproved-module', name: 'rc-object-counts-unproved' },
        ],
      },
    };

    expect(platformCheckSchema.parse(check)).toEqual(check);
  });

  it.each<[string, string[]]>([
    ['no assumption', []],
    ['more assumptions than its limit', Array(PLATFORM_CHECK_ASSUMPTION_MAX_COUNT + 1).fill('file_path::open')],
    ['an empty name', ['']],
    ['a name past its limit', ['n'.repeat(PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH + 1)]],
    ['a name with a control character', [`file_path::${String.fromCodePoint(0x1b)}[31m`]],
    ['a name with a line break at its end', ['file_path::open\n']],
  ])('refuses open assumptions with %s', (_, names) =>
  {
    const refusal = {
      kind: 'assumption-open',
      assumptions: names.map((name) => ({ kind: 'extern-item', name: name })),
    };

    expect(platformCheckSchema.safeParse({ ...refusedCheck, refusal: refusal }).success).toBe(false);
  });

  it.each([
    ['of a kind it does not know', { kind: 'budget-exceeded', budgetSeconds: 60 }],
    ['that is missing', undefined],
  ])('reads a refused check with a refusal %s as refused without a detail', (_, refusal) =>
  {
    expect(platformCheckSchema.parse({ ...refusedCheck, refusal: refusal })).toEqual({
      ...refusedCheck,
      refusal: null,
    });
  });

  it('reads a check without a target as one on x86-64 Linux, and refuses one of a target it does not know', () =>
  {
    expect(platformCheckSchema.parse({ ...refusedCheck, target: undefined }).target).toBe('x86_64-linux');
    expect(platformCheckSchema.safeParse({ ...refusedCheck, target: 'aarch64-linux' }).success).toBe(false);
  });

  it('keeps what an answer was made with, and drops of it what it does not know', () =>
  {
    const check = { ...refusedCheck, provenance: provenance, checkerImage: `sha256:${'0a'.repeat(32)}` };

    expect(platformCheckSchema.parse({ ...check, provenance: { ...provenance, kernel: '6.18' } })).toEqual(check);
  });

  it('tells a queued check, which has fixed no versions yet, from a running one without a dependency', () =>
  {
    const queuedCheck = {
      ...checkIdentity,
      dependencies: {},
      queuedAt: '2026-12-20T09:00:00.000Z',
      state: 'pending',
    };
    const runningCheck = { ...queuedCheck, startedAt: '2026-12-20T09:03:00.000Z' };

    expect(platformCheckSchema.parse(queuedCheck)).toEqual({ ...queuedCheck, startedAt: null });
    expect(platformCheckSchema.parse(runningCheck)).toEqual(runningCheck);
  });

  it('drops from a pending check what only an answer was made with', () =>
  {
    const pendingCheck = {
      ...checkIdentity,
      dependencies: {},
      queuedAt: '2026-12-20T09:00:00.000Z',
      state: 'pending',
      startedAt: null,
    };

    expect(platformCheckSchema.parse({ ...pendingCheck, provenance: provenance })).toEqual(pendingCheck);
  });
});

describe('latestPlatformChecksSchema', () =>
{
  const finishedRun = {
    ...checkIdentity,
    dependencies: {},
    queuedAt: '2026-12-20T09:00:00.000Z',
    finishedAt: '2026-12-20T09:12:00.000Z',
  };
  const runningCheck = {
    ...checkIdentity,
    dependencies: {},
    queuedAt: '2026-12-20T09:00:00.000Z',
    state: 'pending',
    startedAt: '2026-12-20T09:03:00.000Z',
  };

  it.each([
    ['accepted', { ...finishedRun, state: 'accepted' }, 'refused'],
    ['refused', refusedCheck, 'accepted'],
    ['undecided', { ...finishedRun, state: 'undecided', timeoutSeconds: 7200 }, 'pending'],
  ])('keeps a first run that was %s beside the state its version has now', (_, firstRun, versionState) =>
  {
    const checks = {
      finished: [{ firstRun: firstRun, versionPlatformCheckState: versionState }],
      running: [runningCheck],
    };

    expect(latestPlatformChecksSchema.parse(checks)).toEqual(checks);
  });

  it('refuses a first run that has not finished, and a running check that has not started', () =>
  {
    const pendingEntry = { firstRun: runningCheck, versionPlatformCheckState: 'pending' };
    const queuedCheck = { ...runningCheck, startedAt: null };

    expect(latestPlatformChecksSchema.safeParse({ finished: [pendingEntry], running: [] }).success).toBe(false);
    expect(latestPlatformChecksSchema.safeParse({ finished: [], running: [queuedCheck] }).success).toBe(false);
  });

  it('drops from either list a check of a target it does not know, and keeps the others', () =>
  {
    const entry = { firstRun: refusedCheck, versionPlatformCheckState: 'refused' };
    const unknownTarget = { target: 'aarch64-linux' };

    expect(latestPlatformChecksSchema.parse({
      finished: [{ ...entry, firstRun: { ...refusedCheck, ...unknownTarget } }, entry],
      running: [{ ...runningCheck, ...unknownTarget }, runningCheck],
    })).toEqual({ finished: [entry], running: [runningCheck] });
  });

  it('reads a refusal of a kind it does not know as a first run refused without a detail', () =>
  {
    const entry = { firstRun: refusedCheck, versionPlatformCheckState: 'refused' };
    const newerEntry = { ...entry, firstRun: { ...refusedCheck, refusal: { kind: 'budget-exceeded' } } };

    expect(latestPlatformChecksSchema.parse({ finished: [newerEntry], running: [] })).toEqual({
      finished: [{ ...entry, firstRun: { ...refusedCheck, refusal: null } }],
      running: [],
    });
  });
});

describe('platformCheckResultDocumentSchema', () =>
{
  const resultIdentity = { ...checkIdentity, formatVersion: 1 };

  it.each([
    ['an accepted answer', { ...resultIdentity, state: 'accepted' }],
    ['an answer with what it was made with', { ...resultIdentity, provenance: provenance, state: 'accepted' }],
    ['a refused answer', { ...resultIdentity, state: 'refused', refusal: refusedCheck.refusal }],
    ['an undecided answer', { ...resultIdentity, state: 'undecided' }],
  ])('keeps %s', (_, document) =>
  {
    expect(platformCheckResultDocumentSchema.parse(document)).toEqual(document);
  });

  it.each([
    ['another format version', { ...resultIdentity, formatVersion: 2, state: 'accepted' }],
    ['a field it does not know', { ...resultIdentity, state: 'accepted', cause: 'timed-out' }],
    ['a fact of its making it does not know', {
      ...resultIdentity,
      provenance: { ...provenance, kernel: '6.18' },
      state: 'accepted',
    }],
    ['the image of the checker, which the registry alone knows', {
      ...resultIdentity,
      checkerImage: `sha256:${'0a'.repeat(32)}`,
      state: 'accepted',
    }],
    ['a refused answer without its refusal', { ...resultIdentity, state: 'refused' }],
    ['a refusal of a kind it does not know', {
      ...resultIdentity,
      state: 'refused',
      refusal: { kind: 'budget-exceeded' },
    }],
    ['the state pending', { ...resultIdentity, state: 'pending' }],
  ])('refuses %s', (_, document) =>
  {
    expect(platformCheckResultDocumentSchema.safeParse(document).success).toBe(false);
  });

  // JSON escapes a control character in six bytes, the most any character of a goal or a path takes.
  const escapedCharacter = String.fromCodePoint(0x01);
  // Three bytes of UTF-8 in one UTF-16 code unit, the most a character of the name of an assumption takes.
  const threeByteCharacter = String.fromCodePoint(0x20ac);

  it.each([
    ['a failed goal', {
      kind: 'goal-failed',
      step: 'contracts',
      goal: escapedCharacter.repeat(PLATFORM_CHECK_GOAL_MAX_LENGTH),
      place: {
        path: escapedCharacter.repeat(ARCHIVE_PATH_MAX_LENGTH),
        line: Number.MAX_SAFE_INTEGER,
        column: Number.MAX_SAFE_INTEGER,
      },
    }],
    ['open assumptions', {
      kind: 'assumption-open',
      assumptions: Array(PLATFORM_CHECK_ASSUMPTION_MAX_COUNT).fill({
        kind: 'unproved-module',
        name: threeByteCharacter.repeat(PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH),
      }),
    }],
  ])('holds its largest document of %s within the size limit, so the checker never has to cut one', (_, refusal) =>
  {
    const longestVersion = `1.0.0-${'a'.repeat(250)}`;
    const document = platformCheckResultDocumentSchema.parse({
      ...resultIdentity,
      version: longestVersion,
      provenance: {
        ...provenance,
        checkRule: Number.MAX_SAFE_INTEGER,
        proofKitIntegrity: provenance.toolchainIntegrity,
        bellVersion: longestVersion,
      },
      state: 'refused',
      refusal: refusal,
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
  const madeWith = { rattle: RATTLE_REVISION, target: 'x86_64-linux', checkRule: 2 };

  it('reads an entry that names no target and no rule as one of rule 1 on x86-64 Linux', () =>
  {
    expect(indexPlatformCheckSchema.parse({ rattle: RATTLE_REVISION, state: 'refused' })).toStrictEqual({
      rattle: RATTLE_REVISION,
      target: 'x86_64-linux',
      checkRule: 1,
      state: 'refused',
    });
  });

  it.each([0, 1.5, null])('refuses the check rule %j', (checkRule) =>
  {
    expect(indexPlatformCheckSchema.safeParse({ ...madeWith, checkRule: checkRule, state: 'accepted' }).success)
      .toBe(false);
  });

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
    const check = { ...madeWith, state: 'accepted', ...listed };

    expect(indexPlatformCheckSchema.parse(check)).toStrictEqual(check);
  });

  it.each(['pending', 'refused', 'undecided'])('drops the combinations from a check in the state %s', (state) =>
  {
    const check = { ...madeWith, state: state };

    expect(indexPlatformCheckSchema.parse({ ...check, acceptedCombinations: [{}] })).toStrictEqual(check);
  });
});
