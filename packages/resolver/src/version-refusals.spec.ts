import type { DependencyCombination } from '@rattlebell/contract/checks';
import type { PackageVersion, VersionCheckJudgment } from '@rattlebell/contract/package-document';
import type { SpecPlatform } from '@rattlebell/contract/package-document.fixtures';

import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecPackageVersion,
  specAcceptedElsewhere,
  specCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { SpecAnsweredVersion } from './range-judgment.fixtures.ts';
import type { CandidateRefusal, RefusedVersion, VersionRefusalNotAccepted } from './version-refusals.ts';

import { buildSpecAnsweredVersion, SPEC_NOW } from './range-judgment.fixtures.ts';
import { specAcceptedElsewhereRefusal } from './version-refusals.fixtures.ts';
import {
  buildCandidateContext,
  findCandidateRefusal,
  formatRefusedVersion,
  formatUnprovedVersion,
  getHelpingList,
  isVersionWaived,
  judgeHeldBackVersions,
} from './version-refusals.ts';

type NotAcceptedState = Exclude<VersionRefusalNotAccepted['state'], 'accepted-elsewhere'>;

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
  return buildSpecPackageVersion({ name: 'file_path', version: version, platform: platform });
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
        name: packageNameSchema.parse('file_path'),
        version: buildFilePathVersion('1.5.0', platform),
      });

      return isWaived ? [state] : [];
    });

    expect(waivedStates).toEqual(example.waivedStates);
  });
});

describe('findCandidateRefusal', () =>
{
  const name = packageNameSchema.parse('file_path');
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
      name: name,
      version: buildSpecAnsweredVersion('file_path', { version: '1.5.0', yankedFor: 'Broken.', ...answered }),
    });

    return refusal?.kind ?? null;
  };

  it('takes a yanked version whose yank a further lock lifts, and no other one', () =>
  {
    expect(findRefusalKind({}, { [name]: versionSchema.parse('1.5.0') })).toBeNull();
    expect(findRefusalKind({}, { [name]: versionSchema.parse('1.4.0') })).toBe('yanked');
    expect(findRefusalKind({}, { [packageNameSchema.parse('json')]: versionSchema.parse('1.5.0') })).toBe('yanked');
    expect(findRefusalKind({})).toBe('yanked');
  });

  it.each<{ kind: string; answered: Partial<SpecAnsweredVersion>; }>([
    { kind: 'not-accepted', answered: { platform: 'refused' } },
    { kind: 'too-young', answered: { isYoung: true } },
  ])('refuses such a version that is $kind', ({ kind, answered }) =>
  {
    expect(findRefusalKind(answered, { [name]: versionSchema.parse('1.5.0') })).toBe(kind);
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
