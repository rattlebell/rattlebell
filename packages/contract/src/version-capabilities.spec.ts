import { describe, expect, it } from 'vitest';

import type { CapabilityReading, ReadableFunction, ReadPackage } from './capabilities.ts';
import type { VersionCapabilitiesAvailable } from './version-capabilities.ts';
import type { VersionIdentity } from './version-identity.ts';

import { buildCapabilityReading } from './capabilities.ts';
import { checkIdentitySchema } from './checks.ts';
import { buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import { VERSION_CAPABILITY_FUNCTION_MAX_COUNT } from './limits.ts';
import { toReportedName } from './reported-text.ts';
import { buildVersionCapabilities, versionCapabilitiesSchema } from './version-capabilities.ts';
import { versionIdentitySchema } from './version-identity.ts';

const place = { path: 'src/lib.rt', line: 3, column: 1 };

const buildReading = (functions: Partial<ReadableFunction>[]): CapabilityReading =>
{
  return buildCapabilityReading(functions.map((fields): ReadableFunction =>
  {
    return { path: 'acme__db::open', place: place, io: 'none', isForeignCode: false, isComplete: true, ...fields };
  }));
};

const quietReading = buildReading([{}]);
const anyIoReading = buildReading([{ io: 'any' }]);
const foreignReading = buildReading([{ isForeignCode: true }]);

const buildBelow = (name: string, readPackage: ReadPackage, version = '1.0.0'): VersionIdentity & ReadPackage =>
{
  return { ...versionIdentitySchema.parse({ name: name, version: version }), ...readPackage };
};

const buildAnswer = (params: {
  reading?: CapabilityReading;
  isProved?: boolean;
  below?: (VersionIdentity & ReadPackage)[];
}): VersionCapabilitiesAvailable =>
{
  return buildVersionCapabilities({
    identity: checkIdentitySchema.parse({
      name: 'acme__db',
      version: '2.1.0',
      compiler: buildSpecFoundationCompiler(),
    }),
    own: { reading: params.reading ?? quietReading, isProved: params.isProved ?? true },
    below: params.below ?? [],
  });
};

const absentFindings = [
  { capability: 'any-io', state: 'absent' },
  { capability: 'contract-io', state: 'absent' },
  { capability: 'foreign-code', state: 'absent' },
];

describe('buildVersionCapabilities', () =>
{
  it('says of a proved version that does nothing that it may do nothing, and by which compiler', () =>
  {
    expect(buildAnswer({})).toEqual({
      state: 'available',
      name: 'acme__db',
      version: '2.1.0',
      compiler: buildSpecFoundationCompiler(),
      dependencies: {},
      own: absentFindings,
      throughDependencies: absentFindings,
    });
  });

  it('gives each unknown capability its reason', () =>
  {
    expect(buildAnswer({ reading: foreignReading }).own).toEqual([
      { capability: 'any-io', state: 'unknown', reason: 'foreign-code' },
      { capability: 'contract-io', state: 'unknown', reason: 'foreign-code' },
      {
        capability: 'foreign-code',
        state: 'present',
        functions: [{ path: 'acme__db::open', place: place }],
        functionCount: 1,
      },
    ]);
    expect(buildAnswer({ isProved: false }).own[0]).toEqual({
      capability: 'any-io',
      state: 'unknown',
      reason: 'not-proved',
    });
  });

  it('names the first functions of a large binding, and counts them all', () =>
  {
    const functionCount = VERSION_CAPABILITY_FUNCTION_MAX_COUNT + 412;
    const paths = Array.from({ length: functionCount }, (_, index) => `acme__db::sqlite3_${index}`);
    const answer = buildAnswer({ reading: buildReading(paths.map((path) => ({ path: path, isForeignCode: true }))) });

    expect(answer.own[2]).toEqual({
      capability: 'foreign-code',
      state: 'present',
      functions: paths.slice(0, VERSION_CAPABILITY_FUNCTION_MAX_COUNT).map((path) => ({ path: path, place: place })),
      functionCount: functionCount,
    });
  });

  it('names a function as a check does, so a long name is cut', () =>
  {
    const path = `acme__db::${'open_'.repeat(200)}`;

    expect(buildAnswer({ reading: buildReading([{ path: path, io: 'any' }]) }).own[0]).toMatchObject({
      functions: [{ path: toReportedName(path) }],
    });
  });

  it('names every package below by name, with its version and what it brings', () =>
  {
    const answer = buildAnswer({
      below: [
        buildBelow('sqlite', { reading: foreignReading, isProved: true }, '3.0.0'),
        buildBelow('acme__unread', { reading: null, isProved: true }),
        buildBelow('acme__log', { reading: anyIoReading, isProved: true }, '1.4.0'),
        buildBelow('json', { reading: quietReading, isProved: true }),
      ],
    });

    expect(Object.entries(answer.dependencies)).toEqual([
      ['acme__log', '1.4.0'],
      ['acme__unread', '1.0.0'],
      ['json', '1.0.0'],
      ['sqlite', '3.0.0'],
    ]);
    expect(answer.throughDependencies).toEqual([
      {
        capability: 'any-io',
        state: 'present',
        packages: ['acme__log'],
        unknownPackages: ['acme__unread', 'sqlite'],
      },
      { capability: 'contract-io', state: 'unknown', packages: ['acme__unread', 'sqlite'] },
      { capability: 'foreign-code', state: 'present', packages: ['sqlite'], unknownPackages: ['acme__unread'] },
    ]);
    expect(answer.own).toEqual(absentFindings);
  });

  it('builds what the schema reads unchanged', () =>
  {
    const answer = buildAnswer({
      reading: buildReading([{ io: 'any' }, { path: 'red\u001B[31m\nforged', isForeignCode: true }]),
      isProved: false,
      below: [
        buildBelow('acme__log', { reading: anyIoReading, isProved: true }),
        buildBelow('json', { reading: quietReading, isProved: false }),
      ],
    });

    expect(versionCapabilitiesSchema.parse(JSON.parse(JSON.stringify(answer)))).toEqual(answer);
  });
});

describe('versionCapabilitiesSchema', () =>
{
  const answer = buildAnswer({});
  const notProvedFinding = { capability: 'any-io', state: 'unknown', reason: 'not-proved' };

  it('keeps a finding unknown where a newer registry gives a reason it does not know', () =>
  {
    const newerAnswer = { ...answer, own: [{ ...notProvedFinding, reason: 'timed-out' }, ...absentFindings.slice(1)] };

    expect(versionCapabilitiesSchema.parse(newerAnswer)).toEqual({
      ...answer,
      own: [{ ...notProvedFinding, reason: null }, ...absentFindings.slice(1)],
    });
  });

  it.each(['own', 'throughDependencies'])('keeps in %s the place of a capability it does not know', (list) =>
  {
    const newerAnswer = { ...answer, [list]: [...absentFindings, { capability: 'threads', state: 'started' }] };

    expect(versionCapabilitiesSchema.parse(newerAnswer)).toEqual({ ...answer, [list]: [...absentFindings, null] });
  });

  it.each([
    { title: 'lacks a capability', findings: absentFindings.slice(1) },
    { title: 'holds a capability twice', findings: [notProvedFinding, ...absentFindings] },
    {
      title: 'holds a state it does not know',
      findings: [{ capability: 'any-io', state: 'likely' }, ...absentFindings.slice(1)],
    },
    {
      title: 'names no function of a present capability',
      findings: [
        { capability: 'any-io', state: 'present', functions: [], functionCount: 1 },
        ...absentFindings.slice(1),
      ],
    },
  ])('refuses an answer that $title', (testCase) =>
  {
    expect(versionCapabilitiesSchema.safeParse({ ...answer, own: testCase.findings }).success).toBe(false);
  });
});
