import type { DependencyCombination } from '@rattlebell/contract/checks';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageDocument, PackageVersion, VersionCheckJudgment } from '@rattlebell/contract/package-document';
import type { SpecPlatform } from '@rattlebell/contract/package-document.fixtures';

import { buildSpecAdvisory } from '@rattlebell/contract/advisories.fixtures';
import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import { listVersionAdvisories } from '@rattlebell/contract/package-document';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecVersionAdvisory,
  specAcceptedElsewhere,
  specCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { SpecAnsweredVersion } from './range-judgment.fixtures.ts';
import type {
  CandidateContext,
  CandidateRefusal,
  RefusedVersion,
  ReleaseAgeWait,
  VersionRefusalNotAccepted,
  YoungFix,
  YoungVersion,
  YoungVersions,
} from './version-refusals.ts';

import { buildSpecAnsweredVersion, SPEC_NOW } from './range-judgment.fixtures.ts';
import { specAcceptedElsewhereRefusal } from './version-refusals.fixtures.ts';
import {
  buildCandidateContext,
  findBindingReleaseAgeWait,
  findCandidateRefusal,
  findYoungFix,
  formatRefusedVersion,
  formatTakenFrom,
  formatUnprovedVersion,
  getHelpingList,
  getVersionAgeMs,
  isVersionWaived,
  judgeHeldBackVersions,
  listCandidateVersions,
  projectlessRoot,
} from './version-refusals.ts';

type NotAcceptedState = Exclude<VersionRefusalNotAccepted['state'], 'accepted-elsewhere'>;

const FILE_PATH = packageNameSchema.parse('file_path');

const provedWithOtherCompiler: RefusedVersion<VersionRefusalNotAccepted> = {
  version: versionSchema.parse('1.5.0'),
  reason: specAcceptedElsewhereRefusal,
};

const buildRefusedVersion = (state: NotAcceptedState): RefusedVersion<VersionRefusalNotAccepted> =>
{
  return { version: versionSchema.parse('1.5.0'), reason: { kind: 'not-accepted', state: state } };
};

const buildFilePathVersion = (version: string, platform: SpecPlatform): PackageVersion =>
{
  return buildSpecPackageVersion({ name: FILE_PATH, version: version, platform: platform });
};

const buildFilePathDocument = (versions: SpecAnsweredVersion[]): PackageDocument =>
{
  return buildSpecPackageDocumentFromVersions({
    name: FILE_PATH,
    versions: versions.map((version) => buildSpecAnsweredVersion(FILE_PATH, version)),
  });
};

const buildFilePathLockfile = (version: string): LockfileFormat2 =>
{
  return lockfileFormat2Schema.parse({
    formatVersion: 2,
    packages: {
      [FILE_PATH]: { source: 'registry', version: version, integrity: `sha256-${'A'.repeat(43)}=`, dependencies: [] },
    },
  });
};

// The last of the versions with the document of all of them.
const buildLastVersionToJudge = (
  versions: SpecAnsweredVersion[],
): { document: PackageDocument; version: PackageVersion; } =>
{
  const document = buildFilePathDocument(versions);
  const version = document.versions.at(-1);

  if (version === undefined)
  {
    throw new Error('A case names no version to judge.');
  }

  return { document: document, version: version };
};

const findFix = (versions: SpecAnsweredVersion[], context: Partial<CandidateContext> = {}): YoungFix | null =>
{
  return findYoungFix({
    context: buildCandidateContext({ now: SPEC_NOW, ...context }),
    ...buildLastVersionToJudge(versions),
  });
};

// What the registry says of version 1.5.0 of file_path for it to read as each state in a project of specCompiler.
const platforms: Record<VersionCheckJudgment['state'], SpecPlatform> = {
  'accepted': 'accepted',
  'accepted-elsewhere': specAcceptedElsewhere,
  'pending': 'pending',
  'undecided': 'undecided',
  'not-checked': 'not-checked',
  'uncheckable': 'uncheckable',
  'refused': 'refused',
};

