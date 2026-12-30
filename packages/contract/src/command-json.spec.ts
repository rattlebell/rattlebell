import { describe, expect, it } from 'vitest';

import type { CheckCommandPackage, CheckCommandRefusal } from './command-json.ts';

import {
  checkCommandJsonDocumentSchema,
  checkCommandRefusalSchema,
  checkCommandResultSchema,
  findRootRefusal,
  isPlatformCheckRefusal,
} from './command-json.ts';
import { bellErrorSchema } from './errors.ts';

const place = { path: 'src/lib.rt', line: 2, column: 1 };
const goalFailedRefusal = checkCommandRefusalSchema.parse({
  kind: 'goal-failed',
  step: 'theorem',
  goal: 'returns : true',
  place: place,
});
const sourceRejectedRefusal = checkCommandRefusalSchema.parse({
  kind: 'source-rejected',
  message: '`lbt` is not in scope',
  place: place,
});

const buildDependencyRefusal = (name: string, version = '1.0.0'): CheckCommandRefusal =>
{
  return checkCommandRefusalSchema.parse({ kind: 'dependency-refused', name: name, version: version });
};

const buildRefusedPackages = (refusalsByName: Record<string, CheckCommandRefusal>): CheckCommandPackage[] =>
{
  return checkCommandResultSchema.parse({
    packages: Object.entries(refusalsByName).map(([name, refusal]) =>
    {
      return { name: name, version: '1.0.0', state: 'refused', refusal: refusal };
    }),
  }).packages;
};

describe('rejected sources in command errors', () =>
{
  const error = { code: 'build-failed', message: 'Compilation failed.', fix: 'Fix each error.' };
  const rejectedSources = {
    projectName: 'app',
    projectFolder: '/work/app',
    errors: [
      { crateName: 'app', message: 'wrong type', place: place },
      { crateName: 'geometry', message: 'no such crate', place: null },
    ],
  };

  it('keeps compiler locations in command JSON alone', () =>
  {
    const failure = { ok: false, error: { ...error, rejectedSources: rejectedSources } };

    expect(checkCommandJsonDocumentSchema.parse(failure)).toEqual(failure);
    expect(bellErrorSchema.parse(failure.error)).toEqual(error);
  });

  it('still reads an error without locations', () =>
  {
    const failure = { ok: false, error: error };

    expect(checkCommandJsonDocumentSchema.parse(failure)).toEqual(failure);
  });

  it('refuses a place with no line in the file', () =>
  {
    const errors = [{ crateName: 'app', message: 'wrong type', place: { ...place, line: 0 } }];
    const failure = { ok: false, error: { ...error, rejectedSources: { ...rejectedSources, errors: errors } } };

    expect(checkCommandJsonDocumentSchema.safeParse(failure).success).toBe(false);
  });
});

describe('isPlatformCheckRefusal', () =>
{
  it.each<{ title: string; refusal: CheckCommandRefusal; isKnown: boolean; }>([
    { title: 'a failed goal', refusal: goalFailedRefusal, isKnown: true },
    { title: 'a refused dependency', refusal: buildDependencyRefusal('base'), isKnown: true },
    {
      title: 'an open assumption',
      refusal: checkCommandRefusalSchema.parse({
        kind: 'assumption-open',
        assumptions: [{ kind: 'foreign', name: 'base::now' }],
      }),
      isKnown: true,
    },
    { title: 'a rejected source', refusal: sourceRejectedRefusal, isKnown: false },
  ])('answers $isKnown for $title', (testCase) =>
  {
    expect(isPlatformCheckRefusal(testCase.refusal)).toBe(testCase.isKnown);
  });
});

