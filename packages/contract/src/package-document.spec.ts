import { describe, expect, it } from 'vitest';

import type { CheckState, VersionCheckState } from './checks.ts';
import type { CompilerIdentity } from './compilers.ts';
import type { PackageVersion, ResolvableVersionCandidate, VersionCheckJudgment } from './package-document.ts';

import { buildSpecAdvisory } from './advisories.fixtures.ts';
import { buildSpecAnthropicCompiler, buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import { buildSpecVersionAdvisory, buildSpecVersionEntry } from './package-document.fixtures.ts';
import {
  findCountingCheck,
  findNewestResolvableVersion,
  findPublishedDeprecation,
  getVersionCheckJudgment,
  getVersionCheckState,
  isVersionResolvable,
  listAdvisoriesLeftBehind,
  listCountingCombinations,
  listVersionAdvisories,
  packageDocumentSchema,
  packageVersionSchema,
} from './package-document.ts';
import { versionSchema } from './versions.ts';

const yank = { message: 'Corrupts the cache on Windows; use 1.2.4.', yankedAt: '2026-12-01T00:00:00.000Z' };
const deprecation = {
  message: 'No longer maintained.',
  successor: 'acme__paths',
  deprecatedAt: '2026-12-02T00:00:00.000Z',
};

const newerCompiler = buildSpecFoundationCompiler('0.1.0-preview.10');
const olderCompiler = buildSpecFoundationCompiler('0.1.0-preview.9');
const anthropicCompiler = buildSpecAnthropicCompiler();

type CheckedVersion = Pick<PackageVersion, 'dependencies' | 'checks'>;

type SpecCheck = {
  compiler: CompilerIdentity;
  state: CheckState;
  acceptedCombinations?: object[];
};

const parseCheckedVersion = (checks: SpecCheck[], dependencies: object = {}): CheckedVersion =>
{
  return packageVersionSchema.pick({ dependencies: true, checks: true }).parse({
    dependencies: dependencies,
    checks: checks.map((check) => ({ acceptedCombinations: [], ...check })),
  });
};

// One check per compiler; null leaves the check of a compiler out.
const buildVersionOfStates = (states: {
  newer?: CheckState | null;
  older?: CheckState | null;
  anthropic?: CheckState | null;
}): CheckedVersion =>
{
  const checks = [
    { compiler: olderCompiler, state: states.older ?? null },
    { compiler: newerCompiler, state: states.newer ?? null },
    { compiler: anthropicCompiler, state: states.anthropic ?? null },
  ];

  return parseCheckedVersion(checks.flatMap((check) =>
  {
    return check.state === null ? [] : [{ compiler: check.compiler, state: check.state }];
  }));
};

describe('packageDocumentSchema', () =>
{
  const acceptedCheck = { compiler: newerCompiler, state: 'accepted', acceptedCombinations: [{ glob: '1.0.0' }] };

  const buildDocument = (checks: unknown): object =>
  {
    return { name: 'file_path', owner: 'acme', versions: [buildSpecVersionEntry('1.0.0', { checks: checks })] };
  };

  it('keeps the yank of a version and its null, and the checks of each compiler', () =>
  {
    const checks = [acceptedCheck, { compiler: anthropicCompiler, state: 'refused' }];
    const document = {
      name: 'file_path',
      owner: 'acme',
      versions: [
        buildSpecVersionEntry('1.0.0', { yank: yank, checks: checks }),
        buildSpecVersionEntry('1.1.0', { yank: null, checks: [acceptedCheck] }),
      ],
    };

    expect(packageDocumentSchema.parse(document)).toEqual(document);
  });

  it('keeps the deprecation of a version beside its yank, with a successor and without one', () =>
  {
    const document = {
      name: 'file_path',
      owner: 'acme',
      versions: [
        buildSpecVersionEntry('1.0.0', { yank: yank, deprecation: deprecation }),
        buildSpecVersionEntry('1.1.0', { deprecation: { ...deprecation, successor: null } }),
      ],
    };

    expect(packageDocumentSchema.parse(document)).toEqual(document);
  });

  it('reads a version of a registry that sends no deprecation as one that is not deprecated', () =>
  {
    const version = packageVersionSchema.parse(buildSpecVersionEntry('1.0.0', { deprecation: undefined }));

    expect(version.deprecation).toBeNull();
  });

  // One refused message would refuse the whole document, and with it each install that reads the package.
  it('reads a deprecation whose message no route takes', () =>
  {
    const message = `\u202E${'long '.repeat(1000)}`;
    const version = packageVersionSchema.parse(
      buildSpecVersionEntry('1.0.0', { deprecation: { ...deprecation, message: message } }),
    );

    expect(version.deprecation?.message).toBe(message);
  });

  it('keeps the advisories of a version, and tells none known from a registry that sends no advisories', () =>
  {
    const advisories = listVersionAdvisories(versionSchema.parse('1.0.0'), [buildSpecAdvisory()]);
    const version = packageVersionSchema.parse(buildSpecVersionEntry('1.0.0', { advisories: advisories }));
    const versionWithoutAdvisory = packageVersionSchema.parse(buildSpecVersionEntry('1.0.0', { advisories: [] }));
    const versionOfOlderRegistry = packageVersionSchema.parse(
      buildSpecVersionEntry('1.0.0', { advisories: undefined }),
    );

    expect(version.advisories).toEqual(advisories);
    expect(versionWithoutAdvisory.advisories).toEqual([]);
    expect(versionOfOlderRegistry.advisories).toBeUndefined();
  });

  it('refuses null for the advisories, as bell 0.14.0 does', () =>
  {
    expect(packageVersionSchema.safeParse(buildSpecVersionEntry('1.0.0', { advisories: null })).success).toBe(false);
  });

  it('drops a check whose distribution, target, or state it does not know', () =>
  {
    const checks = [
      { ...acceptedCheck, compiler: { ...newerCompiler, distribution: 'somebody' } },
      { ...acceptedCheck, compiler: { ...newerCompiler, target: 'aarch64-linux' } },
      { compiler: newerCompiler, state: 'waived' },
      acceptedCheck,
    ];

    expect(packageDocumentSchema.parse(buildDocument(checks))).toEqual(buildDocument([acceptedCheck]));
  });

  it.each([
    {
      case: 'without the version of its compiler',
      check: { ...acceptedCheck, compiler: { ...newerCompiler, version: null } },
    },
    { case: 'without its combinations', check: { compiler: newerCompiler, state: 'accepted' } },
  ])('refuses an accepted check it knows $case', (testCase) =>
  {
    expect(packageDocumentSchema.safeParse(buildDocument([testCase.check])).success).toBe(false);
  });

  it('refuses a version that does not say what was checked', () =>
  {
    expect(packageDocumentSchema.safeParse(buildDocument(undefined)).success).toBe(false);
  });
});

describe('findCountingCheck', () =>
{
  it('takes the answer of the pinned compiler over a newer one, and the newest without a pin', () =>
  {
    const version = buildVersionOfStates({ newer: 'accepted', older: 'refused' });

    expect(findCountingCheck(version, olderCompiler)?.compiler).toEqual(olderCompiler);
    expect(findCountingCheck(version, newerCompiler)?.compiler).toEqual(newerCompiler);
    expect(findCountingCheck(version, null)?.compiler).toEqual(newerCompiler);
  });

  it('takes the newest answer of the distribution where the pinned compiler has none', () =>
  {
    const version = buildVersionOfStates({ newer: 'uncheckable', older: 'undecided' });

    expect(findCountingCheck(version, olderCompiler)?.compiler).toEqual(newerCompiler);
  });

  it.each<CheckState>(['accepted', 'refused', 'uncheckable'])(
    'never takes the answer %s of another distribution, in either direction',
    (state) =>
    {
      expect(findCountingCheck(buildVersionOfStates({ anthropic: state }), null)).toBeNull();
      expect(findCountingCheck(buildVersionOfStates({ anthropic: state }), newerCompiler)).toBeNull();
      expect(findCountingCheck(buildVersionOfStates({ newer: state }), anthropicCompiler)).toBeNull();
    },
  );

  it('tells one commit in two distributions apart', () =>
  {
    const sameCommit = buildSpecAnthropicCompiler(newerCompiler.commit);
    const version = parseCheckedVersion([{ compiler: sameCommit, state: 'accepted' }]);

    expect(findCountingCheck(version, newerCompiler)).toBeNull();
  });
});

describe('getVersionCheckJudgment', () =>
{
  it.each<{
    judged: string;
    version: CheckedVersion;
    compiler: CompilerIdentity | null;
    expected: VersionCheckJudgment;
  }>([
    {
      judged: 'accepted by the check of the pinned compiler',
      version: buildVersionOfStates({ newer: 'refused', older: 'accepted' }),
      compiler: olderCompiler,
      expected: {
        state: 'accepted',
        check: { compiler: olderCompiler, state: 'accepted', acceptedCombinations: [] },
      },
    },
    {
      judged: 'accepted by the newest answer without a pin',
      version: buildVersionOfStates({ newer: 'accepted', older: 'refused' }),
      compiler: null,
      expected: {
        state: 'accepted',
        check: { compiler: newerCompiler, state: 'accepted', acceptedCombinations: [] },
      },
    },
    {
      judged: 'accepted elsewhere, beside the compiler it was judged for',
      version: buildVersionOfStates({ newer: 'accepted', older: 'pending' }),
      compiler: olderCompiler,
      expected: {
        state: 'accepted-elsewhere',
        check: { compiler: newerCompiler, state: 'accepted', acceptedCombinations: [] },
        judgedCompiler: olderCompiler,
      },
    },
    {
      judged: 'refused by the check of another compiler of the distribution',
      version: buildVersionOfStates({ newer: 'refused' }),
      compiler: olderCompiler,
      expected: { state: 'refused', check: { compiler: newerCompiler, state: 'refused' } },
    },
    {
      judged: 'uncheckable by the check of the pinned compiler',
      version: buildVersionOfStates({ newer: 'accepted', older: 'uncheckable' }),
      compiler: olderCompiler,
      expected: { state: 'uncheckable', check: { compiler: olderCompiler, state: 'uncheckable' } },
    },
  ])('answers a version $judged with that check', (testCase) =>
  {
    expect(getVersionCheckJudgment(testCase.version, testCase.compiler)).toEqual(testCase.expected);
  });

  it.each<{ expected: VersionCheckState; version: CheckedVersion; }>([
    { expected: 'pending', version: buildVersionOfStates({ newer: 'pending', older: 'undecided' }) },
    { expected: 'undecided', version: buildVersionOfStates({ newer: 'undecided', older: 'undecided' }) },
    { expected: 'not-checked', version: buildVersionOfStates({}) },
    { expected: 'not-checked', version: buildVersionOfStates({ anthropic: 'accepted' }) },
    { expected: 'not-checked', version: buildVersionOfStates({ anthropic: 'pending' }) },
  ])('answers $expected without a check that decides', (testCase) =>
  {
    expect(getVersionCheckJudgment(testCase.version, olderCompiler)).toEqual({ state: testCase.expected });
  });
});

describe('getVersionCheckState', () =>
{
  it.each<{ states: Parameters<typeof buildVersionOfStates>[0]; expected: VersionCheckState; }>([
    { states: { newer: 'accepted', older: 'refused' }, expected: 'accepted' },
    { states: { newer: 'pending', older: 'accepted' }, expected: 'accepted' },
    { states: { newer: 'undecided', older: 'refused' }, expected: 'refused' },
    { states: { newer: 'uncheckable', older: 'accepted' }, expected: 'uncheckable' },
    { states: { newer: 'undecided', older: 'pending' }, expected: 'pending' },
    { states: { newer: 'undecided' }, expected: 'undecided' },
    { states: { newer: 'pending', anthropic: 'accepted' }, expected: 'pending' },
    { states: { anthropic: 'refused' }, expected: 'not-checked' },
    { states: {}, expected: 'not-checked' },
  ])('reads $states as $expected for a reader without a pin', (testCase) =>
  {
    expect(getVersionCheckState(buildVersionOfStates(testCase.states))).toBe(testCase.expected);
  });
});

describe('listCountingCombinations', () =>
{
  const older = { glob: '1.0.0' };
  const newer = { glob: '1.1.0' };
  const newerCheck: SpecCheck = { compiler: newerCompiler, state: 'accepted', acceptedCombinations: [newer, older] };
  const olderCheck: SpecCheck = { compiler: olderCompiler, state: 'accepted', acceptedCombinations: [older] };

  it.each<{ reading: string; checks: SpecCheck[]; compiler: CompilerIdentity | null; expected: object[]; }>([
    {
      reading: 'every combination of the newest accepted check without a pin',
      checks: [olderCheck, newerCheck],
      compiler: null,
      expected: [newer, older],
    },
    {
      reading: 'those of the pinned compiler alone',
      checks: [newerCheck, olderCheck],
      compiler: olderCompiler,
      expected: [older],
    },
    {
      reading: 'those of an accepted check behind a pending one',
      checks: [{ compiler: newerCompiler, state: 'pending' }, olderCheck],
      compiler: null,
      expected: [older],
    },
    {
      reading: 'none where the check that counts is refused, whatever an older one was accepted with',
      checks: [{ compiler: newerCompiler, state: 'refused' }, olderCheck],
      compiler: null,
      expected: [],
    },
    {
      reading: 'none of another distribution',
      checks: [{ compiler: anthropicCompiler, state: 'accepted', acceptedCombinations: [older] }],
      compiler: null,
      expected: [],
    },
  ])('lists $reading', (testCase) =>
  {
    const version = parseCheckedVersion(testCase.checks, { glob: '^1.0.0' });

    expect(listCountingCombinations(version, testCase.compiler)).toEqual(testCase.expected);
  });

  it('lists the empty combination for a version that declares no dependency', () =>
  {
    expect(listCountingCombinations(buildVersionOfStates({ newer: 'accepted' }), null)).toEqual([{}]);
  });
});

const buildCandidate = (
  version: string,
  state: ResolvableVersionCandidate['state'],
  isYanked = false,
): ResolvableVersionCandidate =>
{
  return { version: versionSchema.parse(version), state: state, yank: isYanked ? yank : null };
};

describe('isVersionResolvable', () =>
{
  it('admits a published version that is not yanked', () =>
  {
    expect(isVersionResolvable(buildCandidate('1.0.0', 'published'))).toBe(true);
  });

  it('admits a deprecated version', () =>
  {
    const version = packageVersionSchema.parse(buildSpecVersionEntry('1.0.0', { deprecation: deprecation }));

    expect(isVersionResolvable(version)).toBe(true);
  });

  it('refuses a yanked version and an unpublished one', () =>
  {
    expect(isVersionResolvable(buildCandidate('1.0.0', 'published', true))).toBe(false);
    expect(isVersionResolvable(buildCandidate('1.0.0', 'unpublished'))).toBe(false);
  });
});

describe('findPublishedDeprecation', () =>
{
  it('answers the deprecation of a published version, and null for an unpublished one', () =>
  {
    const version = packageVersionSchema.parse(buildSpecVersionEntry('1.0.0', { deprecation: deprecation }));

    expect(findPublishedDeprecation(version)).toEqual(deprecation);
    expect(findPublishedDeprecation({ ...version, state: 'unpublished' })).toBeNull();
  });
});

describe('listVersionAdvisories', () =>
{
  const fixedAdvisory = buildSpecAdvisory();
  const openAdvisory = buildSpecAdvisory({
    id: 'RATTLEBELL-2026-0002',
    severity: 'low',
    affected: [{ introduced: '2.0.0', fixed: null }],
  });
  const withdrawnAdvisory = buildSpecAdvisory({ withdrawnAt: '2026-12-02T10:00:00.000Z' });
  const advisories = [openAdvisory, withdrawnAdvisory, fixedAdvisory];

  it('answers each standing advisory that reaches the version, with the fix of the range that holds it', () =>
  {
    const shared = { message: fixedAdvisory.summary, publishedAt: fixedAdvisory.publishedAt };
    const open = { ...shared, id: openAdvisory.id, severity: 'low', fixed: null };

    expect(listVersionAdvisories(versionSchema.parse('1.4.1'), advisories)).toEqual([
      { ...shared, id: fixedAdvisory.id, severity: 'high', fixed: '1.4.2' },
    ]);
    expect(listVersionAdvisories(versionSchema.parse('2.0.0'), advisories)).toEqual([
      open,
      { ...shared, id: fixedAdvisory.id, severity: 'high', fixed: '2.1.0' },
    ]);
    expect(listVersionAdvisories(versionSchema.parse('2.1.0'), advisories)).toEqual([open]);
    expect(listVersionAdvisories(versionSchema.parse('1.4.2'), advisories)).toEqual([]);
  });
});

describe('listAdvisoriesLeftBehind', () =>
{
  const first = buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0001' });
  const second = buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0002' });

  it.each([
    {
      title: 'every one for a version none reaches',
      left: { advisories: [first, second] },
      took: { advisories: [] },
      leftBehind: [first, second],
    },
    {
      title: 'only those that do not reach it too',
      left: { advisories: [first, second] },
      took: { advisories: [second] },
      leftBehind: [first],
    },
    {
      title: 'none that reaches the other version alone',
      left: { advisories: [] },
      took: { advisories: [first] },
      leftBehind: [],
    },
    {
      title: 'every one where the registry sent no word on the other version',
      left: { advisories: [first] },
      took: {},
      leftBehind: [first],
    },
  ])('lists $title', (example) =>
  {
    expect(listAdvisoriesLeftBehind(example.left, example.took)).toEqual(example.leftBehind);
  });

  it('counts a version that is not there as one no advisory reaches', () =>
  {
    expect(listAdvisoriesLeftBehind({ advisories: [first] }, null)).toEqual([first]);
    expect(listAdvisoriesLeftBehind(null, { advisories: [first] })).toEqual([]);
  });
});

describe('findNewestResolvableVersion', () =>
{
  it('picks the newest resolvable version over a newer yanked or unpublished one, and answers the entry itself', () =>
  {
    const newestResolvable = buildCandidate('1.2.0', 'published');
    const versions = [
      buildCandidate('1.0.0', 'published'),
      buildCandidate('1.3.0', 'unpublished'),
      buildCandidate('1.4.0', 'published', true),
      newestResolvable,
    ];

    expect(findNewestResolvableVersion(versions)).toBe(newestResolvable);
  });

  it('orders by semver precedence, 1.10.0 after 1.9.0', () =>
  {
    const versions = ['1.9.0', '1.10.0', '0.2.0'].map((version) => buildCandidate(version, 'published'));

    expect(findNewestResolvableVersion(versions)?.version).toBe('1.10.0');
  });

  it.each([
    [[]],
    [[buildCandidate('1.0.0', 'unpublished')]],
    [[buildCandidate('1.0.0', 'published', true), buildCandidate('2.0.0', 'unpublished')]],
  ])('answers null when no version is published and not yanked: %j', (versions) =>
  {
    expect(findNewestResolvableVersion(versions)).toBeNull();
  });
});