describe('isVersionWaived', () =>
{
  it.each<{ title: string; lists: object; waivedStates: string[]; }>([
    { title: 'no state without an entry', lists: {}, waivedStates: [] },
    {
      title: 'no state for an entry of dependencies',
      lists: { dependencies: { file_path: '^1.0.0' } },
      waivedStates: [],
    },
    {
      title: 'every state but refused for an entry of unsafeDependencies',
      lists: { unsafeDependencies: { file_path: '^1.0.0' } },
      waivedStates: ['accepted', 'accepted-elsewhere', 'pending', 'undecided', 'not-checked', 'uncheckable'],
    },
    {
      title: 'every state but uncheckable of the version an entry of failedProofDependencies names',
      lists: { failedProofDependencies: { file_path: '1.5.0' } },
      waivedStates: ['accepted', 'accepted-elsewhere', 'pending', 'undecided', 'not-checked', 'refused'],
    },
    {
      title: 'no state of another version than the one an entry of failedProofDependencies names',
      lists: { failedProofDependencies: { file_path: '1.4.0' } },
      waivedStates: [],
    },
  ])('lifts $title', (example) =>
  {
    const root = projectManifestSchema.parse({
      name: 'app',
      version: '1.0.0',
      description: 'An app.',
      license: 'MIT',
      ...example.lists,
    });
    const waivedStates = Object.entries(platforms).flatMap(([state, platform]) =>
    {
      const isWaived = isVersionWaived({
        root: root,
        compiler: specCompiler,
        name: FILE_PATH,
        version: buildFilePathVersion('1.5.0', platform),
      });

      return isWaived ? [state] : [];
    });

    expect(waivedStates).toEqual(example.waivedStates);
  });
});

describe('findCandidateRefusal', () =>
{
  const context = buildCandidateContext({
    root: projectManifestSchema.parse({ name: 'app', version: '1.0.0', description: 'An app.', license: 'MIT' }),
    compiler: specCompiler,
    now: SPEC_NOW,
  });
  const findRefusalKind = (
    answered: Partial<SpecAnsweredVersion>,
    yankLiftedVersions?: DependencyCombination,
  ): string | null =>
  {
    const refusal = findCandidateRefusal({
      context: yankLiftedVersions === undefined ? context : { ...context, yankLiftedVersions: yankLiftedVersions },
      ...buildLastVersionToJudge([{ version: '1.5.0', yankedFor: 'Broken.', ...answered }]),
    });

    return refusal?.kind ?? null;
  };

  it('takes a yanked version whose yank a further lock lifts, and no other one', () =>
  {
    expect(findRefusalKind({}, { [FILE_PATH]: versionSchema.parse('1.5.0') })).toBeNull();
    expect(findRefusalKind({}, { [FILE_PATH]: versionSchema.parse('1.4.0') })).toBe('yanked');
    expect(findRefusalKind({}, { [packageNameSchema.parse('json')]: versionSchema.parse('1.5.0') })).toBe('yanked');
    expect(findRefusalKind({})).toBe('yanked');
  });

  it.each<{ kind: string; answered: Partial<SpecAnsweredVersion>; }>([
    { kind: 'not-accepted', answered: { platform: 'refused' } },
    { kind: 'too-young', answered: { isYoung: true } },
  ])('refuses such a version that is $kind', ({ kind, answered }) =>
  {
    expect(findRefusalKind(answered, { [FILE_PATH]: versionSchema.parse('1.5.0') })).toBe(kind);
  });
});

