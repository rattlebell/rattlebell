import type { SpecPlatform } from '@rattlebell/contract/package-document.fixtures';

import { packageNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  specAcceptedElsewhere,
  specCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { RangeJudgment } from './range-judgment.ts';
import type { CandidateRefusal, RefusedVersion, SearchRoot, VersionRefusalTooYoung } from './version-refusals.ts';

import { findFirstOldEnough, formatHeldBackVersions, judgeRange, orderCandidates } from './range-judgment.ts';
import { projectlessRoot } from './version-refusals.ts';

type SpecVersion = {
  version: string;
  platform?: SpecPlatform;
  // The message of its yank.
  yankedFor?: string;
  isYoung?: boolean;
  isUnpublished?: boolean;
};

const NOW = new Date('2026-06-01T00:00:00.000Z');
const FILE_PATH = packageNameSchema.parse('file_path');

const buildVersion = (params: SpecVersion): ReturnType<typeof buildSpecPackageVersion> =>
{
  return buildSpecPackageVersion({
    name: FILE_PATH,
    version: params.version,
    integrity: `sha256-${'A'.repeat(43)}=`,
    publishedAt: params.isYoung === true ? '2026-05-31T23:00:00.000Z' : '2026-01-01T00:00:00.000Z',
    platform: params.platform ?? 'accepted',
    state: params.isUnpublished === true ? 'unpublished' : 'published',
    yank: params.yankedFor === undefined
      ? null
      : { message: params.yankedFor, yankedAt: '2026-02-01T00:00:00.000Z' },
  });
};

const judge = (range: string, versions: SpecVersion[], lists: Partial<SearchRoot> = {}): RangeJudgment =>
{
  return judgeRange({
    context: {
      root: { ...projectlessRoot, ...lists },
      compiler: specCompiler,
      now: NOW,
      young: { kind: 'wait' },
      ageMetVersions: {},
      locked: null,
    },
    name: FILE_PATH,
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
  it.each<{ title: string; range: string; versions: SpecVersion[]; }>([
    { title: 'an empty document', range: '*', versions: [] },
    { title: 'a range above every version', range: '^9.0.0', versions: [{ version: '1.2.0' }] },
    { title: '* over a prerelease alone', range: '*', versions: [{ version: '1.0.0-rc.1' }] },
    { title: 'an unpublished version', range: '*', versions: [{ version: '1.0.0', isUnpublished: true }] },
  ])('is unsatisfied for $title', ({ range, versions }) =>
  {
    expect(judge(range, versions)).toEqual({ kind: 'unsatisfied' });
  });

  it.each<{ kind: string; versions: SpecVersion[]; }>([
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
    const versions: SpecVersion[] = [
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
    const versions: SpecVersion[] = [{ version: '2.0.0' }, { version: '3.0.0', platform: 'not-checked' }];
    const lists = { unsafeDependencies: { [FILE_PATH]: rangeSchema.parse('*') } };

    expect(getTakenVersion(judge('*', versions, lists))).toBe('2.0.0');
    expect(getTakenVersion(judge('^3.0.0', versions, lists))).toBe('3.0.0');
  });

  it('takes the refused version an entry of failedProofDependencies names, and no other refused one', () =>
  {
    const versions: SpecVersion[] = [
      { version: '1.0.0', platform: 'refused' },
      { version: '1.1.0', platform: 'refused' },
    ];
    const lists = { failedProofDependencies: { [FILE_PATH]: versionSchema.parse('1.0.0') } };

    expect(getTakenVersion(judge('1.0.0', versions, lists))).toBe('1.0.0');
    expect(judge('1.1.0', versions, lists).kind).toBe('held-back');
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

describe('findFirstOldEnough', () =>
{
  const buildTooYoung = (version: string, remainingMs: number): RefusedVersion<VersionRefusalTooYoung> =>
  {
    return {
      version: versionSchema.parse(version),
      reason: {
        kind: 'too-young',
        comesOfAgeAt: new Date(NOW.getTime() + remainingMs).toISOString(),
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

    expect(findFirstOldEnough([buildTooYoung('1.3.0', 2000), yanked, first, buildTooYoung('1.1.0', 3000)]))
      .toEqual(first);
  });

  it('finds none where no version only has to come of age', () =>
  {
    expect(findFirstOldEnough([yanked])).toBeNull();
  });
});
