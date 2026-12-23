import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { IndexVersion, VersionPlatformState } from './index-document.ts';
import type { PlatformCheckState } from './platform-checks.ts';
import type { ToolchainIdentity } from './toolchains.ts';

import {
  findCountingPlatformCheck,
  findNewestResolvableVersion,
  getVersionPlatformJudgment,
  getVersionPlatformState,
  indexDocumentSchema,
  indexVersionSchema,
  isVersionResolvable,
  listAcceptedCombinations,
} from './index-document.ts';
import { checkedToolchainSchema } from './platform-checks.ts';
import { rattleRevisionSchema } from './toolchains.ts';
import { versionSchema } from './versions.ts';

type VersionEntry = Pick<IndexVersion, 'version' | 'state' | 'yank'> & { label: string; };

const yank = { message: 'Corrupts the cache on Windows; use 1.2.4.', yankedAt: '2026-12-01T00:00:00.000Z' };

const buildVersionEntry = (version: string, state: IndexVersion['state'], isYanked = false): VersionEntry =>
{
  return {
    version: versionSchema.parse(version),
    state: state,
    yank: isYanked ? yank : null,
    label: `${version} ${state}${isYanked ? ' yanked' : ''}`,
  };
};

describe('isVersionResolvable', () =>
{
  it('admits a published version that is not yanked', () =>
  {
    expect(isVersionResolvable(buildVersionEntry('1.0.0', 'published'))).toBe(true);
  });

  it('refuses a yanked version and an unpublished one', () =>
  {
    expect(isVersionResolvable(buildVersionEntry('1.0.0', 'published', true))).toBe(false);
    expect(isVersionResolvable(buildVersionEntry('1.0.0', 'unpublished'))).toBe(false);
  });
});

describe('findNewestResolvableVersion', () =>
{
  it('picks the newest resolvable version over a newer yanked or unpublished one, and answers the entry itself', () =>
  {
    const newestResolvable = buildVersionEntry('1.2.0', 'published');
    const versions = [
      buildVersionEntry('1.0.0', 'published'),
      buildVersionEntry('1.3.0', 'unpublished'),
      buildVersionEntry('1.4.0', 'published', true),
      newestResolvable,
    ];

    expect(findNewestResolvableVersion(versions)).toBe(newestResolvable);
  });

  it('orders by semver precedence, 1.10.0 after 1.9.0', () =>
  {
    const versions = ['1.9.0', '1.10.0', '0.2.0'].map((version) => buildVersionEntry(version, 'published'));

    expect(findNewestResolvableVersion(versions)?.version).toBe('1.10.0');
  });

  it.each([
    [[]],
    [[buildVersionEntry('1.0.0', 'unpublished')]],
    [[buildVersionEntry('1.0.0', 'published', true), buildVersionEntry('2.0.0', 'unpublished')]],
  ])('answers null when no version is published and not yanked: %j', (versions) =>
  {
    expect(findNewestResolvableVersion(versions)).toBeNull();
  });
});