describe('findYoungFix', () =>
{
  const first = buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0001' });
  const second = buildSpecVersionAdvisory({ id: 'RATTLEBELL-2026-0002' });
  const affected: SpecAnsweredVersion = { version: '1.4.0', advisories: [first] };
  const candidate: SpecAnsweredVersion = { version: '1.4.0-rc.1', advisories: [first] };
  const young: SpecAnsweredVersion = { version: '1.4.2', isYoung: true };
  const withdrawnAdvisory = buildSpecAdvisory({ withdrawnAt: '2026-12-03T10:00:00.000Z' });

  it.each<{ title: string; versions: SpecAnsweredVersion[]; context?: Partial<CandidateContext>; }>([
    { title: 'the nearest version no advisory reaches', versions: [affected, young] },
    {
      title: 'a version above an unproved one the root waives',
      versions: [{ ...affected, platform: 'pending' }, young],
      context: { root: { ...projectlessRoot, unsafeDependencies: { [FILE_PATH]: rangeSchema.parse('^1.0.0') } } },
    },
    {
      title: 'a version above a yanked one the lock holds',
      versions: [{ ...affected, yankedFor: 'Broken.' }, young],
      context: { locked: buildFilePathLockfile('1.4.0') },
    },
    {
      title: 'a version above a young one the lock holds, once its own fix proved incomplete',
      versions: [
        { ...affected, yankedFor: 'Broken.' },
        { version: '1.4.1', isYoung: true, advisories: [first] },
        young,
      ],
      context: { locked: buildFilePathLockfile('1.4.1') },
    },
    {
      title: 'a version above one the lock holds and the platform accepts no longer',
      versions: [{ ...affected, platform: 'refused' }, young],
      context: { locked: buildFilePathLockfile('1.4.0') },
    },
    {
      title: 'a version above a young one whose age counts as met',
      versions: [{ ...affected, isYoung: true }, young],
      context: { ageMetVersions: { [FILE_PATH]: versionSchema.parse('1.4.0') } },
    },
    {
      title: 'a version above a yanked one whose age counts as met',
      versions: [{ ...affected, yankedFor: 'Broken.' }, young],
      context: { ageMetVersions: { [FILE_PATH]: versionSchema.parse('1.4.0') } },
    },
    {
      title: 'a version past a yanked rival',
      versions: [affected, { version: '1.4.1', yankedFor: 'Broken.' }, young],
    },
    {
      title: 'a version past a rival the platform has not accepted',
      versions: [affected, { version: '1.4.1', platform: 'pending' }, young],
    },
    { title: 'a release past a prerelease', versions: [affected, { version: '1.4.1-rc.1' }, young] },
    { title: 'the first release above a prerelease', versions: [candidate, young] },
    {
      title: 'a release above a prerelease the lock holds',
      versions: [{ version: '1.3.0' }, candidate, young],
      context: { locked: buildFilePathLockfile('1.4.0-rc.1') },
    },
    {
      title: 'a release above a prerelease whose age counts as met',
      versions: [{ version: '1.3.0' }, candidate, young],
      context: { ageMetVersions: { [FILE_PATH]: versionSchema.parse('1.4.0-rc.1') } },
    },
    {
      title: 'a version that is still to come by the clock of this machine',
      versions: [affected, { version: '1.4.2', publishedAt: '2026-06-01T05:00:00.000Z' }],
    },
  ])('finds $title', ({ versions, context }) =>
  {
    expect(findFix(versions, context)?.closedAdvisories).toEqual([first]);
  });

  it.each<{ title: string; versions: SpecAnsweredVersion[]; context?: Partial<CandidateContext>; }>([
    { title: 'that is old enough by itself', versions: [affected, { version: '1.4.2' }] },
    {
      title: 'the settings of the root admit already',
      versions: [affected, young],
      context: { root: { ...projectlessRoot, minimumReleaseAgeExclude: [FILE_PATH] } },
    },
    {
      title: 'that a clock ahead makes old enough',
      versions: [affected, young],
      context: { now: new Date('2026-06-05T00:00:00.000Z') },
    },
    { title: 'of a package no advisory reaches', versions: [{ version: '1.4.0' }, young] },
    {
      title: 'whose advisory is withdrawn',
      versions: [
        { version: '1.4.0', advisories: listVersionAdvisories(versionSchema.parse('1.4.0'), [withdrawnAdvisory]) },
        young,
      ],
    },
    {
      title: 'of a registry that sends no word on advisories',
      versions: [{ version: '1.4.0', advisories: null }, { ...young, advisories: null }],
    },
    {
      title: 'whose own advisories the registry leaves open',
      versions: [affected, { ...young, advisories: null }],
    },
    { title: 'the same advisory still reaches', versions: [affected, { ...young, advisories: [first] }] },
    {
      title: 'that closes one advisory alone while another reaches it',
      versions: [{ ...affected, advisories: [first, second] }, { ...young, advisories: [second] }],
    },
    { title: 'that is yanked', versions: [affected, { ...young, yankedFor: 'Broken.' }] },
    { title: 'the platform has not accepted', versions: [affected, { ...young, platform: 'pending' }] },
    {
      title: 'the root waives and the platform has not accepted',
      versions: [affected, { ...young, platform: 'pending' }],
      context: { root: { ...projectlessRoot, unsafeDependencies: { [FILE_PATH]: rangeSchema.parse('^1.0.0') } } },
    },
    {
      title: 'the platform accepted with another compiler',
      versions: [affected, { ...young, platform: specAcceptedElsewhere }],
      context: { compiler: specCompiler },
    },
    { title: 'above an affected one that is too young itself', versions: [{ ...affected, isYoung: true }, young] },
    { title: 'above an affected one that is yanked', versions: [{ ...affected, yankedFor: 'Broken.' }, young] },
    {
      title: 'above an affected one the platform has not accepted',
      versions: [{ ...affected, platform: 'pending' }, young],
    },
    {
      title: 'above an affected prerelease while an older release stands',
      versions: [{ version: '1.3.0' }, candidate, young],
    },
    { title: 'below the affected one', versions: [{ version: '1.5.0', advisories: [first] }, young] },
    { title: 'behind a rival that is old enough', versions: [affected, { version: '1.4.1' }, young] },
    { title: 'behind a nearer young one', versions: [affected, { version: '1.4.1', isYoung: true }, young] },
    {
      title: 'behind a rival the caller hides',
      versions: [affected, { version: '1.4.1' }, young],
      context: { isVersionHidden: (_, { version }) => version === '1.4.1' },
    },
  ])('finds no version $title', ({ versions, context }) =>
  {
    expect(findFix(versions, context)).toBeNull();
  });

  it('names its age and each advisory it closes once, that of the nearest version first', () =>
  {
    const versions: SpecAnsweredVersion[] = [
      { version: '1.3.0', advisories: [first] },
      { version: '1.4.0', advisories: [second, first] },
      young,
    ];

    expect(findFix(versions)).toEqual({
      name: 'file_path',
      version: '1.4.2',
      publishedAt: '2026-05-31T23:00:00.000Z',
      ageMs: 3_600_000,
      closedAdvisories: [second, first],
    });
  });

  describe('for the locked version', () =>
  {
    const locked = buildFilePathLockfile('1.4.2');
    // 71 hours before SPEC_NOW.
    const lockedVersion: SpecAnsweredVersion = { version: '1.4.2', publishedAt: '2026-05-29T01:00:00.000Z' };

    it.each<{ title: string; versions: SpecAnsweredVersion[]; }>([
      {
        title: 'another advisory reaches it since',
        versions: [{ ...affected, advisories: [first, second] }, { ...lockedVersion, advisories: [second] }],
      },
      { title: 'it is yanked since', versions: [affected, { ...lockedVersion, yankedFor: 'Broken.' }] },
      {
        title: 'the affected version is yanked since',
        versions: [{ ...affected, yankedFor: 'Broken.' }, lockedVersion],
      },
      {
        title: 'the affected version was a prerelease beside an older release',
        versions: [{ version: '1.3.0' }, candidate, lockedVersion],
      },
      {
        title: 'a nearer version came of age since',
        versions: [affected, { version: '1.4.1', publishedAt: '2026-05-28T16:00:00.000Z' }, lockedVersion],
      },
    ])('stands where $title', ({ versions }) =>
    {
      expect(findFix(versions, { locked: locked })?.closedAdvisories).toEqual([first]);
    });

    it.each<{ title: string; versions: SpecAnsweredVersion[]; }>([
      { title: 'no advisory stands any more', versions: [{ version: '1.4.0' }, lockedVersion] },
      {
        title: 'every advisory of the older version reaches it too',
        versions: [affected, { ...lockedVersion, advisories: [first] }],
      },
      {
        title: 'a nearer version was old enough when it came out',
        versions: [affected, { version: '1.4.1' }, lockedVersion],
      },
      {
        title: 'the platform accepts it no longer',
        versions: [affected, { ...lockedVersion, platform: 'refused' }],
      },
    ])('ends where $title', ({ versions }) =>
    {
      expect(findFix(versions, { locked: locked })).toBeNull();
    });
  });
});

