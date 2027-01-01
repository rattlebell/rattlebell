import type { PackageVersion } from '@rattlebell/contract/package-document';

import { packageNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecVersionAdvisory,
  specAcceptedElsewhere,
  specCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { SpecAnsweredVersion } from './range-judgment.fixtures.ts';
import type { RangeJudgment } from './range-judgment.ts';
import type { CandidateRefusal, RefusedVersion, SearchRoot, VersionRefusalTooYoung } from './version-refusals.ts';

import { buildSpecAnsweredVersion, SPEC_NOW } from './range-judgment.fixtures.ts';
import {
  findFirstToComeOfAge,
  formatHeldBackVersions,
  judgeRange,
  orderCandidates,
  orderMoves,
  putPrereleasesLast,
} from './range-judgment.ts';
import { buildCandidateContext, projectlessRoot } from './version-refusals.ts';

const FILE_PATH = packageNameSchema.parse('file_path');

const buildVersion = (answered: SpecAnsweredVersion): PackageVersion =>
{
  return buildSpecAnsweredVersion(FILE_PATH, answered);
};

const judge = (range: string, versions: SpecAnsweredVersion[], lists: Partial<SearchRoot> = {}): RangeJudgment =>
{
  return judgeRange({
    context: buildCandidateContext({
      root: { ...projectlessRoot, ...lists },
      compiler: specCompiler,
      now: SPEC_NOW,
    }),
    document: buildSpecPackageDocumentFromVersions({ name: FILE_PATH, versions: versions.map(buildVersion) }),
    range: rangeSchema.parse(range),
  });
};

const getTakenVersion = (judgment: RangeJudgment): string | null =>
{
  return judgment.kind === 'taken' ? judgment.version.version : null;
};

const getHeldBackText = (judgment: RangeJudgment): string | null =>
{
  return judgment.kind === 'held-back' ? formatHeldBackVersions(judgment.heldBack) : null;
};

describe('judgeRange', () =>
{
  it.each<{ title: string; range: string; versions: SpecAnsweredVersion[]; }>([
    { title: 'an empty document', range: '*', versions: [] },
    { title: 'a range above every version', range: '^9.0.0', versions: [{ version: '1.2.0' }] },
    { title: '* over a prerelease alone', range: '*', versions: [{ version: '1.0.0-rc.1' }] },
    { title: 'an unpublished version', range: '*', versions: [{ version: '1.0.0', isUnpublished: true }] },
  ])('is unsatisfied for $title', ({ range, versions }) =>
  {
    expect(judge(range, versions)).toEqual({ kind: 'unsatisfied' });
  });

  it.each<{ kind: string; versions: SpecAnsweredVersion[]; }>([
    { kind: 'yanked', versions: [{ version: '1.0.0', yankedFor: 'Broken.' }] },
    {
      kind: 'not-accepted',
      versions: [{ version: '1.0.0', yankedFor: 'Broken.' }, { version: '1.1.0', platform: 'pending' }],
    },
    { kind: 'too-young', versions: [{ version: '1.0.0', platform: 'refused' }, { version: '1.1.0', isYoung: true }] },
  ])('is held back as $kind where every version of the range is refused', ({ kind, versions }) =>
  {
    // 2.0.0 is a candidate outside the range.
    expect(judge('^1.0.0', [...versions, { version: '2.0.0' }])).toMatchObject({
      kind: 'held-back',
      heldBack: { kind: kind },
    });
  });

  it('takes the newest candidate of the range, past a refused version and a prerelease', () =>
  {
    const versions: SpecAnsweredVersion[] = [
      { version: '1.9.0' },
      { version: '1.10.0' },
      { version: '1.11.0', platform: 'refused' },
      { version: '1.12.0-rc.1' },
      { version: '2.0.0' },
    ];

    expect(getTakenVersion(judge('^1.0.0', versions))).toBe('1.10.0');
    expect(getTakenVersion(judge('*', versions))).toBe('2.0.0');
  });

  it('takes an accepted version before a newer unchecked one in unsafeDependencies', () =>
  {
    const versions: SpecAnsweredVersion[] = [{ version: '2.0.0' }, { version: '3.0.0', platform: 'not-checked' }];
    const lists = { unsafeDependencies: { [FILE_PATH]: rangeSchema.parse('*') } };

    expect(getTakenVersion(judge('*', versions, lists))).toBe('2.0.0');
    expect(getTakenVersion(judge('^3.0.0', versions, lists))).toBe('3.0.0');
  });

  it('takes the refused version an entry of failedProofDependencies names, and no other refused one', () =>
  {
    const versions: SpecAnsweredVersion[] = [
      { version: '1.0.0', platform: 'refused' },
      { version: '1.1.0', platform: 'refused' },
    ];
    const lists = { failedProofDependencies: { [FILE_PATH]: versionSchema.parse('1.0.0') } };

    expect(getTakenVersion(judge('1.0.0', versions, lists))).toBe('1.0.0');
    expect(judge('1.1.0', versions, lists).kind).toBe('held-back');
  });

  it('takes a yanked version for a command that takes them, but only where no other one fits', () =>
  {
    const judgeTakingYanked = (range: string): RangeJudgment =>
    {
      return judgeRange({
        context: buildCandidateContext({ now: SPEC_NOW, yanked: 'take' }),
        document: buildSpecPackageDocumentFromVersions({
          name: FILE_PATH,
          versions: [
            buildVersion({ version: '1.0.0' }),
            buildVersion({ version: '1.1.0', yankedFor: 'Broken.' }),
            buildVersion({ version: '1.2.0', yankedFor: 'Broken.', platform: 'refused' }),
          ],
        }),
        range: rangeSchema.parse(range),
      });
    };

    expect(getTakenVersion(judgeTakingYanked('^1.0.0'))).toBe('1.0.0');
    expect(getTakenVersion(judgeTakingYanked('1.1.0'))).toBe('1.1.0');
    expect(judgeTakingYanked('1.2.0')).toMatchObject({ kind: 'held-back', heldBack: { kind: 'not-accepted' } });
  });

  it('reads no version the caller hides, neither as one to take nor as one that is held back', () =>
  {
    const judgeHiding = (hiddenVersion: string): RangeJudgment =>
    {
      return judgeRange({
        context: buildCandidateContext({
          now: SPEC_NOW,
          isVersionHidden: (_, { version }) => version === hiddenVersion,
        }),
        document: buildSpecPackageDocumentFromVersions({
          name: FILE_PATH,
          versions: [buildVersion({ version: '1.0.0' }), buildVersion({ version: '1.1.0' })],
        }),
        range: rangeSchema.parse('^1.1.0'),
      });
    };

    expect(getTakenVersion(judgeHiding('1.0.0'))).toBe('1.1.0');
    expect(judgeHiding('1.1.0')).toEqual({ kind: 'unsatisfied' });
  });
});

describe('orderCandidates', () =>
{
  it('puts the kept locked version first, then each platform tier newest first, and a yanked one last', () =>
  {
    const candidates = [
      buildVersion({ version: '6.0.0', yankedFor: 'Broken.' }),
      buildVersion({ version: '5.0.0', platform: 'refused' }),
      buildVersion({ version: '4.0.0', platform: 'uncheckable' }),
      buildVersion({ version: '3.0.0', platform: specAcceptedElsewhere }),
      buildVersion({ version: '1.0.0' }),
      buildVersion({ version: '2.0.0' }),
      buildVersion({ version: '0.1.0', platform: 'refused' }),
    ];
    const ordered = orderCandidates({
      candidates: candidates,
      keptLockedVersion: versionSchema.parse('0.1.0'),
      compiler: specCompiler,
    });

    expect(ordered.map((candidate) => candidate.version)).toEqual([
      '0.1.0',
      '2.0.0',
      '1.0.0',
      '3.0.0',
      '4.0.0',
      '5.0.0',
      '6.0.0',
    ]);
  });

  it('moves no version for an advisory that reaches it', () =>
  {
    const advisories = [buildSpecVersionAdvisory()];
    const candidates = [
      { ...buildVersion({ version: '1.0.0' }), advisories: advisories },
      buildVersion({ version: '2.0.0' }),
      { ...buildVersion({ version: '3.0.0' }), advisories: advisories },
      buildVersion({ version: '4.0.0', platform: 'pending' }),
    ];
    const ordered = orderCandidates({ candidates: candidates, keptLockedVersion: null, compiler: specCompiler });

    expect(ordered.map((candidate) => candidate.version)).toEqual(['3.0.0', '2.0.0', '1.0.0', '4.0.0']);
  });
});

describe('orderMoves', () =>
{
  const order = (versions: SpecAnsweredVersion[]): { newer: string[]; older: string[]; } =>
  {
    const moves = orderMoves({
      context: { root: projectlessRoot, compiler: specCompiler, now: SPEC_NOW },
      name: FILE_PATH,
      versions: versions.map(buildVersion),
      heldVersion: versionSchema.parse('2.0.0'),
    });

    return {
      newer: moves.newer.map((version) => version.version),
      older: moves.older.map((version) => version.version),
    };
  };

  it('puts the versions on each side of the held one nearest first, without the held one', () =>
  {
    expect(order([
      { version: '3.0.0' },
      { version: '1.0.0' },
      { version: '2.0.0' },
      { version: '2.1.0' },
      { version: '1.9.0' },
    ])).toEqual({ newer: ['2.1.0', '3.0.0'], older: ['1.9.0', '1.0.0'] });
  });

  it('puts the newer versions that are too young after the others, also one that closes an advisory', () =>
  {
    expect(order([
      { version: '1.8.0' },
      { version: '1.9.0', isYoung: true },
      { version: '2.0.0', advisories: [buildSpecVersionAdvisory()] },
      { version: '2.0.1', isYoung: true },
      { version: '2.0.2', isYoung: true },
      { version: '2.1.0' },
    ])).toEqual({ newer: ['2.1.0', '2.0.1', '2.0.2'], older: ['1.9.0', '1.8.0'] });
  });

  it('puts the platform tier before the age and the distance', () =>
  {
    expect(order([
      { version: '1.8.0' },
      { version: '1.9.0', platform: 'pending' },
      { version: '2.0.1', platform: 'pending' },
      { version: '2.0.2', platform: specAcceptedElsewhere },
      { version: '2.1.0', isYoung: true },
    ])).toEqual({ newer: ['2.1.0', '2.0.2', '2.0.1'], older: ['1.8.0', '1.9.0'] });
  });
});

describe('putPrereleasesLast', () =>
{
  it('keeps the order among the releases and among the prereleases', () =>
  {
    const versions = ['2.0.0-rc.1', '1.0.0', '1.1.0-rc.1', '3.0.0'];
    const ordered = putPrereleasesLast(versions.map((version) => buildVersion({ version: version })));

    expect(ordered.map((version) => version.version))
      .toEqual(['1.0.0', '3.0.0', '2.0.0-rc.1', '1.1.0-rc.1']);
  });
});

describe('formatHeldBackVersions', () =>
{
  it('names each yanked version with the message of its yank, newest first', () =>
  {
    const judgment = judge('*', [
      { version: '1.0.0', yankedFor: 'Broken.' },
      { version: '1.1.0', yankedFor: 'Worse.' },
    ]);

    expect(getHeldBackText(judgment)).toBe('1.1.0 ("Worse."), 1.0.0 ("Broken.")');
  });

  it('names each version the platform holds back with its reason, newest first', () =>
  {
    const judgment = judge('*', [{ version: '1.0.0', platform: 'refused' }, { version: '1.1.0', platform: 'pending' }]);

    expect(getHeldBackText(judgment)).toBe(
      '1.1.0 (its check at the platform still runs), 1.0.0 (the platform refused its proof)',
    );
  });

  it('names a version that is too young with the time it comes of age', () =>
  {
    const judgment = judge('*', [{ version: '1.0.0', isYoung: true }], { minimumReleaseAgeHours: 24 });

    expect(getHeldBackText(judgment)).toBe(
      '1.0.0 (proved, but younger than the minimum release age until 2026-06-01T23:00:00.000Z, in 23 hours)',
    );
  });
});

describe('findFirstToComeOfAge', () =>
{
  const buildTooYoung = (version: string, remainingMs: number): RefusedVersion<VersionRefusalTooYoung> =>
  {
    return {
      version: versionSchema.parse(version),
      reason: {
        kind: 'too-young',
        comesOfAgeAt: new Date(SPEC_NOW.getTime() + remainingMs).toISOString(),
        remainingMs: remainingMs,
        acceptanceRefusal: null,
      },
    };
  };
  const yanked: RefusedVersion<CandidateRefusal> = {
    version: versionSchema.parse('1.0.0'),
    reason: { kind: 'yanked' },
  };

  it('finds the version whose wait ends first', () =>
  {
    const first = buildTooYoung('1.2.0', 1000);

    expect(findFirstToComeOfAge([buildTooYoung('1.3.0', 2000), yanked, first, buildTooYoung('1.1.0', 3000)]))
      .toEqual(first);
  });

  it('finds none where no version only has to come of age', () =>
  {
    expect(findFirstToComeOfAge([yanked])).toBeNull();
  });
});