describe('indexDocumentSchema', () =>
{
  const versionWithoutChecks = {
    version: '1.0.0',
    state: 'published',
    integrity: `sha256-${'A'.repeat(43)}=`,
    sizeBytes: 100,
    publishedAt: '2026-01-01T00:00:00.000Z',
    dependencies: {},
    description: 'Paths of files.',
    license: 'MIT',
    targets: [],
    proof: null,
    repository: null,
    keywords: [],
    yank: yank,
    publisher: null,
    trustedPublisher: null,
  };
  const acceptedCheck = {
    rattle: '0123456789abcdef0123456789abcdef01234567',
    target: 'x86_64-linux',
    checkRule: 2,
    state: 'accepted',
  };
  const version = { ...versionWithoutChecks, platformChecks: [acceptedCheck] };

  it('keeps the yank of a version and its null, its platform checks, and whether the platform checks the package', () =>
  {
    const document = {
      name: 'file_path',
      owner: 'acme',
      versions: [version, { ...version, version: '1.1.0', yank: null }],
      isCheckedByPlatform: true,
    };

    expect(indexDocumentSchema.parse(document)).toEqual(document);
  });

  it('reads a document of a registry that lists no platform checks yet as one the platform does not check', () =>
  {
    const parsed = indexDocumentSchema.parse({ name: 'file_path', owner: 'acme', versions: [versionWithoutChecks] });

    expect(parsed.versions[0]?.platformChecks).toEqual([]);
    expect(parsed.isCheckedByPlatform).toBe(false);
  });

  it('drops a check of a target it does not know and one of no commit, whatever its state', () =>
  {
    const platformChecks = [
      { ...acceptedCheck, target: 'aarch64-linux', state: 'refused' },
      { ...acceptedCheck, target: 'x86_64-linux-avx512', state: 'proved-twice' },
      acceptedCheck,
      { ...acceptedCheck, rattle: '1.0.0' },
    ];
    const document = { name: 'file_path', owner: 'acme', versions: [{ ...version, platformChecks: platformChecks }] };

    expect(indexDocumentSchema.parse(document).versions[0]?.platformChecks).toEqual([acceptedCheck]);
  });

  it('writes accepted combinations, a target, and a check rule a released bell reads past', () =>
  {
    // The entry of a check as bell 0.2.1 and 0.3.0 hold it: a frozen copy, never to follow the schema of today.
    const releasedPlatformCheckSchema = z.object({
      rattle: rattleRevisionSchema,
      state: z.enum(['pending', 'accepted', 'refused', 'undecided']),
    });
    const releasedDocumentSchema = indexDocumentSchema.extend({
      versions: z.array(indexVersionSchema.extend({
        platformChecks: z.array(releasedPlatformCheckSchema).default([]),
      })),
    });
    const buildDocument = (platformCheck: object): object =>
    {
      return {
        name: 'file_path',
        owner: 'acme',
        versions: [{ ...version, platformChecks: [platformCheck] }],
        isCheckedByPlatform: true,
      };
    };
    const document = buildDocument({ ...acceptedCheck, acceptedCombinations: [{ glob: '1.0.0' }, { glob: '1.1.0' }] });

    expect(indexDocumentSchema.parse(document)).toEqual(document);
    expect(releasedDocumentSchema.parse(document))
      .toEqual(buildDocument({ rattle: acceptedCheck.rattle, state: acceptedCheck.state }));
  });
});

const newerRattle = 'fedcba9876543210fedcba9876543210fedcba98';
const olderRattle = '0123456789abcdef0123456789abcdef01234567';
const newerToolchain = checkedToolchainSchema.parse({ rattle: newerRattle });
const olderToolchain = checkedToolchainSchema.parse({ rattle: olderRattle });

type CheckedVersion = Pick<IndexVersion, 'dependencies' | 'platformChecks'>;

const parseCheckedVersion = (version: { dependencies: object; platformChecks: object[]; }): CheckedVersion =>
{
  return indexVersionSchema.pick({ dependencies: true, platformChecks: true }).parse(version);
};

// One check per toolchain, the newer first; null leaves the check of a toolchain out.
const buildVersionOfStates = (
  newerState: PlatformCheckState | null,
  olderState: PlatformCheckState | null,
): CheckedVersion =>
{
  return parseCheckedVersion({
    dependencies: {},
    platformChecks: [{ rattle: newerRattle, state: newerState }, { rattle: olderRattle, state: olderState }]
      .filter((check) => check.state !== null),
  });
};