describe('listCandidateVersions', () =>
{
  const listCandidates = (hiddenVersions: string[]): string[] =>
  {
    const candidates = listCandidateVersions({
      context: buildCandidateContext({
        now: SPEC_NOW,
        isVersionHidden: (name, { version }) => name === FILE_PATH && hiddenVersions.includes(version),
      }),
      document: buildFilePathDocument([
        { version: '1.4.0', advisories: [buildSpecVersionAdvisory()] },
        { version: '1.4.1', isYoung: true },
        { version: '1.4.2', isYoung: true },
        { version: '1.4.3', isUnpublished: true },
      ]),
    });

    return candidates.map((candidate) => candidate.version);
  };

  it('takes the nearest version that closes an advisory, however young, and no young one behind it', () =>
  {
    expect(listCandidates([])).toEqual(['1.4.0', '1.4.1']);
  });

  it('leaves out what the caller hides, and lets no other young version in for it', () =>
  {
    expect(listCandidates(['1.4.1'])).toEqual(['1.4.0']);
    expect(listCandidates(['1.4.0'])).toEqual(['1.4.1']);
  });
});

describe('findBindingReleaseAgeWait', () =>
{
  const findWait = (versions: SpecAnsweredVersion[]): ReleaseAgeWait | null =>
  {
    return findBindingReleaseAgeWait({
      context: buildCandidateContext({ now: SPEC_NOW }),
      ...buildLastVersionToJudge(versions),
    });
  };

  it('is null for a version that closes an advisory and for one that is old enough', () =>
  {
    const affected: SpecAnsweredVersion = { version: '1.4.0', advisories: [buildSpecVersionAdvisory()] };

    expect(findWait([affected, { version: '1.4.1', isYoung: true }])).toBeNull();
    expect(findWait([{ version: '1.4.1' }])).toBeNull();
  });

  it('says until when an install waits for every other version', () =>
  {
    expect(findWait([{ version: '1.4.0' }, { version: '1.4.1', isYoung: true }])).toEqual({
      comesOfAgeAt: '2026-06-03T23:00:00.000Z',
      remainingMs: 255_600_000,
    });
  });
});