describe('findRootRefusal', () =>
{
  it('answers a refusal that names no dependency itself', () =>
  {
    expect(findRootRefusal(goalFailedRefusal, [])).toEqual(goalFailedRefusal);
  });

  it.each([
    { title: 'a failed goal', refusal: goalFailedRefusal },
    { title: 'a rejected source', refusal: sourceRejectedRefusal },
  ])('follows a chain of two dependencies to $title', (testCase) =>
  {
    const packages = buildRefusedPackages({ base: testCase.refusal, middle: buildDependencyRefusal('base') });

    expect(findRootRefusal(buildDependencyRefusal('middle'), packages)).toEqual(testCase.refusal);
  });

  it.each<{ title: string; packages: CheckCommandPackage[]; }>([
    { title: 'leads to no entry', packages: buildRefusedPackages({ middle: buildDependencyRefusal('base') }) },
    {
      title: 'leads to another version of an entry',
      packages: buildRefusedPackages({ middle: buildDependencyRefusal('base', '2.0.0'), base: goalFailedRefusal }),
    },
    {
      title: 'leads to an entry that is not refused',
      packages: [
        ...buildRefusedPackages({ middle: buildDependencyRefusal('base') }),
        ...checkCommandResultSchema.parse({ packages: [{ name: 'base', version: '1.0.0', state: 'accepted' }] })
          .packages,
      ],
    },
    { title: 'leads to itself', packages: buildRefusedPackages({ middle: buildDependencyRefusal('middle') }) },
    {
      title: 'leads in a circle',
      packages: buildRefusedPackages({
        middle: buildDependencyRefusal('base'),
        base: buildDependencyRefusal('middle'),
      }),
    },
  ])('answers null where the chain $title', (testCase) =>
  {
    expect(findRootRefusal(buildDependencyRefusal('middle'), testCase.packages)).toBeNull();
  });
});

describe('checkCommandJsonDocumentSchema', () =>
{
  it('reads every state of a package without a target or a provenance, as an older bell writes them', () =>
  {
    const document = {
      ok: true,
      result: {
        packages: [
          { name: 'geometry', version: '1.0.0', state: 'accepted' },
          {
            name: 'app',
            version: '1.0.0',
            state: 'refused',
            refusal: { kind: 'dependency-refused', name: 'geometry', version: '1.0.0' },
          },
          { name: 'strings', version: '0.4.1', state: 'undecided', cause: { kind: 'timed-out' } },
        ],
      },
    };

    expect(checkCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it('reads the target and the provenance of a result, also a target it does not know', () =>
  {
    const document = {
      ok: true,
      result: {
        packages: [
          {
            name: 'geometry',
            version: '1.0.0',
            state: 'refused',
            refusal: {
              kind: 'assumption-open',
              assumptions: [{ kind: 'extern-item', name: 'geometry::claimed_area' }],
            },
          },
        ],
        target: 'riscv64-linux',
        provenance: { checkRule: 2, toolchainIntegrity: null, proofKitIntegrity: null, bellVersion: '0.4.0' },
      },
    };

    expect(checkCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it('reads every goal of a refused package, and a rejected source', () =>
  {
    const goals = [
      { goal: 'returns, line 5 : true', place: { path: 'src/lib.rt', line: 2, column: 1 } },
      { goal: 'overflow_add-result, line 9 : true', place: { path: 'src/lib.rt', line: 8, column: 1 } },
    ];
    const document = {
      ok: true,
      result: {
        packages: [
          {
            name: 'geometry',
            version: '1.0.0',
            state: 'refused',
            refusal: { kind: 'goal-failed', step: 'theorem', ...goals[0] },
            goals: goals,
          },
          {
            name: 'app',
            version: '1.0.0',
            state: 'refused',
            refusal: {
              kind: 'source-rejected',
              message: '`lbt` is not in scope',
              place: { path: 'specs/Lib.antt', line: 7, column: 20 },
            },
          },
        ],
      },
    };

    expect(checkCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it('reads the error bell check ended with', () =>
  {
    const document = {
      ok: false,
      error: { code: 'docker-not-found', message: 'bell check finds no `docker`.', fix: 'Install Docker.' },
    };

    expect(checkCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it.each([
    { ok: true, result: { packages: [] }, asOf: '2026-12-20T14:03:00.000Z' },
    {
      ok: false,
      error: { code: 'not-stored', message: 'This machine does not hold it.', fix: 'Run bell fetch.' },
      asOf: '2026-12-20T14:03:00.000Z',
    },
  ])('reads the time of the answers a run offline took from the store, beside ok $ok', (document) =>
  {
    expect(checkCommandJsonDocumentSchema.parse(document)).toEqual(document);
  });

  it.each([
    ['a time that is none', { ok: true, result: { packages: [] }, asOf: 'yesterday' }],
    ['a state no check has', { ok: true, result: { packages: [{ name: 'app', version: '1.0.0', state: 'skipped' }] } }],
    ['a refused package without its refusal', {
      ok: true,
      result: { packages: [{ name: 'app', version: '1.0.0', state: 'refused' }] },
    }],
    ['a result without its packages', { ok: true, result: {} }],
    ['an error code bell does not know', { ok: false, error: { code: 'lost', message: 'm', fix: 'f' } }],
  ])('refuses %s', (_, document) =>
  {
    expect(checkCommandJsonDocumentSchema.safeParse(document).success).toBe(false);
  });
});