describe('findCountingPlatformCheck', () =>
{
  it('takes the answer of the toolchain, over a newer one and over one of a higher check rule', () =>
  {
    const version = parseCheckedVersion({
      dependencies: {},
      platformChecks: [
        { rattle: newerRattle, checkRule: 2, state: 'accepted' },
        { rattle: olderRattle, checkRule: 1, state: 'refused' },
      ],
    });

    expect(findCountingPlatformCheck(version, olderToolchain)?.rattle).toBe(olderRattle);
    expect(findCountingPlatformCheck(version, newerToolchain)?.rattle).toBe(newerRattle);
    expect(findCountingPlatformCheck(version, null)?.rattle).toBe(newerRattle);
  });

  it('is null for a version without an answer', () =>
  {
    expect(findCountingPlatformCheck(buildVersionOfStates('pending', 'undecided'), olderToolchain)).toBeNull();
    expect(findCountingPlatformCheck(buildVersionOfStates(null, null), null)).toBeNull();
  });
});

describe('getVersionPlatformJudgment', () =>
{
  it.each<{
    judged: string;
    newerState: PlatformCheckState | null;
    olderState: PlatformCheckState | null;
    toolchain: ToolchainIdentity | null;
    expected: object;
  }>([
    {
      judged: 'accepted by the check of the toolchain',
      newerState: 'refused',
      olderState: 'accepted',
      toolchain: olderToolchain,
      expected: { state: 'accepted', check: { rattle: olderRattle, state: 'accepted' } },
    },
    {
      judged: 'accepted by the newest answer without a toolchain',
      newerState: 'accepted',
      olderState: 'refused',
      toolchain: null,
      expected: { state: 'accepted', check: { rattle: newerRattle, state: 'accepted' } },
    },
    {
      judged: 'accepted elsewhere, beside the toolchain it was judged for',
      newerState: 'accepted',
      olderState: 'pending',
      toolchain: olderToolchain,
      expected: {
        state: 'accepted-elsewhere',
        check: { rattle: newerRattle, state: 'accepted' },
        judgedToolchain: olderToolchain,
      },
    },
    {
      judged: 'refused by the check of the toolchain',
      newerState: 'accepted',
      olderState: 'refused',
      toolchain: olderToolchain,
      expected: { state: 'refused', check: { rattle: olderRattle, state: 'refused' } },
    },
    {
      judged: 'refused by the check of another toolchain',
      newerState: 'refused',
      olderState: null,
      toolchain: olderToolchain,
      expected: { state: 'refused', check: { rattle: newerRattle, state: 'refused' } },
    },
  ])('answers a version $judged with that check', (testCase) =>
  {
    const version = buildVersionOfStates(testCase.newerState, testCase.olderState);

    expect(getVersionPlatformJudgment({ isCheckedByPlatform: true }, version, testCase.toolchain))
      .toMatchObject(testCase.expected);
  });

  it.each<{ isCheckedByPlatform: boolean; checkState: PlatformCheckState; expected: VersionPlatformState; }>([
    { isCheckedByPlatform: true, checkState: 'pending', expected: 'pending' },
    { isCheckedByPlatform: true, checkState: 'undecided', expected: 'undecided' },
    { isCheckedByPlatform: false, checkState: 'accepted', expected: 'not-checked' },
  ])('answers $expected without a check', (testCase) =>
  {
    const document = { isCheckedByPlatform: testCase.isCheckedByPlatform };
    const version = buildVersionOfStates(testCase.checkState, null);

    expect(getVersionPlatformJudgment(document, version, olderToolchain)).toEqual({ state: testCase.expected });
  });
});