describe('getVersionAgeMs', () =>
{
  it.each([
    { title: 'the time since the publish', publishedAt: '2026-05-31T23:00:00.000Z', ageMs: 3_600_000 },
    { title: '0 for a publish that is still to come', publishedAt: '2026-06-01T05:00:00.000Z', ageMs: 0 },
  ])('answers $title', ({ publishedAt, ageMs }) =>
  {
    expect(getVersionAgeMs(publishedAt, SPEC_NOW)).toBe(ageMs);
  });
});

describe('formatTakenFrom', () =>
{
  const buildYoungVersion = (name: string, remainingHours: number): YoungVersion =>
  {
    const remainingMs = remainingHours * 3_600_000;

    return {
      name: packageNameSchema.parse(name),
      version: versionSchema.parse('1.5.0'),
      publishedAt: '2026-05-31T23:00:00.000Z',
      reason: {
        kind: 'too-young',
        comesOfAgeAt: new Date(SPEC_NOW.getTime() + remainingMs).toISOString(),
        remainingMs: remainingMs,
        acceptanceRefusal: null,
      },
    };
  };
  const filePath = buildYoungVersion('file_path', 5);
  const json = buildYoungVersion('json', 10);
  const yaml = buildYoungVersion('yaml', 3);

  it.each<{ title: string; youngVersions: YoungVersions; text: string; }>([
    {
      title: 'the version alone',
      youngVersions: [filePath],
      text: 'An install takes it from 2026-06-01T05:00:00.000Z, in 5 hours.',
    },
    {
      title: 'the version and one below it',
      youngVersions: [filePath, json],
      text:
        'An install takes it together with json 1.5.0, which is too young as well, from 2026-06-01T10:00:00.000Z, in 10 hours.',
    },
    {
      title: 'others alone',
      youngVersions: [yaml, json],
      text:
        'An install takes it together with yaml 1.5.0, json 1.5.0, which are too young, from 2026-06-01T10:00:00.000Z, in 10 hours.',
    },
  ])('says from when an install takes a version that waits for $title', ({ youngVersions, text }) =>
  {
    expect(formatTakenFrom(FILE_PATH, youngVersions)).toBe(text);
  });
});

