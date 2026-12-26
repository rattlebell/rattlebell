import type { VersionCheckJudgment } from '@rattlebell/contract/package-document';

import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { SpecPlatform } from '../testing/package-documents.ts';
import type { RefusedVersion, VersionRefusalNotAccepted } from './version-refusals.ts';

import {
  buildSpecPackageVersion,
  specAcceptedElsewhere,
  specAcceptedElsewhereRefusal,
  specCompiler,
} from '../testing/package-documents.ts';
import { formatRefusedVersion, formatUnprovedVersion, getHelpingList, isVersionWaived } from './version-refusals.ts';

type NotAcceptedState = Exclude<VersionRefusalNotAccepted['state'], 'accepted-elsewhere'>;

const provedWithOtherCompiler: RefusedVersion<VersionRefusalNotAccepted> = {
  version: versionSchema.parse('1.5.0'),
  reason: specAcceptedElsewhereRefusal,
};

const buildRefusedVersion = (state: NotAcceptedState): RefusedVersion<VersionRefusalNotAccepted> =>
{
  return { version: versionSchema.parse('1.5.0'), reason: { kind: 'not-accepted', state: state } };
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
      const version = buildSpecPackageVersion({
        name: 'file_path',
        version: '1.5.0',
        integrity: `sha256-${'A'.repeat(43)}=`,
        publishedAt: '2026-01-01T00:00:00.000Z',
        platform: platform,
      });

      const isWaived = isVersionWaived({
        root: root,
        compiler: specCompiler,
        name: packageNameSchema.parse('file_path'),
        version: version,
      });

      return isWaived ? [state] : [];
    });

    expect(waivedStates).toEqual(example.waivedStates);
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