describe('getVersionPlatformState', () =>
{
  const checked = { isCheckedByPlatform: true };

  it('reads every version of a package the registry does not check as not-checked, whatever its checks say', () =>
  {
    const notChecked = { isCheckedByPlatform: false };

    expect(getVersionPlatformState(notChecked, buildVersionOfStates('accepted', null), newerToolchain))
      .toBe('not-checked');
    expect(getVersionPlatformState(notChecked, buildVersionOfStates(null, null), null)).toBe('not-checked');
  });

  it.each<[PlatformCheckState | null, PlatformCheckState | null, VersionPlatformState]>([
    [null, 'accepted', 'accepted'],
    ['refused', 'accepted', 'accepted'],
    ['accepted', 'refused', 'refused'],
    ['accepted', null, 'accepted-elsewhere'],
    ['accepted', 'pending', 'accepted-elsewhere'],
    ['accepted', 'undecided', 'accepted-elsewhere'],
    ['refused', null, 'refused'],
    ['refused', 'pending', 'refused'],
    ['pending', null, 'pending'],
    ['undecided', 'pending', 'pending'],
    ['undecided', 'undecided', 'undecided'],
    [null, null, 'pending'],
  ])(
    'reads %s of a newer toolchain and %s of the pinned one as %s for the project of the pin',
    (newerState, olderState, expected) =>
    {
      expect(getVersionPlatformState(checked, buildVersionOfStates(newerState, olderState), olderToolchain))
        .toBe(expected);
    },
  );

  it('reads the newest answer without a toolchain, and never as accepted elsewhere', () =>
  {
    expect(getVersionPlatformState(checked, buildVersionOfStates('accepted', 'refused'), null)).toBe('accepted');
  });
});

describe('listAcceptedCombinations', () =>
{
  const older = { glob: '1.0.0' };
  const newer = { glob: '1.1.0' };

  it.each<{
    reading: string;
    dependencies: object;
    platformChecks: object[];
    toolchain?: ToolchainIdentity;
    expected: object[];
  }>([
    {
      reading: 'the empty combination of a version that declares no dependency',
      dependencies: {},
      platformChecks: [{ rattle: olderRattle, state: 'accepted' }],
      expected: [{}],
    },
    {
      reading: 'every combination of one accepted entry',
      dependencies: { glob: '^1.0.0' },
      platformChecks: [{ rattle: olderRattle, state: 'accepted', acceptedCombinations: [newer, older] }],
      expected: [newer, older],
    },
    {
      reading: 'those of the newest accepted entry alone without a toolchain',
      dependencies: { glob: '^1.0.0' },
      platformChecks: [
        { rattle: newerRattle, state: 'accepted', acceptedCombinations: [newer] },
        { rattle: olderRattle, state: 'accepted', acceptedCombinations: [older] },
      ],
      expected: [newer],
    },
    {
      reading: 'those of the entry of the toolchain alone',
      dependencies: { glob: '^1.0.0' },
      platformChecks: [
        { rattle: newerRattle, state: 'accepted', acceptedCombinations: [newer] },
        { rattle: olderRattle, state: 'accepted', acceptedCombinations: [older] },
      ],
      toolchain: olderToolchain,
      expected: [older],
    },
    {
      reading: 'those of an accepted entry behind a pending one',
      dependencies: { glob: '^1.0.0' },
      platformChecks: [
        { rattle: newerRattle, state: 'pending' },
        { rattle: olderRattle, state: 'accepted', acceptedCombinations: [older] },
      ],
      expected: [older],
    },
    {
      reading: 'none where an accepted version with dependencies lacks the field',
      dependencies: { glob: '^1.0.0' },
      platformChecks: [{ rattle: olderRattle, state: 'accepted' }],
      expected: [],
    },
    {
      reading: 'none where the entry that counts is refused, whatever an older one was accepted with',
      dependencies: { glob: '^1.0.0' },
      platformChecks: [
        { rattle: newerRattle, state: 'refused' },
        { rattle: olderRattle, state: 'accepted', acceptedCombinations: [older] },
      ],
      expected: [],
    },
  ])('lists $reading', (testCase) =>
  {
    const version = parseCheckedVersion({
      dependencies: testCase.dependencies,
      platformChecks: testCase.platformChecks,
    });

    expect(listAcceptedCombinations(version, testCase.toolchain ?? null)).toEqual(testCase.expected);
  });
});