describe('judgeHeldBackVersions', () =>
{
  const yanked: CandidateRefusal = { kind: 'yanked' };
  const pending: CandidateRefusal = { kind: 'not-accepted', state: 'pending' };
  const tooYoung: CandidateRefusal = {
    kind: 'too-young',
    comesOfAgeAt: '2026-01-04T00:00:00.000Z',
    remainingMs: 3_600_000,
    acceptanceRefusal: null,
  };

  // Refuses 1.0.0, 1.1.0, and so on for these reasons, null for a candidate.
  const judge = (refusals: (CandidateRefusal | null)[]): { kind: string; versions: string[]; } | null =>
  {
    const versions = refusals.map((_, index) => buildFilePathVersion(`1.${index}.0`, 'accepted'));
    const heldBack = judgeHeldBackVersions(versions, (version) => refusals[versions.indexOf(version)] ?? null);

    return heldBack === null
      ? null
      : { kind: heldBack.kind, versions: heldBack.versions.map((version) => version.version) };
  };

  it.each([
    {
      title: 'the yank where it holds back all of them',
      refusals: [yanked, yanked],
      judged: { kind: 'yanked', versions: ['1.0.0', '1.1.0'] },
    },
    {
      title: 'the platform where the others are yanked, and leaves those out',
      refusals: [yanked, pending],
      judged: { kind: 'not-accepted', versions: ['1.1.0'] },
    },
    {
      title: 'the release age of one before every other reason, and keeps all of them',
      refusals: [yanked, pending, tooYoung],
      judged: { kind: 'too-young', versions: ['1.0.0', '1.1.0', '1.2.0'] },
    },
    { title: 'nothing where one of them is a candidate', refusals: [yanked, null, tooYoung], judged: null },
  ])('counts $title', (example) =>
  {
    expect(judge(example.refusals)).toEqual(example.judged);
  });
});

describe('getHelpingList', () =>
{
  it.each<{ states: NotAcceptedState[]; list: string; }>([
    { states: ['refused'], list: 'failedProofDependencies' },
    { states: ['uncheckable'], list: 'unsafeDependencies' },
    { states: ['refused', 'uncheckable'], list: 'unsafeDependencies' },
  ])('names $list for versions that are $states', (example) =>
  {
    expect(getHelpingList(example.states.map(buildRefusedVersion))).toBe(example.list);
  });
});

describe('formatRefusedVersion', () =>
{
  it('names the compiler a version is proved with beside the one of the project', () =>
  {
    expect(formatRefusedVersion(provedWithOtherCompiler)).toBe(
      '1.5.0 (proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3)',
    );
  });

  it.each<{ state: NotAcceptedState; text: string; }>([
    { state: 'pending', text: '1.5.0 (its check at the platform still runs)' },
    { state: 'refused', text: '1.5.0 (the platform refused its proof)' },
    { state: 'undecided', text: '1.5.0 (undecided at the platform)' },
    { state: 'uncheckable', text: '1.5.0 (the platform cannot check it, which is no fault found in it)' },
    {
      state: 'not-checked',
      text: '1.5.0 (the platform has not checked it, and checks it only when somebody asks)',
    },
  ])('says why a version that is $state is held back', (example) =>
  {
    expect(formatRefusedVersion(buildRefusedVersion(example.state))).toBe(example.text);
  });
});

describe('formatUnprovedVersion', () =>
{
  it('does not say that the project uses the compiler it was judged for', () =>
  {
    expect(formatUnprovedVersion(provedWithOtherCompiler)).toBe(
      '1.5.0 (proved with Rattle Foundation 0.1.0-preview.2, not with Rattle Foundation 0.1.0-preview.3)',
    );
  });

  it('words every other refusal as formatRefusedVersion does', () =>
  {
    const pending = buildRefusedVersion('pending');

    expect(formatUnprovedVersion(pending)).toBe(formatRefusedVersion(pending));
  });
});
